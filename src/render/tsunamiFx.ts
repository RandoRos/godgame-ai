// Tsunami wave visual (#44), drawn from the read-only `world.tsunamis` every frame. Never mutates sim state.
// Look (approved design): a breaking wave with a white foam lip rolls in from the sea, runs over the land as a
// turbulent, foamy sheet hugging the ground over exactly the sim's hit tiles, then drains back to the sea leaving dark
// wet ground and foam streaks that fade.
//   - sheet: one pooled grid mesh per wave (MAX_WAVES slots) in the wave's own frame (tsunamiFxLogic.ts). Vertex
//     heights, forward curl, foam, wetness and crest translucency are rewritten each frame from the sim tick plus the
//     render interpolation factor; normals come from the displaced grid. Lit in the shader like the ocean and rivers
//     (sea palette, sky Fresnel, GGX sun glints, the shared foam lace), premultiplied alpha.
//   - spray: one InstancedMesh of camera-facing soft sprites shared by all waves. Stateless: every particle's birth,
//     position and motion are a hash of its index and the wave's timeline, so a frozen tick (preview `tt=`) shows the
//     same spray and fast-forward stays in sync with the sim.
// Cost: nothing is drawn (all meshes hidden) without a wave; one active wave = 2 draw calls. Vertex buffers: sheet 4
// (position, normal, aTsu, aFlow), spray 2 + the instance matrix. Both are culled from the planar reflection ('vfx-').
import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn, attribute, cameraPosition, clamp, dot, float, floor, fract, fwidth, length, max, min, mix, mod, normalWorldGeometry, normalize, positionWorld,
  pow, reference, reflect, sin, smoothstep, sqrt, step, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { overlayMRT } from './sceneNormals';
import { makeFoamTexture, makeWaterNormalTexture } from './oceanTextures';
import { makeSprayAtlas } from './tsunamiTextures';
import { DEFAULT_LOOK, seaWaterPalette, type LookSettings } from './look';
import type { FreshwaterLightUniforms } from './freshwater';
import type { RenderSettings } from './settings';
import type { Terrain } from '../sim/types';
import {
  CREST_HEIGHT, FRONT_JITTER, GRID_BACK, GRID_DU, GRID_DV, GRID_HALF_W, GRID_NU_MAX, GRID_NV, LINGER_TICKS, SEA_Y,
  buildWaveField, createWaveField, fallAxis, fallNoise, fallStrength,
  FALL_FREQ, SAMPLE_N, crestHeightAt, crestLag, crestTaper, crestU, firstTileAt, fxPhase, gridX, gridZ, hash2, sampleWater, waterBase, wreckBudget,
  waveClock, waveStartTick,
  type TsunamiFxSource, type WaveClock, type WaveField,
  WRECK_STRAND,
} from './tsunamiFxLogic';

/** Waves drawn at once; a fourth simultaneous wave takes the slot of the oldest. */
export const MAX_WAVES = 3;
/** Spray sprites shared by all waves (one wave over the 14-tile band peaks at about 700-900 with house splashes). */
export const MAX_SPRAY = 1536;
/**
 * Wreckage pieces (planks, beams, roof pieces) shared by all waves: one instanced mesh. Sized for the 14-tile band
 * (about twice the houses of the old 7-tile one); a wave over more houses than that sheds fewer pieces per house
 * (`wreckBudget`) instead of dropping whole houses.
 */
export const MAX_WRECK = 512;
/** Houses on a wave's tiles it tracks for wreckage and hit splashes. */
export const MAX_HOUSE_REC = 48;
/**
 * Crest emitter density: the crest spray rates were tuned on the old 12-tile half-width grid; scaling them with the
 * grid width keeps the spray per tile of crest the same on the wider wave.
 */
const CREST_K = (GRID_HALF_W - 1.2) / (12 - 1.2);
/** Coast tiles (d = 0) the landfall emitters were tuned on (the old 7-tile band); wider landfalls scale up from it. */
const COAST_REF = 7;

export interface TsunamiFxStats { waves: number; spray: number; wreck: number; draws: number }

/** The parts of a sim `House` the wreckage reads. */
export interface TsunamiHouse { id: number; x: number; z: number; level: number; tribe: number }

const smooth01 = (x: number): number => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

export interface TsunamiLayer {
  /**
   * Sync with the sim's waves. `tick` = world.tick, `alpha` = 0..1 fraction of the next tick elapsed (render
   * interpolation). `terrainChanged` rebuilds the ground under active waves (e.g. an Earthquake mid-wave).
   */
  update(
    waves: readonly TsunamiFxSource[] | undefined, tick: number, alpha: number, terrain: Terrain,
    ground: (x: number, z: number) => number, camera: THREE.Camera, terrainChanged: boolean,
    houses?: readonly TsunamiHouse[],
  ): void;
  applySettings(s: Pick<RenderSettings, 'foam' | 'ao' | 'bloom'>): void;
  applyLook(look: Pick<LookSettings, 'seaWaterColor'>): void;
  stats(): TsunamiFxStats;
  dispose(): void;
}

interface Slot {
  wave: TsunamiFxSource | null;
  field: WaveField;
  mesh: THREE.Mesh;
  pos: Float32Array;
  nrm: Float32Array;
  tsu: Float32Array;
  flow: Float32Array;
  attrs: THREE.BufferAttribute[];
  /** Last tick the sim still listed the wave. */
  seen: number;
  /** Houses on the wave's tiles when it got the slot (wreckage): id, position, tile tick and d, level, tribe. */
  nRec: number;
  recId: Int32Array; recX: Float32Array; recZ: Float32Array; recT: Float32Array; recD: Float32Array;
  recLevel: Uint8Array; recTribe: Uint8Array;
  /** 0 = the sim hasn't reached its tile yet, 1 = destroyed by the wave, 2 = still standing. */
  recState: Uint8Array;
  /** How far inland (tiles along dir) the flood can carry its wreckage. */
  recRun: Float32Array;
}

const NVERT = GRID_NU_MAX * GRID_NV;

function gridIndex(): THREE.BufferAttribute {
  const idx = new Uint32Array((GRID_NU_MAX - 1) * (GRID_NV - 1) * 6);
  let o = 0;
  for (let i = 0; i < GRID_NU_MAX - 1; i++) {
    for (let j = 0; j < GRID_NV - 1; j++) {
      const a = i * GRID_NV + j, b = a + 1, c = a + GRID_NV, d = c + 1;
      idx[o++] = a; idx[o++] = c; idx[o++] = b;
      idx[o++] = b; idx[o++] = c; idx[o++] = d;
    }
  }
  return new THREE.BufferAttribute(idx, 1);
}

const lin = (c: Node<'vec3'>) => pow(c, vec3(2.2));

