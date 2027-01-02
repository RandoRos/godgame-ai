import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { createVegetationLayer, LEAF_CARDS_PER_R } from '../src/render/vegetation';
import { FOLIAGE_LOOKS, FoliageTextures, foliageTextureUrl, LEAF_CARD_TINT, loadLeafCards } from '../src/render/foliage';
import { createContactShadowMaterial } from '../src/render/contactShadows';
import { countVertexBuffers, WEBGPU_MAX_VERTEX_BUFFERS } from '../src/render/propsKit';
import { createTerrain, createWorld } from '../src/sim';

const BUDGET = WEBGPU_MAX_VERTEX_BUFFERS - 1;

function meshesNamed(root: THREE.Object3D, prefix: string): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && (o.parent?.name ?? o.name).startsWith(prefix)) out.push(o as THREE.Mesh);
  });
  return out;
}

/** Width and height from a WebP header (VP8 lossy, VP8L lossless or VP8X extended). */
function webpSize(bytes: Uint8Array): [number, number] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const str = (a: number, b: number) => String.fromCharCode(...bytes.subarray(a, b));
  const u24 = (o: number) => bytes[o]! | (bytes[o + 1]! << 8) | (bytes[o + 2]! << 16);
  expect(str(0, 4)).toBe('RIFF');
  expect(str(8, 12)).toBe('WEBP');
  const kind = str(12, 16);
  if (kind === 'VP8X') return [1 + u24(24), 1 + u24(27)];
  if (kind === 'VP8L') {
    const b = dv.getUint32(21, true);
    return [1 + (b & 0x3fff), 1 + ((b >> 14) & 0x3fff)];
  }
  return [dv.getUint16(26, true) & 0x3fff, dv.getUint16(28, true) & 0x3fff];
}

/** Node's fs without @types/node (same pattern as tests/loadingScreen.test.ts). */
async function readPublic(path: string): Promise<Uint8Array> {
  const fsName = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync(p: URL): Uint8Array };
  return fs.readFileSync(new URL(`../public/${path}`, import.meta.url));
}

describe('foliage textures (#104)', () => {
  it('ships the prepared 512² detail maps and leaf-card atlas, small on disk', async () => {
    for (const name of ['broadleaf', 'conifer', 'leaf-cards'] as const) {
      const url = foliageTextureUrl(name, '/');
      expect(url.startsWith('/textures/foliage/')).toBe(true);
      const bytes = await readPublic(url.slice(1));
      expect(bytes.byteLength).toBeLessThan(256 * 1024);
      expect(webpSize(bytes)).toEqual([512, 512]);
    }
  });

  it('maps broadleaf trees and bushes to the broadleaf map and conifers to the conifer map', () => {
    expect(FOLIAGE_LOOKS.broadleaf.map).toBe('broadleaf');
    expect(FOLIAGE_LOOKS.bush.map).toBe('broadleaf');
    expect(FOLIAGE_LOOKS.conifer.map).toBe('conifer');
    for (const look of Object.values(FOLIAGE_LOOKS)) {
      // Crevices darker and cooler than crests (deep green gaps, warm lit tops).
      for (let i = 0; i < 3; i++) expect(look.crevice[i]).toBeLessThan(look.crest[i]!);
      expect(look.crest[0] / look.crest[2]).toBeGreaterThan(look.crevice[0] / look.crevice[2]);
      expect(look.ao).toBeGreaterThan(0);
      expect(look.ao).toBeLessThan(1);
    }
    expect(LEAF_CARD_TINT.every((c) => c > 0 && c < 1.5)).toBe(true);
  });

  it('resolves readiness promises for detail maps, leaf-card atlas and vegetation layer', async () => {
    const tex = new FoliageTextures();
    tex.get('broadleaf');
    tex.get('conifer');
    await expect(tex.ready()).resolves.toBeUndefined();
    tex.dispose();

    const cards = loadLeafCards();
    expect(cards.tex).toBeTruthy();
    expect(cards.on.value).toBe(1); // headless placeholder is ready immediately
    await expect(cards.ready).resolves.toBeUndefined();
    cards.tex.dispose();

    const scene = new THREE.Scene();
    const veg = createVegetationLayer(scene);
    await expect(veg.ready()).resolves.toBeUndefined();
    veg.dispose();
  });
});