export function createTsunamiLayer(scene: THREE.Scene, light?: FreshwaterLightUniforms): TsunamiLayer {
  const L0: FreshwaterLightUniforms = light ?? {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.4).normalize() },
    uSunColor: { value: new THREE.Color(3, 2.6, 2.2) },
    uHorizon: { value: new THREE.Color(0.6, 0.7, 0.8) },
    uZenith: { value: new THREE.Color(0.15, 0.3, 0.6) },
  };
  const uTime = reference('value', 'float', L0.uTime);
  const uSunDir = reference('value', 'vec3', L0.uSunDir);
  const uSunColor = reference('value', 'color', L0.uSunColor);
  const uHorizon = reference('value', 'color', L0.uHorizon);
  const uZenith = reference('value', 'color', L0.uZenith);
  const pal0 = seaWaterPalette(DEFAULT_LOOK.seaWaterColor);
  const uShallow = uniform(new THREE.Vector3(...pal0.shallow));
  const uDeep = uniform(new THREE.Vector3(...pal0.deep));
  const uSub = uniform(new THREE.Vector3(...pal0.subsurface));
  const uFoamAmt = uniform(1);

  const normalMap = makeWaterNormalTexture(128, 23);
  const foamTex = makeFoamTexture(256, 31);
  const normalNode = texture(normalMap);
  const foamNode = texture(foamTex);

  // ---- Sheet material ----------------------------------------------------------------------------------------------
  // x foam, y wet ground (>= 0) or -lip shade (under the curling lip), z water height, w edge alpha (cover x taper)
  const aTsu = attribute('aTsu', 'vec4');
  // xy flow dir (signed: inland or draining; length 2 at sea, 1 on land), z crest translucency,
  // w face height (>= 0: 0 at the foot of the swell's front face, 1 at the crest) or -low ground (puddles)
  const aFlow = attribute('aFlow', 'vec4');
  // GPU twin of tsunamiFxLogic fallNoise / fallAxis (same small-integer hash, so falls and their mist sprites line up).
  const fallHashNode = (i: Node<'float'>, j: number) =>
    mod(mod(i.mul(37.0).add(j * 101.0).add(i.mul(j * 7.0)), 61.0).add(61.0), 61.0).div(61.0);
  const fallNoiseNode = (p: Node<'vec2'>, dir: Node<'vec2'>) => {
    const ax0 = vec2(dir.y.negate(), dir.x);
    const ax = ax0.mul(step(0.0, ax0.x.mul(0.3827).add(ax0.y.mul(0.9239))).mul(2.0).sub(1.0));
    const s = dot(p, ax);
    const f = s.mul(0.35), i0 = floor(f), a = f.sub(i0), sm = a.mul(a).mul(float(3.0).sub(a.mul(2.0)));
    const w = mix(fallHashNode(i0, 3), fallHashNode(i0.add(1.0), 3), sm);
    return sin(s.mul(6.2832 * FALL_FREQ).add(w.mul(4.0))).mul(0.5).add(0.5);
  };
  const sheetShade = Fn(() => {
    const P = positionWorld;
    const toCam = cameraPosition.sub(P);
    const V = toCam.div(max(length(toCam), 1e-4));
    const foamA = aTsu.x, h = aTsu.z, edge = aTsu.w;
    const wet = max(aTsu.y, 0.0), lipSh = max(aTsu.y.negate(), 0.0);
    const crest = aFlow.z;
    const face = max(aFlow.w, 0.0), low = max(aFlow.w.negate(), 0.0);
    const sea = step(1.5, length(vec2(aFlow.x, aFlow.y)));
    const land = float(1.0).sub(sea);
    const dir = normalize(vec2(aFlow.x, aFlow.y).add(vec2(1e-4, 0.0)));
    const across = vec2(dir.y.negate(), dir.x);
    const t = uTime;
    const Ng = normalize(normalWorldGeometry); // unflipped: DoubleSide would turn the back-facing grid upside down
    // Cascade: land water on a steep slope (a terrace step or a sea cliff the flood pours over), not the rising face.
    // Only where the water runs down it: surging up a slope inland is a churned run-up, not a curtain of falls.
    const downhill = smoothstep(0.0, 0.35, dot(Ng.xz, dir).div(max(length(Ng.xz), 1e-3)));
    // Not gated by the running front (crest): the front itself is what pours over a step while it passes, and the
    // old crest gate zeroed the whole cascade mask exactly when it shows, leaving the front foam as one white sheet.
    const steep = land.mul(smoothstep(0.8, 0.4, Ng.y));
    const fall0 = steep.mul(downhill);
    // Separate falls along the lip (2-4 per terrace step) with clear, darker water pouring between them: every white
    // term on a steep face (falls, land foam, streaks, rim) is gated by the same fall noise, with no floor.
    // The fall's sides wander down the face (a noise along the lip and the height), so no fall is a ruled column.
    const fallWob = foamNode.sample(vec2(dot(P.xz, across).mul(0.55).add(0.13), P.y.mul(0.45).add(0.29))).g.sub(0.5);
    const fallK = smoothstep(0.38, 0.64, fallNoiseNode(P.xz, dir).add(fallWob.mul(0.45)));
    const fall = fall0.mul(fallK);
    // Ragged foot: height within the terrace step (one level = one unit), eroded by a noise along the lip, so the white
    // ends in broken tongues above the plunge pool instead of a ruled line along the ground.
    const yStep = fract(P.y.sub(0.04));
    const footN = foamNode.sample(vec2(dot(P.xz, across).mul(0.8).add(0.5), 0.23)).g;
    const footK = mix(float(1.0), smoothstep(0.0, 0.2, yStep.sub(footN.mul(0.45)).add(0.08)), fall0);
    const gap = fall0.mul(float(1.0).sub(fallK));
    const gapK = float(1.0).sub(gap);
    // Flow-map advection along the wave (two cross-faded phases), fast and churning.
    const ph0 = fract(t.mul(0.55));
    const ph1 = fract(ph0.add(0.5));
    const w0 = float(1.0).sub(ph0.mul(2.0).sub(1.0).abs());
    const w1 = float(1.0).sub(w0);
    const vel = dir.mul(2.4);
    // Steep faces (crest, cliff surges) shift the pattern with height so it doesn't smear into vertical streaks:
    // the faces look along +dir, so going up one drops along-flow distance; subtracting height keeps ~arc length.
    // Rotated off the tile grid so the texture repeats never line up with the tile-aligned flood outline.
    const Pg = P.xz.sub(dir.mul(P.y.mul(0.9)));
    const Pf = vec2(Pg.x.mul(0.883).sub(Pg.y.mul(0.469)), Pg.x.mul(0.469).add(Pg.y.mul(0.883)));
    const q0 = Pf.sub(vel.mul(ph0));
    const q1 = Pf.sub(vel.mul(ph1)).add(vec2(0.37, 0.61));
    const nrm = (p: Node<'vec2'>) => {
      const n = normalNode.sample(p).xyz.mul(2.0).sub(1.0);
      return n.xy.div(max(n.z, 0.25));
    };
    const sT = nrm(q0.mul(0.29)).mul(w0).add(nrm(q1.mul(0.29)).mul(w1)).mul(0.6)
      .add(nrm(q0.mul(0.67).add(0.3)).mul(w0).add(nrm(q1.mul(0.67).add(0.3)).mul(w1)).mul(0.4))
      .mul(float(0.13).add(foamA.mul(0.2)).add(sea.mul(0.06)).add(land.mul(0.2))).mul(float(1.0).sub(gap.mul(0.6)));
    // The swell's smooth back and foot at sea is seen at a grazing angle, where the sky Fresnel turns the tiled ripple
    // normals into a regular lattice of glints ahead of the plume: keep only a faint ripple there (the face keeps its).
    const seaCalm = sea.mul(float(1.0).sub(smoothstep(0.2, 0.55, face)));
    const pw = across.mul(sT.x).add(dir.mul(sT.y)).mul(mix(float(1.0), float(0.28), seaCalm));
    const N = normalize(Ng.add(vec3(pw.x, 0.0, pw.y)));
    const NdV = clamp(dot(N, V), 0.04, 1.0);
    // Turbulent land water scatters more than it mirrors: a weaker sky reflection than the smooth sea face.
    // The clear gaps between falls are smooth glassy water: full Fresnel, calm normals.
    const F = float(0.02).add(pow(float(1.0).sub(NdV), 5.0).mul(0.98)).mul(mix(float(1.0), float(0.45), land.mul(float(1.0).sub(gap))))
      .mul(float(1.0).sub(lipSh.mul(0.75)));
    const Ld = normalize(uSunDir);
    const sunUp = smoothstep(-0.02, 0.1, Ld.y);
    const R = reflect(V.negate(), N);
    const reflSky = mix(uHorizon.mul(1.05), uZenith, smoothstep(0.0, 0.6, max(R.y, 0.0)));
    const NdL = max(dot(N, Ld), 0.0);
    const Hh = normalize(Ld.add(V));
    const NdH = max(dot(N, Hh), 0.0);
    const a2 = float(0.012).add(foamA.mul(0.05)).add(land.mul(0.02));
    const dd = NdH.mul(NdH).mul(a2.sub(1.0)).add(1.0);
    const D = a2.div(float(3.14159).mul(dd).mul(dd));
    const vis = float(0.5).div(
      NdL.mul(sqrt(NdV.mul(NdV).mul(float(1.0).sub(a2)).add(a2)))
        .add(NdV.mul(sqrt(NdL.mul(NdL).mul(float(1.0).sub(a2)).add(a2))))
        .add(1e-4),
    );
    const spec = min(uSunColor.mul(D).mul(vis).mul(F.add(0.02)).mul(NdL).mul(sunUp), vec3(16.0));
    const sunIrr = uSunColor.mul(max(Ld.y, 0.0)).mul(0.3183);
    const ambient = mix(uZenith, uHorizon, 0.45).mul(0.85);
    const lit = sunIrr.mul(float(0.55).add(NdL.mul(0.45))).add(ambient);

    // Body. Sea swell: dark teal at the foot of the face and on the back, rising to a bright green-cyan upper third
    // that the sun shines through (below), darker again in the lip's shadow. Driven by uShallow / uDeep / uSub so
    // seaWaterColor Look overrides shift the wave and flood harmoniously with the ocean (#102).
    const silt = lin(vec3(0.42, 0.40, 0.28)).mul(0.75);
    const faceNavy = mix(lin(vec3(0.02, 0.08, 0.16)), uDeep.mul(0.28), 0.55);
    const faceDeep = mix(uDeep, uShallow, 0.12).mul(vec3(1.0, 0.65, 0.52));
    const faceMid = mix(uDeep, uShallow, 0.38).mul(vec3(1.2, 0.76, 0.66));
    const faceTop = mix(uShallow, uSub, 0.15).mul(vec3(1.1, 0.72, 0.64));
    const footW = smoothstep(0.0, 0.08, face).mul(float(1.0).sub(smoothstep(0.18, 0.42, face)));
    const seaBody = mix(
      mix(mix(mix(uDeep.mul(0.8), faceDeep, smoothstep(0.02, 0.2, h)), faceMid, smoothstep(0.15, 0.6, face)), faceNavy, footW.mul(0.85)),
      faceTop, smoothstep(0.6, 0.92, face).mul(crest),
    ).mul(float(1.0).sub(lipSh.mul(0.55)));
    // Land water: saturated turquoise in the shallows to deeper teal where it runs deep, coming in early so
    // even the thin sheet reads as water rather than frosted glass; silt-laden at the front; darker in the fall gaps.
    const landDeep = smoothstep(0.03, 0.35, h);
    const landSh = uShallow.mul(vec3(1.2, 0.96, 0.94)).add(vec3(uShallow.g.mul(0.05), 0.0, 0.0));
    const landDp = mix(uDeep, uShallow, 0.38).mul(vec3(1.2, 0.8, 0.88));
    const landBody = mix(mix(landSh, silt, crest.mul(0.9).add(0.04)), landDp, landDeep.mul(0.85))
      .mul(float(1.0).sub(gap.mul(0.7)));
    const body = mix(landBody, seaBody, sea);
    // At sea the sheet only shows where it stands clear of the ocean surface; on land even a film shows.
    // Ragged edges: break the tile-aligned outline of the flooded band with two scales of noise, and froth it.
    const brkE = foamNode.sample(P.xz.mul(0.13)).g.mul(0.6).add(foamNode.sample(P.xz.mul(0.47).add(0.3)).g.mul(0.4));
    // A third, broad scale (~15 tiles) pushes the outline in and out by more than a tile at sea and nearly as much on
    // land (so terrace strips never run ruler-straight), strongest at the edge itself so the band's core never gets holes.
    const brkL = foamNode.sample(P.xz.mul(0.065).add(0.71)).g;
    const edgeN = smoothstep(0.3, 0.45, edge.add(brkE.sub(0.5).mul(sea.mul(-0.5).add(1.2))).add(brkL.sub(0.5).mul(sea.mul(0.3).add(1.3)).mul(float(1.0).sub(edge).mul(1.6))));
    // Shallow land water breaks into puddles as it drains (noise threshold on the depth).
    const pn = foamNode.sample(P.xz.mul(0.31).add(0.11)).g;
    const landVis = smoothstep(pn.mul(0.06).add(0.004), pn.mul(0.06).add(0.03), h);
    // The running front's foot: notch the wall's base where it meets the ground (depth cut-in noise along the
    // crest, ~3 and ~1 tile scales) so the white curtain does not stand on a ruler-straight seam.
    const acF = dot(P.xz, across);
    const footR = foamNode.sample(vec2(acF.mul(0.19).add(0.13), 0.63)).g.mul(0.65).add(foamNode.sample(vec2(acF.mul(0.83).add(0.4), 0.21)).g.mul(0.35));
    const footCut = smoothstep(0.3, 0.72, footR).mul(1.1).mul(smoothstep(0.05, 0.3, crest));
    const footVis = smoothstep(footCut, footCut.add(0.15), h);
    const waterVis = mix(landVis, smoothstep(0.05, 0.45, h), sea).mul(edgeN).mul(footVis);
    // Sun through the thin upper face: a bright green-cyan band below the lip, strongest against the light.
    const glow = smoothstep(0.38, 0.8, face).mul(crest).mul(float(1.0).sub(lipSh.mul(0.85)));
    const opac = mix(
      mix(float(0.6), float(0.88), landDeep).add(fall.mul(0.3)).add(gap.mul(0.1)),
      mix(float(0.9), float(0.97), smoothstep(0.1, 1.2, h)).sub(glow.mul(0.2)),
      sea,
    );
    const back = pow(max(dot(V.negate(), Ld), 0.0), 2.0);
    const faceGlow = mix(lin(vec3(0.3, 0.86, 0.72)), uSub, 0.25);
    const trans = faceGlow.mul(sunIrr.mul(float(0.85).add(back.mul(1.4))).add(ambient.mul(0.6))).mul(glow)
      .add(uSub.mul(sunIrr).mul(land.mul(crest).mul(0.25)));
    const colW = body.mul(lit).mul(float(1.0).sub(F)).add(reflSky.mul(F)).add(spec.mul(float(1.0).sub(lipSh.mul(0.7)))).add(trans.mul(0.7));

    // White water: lace + bubbles advected with the flow, coverage from the foam attribute.
    const lace = foamNode.sample(q0.mul(0.73)).r.mul(w0).add(foamNode.sample(q1.mul(0.73)).r.mul(w1));
    const lace2 = foamNode.sample(q0.mul(1.93).add(0.2)).r.mul(w0).add(foamNode.sample(q1.mul(1.93).add(0.2)).r.mul(w1));
    const bub = foamNode.sample(q0.mul(3.6)).a.mul(w0).add(foamNode.sample(q1.mul(3.6)).a.mul(w1));
    const brk = foamNode.sample(P.xz.mul(0.13).add(dir.mul(t.mul(-0.05)))).g;
    // Churned streaks drawn out along the flow (land): the lace stretched 4x along dir, advected with it.
    const al = dot(P.xz, dir), ac = dot(P.xz, across);
    const sq0 = vec2(ac.mul(0.95), al.mul(0.24).sub(ph0.mul(0.55)));
    const sq1 = vec2(ac.mul(0.95).add(0.43), al.mul(0.24).sub(ph1.mul(0.55)).add(0.27));
    const str = foamNode.sample(sq0).r.mul(w0).add(foamNode.sample(sq1).r.mul(w1));
    const strN = foamNode.sample(vec2(ac.mul(0.37), al.mul(0.09).sub(t.mul(0.12)))).g;
    const patSea = lace.mul(0.5).add(lace2.mul(0.35)).add(bub.mul(0.3)).add(brk.sub(0.5).mul(0.4));
    const patLand = str.mul(0.55).add(lace2.mul(0.2)).add(bub.mul(0.12)).add(strN.sub(0.5).mul(0.7));
    const pat = clamp(mix(patLand, patSea, sea), 0.0, 1.0);
    const rim = float(1.0).sub(smoothstep(0.3, 0.75, edge.add(brkE.sub(0.5).mul(0.9)))).mul(land).mul(0.85);
    // Lip foam broken along the crest into a few separate breaking sections (~6-10 tiles), with gaps and peaks.
    const sect = foamNode.sample(vec2(dot(P.xz, across).mul(0.07).add(0.17), 0.41)).g;
    const sectK = mix(float(1.0), smoothstep(0.25, 0.7, sect).mul(1.25).add(0.15), sea.mul(crest));
    // Land white water is strong only near the running front and the band's edges; a faint churn in the core so it reads as clear water.
    const nearEdge = max(max(float(1.0).sub(smoothstep(0.55, 1.0, edge)), smoothstep(0.02, 0.2, crest)), smoothstep(0.4, 0.75, foamA));
    // On a cascade face the falls carry their own streaky white (fallFoam); the front's foam only thinly on top of it.
    const landCov = mix(foamA.mul(0.7), min(foamA.mul(1.8), float(0.86)), nearEdge).mul(float(1.0).sub(fall0.mul(0.4)));
    const cov = clamp(max(max(mix(landCov, foamA.mul(sectK), sea), rim.mul(smoothstep(0.005, 0.05, h))), fall.mul(0.7)).mul(gapK).mul(uFoamAmt), 0.0, 1.0);
    const foam = max(smoothstep(float(1.0).sub(cov), float(1.0).sub(cov).add(0.14), pat), smoothstep(0.93, 1.0, cov)).mul(smoothstep(0.0, 0.08, cov))
      .mul(max(waterVis, wet.mul(0.9)));
    // Streaks of white water sliding down the wave face under the lip, and down cascades.
    const tanF = normalize(vec2(Ng.z.negate(), Ng.x).add(vec2(1e-4, 0.0)));
    // Warped across coordinate (varied widths, no bead curtain), dragged down the face from the lip, two scales,
    // fading toward the foot and absent in the lip's shadow.
    const warp = foamNode.sample(vec2(acF.mul(0.11), P.y.mul(0.07).add(0.3))).g.sub(0.5).mul(2.6);
    const stA = foamNode.sample(vec2(acF.mul(0.9).add(warp), P.y.mul(0.32).add(t.mul(0.28)))).g;
    const stB = foamNode.sample(vec2(acF.mul(2.3).add(warp.mul(1.7)).add(0.4), P.y.mul(0.6).add(t.mul(0.45)))).r;
    const streak = stA.mul(0.65).add(stB.mul(0.5)).add(warp.mul(0.08));
    const faceFoam = smoothstep(0.72, 0.95, streak).mul(smoothstep(0.25, 0.7, face)).mul(float(1.0).sub(smoothstep(0.88, 1.0, face)))
      .mul(float(1.0).sub(lipSh)).mul(0.5).mul(sea.add(land.mul(crest).mul(gapK))).mul(waterVis);
    const fallPat = foamNode.sample(vec2(dot(P.xz, tanF).mul(2.4), P.y.mul(0.42).add(t.mul(1.1)))).r;
    const fallFoam = fall.mul(smoothstep(0.15, 0.55, fallPat.add(0.25))).mul(footK).mul(waterVis).mul(uFoamAmt);
    // Churned streaks always present in the land body, drawn out along the flow, thinning in shallow water.
    const landStreak = land.mul(smoothstep(0.6, 0.82, str.mul(0.75).add(strN.mul(0.45)))).mul(smoothstep(0.02, 0.25, h))
      .mul(mix(float(0.12), float(0.75), nearEdge)).mul(gapK).mul(waterVis).mul(uFoamAmt);
    const foamAll = clamp(max(max(max(foam.mul(footK), faceFoam), fallFoam), landStreak), 0.0, 1.0);
    // Foam shading: sunlit white, a cool blue-grey in its own thick folds (pattern lows) so it keeps texture.
    const fShade = mix(float(0.86), float(1.0), smoothstep(0.2, 0.8, pat));
    const foamCol = vec3(0.93, 0.97, 1.0).mul(sunIrr.mul(float(0.72).add(NdL.mul(0.4))).add(ambient)).mul(fShade);

    const aW = clamp(waterVis.mul(opac), 0.0, 1.0);
    const colA = colW.mul(aW);
    // Foam over the water (premultiplied "over").
    const col1 = mix(colA, foamCol, foamAll);
    const a1 = mix(aW, float(1.0), foamAll);
    // Wet ground under and behind the water: darkens the soil and grass with a faint sheen.
    // Patchy, soaked-in edges so the drained band doesn't read as a tile-aligned rectangle.
    // Drained ground: a silt-brown film with a sheen that dries first, puddles in the hollows, and a broken tideline
    // of foam scum at the furthest reach. Its outline is the flood's own (edge), so it is never a rectangle.
    const wn = foamNode.sample(P.xz.mul(0.083).add(0.5)).g;
    const eW = edge.add(brkE.sub(0.5).mul(0.35));
    // Faded out over the outline's last half tile, so the wet patch never ends in a hard rim.
    const wetEdge = smoothstep(0.02, 0.6, eW);
    const dry = float(1.0).sub(a1);
    // As it dries, a noisy drying front eats in from the outline, so the wet patch breaks up instead of fading as a block.
    const dryFront = smoothstep(0.0, 0.3, wn.mul(0.9).add(eW.mul(0.45)).sub(float(1.0).sub(wet).mul(1.15)));
    // A translucent film (~0.4), varied at two scales, so the grass shows through as muddy grass, not a khaki decal.
    const wn2 = foamNode.sample(P.xz.mul(0.37).add(0.21)).g;
    // ~0.3 on average, from ~0.12 to ~0.5 with two scales of noise, so the drained area reads at the game camera as
    // streaky mud over the grass rather than a uniform tint.
    const mudN = smoothstep(0.2, 0.8, wn.mul(0.6).add(wn2.mul(0.4)));
    const wetA = wet.mul(mix(float(0.2), float(0.62), mudN)).mul(dry).mul(wetEdge).mul(land).mul(dryFront);
    const sheen = wet.mul(wet);
    // Silt film (~#6b5a3a): a lighter warm brown than the soil, so it reads as mud laid over the grass, not as shade.
    // Lighter and greyer where the film is thick (fresh silt), so it separates from the grass by value and hue.
    const siltW = mix(lin(vec3(0.4, 0.34, 0.24)), lin(vec3(0.52, 0.46, 0.36)), mudN);
    const wetCol = siltW.mul(lit).mul(0.85).add(reflSky.mul(F.add(0.05)).mul(sheen).mul(0.7)).add(spec.mul(sheen).mul(0.8));
    // Puddles: low ground stays wet longest; a mirror of the sky over a dark silt bed, shrinking as the ground dries.
    // More, smaller pools: a finer noise (~1.5 tiles) breaks the low ground into separate puddles.
    const pn2 = foamNode.sample(P.xz.mul(0.71).add(0.43)).g;
    const pudM = low.add(wn.sub(0.5).mul(0.2)).add(pn2.sub(0.5).mul(0.55));
    // Soft edges: the pool fades in over a wide band of the mask (no cut-out paint outline).
    const pud = smoothstep(0.4, 0.7, pudM).mul(smoothstep(0.08, 0.45, wet)).mul(dry).mul(land).mul(wetEdge);
    const pudRing = smoothstep(0.42, 0.5, pudM).mul(float(1.0).sub(smoothstep(0.5, 0.56, pudM))).mul(smoothstep(0.08, 0.45, wet)).mul(dry).mul(land).mul(wetEdge);
    const Fp = float(0.03).add(pow(float(1.0).sub(clamp(V.y, 0.0, 1.0)), 5.0).mul(0.97));
    // The sky in a puddle: the real Fresnel over a dark silt bed, the reflected sky varying from the pale horizon to the
    // zenith blue with the ripple noise, so the pools are not one flat paint colour.
    // Dark silt bed (visible through the thin water, darker toward the pool's middle) and the sky in it only by the
    // Fresnel, with a small floor and ripple noise, so a pool reads as wet and dark with a sheen, not as blue paint.
    const pudSky = mix(uHorizon, uZenith, wn2.mul(0.6).add(0.15)).mul(0.8);
    const pudBed = lin(vec3(0.2, 0.17, 0.12)).mul(lit).mul(mix(float(0.55), float(0.32), smoothstep(0.55, 0.8, pudM)));
    const pudCol = mix(pudBed, pudSky, clamp(Fp.mul(0.9).add(0.08).add(wn2.sub(0.5).mul(0.08)), 0.0, 1.0)).add(spec.mul(0.7));
    // Tideline: a broken line of foam scum and flotsam along the outer rim of the wet ground, wide enough to read at
    // the game camera (~0.5 tiles), drying out with the film.
    const tide = smoothstep(0.0, 0.06, eW).mul(float(1.0).sub(smoothstep(0.14, 0.34, eW)));
    // Broken into short lengths along the rim by a broad noise, so it never reads as a chalk outline.
    const tideBrk = smoothstep(0.4, 0.62, foamNode.sample(P.xz.mul(0.21).add(0.37)).g);
    const scum = smoothstep(0.3, 0.5, lace2.mul(0.6).add(bub.mul(0.5)).add(wn.mul(0.25))).mul(tide).mul(tideBrk).mul(smoothstep(0.05, 0.35, wet)).mul(dry).mul(land);
    const scumCol = lin(vec3(0.86, 0.84, 0.76)).mul(lit);
    const wetAll = max(wetA, pudRing.mul(0.6).mul(dry)).mul(float(1.0).sub(pud.mul(0.85)));
    const scA = scum.mul(0.6);
    const col = col1.add(wetCol.mul(wetAll)).add(pudCol.mul(pud.mul(0.85))).mul(float(1.0).sub(scA)).add(scumCol.mul(scA));
    const alpha = clamp(mix(a1.add(wetAll).add(pud.mul(0.85)), float(1.0), scA), 0.0, 1.0);
    return vec4(col.div(max(alpha, 0.02)), alpha);
  })();
  const sheetMat = new MeshBasicNodeMaterial();
  sheetMat.name = 'tsunami-sheet';
  sheetMat.transparent = true;
  sheetMat.premultipliedAlpha = true;
  // Depth write: the tall swell must hide its own back slope (else it reads as glass); grid rows run sea -> land.
  sheetMat.depthWrite = true;
  sheetMat.side = THREE.DoubleSide;
  sheetMat.forceSinglePass = true; // one draw, not back-then-front (depth write sorts the swell's own slopes)
  sheetMat.polygonOffset = true;
  sheetMat.polygonOffsetFactor = -2;
  sheetMat.polygonOffsetUnits = -2;
  sheetMat.colorNode = sheetShade.rgb;
  sheetMat.opacityNode = sheetShade.a;
  sheetMat.mrtNode = overlayMRT(); // keep the ground's normal and velocity for GTAO/TRAA

  const index = gridIndex();
  const slots: Slot[] = [];
  for (let s = 0; s < MAX_WAVES; s++) {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(NVERT * 3), nrm = new Float32Array(NVERT * 3);
    const tsu = new Float32Array(NVERT * 4), flow = new Float32Array(NVERT * 4);
    // Park the idle grid far below the map so warm-up compiles it without drawing anything visible.
    for (let i = 0; i < NVERT; i++) { pos[i * 3 + 1] = -100; nrm[i * 3 + 1] = 1; }
    const attrs = [
      new THREE.BufferAttribute(pos, 3), new THREE.BufferAttribute(nrm, 3),
      new THREE.BufferAttribute(tsu, 4), new THREE.BufferAttribute(flow, 4),
    ];
    for (const a of attrs) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', attrs[0]!);
    g.setAttribute('normal', attrs[1]!);
    g.setAttribute('aTsu', attrs[2]!);
    g.setAttribute('aFlow', attrs[3]!);
    g.setIndex(index);
    const mesh = new THREE.Mesh(g, sheetMat);
    mesh.name = `vfx-tsunami-${s}`;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 3;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.raycast = () => {};
    scene.add(mesh);
    const R = MAX_HOUSE_REC;
    slots.push({
      wave: null, field: createWaveField(), mesh, pos, nrm, tsu, flow, attrs, seen: -1,
      nRec: 0, recId: new Int32Array(R), recX: new Float32Array(R), recZ: new Float32Array(R), recT: new Float32Array(R),
      recD: new Float32Array(R), recLevel: new Uint8Array(R), recTribe: new Uint8Array(R), recState: new Uint8Array(R),
      recRun: new Float32Array(R),
    });
  }

  // ---- Spray material ----------------------------------------------------------------------------------------------
  // aSpray: x alpha, y atlas cell + seed (integer part = cell 0..3, or 4 = wind-blown mist; fraction = seed),
  // z lift x 8 (integer part, sunlit top) + age 0..1 (fraction), w ground height under the sprite (soft fade where it
  // meets the ground).
  const aSpray = attribute('aSpray', 'vec4');
  const sprayAtlas = makeSprayAtlas(512, 44);
  const atlasNode = texture(sprayAtlas);
  // Camera right and up (world), set per frame: the sun's side of each camera-facing sprite in its own uv.
  const uCamR = uniform(new THREE.Vector3(1, 0, 0));
  const uCamU = uniform(new THREE.Vector3(0, 1, 0));
  const sprayShade = Fn(() => {
    const cellIn = floor(aSpray.y);
    const mist = step(3.5, cellIn);
    const cell = cellIn.sub(mist.mul(2.0)); // mist reads the droplet cell's faint mist, softened below
    const seed = fract(aSpray.y);
    const u0 = uv();
    // Mirror half the sprites so the four cells don't repeat visibly.
    const ux = mix(u0.x, float(1.0).sub(u0.x), step(0.5, seed));
    const cx = cell.sub(floor(cell.mul(0.5)).mul(2.0)), cy = floor(cell.mul(0.5));
    const at = atlasNode.sample(vec2(cx.add(ux), cy.add(float(1.0).sub(u0.y))).mul(0.5));
    const age = fract(aSpray.z);
    const lift = floor(aSpray.z).mul(0.125);
    // Clumps that erode into droplets as they age (threshold climbs with age). The threshold edge is anti-aliased
    // over the coverage's screen-space derivative, so magnified sprites never show stair-stepped rims.
    // The floor keeps the faint mist under the droplet cell from thresholding up into a solid square.
    const thr = age.mul(age).mul(0.7).add(0.1);
    const aw = max(fwidth(at.a).mul(1.2), 0.02);
    // Soft fade over the last half unit above the ground (no hard line where a sprite cuts into the grass).
    const soft = smoothstep(0.0, 0.55, positionWorld.y.sub(aSpray.w));
    const clump = smoothstep(thr.sub(aw), thr.add(aw).add(0.06), at.a);
    // Mist: a soft round puff (no droplet rims) broken up by the atlas coverage.
    const r2 = dot(u0.sub(0.5), u0.sub(0.5)).mul(4.0);
    const puff = pow(max(float(1.0).sub(r2), 0.0), 2.0).mul(float(0.45).add(at.a.mul(0.55)));
    // Droplet cells soften toward the puff in their outer rim and as they age, so a thinning plume's edge dissolves
    // into haze instead of a stipple of separate dots.
    const toPuff = max(mist, max(smoothstep(0.5, 1.0, r2).mul(0.8), smoothstep(0.25, 0.7, age).mul(0.85)));
    const a = mix(clump, puff.mul(mix(float(0.6), float(1.0), mist)), toPuff).mul(aSpray.x).mul(soft);
    const Ld = normalize(uSunDir);
    const sunIrr = uSunColor.mul(max(Ld.y, 0.0)).mul(0.3183);
    const ambient = mix(uZenith, uHorizon, 0.45).mul(0.9);
    // Volume: thick cores on the side away from the sun fall into a cool grey-blue self-shadow, the sunward rim and
    // thin droplets stay sunlit white. The sun's side in the sprite's uv comes from the camera basis.
    const sunUV = normalize(vec2(dot(Ld, uCamR), dot(Ld, uCamU)).add(vec2(1e-4, 0.0)));
    const side = dot(u0.sub(0.5).mul(2.0), sunUV); // -1 away from the sun .. +1 toward it
    const top = u0.y;
    const thick = smoothstep(0.15, 0.8, at.r).mul(float(1.0).sub(lift.mul(0.35)));
    const shadow = thick.mul(smoothstep(0.35, -0.6, side)).mul(float(1.0).sub(top.mul(0.35)))
      .add(float(1.0).sub(lift).mul(0.55).mul(float(0.4).add(thick.mul(0.6)))).min(1.0);
    const shade = mix(float(1.0), float(0.55), shadow);
    const tint = mix(vec3(1.0, 1.0, 1.0), vec3(0.6, 0.72, 0.82), shadow.add(thick.mul(0.25)).min(1.0));
    const sunK = float(0.55).add(lift.mul(0.3)).add(top.mul(0.2)).add(smoothstep(-0.2, 0.9, side).mul(0.35));
    const colS = tint.mul(sunIrr.mul(sunK).add(ambient)).mul(shade);
    // Mist takes the sea haze's colour: the sky near the horizon, a little sun, no white core.
    const colM = mix(uHorizon.mul(1.1), vec3(0.9, 0.95, 1.0).mul(sunIrr.mul(0.6).add(ambient)), 0.45);
    return vec4(mix(colS, colM, mist), clamp(a, 0.0, 1.0));
  })();
  const sprayMat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
  sprayMat.name = 'tsunami-spray';
  sprayMat.colorNode = sprayShade.rgb;
  sprayMat.opacityNode = sprayShade.a;
  sprayMat.mrtNode = overlayMRT();
  const sprayGeo = new THREE.PlaneGeometry(1, 1);
  sprayGeo.deleteAttribute('normal');
  // Pivot at the bottom centre: stretched sprites (plumes, sheets) grow up from where they are emitted.
  sprayGeo.translate(0, 0.5, 0);
  const sprayData = new Float32Array(MAX_SPRAY * 4);
  const sprayAttr = new THREE.InstancedBufferAttribute(sprayData, 4);
  sprayAttr.setUsage(THREE.DynamicDrawUsage);
  sprayGeo.setAttribute('aSpray', sprayAttr);
  const spray = new THREE.InstancedMesh(sprayGeo, sprayMat, MAX_SPRAY);
  spray.name = 'vfx-tsunami-spray';
  spray.frustumCulled = false;
  spray.count = 0;
  spray.visible = false;
  spray.renderOrder = 4;
  spray.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  spray.raycast = () => {};
  scene.add(spray);
  const sprayMatrix = spray.instanceMatrix.array as Float32Array;

  // ---- Wreckage mesh: one unit box, instanced and scaled into planks, beams and roof pieces ----------------------
  const wreckGeo = new THREE.BoxGeometry(1, 1, 1);
  const wreckMat = new MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
  wreckMat.name = 'tsunami-wreck';
  const wreck = new THREE.InstancedMesh(wreckGeo, wreckMat, MAX_WRECK);
  wreck.name = 'vfx-tsunami-wreck';
  wreck.frustumCulled = false;
  wreck.count = 0;
  wreck.visible = false;
  wreck.castShadow = false;
  wreck.receiveShadow = true;
  wreck.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  wreck.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_WRECK * 3), 3);
  wreck.instanceColor.setUsage(THREE.DynamicDrawUsage);
  wreck.raycast = () => {};
  scene.add(wreck);
  const wreckMatrix = wreck.instanceMatrix.array as Float32Array;
  const wreckColor = wreck.instanceColor.array as Float32Array;

  let tileTick = new Float32Array(0), tileD = new Float32Array(0);
  const sample = new Float32Array(SAMPLE_N);
  // Land sheet fade toward the grid's side edges (beach vertices of sea tiles get water all along the coast).
  const sideFade = new Float32Array(GRID_NV);
  for (let j = 0; j < GRID_NV; j++) {
    const a = Math.min(1, Math.max(0, (GRID_HALF_W - Math.abs(j * GRID_DV - GRID_HALF_W)) / 2.5));
    sideFade[j] = a * a * (3 - 2 * a);
  }
  const clock: WaveClock = {
    now: 0, prog: 0, crest: 0, crestBase: 0, drain0: 1, drainStart: 0, drainSpan: 1, wetFade: 1, dMax: 1, landfall: 0,
    speed: 0.3, curl: 0, breaking: 0,
  };
  let sprayScale = 1;
  let nSpray = 0;
  let activeWaves = 0;
  const fAx = { x: 1, z: 0 };
  const camR = new THREE.Vector3(), camU = new THREE.Vector3(), camB = new THREE.Vector3();

  function assign(w: TsunamiFxSource, terrain: Terrain, ground: (x: number, z: number) => number, tick: number): Slot {
    let slot = slots.find((s) => s.wave === null);
    if (!slot) {
      // Steal the slot of the wave cast first.
      slot = slots.reduce((a, b) => (a.wave!.castTick <= b.wave!.castTick ? a : b));
    }
    const n = terrain.size * terrain.size;
    if (tileTick.length < n) { tileTick = new Float32Array(n); tileD = new Float32Array(n); }
    buildWaveField(w, terrain, ground, slot.field, tileTick, tileD);
    slot.wave = w;
    slot.seen = tick;
    return slot;
  }

  function writeSheet(slot: Slot, now: number): void {
    const w = slot.wave!, f = slot.field, fr = f.frame;
    waveClock(w, now, fr.dMax, clock, fr.uCoast);
    const { pos, nrm, tsu, flow } = slot;
    const nu = fr.nu;
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < GRID_NV; j++) {
        const k = i * GRID_NV + j;
        const sea = f.sea[k] === 1;
        sampleWater(clock, f.arrival[k]! - (sea ? 0 : f.jit[k]! * FRONT_JITTER), f.d[k]!, f.cover[k]!, sea, f.taper[k]!, f.ground[k]!, sample, f.shore[k]!, f.burst[k]!, f.edge[k]!, f.seaArr[k]!);
        const base = waterBase(f.ground[k]!, sea);
        // At cliff faces the sheet is cut (edge alpha 0); sink it onto the ground there as well, so the cut never shows
        // as a raised glass slab edge over a terrace step.
        // Sea vertices are never cut: the shore mask already lowers the swell against a dry cliff and the rock hides
        // the rest (a cut there follows the tile-stepped coastline and shows as a sawtooth along the wave's foot).
        const fl = sea ? 1 : f.flat[k]!;
        // Land fringe (cover 0.3..0.6): ramp the water height in, so a fringe vertex beside a dry, tucked neighbour
        // never holds the full swell height and stands the triangle between them up as a pale fin.
        const fr0 = sea ? 1 : smooth01((f.cover[k]! - 0.3) / 0.3);
        sample[0] = sample[0]! * fl * fr0;
        const fwd = sample[1]! * fl;
        pos[k * 3] = gridX(fr, i, j) + fr.dx * fwd;
        // Dry land (no water at all): tuck the vertex under the sea surface, so triangles from the sea to a dry cliff
        // fold into the rock instead of standing up its face as foam fins.
        pos[k * 3 + 1] = !sea && (f.cover[k]! <= 0) ? SEA_Y - 0.08 : base + sample[0]! + (sea ? 0 : fwd * 0.25);
        pos[k * 3 + 2] = gridZ(fr, i, j) + fr.dz * fwd;
        // Packed (see the sheet material): y = wet (>= 0) or -lip shade; w of aFlow = face (>= 0) or -low ground;
        // the flow vector's length says sea (2) or land (1).
        const face = sample[6]!, lip = sample[7]!;
        tsu[k * 4] = sample[2]!;
        tsu[k * 4 + 1] = lip > 0.01 ? -lip : sample[3]!;
        tsu[k * 4 + 2] = sample[0]!;
        // Land edge alpha squared at the fringe (cover < 0.5), so the outermost triangles fade out instead of half showing.
        const cvA = f.cover[k]!;
        // Sea: the edge alpha comes in faster than the taper lowers the swell (x2.5), so the sheet only fades out where the
        // swell has already sunk to the sea surface; the raw taper cut a vertical wall through the swell's ends.
        tsu[k * 4 + 3] = (sea ? Math.min(1, f.taper[k]! * 2.5) : cvA * Math.min(1, cvA * 2) * sideFade[j]!) * fl;
        // Swell riding up onto land is shaded as the sea swell (one continuous face across the coastline).
        const sg = sample[5]! * (sea || sample[8]! > 0.5 ? 2 : 1);
        flow[k * 4] = fr.dx * sg;
        flow[k * 4 + 1] = fr.dz * sg;
        flow[k * 4 + 2] = sample[4]!;
        flow[k * 4 + 3] = face > 0.001 || sea ? face : -f.low[k]!;
      }
    }
    // Normals from the displaced grid (central differences; one-sided at the edges).
    for (let i = 0; i < nu; i++) {
      const ia = i > 0 ? i - 1 : i, ib = i < nu - 1 ? i + 1 : i;
      for (let j = 0; j < GRID_NV; j++) {
        const ja = j > 0 ? j - 1 : j, jb = j < GRID_NV - 1 ? j + 1 : j;
        const a = (ia * GRID_NV + j) * 3, b = (ib * GRID_NV + j) * 3;
        const c = (i * GRID_NV + ja) * 3, d = (i * GRID_NV + jb) * 3;
        const ux = pos[b]! - pos[a]!, uy = pos[b + 1]! - pos[a + 1]!, uz = pos[b + 2]! - pos[a + 2]!;
        const vx = pos[d]! - pos[c]!, vy = pos[d + 1]! - pos[c + 1]!, vz = pos[d + 2]! - pos[c + 2]!;
        // n = v x u points up for (u along dir, v across = dir rotated +90°). Never flipped to +y: where the face goes
        // past vertical under the lip, the winding keeps it pointing forward (a +y flip there turned patches of the
        // face toward the back and lit them as open sea).
        const nx = vy * uz - vz * uy, ny = vz * ux - vx * uz, nz = vx * uy - vy * ux;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1; // not Math.hypot: several times slower in V8, per vertex
        const k = (i * GRID_NV + j) * 3;
        nrm[k] = nx / l; nrm[k + 1] = ny / l; nrm[k + 2] = nz / l;
      }
    }
    const nv = nu * GRID_NV;
    for (let a = 0; a < 4; a++) {
      const at = slot.attrs[a]!;
      at.clearUpdateRanges();
      at.addUpdateRange(0, nv * at.itemSize);
      at.needsUpdate = true;
    }
    slot.mesh.geometry.setDrawRange(0, (nu - 1) * (GRID_NV - 1) * 6);
  }

  /**
   * Sprite with its bottom-centre pivot at (x, y, z), `sx` wide and `sy` long along the axis (ux, uy, uz), turned to
   * face the camera about that axis; a zero axis gives a plain camera-facing sprite. cell = spray atlas cell 0..3.
   */
  function pushSpray(
    x: number, y: number, z: number, sx: number, sy: number, ux: number, uy: number, uz: number,
    alpha: number, cell: number, seed: number, age: number, lift: number, groundY: number,
  ): void {
    if (nSpray >= MAX_SPRAY || alpha <= 0.004) return;
    let rx = camR.x, ry = camR.y, rz = camR.z, vx = camU.x, vy = camU.y, vz = camU.z;
    const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
    if (ul > 1e-4) {
      const ax = ux / ul, ay = uy / ul, az = uz / ul;
      // right = axis x back (the camera's backward vector); degenerate when the axis points at the camera.
      const cx = ay * camB.z - az * camB.y, cy = az * camB.x - ax * camB.z, cz = ax * camB.y - ay * camB.x;
      const cl = Math.sqrt(cx * cx + cy * cy + cz * cz);
      if (cl > 0.25) { rx = cx / cl; ry = cy / cl; rz = cz / cl; vx = ax; vy = ay; vz = az; }
    }
    const o = nSpray * 16;
    const m = sprayMatrix;
    m[o] = rx * sx; m[o + 1] = ry * sx; m[o + 2] = rz * sx; m[o + 3] = 0;
    m[o + 4] = vx * sy; m[o + 5] = vy * sy; m[o + 6] = vz * sy; m[o + 7] = 0;
    m[o + 8] = camB.x; m[o + 9] = camB.y; m[o + 10] = camB.z; m[o + 11] = 0;
    m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    const a = nSpray * 4;
    sprayData[a] = alpha; sprayData[a + 1] = cell + seed * 0.998;
    sprayData[a + 2] = Math.round(Math.min(1, Math.max(0, lift)) * 8) + Math.min(1, Math.max(0, age)) * 0.998;
    sprayData[a + 3] = groundY;
    nSpray++;
  }

  /** Fade in fast, out slowly over a 0..1 life. */
  const fade = (a: number): number => Math.min(1, a / 0.08) * Math.pow(Math.max(0, 1 - a), 1.2);
  /** Stateless emitter window: particles j0..j1 of an emitter with `rate` per tick born at b0 + j / rate (b <= b1). */
  let j0 = 0, j1 = -1;
  const span = (now: number, rate: number, life: number, b0: number, b1: number): void => {
    j0 = Math.max(0, Math.ceil((now - life - b0) * rate));
    j1 = Math.floor((Math.min(now, b1) - b0) * rate);
  };


  /** Grid vertex index nearest (u, v) in the wave frame of `f`, or -1 off the grid. */
  const vertexAtUV = (f: WaveField, u: number, v: number): number => {
    const i = Math.round((u + GRID_BACK) / GRID_DU), j = Math.round((v + GRID_HALF_W) / GRID_DV);
    if (i < 0 || j < 0 || i >= f.frame.nu || j >= GRID_NV) return -1;
    return i * GRID_NV + j;
  };
  /** Water surface height (world y) at grid vertex k of a slot this frame. */
  const surfaceAt = (slot: Slot, k: number): number => waterBase(slot.field.ground[k]!, slot.field.sea[k] === 1) + slot.tsu[k * 4 + 2]!;

  /** Stateless spray: every particle is a hash of (wave, emitter, index) and the wave's timeline. */
  function emitSpray(slot: Slot, now: number, ground: (x: number, z: number) => number): void {
    const w = slot.wave!, f = slot.field, fr = f.frame, id = w.id;
    const start = waveStartTick(w);
    if (now < start) return;
    const halfW = GRID_HALF_W - 1.2;
    const S = sprayScale;
    const travel = Math.max(1, w.landfallTick - start);
    const spd = Math.max(0.5, fr.uCoast) / travel;
    /** Crest height at (u, v) at tick t: taper across, and the shoaling / breaking against a dry shore. */
    const crestAt = (t: number, u: number, v: number): number => {
      const k = vertexAtUV(f, u, v);
      return crestHeightAt(w, t) * crestTaper(v) * (k >= 0 ? f.shore[k]! : 1);
    };
    const cu = clock.curl;
    const sd = L0.uSunDir.value, sl = Math.hypot(sd.x, sd.z) || 1, sunX = sd.x / sl, sunZ = sd.z / sl;
    // A1. Whitewater riding the lip: dense, sunlit clumps along the crest, thrown forward with the lip.
    if (now < w.landfallTick + 3.5) {
      const rate = 46 * S * CREST_K, life = 3.4;
      span(now, rate, life, start + 2, w.landfallTick + 3);
      const uNow = crestU(w, fr, now);
      for (let j = j0; j <= j1 && uNow > -1e9; j++) {
        const b = start + 2 + j / rate, age = now - b;
        if (age < 0 || age > life) continue;
        const h1 = hash2(id * 13 + 1, j), h2 = hash2(id * 13 + 2, j), h3 = hash2(id * 13 + 3, j);
        const v = (h1 - 0.5) * 2 * halfW;
        const uc = uNow - crestLag(v) * spd;
        const H = crestAt(now, uc, v);
        if (H < 0.3) continue;
        const T = cu * (0.3 * H + 0.15);
        const u = uc + T * (0.35 + 0.6 * h2) - age * 0.06;
        const x = fr.ox + fr.dx * u + fr.px * v, z = fr.oz + fr.dz * u + fr.pz * v;
        const y = SEA_Y + H * (0.8 + 0.16 * h3) + age * 0.09;
        const sz = (0.55 + 0.8 * h2) * (0.45 + 0.55 * H / CREST_HEIGHT) * (1 + age * 0.35);
        // Soft alpha ramp on the crest height (sheet height under the clump this frame: crest ends sink before crestAt
        // says so) and on the sheet's own lip foam, so no clump floats as a round disc over a sinking, foamless crest end.
        const kS = vertexAtUV(f, u, v);
        const Hs = kS >= 0 ? surfaceAt(slot, kS) - SEA_Y : H;
        const fS = kS >= 0 ? slot.tsu[kS * 4]! : 1;
        const onLip = smooth01((Math.min(H, Hs) - 0.4) / (0.4 * CREST_HEIGHT)) * smooth01((fS - 0.1) / 0.4);
        pushSpray(x, y - sz * 0.4, z, sz * 1.35, sz, 0, 0, 0, 0.95 * onLip * fade(age / life), h3 > 0.6 ? 2 : 0, h1, age / life, 1, SEA_Y);
      }
    }
    // A2. Spindrift torn off the crest and blown up and back in streaky plumes.
    {
      const rate = 13 * S * CREST_K, life = 8;
      span(now, rate, life, start + 5, w.landfallTick + 1);
      for (let j = j0; j <= j1; j++) {
        const b = start + 5 + j / rate, age = now - b;
        if (age < 0 || age > life) continue;
        const h1 = hash2(id * 13 + 4, j), h2 = hash2(id * 13 + 5, j), h3 = hash2(id * 13 + 6, j);
        const v = (h1 - 0.5) * 2 * halfW;
        const ub0 = crestU(w, fr, b);
        if (ub0 < -1e9) continue;
        const ub = ub0 - crestLag(v) * spd;
        const H = crestAt(b, ub, v);
        if (H < 0.6) continue;
        const vu = 0.02 + 0.05 * h3, vy = 0.08 + 0.1 * h2;
        const u = ub + 0.3 + vu * age;
        const x = fr.ox + fr.dx * u + fr.px * v, z = fr.oz + fr.dz * u + fr.pz * v;
        const y = SEA_Y + H * 0.95 + vy * age - 0.008 * age * age;
        const sz = (0.45 + 0.7 * h2) * (0.5 + 0.5 * H / CREST_HEIGHT) * (1 + age * 0.16);
        const ay = vy - 0.016 * age;
        pushSpray(x, y, z, sz, sz * 1.6, fr.dx * (vu - 0.1), ay, fr.dz * (vu - 0.1), 0.5 * fade(age / life), h3 > 0.25 ? 2 : 0, h2, age / life, 1, SEA_Y);
      }
    }
    // A3. Mist blown off the back of the crest by the wind, drifting back and to one side as it spreads and thins.
    {
      const rate = 5 * S * CREST_K, life = 12;
      span(now, rate, life, start + 8, w.landfallTick + 2);
      for (let j = j0; j <= j1; j++) {
        const b = start + 8 + j / rate, age = now - b;
        if (age < 0 || age > life) continue;
        const h1 = hash2(id * 13 + 17, j), h2 = hash2(id * 13 + 18, j), h3 = hash2(id * 13 + 19, j);
        const v = (h1 - 0.5) * 2 * (halfW - 1);
        const ub0 = crestU(w, fr, b);
        if (ub0 < -1e9) continue;
        const ub = ub0 - crestLag(v) * spd;
        const H = crestAt(b, ub, v);
        if (H < 1) continue;
        const a = age / life;
        const u = ub - 0.4 - 0.11 * age;
        const vv = v + 0.05 * age * (0.5 + h3);
        const x = fr.ox + fr.dx * u + fr.px * vv, z = fr.oz + fr.dz * u + fr.pz * vv;
        const y = SEA_Y + H * (0.9 + 0.2 * h2) + 0.06 * age;
        const sz = (2.2 + 1.8 * h2) * (0.6 + 0.4 * H / CREST_HEIGHT) * (1 + a * 0.9);
        // Soft sea-tinted haze (cell 4), drawn out along the wind (back from the crest, rising a little).
        pushSpray(x, y - sz * 0.1, z, sz * 0.95, sz * 2.3, -fr.dx, 0.18, -fr.dz, 0.1 * fade(a), 4, h3, 0.3 + a * 0.5, 0.75, SEA_Y);
      }
    }
    const nCoast = firstTileAt(w.tiles, w.landfallTick + 1);
    // Landfall density: the same spray per coast tile as on the old 7-tile band, so the 14-tile landfall isn't sparse.
    const CK = Math.min(2.5, Math.max(1, nCoast / COAST_REF));
    if (nCoast > 0) {
      // B1. Landfall plumes: spray shot 1.5-3x the wave's height along the coast where it breaks, stretched along
      // their flight, drifting inland and sideways on the wind, then falling back as they thin.
      {
        const rate = 26 * S * CK, life = 19, b0 = w.landfallTick - 1.5, b1 = w.landfallTick + 3;
        span(now, rate, life, b0, b1);
        for (let j = j0; j <= j1; j++) {
          const b = b0 + j / rate, age = now - b;
          if (age < 0 || age > life) continue;
          const h1 = hash2(id * 13 + 7, j), h2 = hash2(id * 13 + 8, j), h3 = hash2(id * 13 + 9, j), h4 = hash2(id * 13 + 10, j);
          const t = w.tiles[Math.min(nCoast - 1, Math.floor(h1 * nCoast))]!;
          const jx = (h3 - 0.5) * 1.6, jz = (h4 - 0.5) * 1.6;
          // Leaning inland: flung forward over the houses (vF), from bases scattered along and up the collapsing
          // crest (no common baseline, so the column never stands on a ruled line along the coast).
          const h5 = hash2(id * 13 + 23, j), h6 = hash2(id * 13 + 24, j);
          const vUp = 0.62 + 0.5 * h2 * h2, vF = 0.06 + 0.09 * h5, vS = (h4 - 0.5) * 0.03 + 0.012, g = 0.045;
          const sU = -0.9 + 1.7 * h6;
          const bx = t.x + 0.5 + jx + fr.dx * sU, bz = t.z + 0.5 + jz + fr.dz * sU;
          const gy = Math.max(ground(t.x + 0.5, t.z + 0.5), SEA_Y);
          const x = bx + (fr.dx * vF + fr.px * vS) * age, z = bz + (fr.dz * vF + fr.pz * vS) * age;
          const y = gy + 0.1 + 1.2 * h5 * h6 + vUp * age - 0.5 * g * age * age;
          if (y < gy - 0.3) continue;
          const vy = vUp - g * age;
          const sp = Math.sqrt(vy * vy + vF * vF);
          const sz = (0.8 + 1.1 * h4) * (1 + age * 0.07);
          const cell = h3 < 0.25 ? 3 : h3 < 0.7 ? 0 : 2;
          const a = age / life;
          // Plume-scale light: sprites high up and on the sun's side of the column are sunlit (lift 1), low ones and
          // those on the far side sit in the column's own shade (lift 0, grey-blue cores), so the plume has volume.
          const sideS = (jx * sunX + jz * sunZ) / 0.8 + (fr.dx * sunX + fr.dz * sunZ) * (vF * age - 0.8) * 0.4;
          const litB = Math.min(1, Math.max(0, 0.15 + (y - gy) / 7 + 0.35 * sideS));
          // Stretch along the flight capped at 2x (more smears the atlas), and a low alpha: ~150 sprites overlap here,
          // so the plume builds up from layers of see-through spray instead of stacking to an opaque wall.
          pushSpray(x, Math.max(gy - 0.2, y - sz * 0.5), z, sz, sz * Math.min(2, 1 + sp * 2.4), fr.dx * vF, vy, fr.dz * vF, (0.26 + 0.2 * h2) * Math.pow(fade(a), 1.5), cell, h1, a, litB, gy);
        }
      }
      // B1m. About 20 large, faint mist puffs around the plume's envelope, so its outline dissolves into haze instead of
      // ending in a stipple of spray dots with parallel sides.
      {
        const rate = 4.5 * S * CK, life = 22, b0 = w.landfallTick - 1, b1 = w.landfallTick + 3.5;
        span(now, rate, life, b0, b1);
        for (let j = j0; j <= j1; j++) {
          const b = b0 + j / rate, age = now - b;
          if (age < 0 || age > life) continue;
          const h1 = hash2(id * 13 + 31, j), h2 = hash2(id * 13 + 32, j), h3 = hash2(id * 13 + 33, j), h4 = hash2(id * 13 + 34, j);
          const t = w.tiles[Math.min(nCoast - 1, Math.floor(h1 * nCoast))]!;
          const a = age / life;
          const gy = Math.max(ground(t.x + 0.5, t.z + 0.5), SEA_Y);
          const out = 1.2 + 1.3 * h3;
          const x = t.x + 0.5 + (h2 - 0.5) * 2.4 + fr.dx * (0.1 * age - 0.4) + fr.px * (h4 - 0.5) * out;
          const z = t.z + 0.5 + (h3 - 0.5) * 2.4 + fr.dz * (0.1 * age - 0.4) + fr.pz * (h4 - 0.5) * out;
          const y = gy + 1 + 4.5 * h2 * Math.min(1, age / 6) + 0.05 * age;
          const sz = (2.6 + 2.2 * h4) * (1 + a * 0.8);
          pushSpray(x, y - sz * 0.5, z, sz, sz * 1.2, 0, 0, 0, 0.09 * smooth01(age / 2.5) * fade(a), 4, h1, 0.3 + a * 0.6, 0.85, gy);
        }
      }
      // B2. Sheets of white water thrown up along the coast as the crest slams down.
      {
        // Half as many and half as tall as a curtain would need: a few sheets leaning forward over the land (axis
        // dir * 0.8 + up), their bases scattered +-0.5 tiles along dir and lifted off the ground seam.
        const rate = 4 * S * CK, life = 8, b0 = w.landfallTick - 1, b1 = w.landfallTick + 4;
        span(now, rate, life, b0, b1);
        for (let j = j0; j <= j1; j++) {
          const b = b0 + j / rate, age = now - b;
          if (age < 0 || age > life) continue;
          const h1 = hash2(id * 13 + 11, j), h2 = hash2(id * 13 + 12, j), h3 = hash2(id * 13 + 13, j);
          const t = w.tiles[Math.min(nCoast - 1, Math.floor(h1 * nCoast))]!;
          const sU = hash2(id * 13 + 14, j) - 0.5; // base jitter along dir, independent of the along-coast scatter
          const x = t.x + 0.5 + (h2 - 0.5) * 1.1 + fr.dx * sU, z = t.z + 0.5 + (h3 - 0.5) * 1.1 + fr.dz * sU;
          const gy = Math.max(ground(t.x + 0.5, t.z + 0.5), SEA_Y);
          const a = age / life;
          const hgt = (0.6 + 1.7 * Math.sqrt(a)) * (0.6 + 0.5 * h2);
          pushSpray(x, gy + 0.15 + 0.5 * h3, z, (1.1 + 1.0 * h3) * (1 + a * 0.5), hgt, fr.dx * 0.8, 1, fr.dz * 0.8, (0.15 + 0.1 * h2) * fade(a), 1, h3, a, 1, gy);
        }
      }
      // B3. A low sheet of whitewater thrown 2-3 tiles inland on the landfall tick, ahead of the flood front.
      {
        const rate = 34 * S * CK, life = 12, b0 = w.landfallTick - 0.5, b1 = w.landfallTick + 1.5;
        span(now, rate, life, b0, b1);
        for (let j = j0; j <= j1; j++) {
          const b = b0 + j / rate, age = now - b;
          if (age < 0 || age > life) continue;
          const h1 = hash2(id * 13 + 20, j), h2 = hash2(id * 13 + 21, j), h3 = hash2(id * 13 + 22, j);
          const t = w.tiles[Math.min(nCoast - 1, Math.floor(h1 * nCoast))]!;
          const a = age / life;
          const run = (1.9 + 1.1 * h2) * (1 - Math.exp(-age / 3));
          const x0 = t.x + 0.5 + (h3 - 0.5) * 1.2, z0 = t.z + 0.5 + (h2 - 0.5) * 1.2;
          const x = x0 + fr.dx * (run - 0.4), z = z0 + fr.dz * (run - 0.4);
          const k = vertexAtUV(f, (x - fr.ox) * fr.dx + (z - fr.oz) * fr.dz, (x - fr.ox) * fr.px + (z - fr.oz) * fr.pz);
          if (k < 0 || f.cover[k]! < 0.3) continue; // never over dry land the sim doesn't flood
          const gy = ground(x, z);
          const lift = 0.5 * Math.sin(Math.PI * Math.min(1, age / 5)) * (0.5 + h3);
          const sz = (0.9 + 0.9 * h3) * (1 + a * 0.6);
          pushSpray(x, gy + lift - sz * 0.2, z, sz * 1.9, sz * 0.75, 0, 0, 0, 0.65 * fade(a), h1 > 0.5 ? 0 : 2, h2, a, 0.8, gy);
        }
      }
    }
    // C. Spray kicked up by the front as it runs inland (tiles the sim hits around this moment).
    {
      const rate = 7 * S * CK, life = 7, b0 = w.landfallTick + 3, b1 = w.endTick;
      span(now, rate, life, b0, b1);
      for (let j = j0; j <= j1; j++) {
        const b = b0 + j / rate, age = now - b;
        if (age < 0 || age > life) continue;
        const lo = firstTileAt(w.tiles, b - 1.5), hi = firstTileAt(w.tiles, b + 0.5);
        if (hi <= lo) continue;
        const h1 = hash2(id * 13 + 14, j), h2 = hash2(id * 13 + 15, j), h3 = hash2(id * 13 + 16, j);
        const t = w.tiles[lo + Math.min(hi - lo - 1, Math.floor(h1 * (hi - lo)))]!;
        const k = Math.max(0.3, 1 - t.d / 8);
        const x = t.x + 0.5 + (h2 - 0.5) * 0.9 + fr.dx * (0.3 + age * 0.05);
        const z = t.z + 0.5 + (h3 - 0.5) * 0.9 + fr.dz * (0.3 + age * 0.05);
        const g = ground(t.x + 0.5, t.z + 0.5);
        const vy = (0.06 + 0.07 * h3) * k;
        const y = g + 0.05 + age * vy - 0.01 * age * age;
        const sz = (0.22 + 0.32 * h2) * (0.6 + 0.4 * k) * (1 + age * 0.1);
        const vyNow = vy - 0.02 * age;
        // Thrown forward with the bore: stretched along the flight, mostly droplets so it doesn't puff up into balls.
        pushSpray(x, Math.max(g, y), z, sz, sz * 1.8, fr.dx * 0.08, vyNow, fr.dz * 0.08, 0.75 * fade(age / life), h3 > 0.7 ? 0 : 2, h3, age / life, 0.3, g);
      }
    }
    // E. House hits: a burst of white water where the front strikes a house the wave destroys (seaward side).
    for (let r = 0; r < slot.nRec; r++) {
      if (slot.recState[r] !== 1) continue;
      const T0 = slot.recT[r]!, life = 9;
      if (now < T0 - 0.6 || now > T0 + 1.2 + life) continue;
      const hx = slot.recX[r]! - fr.dx * 0.35, hz = slot.recZ[r]! - fr.dz * 0.35;
      const gy = ground(slot.recX[r]!, slot.recZ[r]!);
      const rate = 12 * S, b0 = T0 - 0.6;
      span(now, rate, life, b0, T0 + 1.2);
      const big = 0.7 + 0.15 * slot.recLevel[r]!;
      for (let j = j0; j <= j1; j++) {
        const b = b0 + j / rate, age = now - b;
        if (age < 0 || age > life) continue;
        const h1 = hash2(slot.recId[r]! * 7 + 1, j), h2 = hash2(slot.recId[r]! * 7 + 2, j), h3 = hash2(slot.recId[r]! * 7 + 3, j);
        const a = age / life;
        const x = hx + (h1 - 0.5) * 0.9 + fr.px * (h2 - 0.5) * 0.6, z = hz + (h3 - 0.5) * 0.9 + fr.pz * (h2 - 0.5) * 0.6;
        if (j % 3 === 0) {
          // Clumps fanned out from the impact (left, up, right over the seaward wall), lifted off the ground seam.
          const fan = ((j / 3) % 3) - 1 + (h1 - 0.5) * 0.6;
          const hgt = (0.9 + 1.5 * Math.sqrt(a)) * big * (0.7 + 0.5 * h2);
          pushSpray(x, gy + 0.3, z, (0.7 + 0.5 * h3) * big * (1 + a * 0.5), hgt, fr.px * fan * 0.8 - fr.dx * 0.25, 1, fr.pz * fan * 0.8 - fr.dz * 0.25, 0.5 * fade(a), h3 < 0.5 ? 3 : 0, h3, a, 1, gy);
        } else {
          const vUp = (0.22 + 0.2 * h2) * big, g = 0.04;
          const y = gy + 0.2 + vUp * age - 0.5 * g * age * age;
          if (y < gy - 0.2) continue;
          const sz = (0.35 + 0.45 * h1) * big * (1 + a * 0.5);
          const vx = fr.dx * 0.04 + (h1 - 0.5) * 0.05, vz = fr.dz * 0.04 + (h3 - 0.5) * 0.05;
          pushSpray(x + vx * age, y, z + vz * age, sz, sz * 1.6, vx, vUp - g * age, vz, 0.6 * fade(a), h2 > 0.5 ? 0 : 2, h1, a, 0.9, gy);
        }
      }
    }
    fallAxis(fr.dx, fr.dz, fAx);
    // D. Cascades: white water and mist where the flood pours over a terrace edge or a sea cliff, while water is there.
    for (let p = 0; p < f.nFalls; p++) {
      const o = p * 4, k = f.falls[o + 3]!;
      const hw = slot.tsu[k * 4 + 2]!;
      if (hw < 0.04) continue;
      const fx = f.falls[o]!, fz = f.falls[o + 1]!, drop = f.falls[o + 2]!;
      const top = f.ground[k]!;
      // Only where the lip noise puts a fall (the sheet shader whitens the same spots); none in the gaps.
      const st = fallStrength(fallNoise(fx, fz, fAx.x, fAx.z));
      if (st < 0.15) continue;
      const pres = Math.min(1, (hw - 0.04) / 0.1) * st;
      const rate = 1.4 * S, life = 6, b0 = w.landfallTick;
      span(now, rate, life, b0, w.recedeTick);
      for (let j = j0; j <= j1; j++) {
        const b = b0 + j / rate, age = now - b;
        if (age < 0 || age > life) continue;
        const h1 = hash2(id * 131 + p, j), h2 = hash2(id * 137 + p, j);
        const a = age / life;
        const x = fx + (h1 - 0.5) * 0.5, z = fz + (h2 - 0.5) * 0.5;
        // One falling sheet to two mist puffs at the fall's foot.
        if (j % 3 === 0) {
          pushSpray(x, top - drop - 0.05, z, 0.55 + 0.4 * h1, drop * 1.15, 0, 1, 0, 0.55 * pres * fade(a), 1, h2, a * 0.6, 0.6, top - drop - 0.3);
        } else {
          const sz = (0.3 + 0.35 * h2) * (1 + 0.6 * a);
          pushSpray(x, top - drop + a * 0.35, z, sz, sz, 0, 0, 0, 0.5 * pres * fade(a), 2, h1, a, 0.2, top - drop);
        }
      }
    }
  }

  // ---- Wreckage ----------------------------------------------------------------------------------------------------
  /** Snapshot the houses standing on the wave's tiles (once, when the wave gets its slot). */
  function snapshotHouses(slot: Slot, houses: readonly TsunamiHouse[] | undefined): void {
    slot.nRec = 0;
    if (!houses) return;
    const w = slot.wave!;
    for (const h of houses) {
      if (slot.nRec >= MAX_HOUSE_REC) break;
      const tx = Math.floor(h.x), tz = Math.floor(h.z);
      let tick = -1, d = 0;
      for (const t of w.tiles) if (t.x === tx && t.z === tz) { tick = t.tick; d = t.d; break; }
      if (tick < 0) continue;
      const r = slot.nRec++;
      slot.recId[r] = h.id; slot.recX[r] = h.x; slot.recZ[r] = h.z; slot.recT[r] = tick; slot.recD[r] = d;
      slot.recLevel[r] = h.level; slot.recTribe[r] = h.tribe; slot.recState[r] = 0;
      // Strand distance: how far inland (along dir) the flood carries the house's wreckage before the edge stops it.
      const f = slot.field, fr = f.frame;
      const u0 = (h.x - fr.ox) * fr.dx + (h.z - fr.oz) * fr.dz, v0 = (h.x - fr.ox) * fr.px + (h.z - fr.oz) * fr.pz;
      let run = 0;
      for (let s = 0.25; s <= 6; s += 0.25) {
        const k = vertexAtUV(f, u0 + s, v0);
        if (k < 0 || f.sea[k] || f.cover[k]! < 0.55) break;
        run = s;
      }
      slot.recRun[r] = Math.max(0, run - 0.3);
    }
  }

  /** Resolve houses whose tile the sim has processed: gone from `houses` = destroyed by the wave. */
  function resolveHouses(slot: Slot, tick: number, houses: readonly TsunamiHouse[] | undefined): void {
    if (!houses) return;
    for (let r = 0; r < slot.nRec; r++) {
      if (slot.recState[r] !== 0 || tick < slot.recT[r]!) continue;
      let present = false;
      for (let i = 0; i < houses.length; i++) if (houses[i]!.id === slot.recId[r]) { present = true; break; }
      slot.recState[r] = present ? 2 : 1;
    }
  }

  let nWreck = 0;
  // Weathered, water-washed wreckage: light grey-brown timber (it must read against the muddy grass at the game
  // camera), soaked thatch, tribe roof tiles only as a muted minority (about half saturation).
  const WRECK_COLORS: [number, number, number][] = [
    [0.47, 0.38, 0.27], // plank (weathered)
    [0.38, 0.3, 0.21], // beam
    [0.43, 0.37, 0.24], // thatch (soaked)
    [0.55, 0.53, 0.47], // canvas (muddy)
    [0.3, 0.4, 0.62], // blue roof (clear of the grey-blue puddles)
    [0.43, 0.24, 0.2], // red roof (muted)
    [0.38, 0.37, 0.34], // stone (wet)
    [0.56, 0.47, 0.35], // splintered timber, pale broken ends
  ].map((c) => c.map((v) => v ** 2.2) as [number, number, number]);
  /** Stateless wreckage: every piece is a hash of (house, piece) and the wave's timeline, floated on this frame's sheet. */
  function emitWreck(slot: Slot, now: number): void {
    const w = slot.wave!, f = slot.field, fr = f.frame;
    const fadeS = 1 - smooth01((now - (w.recedeTick + 10)) / (LINGER_TICKS - 10));
    if (fadeS <= 0) return;
    const drainSpan = Math.max(4, (w.recedeTick - w.endTick) * 0.65);
    for (let r = 0; r < slot.nRec && nWreck < MAX_WRECK; r++) {
      if (slot.recState[r] !== 1) continue;
      const T0 = slot.recT[r]!;
      const t = now - T0;
      if (t < 0) continue;
      const lvl = slot.recLevel[r]!, hid = slot.recId[r]!;
      const n = wreckBudget(lvl, slot.nRec, MAX_WRECK);
      const panels = lvl >= 4 ? 2 : lvl >= 3 ? 1 : 0;
      const u0 = (slot.recX[r]! - fr.ox) * fr.dx + (slot.recZ[r]! - fr.oz) * fr.dz;
      const v0 = (slot.recX[r]! - fr.ox) * fr.px + (slot.recZ[r]! - fr.oz) * fr.pz;
      const tDrain = w.endTick + drainSpan * (1 - Math.min(1, slot.recD[r]! / Math.max(1, fr.dMax)));
      for (let p = 0; p < n && nWreck < MAX_WRECK; p++) {
        const h1 = hash2(hid * 29 + 1, p), h2 = hash2(hid * 29 + 2, p), h3 = hash2(hid * 29 + 3, p), h4 = hash2(hid * 29 + 4, p);
        // Kind: planks and beams, roof pieces (thatch, canvas for tents, tribe tiles from cottages up), stone rubble.
        // About half a cottage's timber scale: planks ~0.3-0.5 tiles, beams a little longer, small roof slabs.
        // Thick enough (0.06-0.08) to read at the game camera; cottages and up also shed whole roof panels.
        let kind = p < panels ? 2 : h1 < 0.48 ? 0 : h1 < 0.7 ? 1 : 2;
        let sx = 0.3 + 0.22 * h2, sy = 0.06 + 0.02 * h3, sz = 0.1 + 0.04 * h3, col = h4 < 0.3 ? 7 : kind;
        if (kind === 1) { sx = 0.36 + 0.2 * h2; sy = 0.08; sz = 0.08; }
        if (p < panels) {
          sx = 0.5; sy = 0.05; sz = 0.4;
          col = lvl >= 3 && h4 < 0.5 ? (slot.recTribe[r] === 1 ? 5 : 4) : 2;
        } else if (kind === 2) {
          sx = 0.18 + 0.16 * h2; sy = 0.025; sz = 0.15 + 0.1 * h3;
          // Tribe roof tiles on a third of the roof pieces of cottages and up; the rest soaked thatch.
          col = lvl === 1 ? 3 : lvl >= 3 && h4 < 0.33 ? (slot.recTribe[r] === 1 ? 5 : 4) : 2;
          if (lvl >= 4 && h4 > 0.85) { kind = 3; col = 6; sx = sy = sz = 0.09 + 0.06 * h2; }
        }
        // A few beams and planks snagged upright or steeply tilted (stuck in the mud, caught on each other).
        const upright = kind <= 1 && h3 > 0.82;
        // Carried inland with the flow (up to the strand point), spread sideways, pulled back a little by the drain.
        // About 40% ride the front all the way to the flood's reach and strand on the tideline there.
        const strand = hash2(hid * 29 + 5, p) < WRECK_STRAND;
        const reach = strand ? slot.recRun[r]! : slot.recRun[r]! * (0.45 + 0.55 * h3);
        const carry = Math.min(reach, (strand ? 4 : 1.2 + 2.6 * h3) * (1 - Math.exp(-t / 10)));
        const back = strand ? 0 : (0.2 + 0.9 * h4) * smooth01((now - tDrain) / 14) * Math.min(1, carry + 0.3);
        const lat = (h2 - 0.5) * 1.8 * (1 - Math.exp(-t / 6)) + (h4 - 0.5) * 0.5;
        const u = u0 + (h1 - 0.5) * 0.5 + carry - back, v = v0 + lat;
        const x = fr.ox + fr.dx * u + fr.px * v, z = fr.oz + fr.dz * u + fr.pz * v;
        const k = vertexAtUV(f, u, v);
        if (k < 0) continue;
        const g = f.ground[k]!, surf = Math.max(g, surfaceAt(slot, k));
        const depth = surf - g;
        const afloat = Math.min(1, depth / 0.12);
        // Thrown up as the house breaks, then floating on the surface (bobbing), then lying on the drained ground.
        const vUp = 0.08 + 0.1 * h2, arc = 0.25 + vUp * t - 0.018 * t * t;
        const y = Math.max(surf + sy * 0.3, g + arc) + sy * 0.5 - (1 - fadeS) * 0.2;
        const spin = (h3 - 0.5) * 0.09;
        const tFloat = Math.min(t, Math.max(0, tDrain + 8 - T0));
        const yaw = h4 * 6.283 + spin * tFloat + (kind === 0 ? 0 : 0.3);
        const bob = afloat * 0.22 * Math.sin(now * 0.55 + h1 * 6.283);
        const pitch = bob + (1 - afloat) * (h2 - 0.5) * 0.25 + (t < 6 ? (1 - t / 6) * (h3 - 0.5) * 2.2 : 0);
        // Roll turns the long axis (x) up out of the water.
        const rise = upright ? (1 - afloat * 0.6) * (0.7 + 0.55 * h4) : 0;
        const roll = afloat * 0.18 * Math.sin(now * 0.43 + h2 * 6.283) + (1 - afloat) * (h1 - 0.5) * 0.2 + rise;
        const sc = fadeS * Math.min(1, t * 2 + 0.2);
        writeWreck(x, y + Math.sin(rise) * sx * sc * 0.3, z, yaw, pitch, roll, sx * sc, sy * sc, sz * sc, WRECK_COLORS[col]!);
      }
    }
  }
  function writeWreck(x: number, y: number, z: number, yaw: number, pitch: number, roll: number, sx: number, sy: number, sz: number, c: [number, number, number]): void {
    // R = Ry(yaw) * Rx(pitch) * Rz(roll); columns scaled by (sx, sy, sz).
    const cy = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    const m = wreckMatrix, o = nWreck * 16;
    // Rx*Rz columns
    const c0x = cr, c0y = cp * sr, c0z = sp * sr;
    const c1x = -sr, c1y = cp * cr, c1z = sp * cr;
    const c2x = 0, c2y = -sp, c2z = cp;
    m[o] = (cy * c0x + syw * c0z) * sx; m[o + 1] = c0y * sx; m[o + 2] = (-syw * c0x + cy * c0z) * sx; m[o + 3] = 0;
    m[o + 4] = (cy * c1x + syw * c1z) * sy; m[o + 5] = c1y * sy; m[o + 6] = (-syw * c1x + cy * c1z) * sy; m[o + 7] = 0;
    m[o + 8] = (cy * c2x + syw * c2z) * sz; m[o + 9] = c2y * sz; m[o + 10] = (-syw * c2x + cy * c2z) * sz; m[o + 11] = 0;
    m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    const a = nWreck * 3;
    wreckColor[a] = c[0]; wreckColor[a + 1] = c[1]; wreckColor[a + 2] = c[2];
    nWreck++;
  }

  function update(
    waves: readonly TsunamiFxSource[] | undefined, tick: number, alpha: number, terrain: Terrain,
    ground: (x: number, z: number) => number, camera: THREE.Camera, terrainChanged: boolean,
    houses?: readonly TsunamiHouse[],
  ): void {
    const now = tick + Math.min(0.999, Math.max(0, alpha));
    if (waves) {
      // First keep already-slotted waves in place; then only assign unassigned waves when a free slot exists or the
      // new wave is strictly newer than the oldest slotted wave. Prevents per-frame slot thrashing when > MAX_WAVES
      // waves are active simultaneously (e.g. rapid casting in the dev sandbox).
      const unassigned: TsunamiFxSource[] = [];
      for (let i = 0; i < waves.length; i++) {
        const w = waves[i]!;
        let slot: Slot | null = null;
        for (const s of slots) if (s.wave !== null && s.wave.id === w.id) slot = s;
        if (slot) { slot.wave = w; slot.seen = tick; } else unassigned.push(w);
      }
      for (let i = 0; i < unassigned.length; i++) {
        const w = unassigned[i]!;
        const free = slots.find((s) => s.wave === null);
        if (!free) {
          const oldest = slots.reduce((a, b) => (a.wave!.castTick <= b.wave!.castTick ? a : b));
          if (w.castTick <= oldest.wave!.castTick) continue;
        }
        snapshotHouses(assign(w, terrain, ground, tick), houses);
      }
    }
    activeWaves = 0;
    nSpray = 0;
    nWreck = 0;
    camera.matrixWorld.extractBasis(camR, camU, camB);
    uCamR.value.copy(camR);
    uCamU.value.copy(camU);
    for (const slot of slots) {
      const w = slot.wave;
      if (w && (fxPhase(w, now) === 'done' || tick < w.castTick)) slot.wave = null;
      if (!slot.wave) {
        slot.mesh.visible = false;
        continue;
      }
      if (terrainChanged) {
        const n = terrain.size * terrain.size;
        if (tileTick.length < n) { tileTick = new Float32Array(n); tileD = new Float32Array(n); }
        buildWaveField(slot.wave, terrain, ground, slot.field, tileTick, tileD);
      }
      // During the pre-wave warning lead (castTick .. waveStartTick), keep the sea calm and free of draws.
      if (now < waveStartTick(slot.wave)) {
        slot.mesh.visible = false;
        continue;
      }
      writeSheet(slot, now);
      slot.mesh.visible = true;
      activeWaves++;
      resolveHouses(slot, tick, houses);
      emitSpray(slot, now, ground);
      emitWreck(slot, now);
    }
    if (nWreck > 0 || wreck.count > 0) {
      wreck.count = nWreck;
      wreck.visible = nWreck > 0;
      wreck.instanceMatrix.clearUpdateRanges();
      wreck.instanceMatrix.addUpdateRange(0, nWreck * 16);
      wreck.instanceMatrix.needsUpdate = true;
      const ic = wreck.instanceColor!;
      ic.clearUpdateRanges();
      ic.addUpdateRange(0, nWreck * 3);
      ic.needsUpdate = true;
    }
    if (nSpray > 0 || spray.count > 0) {
      spray.count = nSpray;
      spray.visible = nSpray > 0;
      spray.instanceMatrix.clearUpdateRanges();
      spray.instanceMatrix.addUpdateRange(0, nSpray * 16);
      spray.instanceMatrix.needsUpdate = true;
      sprayAttr.clearUpdateRanges();
      sprayAttr.addUpdateRange(0, nSpray * 4);
      sprayAttr.needsUpdate = true;
    }
  }

  return {
    update,
    applySettings(s) {
      uFoamAmt.value = THREE.MathUtils.clamp(s.foam, 0, 2);
      // Low preset (no AO, no bloom): half the spray.
      sprayScale = !s.ao && !s.bloom ? 0.5 : 1;
    },
    applyLook(look) {
      const pal = seaWaterPalette(look.seaWaterColor);
      uShallow.value.set(...pal.shallow);
      uDeep.value.set(...pal.deep);
      uSub.value.set(...pal.subsurface);
    },
    stats: () => ({ waves: activeWaves, spray: nSpray, wreck: nWreck, draws: activeWaves + (nSpray > 0 ? 1 : 0) + (nWreck > 0 ? 1 : 0) }),
    dispose() {
      for (const s of slots) { scene.remove(s.mesh); s.mesh.geometry.dispose(); }
      scene.remove(spray);
      spray.dispose();
      sprayGeo.dispose();
      sheetMat.dispose();
      sprayMat.dispose();
      sprayAtlas.dispose();
      scene.remove(wreck);
      wreck.dispose();
      wreckGeo.dispose();
      wreckMat.dispose();
      normalMap.dispose();
      foamTex.dispose();
    },
  };
}