describe('foliage materials and leaf cards (#104)', () => {
  function build() {
    const scene = new THREE.Scene();
    const world = createWorld(createTerrain(64, 42), 7);
    const veg = createVegetationLayer(scene);
    veg.update(world, true, 0);
    return { scene, veg };
  }

  it('gives canopies normal, AO and translucency nodes and keeps tufts on an up normal', () => {
    const { scene, veg } = build();
    for (const name of ['veg-oak', 'veg-conifer', 'veg-bush']) {
      const meshes = meshesNamed(scene, name).filter((m) => !(m.parent?.name ?? '').endsWith('-cards'));
      expect(meshes.length, name).toBeGreaterThan(0);
      const mat = meshes[0]!.material as MeshStandardNodeMaterial;
      expect(mat.normalNode, name).toBeTruthy();
      expect(mat.aoNode, name).toBeTruthy();
      expect(mat.emissiveNode, name).toBeTruthy();
      expect(mat.positionNode, name).toBeTruthy();
      expect(meshes[0]!.geometry.getAttribute('uv'), `${name} has no uv`).toBeUndefined();
    }
    const tufts = meshesNamed(scene, 'veg-tuft');
    expect(tufts.length).toBeGreaterThan(0);
    const tm = tufts[0]!.material as MeshStandardNodeMaterial;
    expect(tm.normalNode).toBeTruthy();
    expect(tm.side).toBe(THREE.DoubleSide);
    veg.dispose();
  });

  it('builds alpha-tested, non-shadow-casting leaf cards for oaks and birches within the vertex budget', () => {
    const { scene, veg } = build();
    const cards = meshesNamed(scene, 'veg-oak-cards');
    expect(cards.length).toBeGreaterThan(0);
    for (const m of [...cards, ...meshesNamed(scene, 'veg-birch-cards')]) {
      const g = m.geometry;
      expect(Object.keys(g.attributes).sort()).toEqual(['aWind', 'normal', 'position', 'uv']);
      // uv stays inside one 2×2 atlas cell per card.
      const uv = g.getAttribute('uv');
      for (let i = 0; i < uv.count; i += 6) {
        const u0 = Math.floor(Math.min(uv.getX(i), uv.getX(i + 1), uv.getX(i + 2)) * 2);
        const v0 = Math.floor(Math.min(uv.getY(i), uv.getY(i + 1), uv.getY(i + 2)) * 2);
        for (let j = i; j < i + 6; j++) {
          expect(uv.getX(j)).toBeGreaterThanOrEqual(u0 * 0.5 - 1e-6);
          expect(uv.getX(j)).toBeLessThanOrEqual(u0 * 0.5 + 0.5 + 1e-6);
          expect(uv.getY(j)).toBeGreaterThanOrEqual(v0 * 0.5 - 1e-6);
          expect(uv.getY(j)).toBeLessThanOrEqual(v0 * 0.5 + 0.5 + 1e-6);
        }
      }
      const mat = m.material as MeshStandardNodeMaterial;
      expect(mat.alphaTest).toBeGreaterThan(0.3);
      expect(mat.side).toBe(THREE.DoubleSide);
      expect(m.castShadow).toBe(false);
      expect(countVertexBuffers(m)).toBeLessThanOrEqual(BUDGET);
    }
    expect(LEAF_CARDS_PER_R.oak).toBeGreaterThan(0);
    veg.dispose();
  });

  it('hides leaf cards in the reflection pass and on the Low preset (grass off)', () => {
    const { scene, veg } = build();
    const group = () => scene.getObjectByName('veg-oak-cards')!;
    expect(group()).toBeTruthy();
    expect(group().visible).toBe(true);
    veg.setForceLod(true);
    expect(group().visible).toBe(false);
    veg.setForceLod(false);
    expect(group().visible).toBe(true);
    veg.setGrass(false);
    expect(group().visible).toBe(false);
    veg.setForceLod(false);
    expect(group().visible).toBe(false);
    veg.setGrass(true);
    expect(group().visible).toBe(true);
    veg.dispose();
  });
});

describe('mossy grove contact shade (#104)', () => {
  it('tinted skirts share the height field and strength and follow visibility', () => {
    const base = createContactShadowMaterial();
    const moss = base.tinted(new THREE.Color(0.02, 0.04, 0.01));
    expect(moss).not.toBe(base.material);
    expect(moss.positionNode).toBe(base.material.positionNode);
    expect(moss.opacityNode).toBe(base.material.opacityNode);
    expect(moss.transparent).toBe(true);
    expect(moss.depthWrite).toBe(false);
    base.setStrength(0);
    expect(moss.visible).toBe(false);
    base.setStrength(1);
    expect(moss.visible).toBe(true);
    base.dispose();
  });
});
