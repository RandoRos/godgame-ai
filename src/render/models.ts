import * as THREE from 'three';
import {
  Kit, MAT, C, gableRoof, windowAt, doorAt, barrel, woodpile, fence, crate, banner, flag, timberFrame,
  makeEntityMaterial, TRIBE_COLORS,
} from './propsKit';
import type { MatId } from './propsKit';
import { createPropsLayer } from './props';
import { ChunkedInstances } from './instanceChunks';
import { ContactSkirts, createContactShadowMaterial, houseSkirtFootprint, PROP_SKIRTS, WALKER_SKIRT } from './contactShadows';
import type { ContactShadowMaterial, SkirtFootprint, SkirtPropKind, SkirtShape } from './contactShadows';
import { makeCharredMaterial } from './fireLook';

export { MAT, Kit, TRIBE_COLORS } from './propsKit';
export type { AnimUniforms } from './propsKit';

/**
 * Procedural stylized-realistic house tiers and villagers (see propsKit.ts for the part kit and the
 * entity material). Every tier has a style per tribe, matching the art reference:
 * - player (blue): thatched, timber-framed and plastered village houses, blue banners and slate-blue roofs
 * - rival (red): stone houses with terracotta tile roofs and red banners
 * Models are authored in "design units" and scaled up in Kit.build so a cottage nearly fills its tile and a
 * villager is about a third of its height.
 */

type Tribe = 0 | 1;

/** Per-tier model scale (design units -> world tiles). */
export const TIER_SCALE = [1.35, 1.5, 1.65, 1.55, 1.8];

/** Thick, rounded thatch roof with a ridge roll. Eaves at y, ridge along X when ry = 0. */
function thatchRoof(k: Kit, x: number, y: number, z: number, span: number, len: number, rise: number, ry = 0, fill: string = C.plaster, fillMat: MatId = MAT.PLASTER): void {
  gableRoof(k, x, y - 0.012, z, span, len, rise, { color: C.thatch, mat: MAT.THATCH, overhang: 0.075, thick: 0.052, ry, trim: false, fill, fillMat });
  k.log(0.022, len + 0.15, x, y + rise + 0.028, z, ry, '#a8803c', { mat: MAT.THATCH });
  // Tribe-painted binding bands on the thatch ridge roll (#143).
  for (const t of [-0.32, 0, 0.32]) {
    const c = Math.cos(ry), s = Math.sin(ry);
    k.log(0.026, 0.022, x + c * t * len, y + rise + 0.028, z - s * t * len, ry, '#d4d0c8', { mat: MAT.WOOD, tribe: true });
  }
}

/** Corner quoins (alternating dressed stones) up a vertical edge. */
function quoins(k: Kit, x: number, z: number, y0: number, h: number, ry: number, color: string): void {
  const n = Math.max(2, Math.round(h / 0.05));
  for (let i = 0; i < n; i++) {
    const w = i % 2 ? 0.05 : 0.034;
    k.box(w, h / n - 0.004, i % 2 ? 0.034 : 0.05, x, y0 + (i * h) / n, z, color, { mat: MAT.STONE }, ry, 0.004);
  }
}

/** Battlement merlons along a wall top from (x0,z0) to (x1,z1), pushed `outward`. */
function merlons(k: Kit, x0: number, z0: number, x1: number, z1: number, y: number, outward: [number, number], size = 1): void {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.max(2, Math.round(len / (0.07 * size)));
  const ry = Math.atan2(-(z1 - z0), x1 - x0);
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    k.box(0.04 * size, 0.05 * size, 0.03 * size, x0 + (x1 - x0) * t + outward[0] * 0.022, y, z0 + (z1 - z0) * t + outward[1] * 0.022, C.stone, { mat: MAT.STONE }, ry, 0.004);
  }
}

/** Chopping block with an axe. */
function choppingBlock(k: Kit, x: number, z: number): void {
  k.cyl(0.026, 0.03, 0.04, 9, x, 0, z, '#8a6440', { mat: MAT.WOOD });
  k.cyl(0.024, 0.024, 0.003, 9, x, 0.04, z, '#c8a070', { mat: MAT.WOOD });
  k.boxAt(0.006, 0.07, 0.006, [x + 0.01, 0.07, z], [0, 0, 0.5], C.timberLight, { mat: MAT.WOOD });
  k.boxAt(0.02, 0.014, 0.004, [x - 0.004, 0.044, z], [0, 0, 0.5], C.iron, { mat: MAT.METAL });
}

/** Small kitchen garden: low fence, soil bed and cabbage rows. Rect centred at (x, z), size w x d. */
function kitchenGarden(k: Kit, x: number, z: number, w: number, d: number): void {
  k.box(w - 0.02, 0.012, d - 0.02, x, 0, z, C.soil, { mat: MAT.SOIL }, 0, 0.004);
  const rows = Math.max(2, Math.round(d / 0.05));
  for (let r = 0; r < rows; r++) {
    const zz = z - d / 2 + 0.03 + (r * (d - 0.06)) / Math.max(1, rows - 1);
    const n = Math.max(2, Math.round(w / 0.045));
    for (let i = 0; i < n; i++) {
      const xx = x - w / 2 + 0.03 + (i * (w - 0.06)) / Math.max(1, n - 1);
      k.sphere(0.014 + ((i + r) % 3) * 0.002, xx, 0.018, zz, (i + r) % 4 ? '#5e9a3a' : '#7fb048', { mat: MAT.PLAIN }, 6, 4, 0.75);
    }
  }
  fence(k, x - w / 2, z - d / 2, x + w / 2, z - d / 2, 0, 4);
  fence(k, x - w / 2, z + d / 2, x + w / 2, z + d / 2, 0, 4);
  fence(k, x - w / 2, z - d / 2, x - w / 2, z + d / 2, 0, 3);
}

// ---------------------------------------------------------------------------------------------
// Tiers. Local origin at the tile centre on the ground, front (door) faces +Z.
// ---------------------------------------------------------------------------------------------

/** Tier 1: canvas A-frame tent with a tribe stripe, campfire with cooking tripod, log seat, bedroll, pennant and supplies. */
function tent(_tribe: Tribe): THREE.BufferGeometry {
  const k = new Kit();
  const w = 0.36, len = 0.44, h = 0.3;
  const half = w / 2;
  const pitch = Math.atan2(h, half);
  const sl = Math.hypot(half, h) + 0.02;
  for (const side of [1, -1]) {
    const geo = new THREE.BoxGeometry(len, 0.008, sl);
    geo.rotateX(pitch);
    if (side < 0) geo.rotateY(Math.PI);
    // Ridge runs along Z (rotated PI/2 around Y), so left/right roof slopes offset along X.
    k.add(geo, C.canvas, [-0.04 + side * half / 2, h / 2 - 0.004, -0.06], [0, Math.PI / 2, 0], { mat: MAT.CLOTH });
  }
  // Tribe-coloured stripe along the hem and ridge of both canvas sides (#143: clear tribe cue at default zoom).
  for (const side of [1, -1]) {
    const geo = new THREE.BoxGeometry(len + 0.004, 0.011, 0.055);
    geo.rotateX(pitch);
    if (side < 0) geo.rotateY(Math.PI);
    const t = 0.84;
    k.add(geo, C.white, [-0.04 + side * (half * t + 0.004), h * (1 - t) + 0.003, -0.06], [0, Math.PI / 2, 0], { mat: MAT.CLOTH, tribe: true });
    const topBand = new THREE.BoxGeometry(len + 0.004, 0.011, 0.04);
    topBand.rotateX(pitch);
    if (side < 0) topBand.rotateY(Math.PI);
    const tt = 0.14;
    k.add(topBand, C.white, [-0.04 + side * (half * tt + 0.003), h * (1 - tt) + 0.003, -0.06], [0, Math.PI / 2, 0], { mat: MAT.CLOTH, tribe: true });
  }
  // Back wall and a dark open entrance at the front.
  k.prism(w - 0.01, h - 0.01, 0.006, -0.04, 0, -0.06 - len / 2 + 0.006, 0, C.canvasDark, { mat: MAT.CLOTH });
  k.prism(w * 0.45, h * 0.62, 0.006, -0.04, 0, -0.06 + len / 2 - 0.02, 0, '#2a2018', { mat: MAT.PLAIN });
  // Open flaps.
  for (const side of [-1, 1]) {
    k.boxAt(0.09, 0.2, 0.006, [-0.04 + side * 0.07, 0.1, -0.06 + len / 2 + 0.01], [0, side * 0.5, side * 0.38], C.canvasDark, { mat: MAT.CLOTH });
  }
  // Poles, ridge pole and guy ropes with pegs.
  for (const dz of [-len / 2 - 0.01, len / 2 + 0.01]) k.cyl(0.007, 0.007, h + 0.04, 6, -0.04, 0, -0.06 + dz, C.timber, { mat: MAT.WOOD });
  k.log(0.006, len + 0.06, -0.04, h + 0.004, -0.06, Math.PI / 2, C.timber);
  for (const dz of [-len / 2 - 0.01, len / 2 + 0.01]) {
    const sz = Math.sign(dz);
    const geo = new THREE.CylinderGeometry(0.002, 0.002, 0.24, 3);
    k.add(geo, C.rope, [-0.04, h / 2 + 0.02, -0.06 + dz + sz * 0.08], [sz * 0.75, 0, 0], { mat: MAT.PLAIN });
    k.box(0.01, 0.02, 0.01, -0.04, 0, -0.06 + dz + sz * 0.17, C.timber, { mat: MAT.WOOD });
  }
  // Campfire: stone ring, crossed logs and glowing embers.
  const fx = 0.2, fz = 0.22;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const geo = new THREE.DodecahedronGeometry(0.018, 0);
    geo.scale(1, 0.65, 1);
    k.add(geo, i % 2 ? C.stone : C.stoneDark, [fx + Math.cos(a) * 0.05, 0.008, fz + Math.sin(a) * 0.05], [0, a, 0], { mat: MAT.STONE });
  }
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI;
    const geo = new THREE.CylinderGeometry(0.008, 0.009, 0.09, 6);
    geo.rotateZ(Math.PI / 2 - 0.35);
    k.add(geo, '#3a2616', [fx, 0.02, fz], [0, a, 0], { mat: MAT.WOOD });
  }
  k.cone(0.03, 0.05, 7, fx, 0.0, fz, C.ember, { mat: MAT.EMBER });
  // Cooking tripod with a pot over the fire.
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    k.boxAt(0.006, 0.16, 0.006, [fx + Math.cos(a) * 0.035, 0.075, fz + Math.sin(a) * 0.035], [Math.sin(a) * 0.4, 0, -Math.cos(a) * 0.4], C.timber, { mat: MAT.WOOD });
  }
  k.sphere(0.024, fx, 0.075, fz, C.iron, { mat: MAT.METAL }, 8, 6, 0.8);
  // Log seat and bedroll.
  k.log(0.02, 0.13, fx + 0.02, 0.02, fz + 0.1, 0.3, '#7a5434');
  k.log(0.02, 0.12, fx + 0.1, 0.02, fz - 0.03, Math.PI / 2 + 0.2, '#6e4a2e');
  // Pennant and supplies.
  flag(k, 0.2, 0, -0.18, 0.48, 0.14, 0.085);
  crate(k, -0.25, 0, 0.16, 0.06, 0.4);
  k.add(new THREE.CylinderGeometry(0.022, 0.022, 0.09, 8).rotateZ(Math.PI / 2), '#8a6a48', [-0.26, 0.022, 0.25], [0, 0.3, 0], { mat: MAT.CLOTH });
  return k.build(TIER_SCALE[0]);
}

/** Tier 2: small rectangular wattle hut on a stone footing with a thick thatch roof, woodpile and chopping block. */
function hut(tribe: Tribe): THREE.BufferGeometry {
  const k = new Kit();
  const W = 0.36, D = 0.27, foot = 0.03, wallH = 0.16;
  k.box(W + 0.035, foot, D + 0.035, 0, 0, 0, C.stoneDark, { mat: MAT.STONE }, 0, 0.01);
  k.box(W, wallH, D, 0, foot, 0, C.wattle, { mat: MAT.WATTLE }, 0, 0.004);
  // Daub patches smeared over the wattle.
  for (const [x, y, w, h] of [[0.1, 0.1, 0.09, 0.07], [-0.12, 0.07, 0.07, 0.06]] as const) {
    k.boxAt(w, h, 0.006, [x, y, D / 2 + 0.002], [0, 0, 0], C.daub, { mat: MAT.PLASTER }, 0.002);
  }
  k.boxAt(0.006, 0.08, 0.1, [W / 2 + 0.002, 0.1, -0.04], [0, 0, 0], C.daub, { mat: MAT.PLASTER }, 0.002);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cyl(0.013, 0.015, wallH + foot + 0.02, 6, sx * W / 2, 0, sz * D / 2, C.timber, { mat: MAT.WOOD });
  k.box(W + 0.02, 0.018, 0.02, 0, foot + wallH - 0.005, D / 2, C.timber, { mat: MAT.WOOD });
  thatchRoof(k, 0, foot + wallH, 0, D, W, 0.19, 0, C.wattle, MAT.WATTLE);
  doorAt(k, -0.06, D / 2 + 0.002, 0, 0.085, 0.15, foot);
  windowAt(k, 0.09, foot + 0.1, D / 2 + 0.003, 0, 0.045, 0.04);
  windowAt(k, W / 2 + 0.003, foot + 0.1, 0.03, Math.PI / 2, 0.04, 0.04);
  flag(k, -W / 2 - 0.08, 0, 0.12, 0.52, 0.135, 0.085);
  woodpile(k, W / 2 + 0.07, 0, -0.03, Math.PI / 2, 4, 3);
  choppingBlock(k, 0.16, 0.24);
  barrel(k, -0.2, 0, -0.2, 0.03, 0.07);
  // Drying rack with hides or fish.
  for (const s of [-1, 1]) k.cyl(0.005, 0.006, 0.12, 5, -0.2 + s * 0.05, 0, 0.24, C.timber, { mat: MAT.WOOD });
  k.log(0.004, 0.12, -0.2, 0.115, 0.24, 0, C.timber);
  k.boxAt(0.035, 0.05, 0.004, [-0.22, 0.09, 0.24], [0, 0, 0], tribe ? '#9a7a5a' : '#8a6a48', { mat: MAT.CLOTH });
  k.boxAt(0.03, 0.045, 0.004, [-0.17, 0.092, 0.24], [0, 0, 0], '#b09070', { mat: MAT.CLOTH });
  return k.build(TIER_SCALE[1]);
}

/**
 * Tier 3 cottage. Player: timber frame with plaster panels and a thick thatch roof.
 * Rival: stone walls with quoins and a terracotta tile roof. Both: stone chimney, shuttered windows,
 * flower box, kitchen garden, bench, barrel.
 */
function cottage(tribe: Tribe): THREE.BufferGeometry {
  const k = new Kit();
  const W = 0.48, D = 0.34, plinth = 0.045, wallH = 0.26;
  const cz = -0.04;
  k.box(W + 0.04, plinth, D + 0.04, 0, 0, cz, C.stoneDark, { mat: MAT.STONE }, 0, 0.012);
  if (tribe === 0) {
    k.box(W, wallH, D, 0, plinth, cz, C.plaster, { mat: MAT.PLASTER }, 0, 0.006);
    timberFrame(k, 0, cz, 0, D / 2, W, plinth, wallH, 4, true);
    timberFrame(k, 0, cz, Math.PI, D / 2, W, plinth, wallH, 4, true);
    timberFrame(k, 0, cz, Math.PI / 2, W / 2, D, plinth, wallH, 3, false);
    timberFrame(k, 0, cz, -Math.PI / 2, W / 2, D, plinth, wallH, 3, false);
    thatchRoof(k, 0, plinth + wallH, cz, D, W, 0.25);
  } else {
    k.box(W, wallH, D, 0, plinth, cz, C.stoneWarm, { mat: MAT.STONE }, 0, 0.006);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) quoins(k, sx * (W / 2 - 0.012), cz + sz * (D / 2 - 0.012), plinth, wallH, 0, '#cbbfa6');
    k.box(W + 0.02, 0.02, D + 0.02, 0, plinth + wallH - 0.01, cz, C.timber, { mat: MAT.WOOD }, 0, 0.004);
    gableRoof(k, 0, plinth + wallH, cz, D, W, 0.24, { color: C.roofShingle, mat: MAT.SHINGLE, overhang: 0.055, thick: 0.03, fill: C.stoneWarm, fillMat: MAT.STONE });
  }
  const fz = cz + D / 2;
  // Chimney through the roof at the right gable.
  k.box(0.08, 0.5, 0.08, W / 2 - 0.08, plinth, cz - 0.08, C.stoneWarm, { mat: MAT.STONE, soot: true }, 0, 0.008);
  k.box(0.1, 0.025, 0.1, W / 2 - 0.08, plinth + 0.5, cz - 0.08, C.stoneDark, { mat: MAT.STONE, soot: true }, 0, 0.006);
  k.cyl(0.014, 0.014, 0.03, 6, W / 2 - 0.09, plinth + 0.525, cz - 0.08, '#8a5a3a', { mat: MAT.PLAIN });
  doorAt(k, -0.08, fz + 0.005, 0, 0.1, 0.2, plinth);
  windowAt(k, 0.12, plinth + 0.14, fz + 0.005, 0, 0.075, 0.08, true);
  k.box(0.1, 0.022, 0.026, 0.12, plinth + 0.075, fz + 0.022, '#7a5434', { mat: MAT.PLANK });
  for (let i = 0; i < 5; i++) k.sphere(0.012, 0.083 + i * 0.019, plinth + 0.103, fz + 0.024, i % 2 ? '#e04848' : '#f0c040', { mat: MAT.PLAIN }, 6, 4);
  windowAt(k, W / 2 + 0.005, plinth + 0.14, cz + 0.02, Math.PI / 2, 0.07, 0.08, true);
  windowAt(k, -W / 2 - 0.005, plinth + 0.14, cz, -Math.PI / 2, 0.07, 0.08, true);
  windowAt(k, -W / 2 - 0.006, plinth + wallH + 0.08, cz, -Math.PI / 2, 0.05, 0.055);
  windowAt(k, 0.0, plinth + 0.14, cz - D / 2 - 0.005, Math.PI, 0.07, 0.08, true);
  // Yard props: bench, barrel, woodpile, kitchen garden, tribe pennant.
  k.box(0.13, 0.012, 0.035, 0.12, 0.045, fz + 0.07, C.timberLight, { mat: MAT.PLANK }, 0, 0.004);
  for (const s of [-1, 1]) k.box(0.014, 0.045, 0.03, 0.12 + s * 0.05, 0, fz + 0.07, C.timber, { mat: MAT.WOOD });
  barrel(k, W / 2 + 0.05, 0, fz + 0.04);
  barrel(k, W / 2 + 0.05, 0, fz - 0.04, 0.03, 0.07);
  woodpile(k, 0.0, 0, cz - D / 2 - 0.05, 0, 6, 3);
  kitchenGarden(k, -0.02, 0.27, 0.3, 0.1);
  // Clear tribe identity on cottage: tall yard flagpole plus a front wall heraldic banner (#143).
  flag(k, -W / 2 - 0.05, 0, fz + 0.06, 0.68, 0.155, 0.095);
  banner(k, 0.02, plinth + wallH - 0.015, fz + 0.012, 0, 0.058, 0.135);
  return k.build(TIER_SCALE[2]);
}

/** Open-fronted timber barn/stable with a hay mound, centred at (x, z), ridge along Z. */
function barn(k: Kit, x: number, z: number, w: number, d: number, h: number, tribe: Tribe): void {
  k.box(w + 0.02, 0.02, d + 0.02, x, 0, z, C.stoneDark, { mat: MAT.STONE }, 0, 0.006);
  for (const sx of [-1, 1]) for (const sz of [-1, 0, 1]) k.box(0.022, h, 0.022, x + sx * w / 2, 0.02, z + sz * d / 2, C.timber, { mat: MAT.WOOD }, 0, 0.004);
  // Plank back and side walls, half height at the front side.
  k.box(0.012, h, d, x - w / 2 + 0.006, 0.02, z, '#7a5a3a', { mat: MAT.PLANK });
  k.box(w, h, 0.012, x, 0.02, z - d / 2 + 0.006, '#7a5a3a', { mat: MAT.PLANK });
  k.box(0.012, h * 0.45, d, x + w / 2 - 0.006, 0.02, z, '#86643f', { mat: MAT.PLANK });
  k.box(w + 0.02, 0.018, 0.018, x, 0.02 + h - 0.009, z + d / 2, C.timber, { mat: MAT.WOOD });
  if (tribe === 0) thatchRoof(k, x, 0.02 + h, z, w, d, 0.15, Math.PI / 2, '#7a5a3a', MAT.PLANK);
  else gableRoof(k, x, 0.02 + h, z, w, d, 0.15, { color: C.roofShingle, mat: MAT.SHINGLE, overhang: 0.04, thick: 0.025, ry: Math.PI / 2, fill: '#7a5a3a', fillMat: MAT.PLANK });
  k.box(w * 0.7, 0.09, d * 0.6, x - 0.02, 0.02, z - 0.03, C.hay, { mat: MAT.THATCH }, 0.1, 0.035);
  k.box(0.07, 0.05, 0.05, x + 0.03, 0.02, z + d / 2 - 0.05, '#cfa850', { mat: MAT.THATCH }, 0.4, 0.015);
}

/**
 * Tier 4: two-storey manor. Stone ground floor, jettied timber-framed upper floor, cross wing, tile roof
 * in tribe colour, side barn/stable, fenced yard, cart, barrels and banners.
 */
function manor(tribe: Tribe): THREE.BufferGeometry {
  const k = new Kit();
  const ox = 0.12; // main house shifted right to make room for the barn
  const W = 0.62, D = 0.4, cz = -0.08;
  const g = 0.24, up = 0.22, jet = 0.025;
  const roofC = tribe ? C.roofSlateWarm : C.roofSlate;
  k.box(W + 0.04, 0.04, D + 0.04, ox, 0, cz, C.stoneDark, { mat: MAT.STONE }, 0, 0.01);
  k.box(W, g, D, ox, 0.04, cz, C.stoneWarm, { mat: MAT.STONE }, 0, 0.008);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) quoins(k, ox + sx * (W / 2 - 0.012), cz + sz * (D / 2 - 0.012), 0.04, g, 0, '#cbbfa6');
  k.box(W + jet * 2 + 0.01, 0.025, D + jet * 2 + 0.01, ox, 0.04 + g, cz, C.timber, { mat: MAT.WOOD }, 0, 0.005);
  const y1 = 0.04 + g + 0.025;
  const Dj = D + jet * 2, Wj = W + jet * 2;
  k.box(Wj, up, Dj, ox, y1, cz, C.plasterWarm, { mat: MAT.PLASTER }, 0, 0.006);
  timberFrame(k, ox, cz, 0, Dj / 2, Wj, y1, up, 6, true);
  timberFrame(k, ox, cz, Math.PI, Dj / 2, Wj, y1, up, 6, true);
  timberFrame(k, ox, cz, Math.PI / 2, Wj / 2, Dj, y1, up, 4, true);
  timberFrame(k, ox, cz, -Math.PI / 2, Wj / 2, Dj, y1, up, 4, true);
  gableRoof(k, ox, y1 + up, cz, Dj, Wj, 0.28, { color: roofC, mat: MAT.TILE, overhang: 0.06, thick: 0.03, fill: C.plasterWarm });
  // Cross wing on the right, ridge along Z, projecting to the front.
  const wx = ox + 0.2, wW = 0.26, wD = 0.34, wz = cz + D / 2 + wD / 2 - 0.08;
  k.box(wW, g, wD, wx, 0.04, wz, C.stoneWarm, { mat: MAT.STONE }, 0, 0.008);
  quoins(k, wx - wW / 2 + 0.012, wz + wD / 2 - 0.012, 0.04, g, 0, '#cbbfa6');
  quoins(k, wx + wW / 2 - 0.012, wz + wD / 2 - 0.012, 0.04, g, 0, '#cbbfa6');
  k.box(wW + 0.04, 0.025, wD + 0.02, wx, 0.04 + g, wz + 0.01, C.timber, { mat: MAT.WOOD }, 0, 0.005);
  k.box(wW + 0.03, up, wD + 0.01, wx, y1, wz + 0.005, C.plasterWarm, { mat: MAT.PLASTER }, 0, 0.006);
  timberFrame(k, wx, wz + 0.005, 0, (wD + 0.01) / 2, wW + 0.03, y1, up, 3, true);
  gableRoof(k, wx, y1 + up, wz + 0.005, wW + 0.03, wD + 0.01, 0.24, { color: roofC, mat: MAT.TILE, overhang: 0.05, thick: 0.03, ry: Math.PI / 2, fill: C.plasterWarm });
  // Chimneys.
  for (const [x, z, h] of [[ox - W / 2 + 0.08, cz - 0.08, 0.74], [ox + 0.02, cz - 0.1, 0.8]] as const) {
    k.box(0.075, h, 0.075, x, 0.04, z, C.stone, { mat: MAT.STONE, soot: true }, 0, 0.008);
    k.box(0.095, 0.025, 0.095, x, 0.04 + h, z, C.stoneDark, { mat: MAT.STONE, soot: true }, 0, 0.005);
    k.cyl(0.012, 0.012, 0.03, 6, x - 0.015, 0.065 + h, z, '#8a5a3a', { mat: MAT.PLAIN });
  }
  // Openings.
  const fz = cz + D / 2;
  doorAt(k, ox - 0.12, fz + 0.002, 0, 0.1, 0.2, 0.04);
  k.boxAt(0.16, 0.014, 0.075, [ox - 0.12, 0.04 + 0.22, fz + 0.04], [0.35, 0, 0], roofC, { mat: MAT.TILE }, 0.004);
  windowAt(k, ox - 0.25, 0.15, fz + 0.002, 0, 0.065, 0.085, true);
  for (const x of [-0.24, -0.1]) windowAt(k, ox + x, y1 + 0.11, cz + Dj / 2 + 0.002, 0, 0.06, 0.08);
  windowAt(k, wx, 0.15, wz + wD / 2 + 0.002, 0, 0.075, 0.085, true);
  windowAt(k, wx, y1 + 0.11, wz + wD / 2 + 0.008, 0, 0.075, 0.085);
  windowAt(k, wx, y1 + up + 0.09, wz + wD / 2 + 0.008, 0, 0.045, 0.055);
  windowAt(k, ox - Wj / 2 - 0.002, y1 + 0.11, cz, -Math.PI / 2, 0.06, 0.08);
  windowAt(k, ox - Wj / 2 - 0.004, y1 + up + 0.09, cz, -Math.PI / 2, 0.055, 0.065);
  for (const x of [-0.18, 0.1]) {
    windowAt(k, ox + x, y1 + 0.11, cz - Dj / 2 - 0.002, Math.PI, 0.06, 0.08);
    windowAt(k, ox + x, 0.15, cz - D / 2 - 0.002, Math.PI, 0.06, 0.08, true);
  }
  windowAt(k, ox + W / 2 + 0.002, 0.15, cz - 0.08, Math.PI / 2, 0.06, 0.08, true);
  // Tribe banners hanging from the jetty beam and front cross-wing gable, plus a roof-ridge flagpole (#143).
  banner(k, ox - 0.22, 0.04 + g + 0.01, fz + 0.014, 0, 0.072, 0.175);
  banner(k, wx, y1 + up - 0.01, wz + wD / 2 + 0.016, 0, 0.076, 0.185);
  flag(k, ox + 0.14, y1 + up + 0.28, cz, 0.26, 0.17, 0.105);
  banner(k, ox - 0.02, 0.04 + g + 0.01, fz + 0.014, 0, 0.06, 0.15);
  // Side barn/stable on the left.
  barn(k, -0.43, -0.05, 0.24, 0.36, 0.2, tribe);
  // Yard: fence, barrels, crates, cart, woodpile.
  fence(k, -0.58, 0.2, -0.58, 0.44, 0, 3);
  fence(k, -0.58, 0.44, -0.1, 0.44, 0, 5);
  barrel(k, ox + W / 2 + 0.05, 0, 0.12);
  barrel(k, ox + W / 2 + 0.06, 0, 0.2, 0.03, 0.07);
  crate(k, ox + W / 2 + 0.04, 0, 0.29, 0.055, 0.3);
  woodpile(k, ox, 0, cz - D / 2 - 0.05, 0, 7, 3);
  // Hand cart with hay.
  const cx = -0.34, czc = 0.29, cr = 0.5;
  k.box(0.16, 0.02, 0.09, cx, 0.05, czc, '#8a6440', { mat: MAT.PLANK }, cr, 0.004);
  for (const s of [-1, 1]) {
    const geo = new THREE.CylinderGeometry(0.04, 0.04, 0.012, 12).rotateX(Math.PI / 2);
    k.add(geo, C.timber, [cx + Math.sin(cr) * s * 0.055, 0.04, czc + Math.cos(cr) * s * 0.055], [0, cr, 0], { mat: MAT.WOOD });
  }
  k.boxAt(0.15, 0.01, 0.01, [cx + 0.11, 0.04, czc - 0.05], [0, cr, 0.3], C.timber, { mat: MAT.WOOD });
  k.box(0.13, 0.05, 0.07, cx, 0.07, czc, C.hay, { mat: MAT.THATCH }, cr, 0.02);
  return k.build(TIER_SCALE[3]);
}

/**
 * Tier 5: square stone castle. Crenellated curtain walls with a wall-walk, four square corner towers with
 * corbelled battlements, a tall square keep with a corner turret, a gatehouse with an arched gate and
 * portcullis, hanging tribe banners and flags.
 */
function castle(_tribe: Tribe): THREE.BufferGeometry {
  const k = new Kit();
  const half = 0.52; // tower centres at +-half
  const wallH = 0.34, wallT = 0.07;
  k.box(half * 2 + 0.3, 0.035, half * 2 + 0.3, 0, 0, 0, C.stoneDark, { mat: MAT.COBBLE }, 0, 0.015);
  // Plinth batter (sloped base) under the walls reads as a heavy foundation.
  const walls: [number, number, number, number, [number, number]][] = [
    [-half, -half, half, -half, [0, -1]],
    [-half, -half, -half, half, [-1, 0]],
    [half, -half, half, half, [1, 0]],
    [-half, half, -0.15, half, [0, 1]],
    [0.15, half, half, half, [0, 1]],
  ];
  for (const [x0, z0, x1, z1, out] of walls) {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const ry = Math.atan2(-(z1 - z0), x1 - x0);
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    k.box(len, 0.05, wallT + 0.03, mx + out[0] * 0.01, 0.03, mz + out[1] * 0.01, C.stoneDark, { mat: MAT.STONE }, ry, 0.01);
    k.box(len, wallH, wallT, mx, 0.03, mz, C.stone, { mat: MAT.STONE }, ry, 0.006);
    k.box(len, 0.028, wallT + 0.028, mx + out[0] * 0.012, 0.03 + wallH, mz + out[1] * 0.012, C.stoneDark, { mat: MAT.STONE }, ry, 0.005);
    merlons(k, x0, z0, x1, z1, 0.03 + wallH + 0.028, out);
    // Inner wall-walk planks.
    k.box(len, 0.012, 0.05, mx - out[0] * 0.055, 0.03 + wallH - 0.02, mz - out[1] * 0.055, C.timberLight, { mat: MAT.PLANK }, ry);
  }
  // Square corner towers.
  for (const [tx, tz] of [[-half, -half], [half, -half], [-half, half], [half, half]] as const) {
    const s = 0.22, th = 0.6;
    k.box(s + 0.03, 0.06, s + 0.03, tx, 0.03, tz, C.stoneDark, { mat: MAT.STONE }, 0, 0.01);
    k.box(s, th, s, tx, 0.03, tz, C.stone, { mat: MAT.STONE }, 0, 0.008);
    // Corbel band and overhanging battlement.
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        const a = (i / 4) * Math.PI * 2;
        const lx = -s / 2 + 0.03 + (j * (s - 0.06)) / 3;
        k.box(0.022, 0.03, 0.03, tx + Math.cos(a) * lx + Math.sin(a) * (s / 2 + 0.008), 0.03 + th - 0.03, tz - Math.sin(a) * lx + Math.cos(a) * (s / 2 + 0.008), C.stoneDark, { mat: MAT.STONE }, a);
      }
    }
    k.box(s + 0.05, 0.05, s + 0.05, tx, 0.03 + th, tz, C.stone, { mat: MAT.STONE }, 0, 0.006);
    const e = (s + 0.05) / 2;
    merlons(k, tx - e, tz - e, tx + e, tz - e, 0.03 + th + 0.05, [0, -1]);
    merlons(k, tx - e, tz + e, tx + e, tz + e, 0.03 + th + 0.05, [0, 1]);
    merlons(k, tx - e, tz - e, tx - e, tz + e, 0.03 + th + 0.05, [-1, 0]);
    merlons(k, tx + e, tz - e, tx + e, tz + e, 0.03 + th + 0.05, [1, 0]);
    k.box(s, 0.01, s, tx, 0.03 + th + 0.045, tz, C.stoneDark, { mat: MAT.COBBLE });
    // Arrow slits facing outward on both outer faces.
    const ox = Math.sign(tx), oz = Math.sign(tz);
    for (const dy of [0.2, 0.42]) {
      k.boxAt(0.014, 0.055, 0.008, [tx + ox * 0.03, 0.03 + dy, tz + oz * (s / 2 + 0.003)], [0, 0, 0], '#1e1812', { mat: MAT.PLAIN });
      k.boxAt(0.008, 0.055, 0.014, [tx + ox * (s / 2 + 0.003), 0.03 + dy, tz + oz * 0.03], [0, 0, 0], '#1e1812', { mat: MAT.PLAIN });
    }
    if (tz < 0) flag(k, tx, 0.03 + th + 0.05, tz, 0.16, 0.1, 0.06);
  }
  // Keep: tall square tower with battlements, corner turret and a big flag.
  const kw = 0.38, kh = 0.78, kz = -0.1;
  k.box(kw + 0.03, 0.06, kw + 0.03, 0, 0.03, kz, C.stoneDark, { mat: MAT.STONE }, 0, 0.01);
  k.box(kw, kh, kw, 0, 0.03, kz, C.stoneWarm, { mat: MAT.STONE }, 0, 0.01);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) quoins(k, sx * (kw / 2 - 0.012), kz + sz * (kw / 2 - 0.012), 0.09, kh - 0.08, 0, '#bdb3a0');
  k.box(kw + 0.045, 0.04, kw + 0.045, 0, 0.03 + kh, kz, C.stone, { mat: MAT.STONE }, 0, 0.006);
  const ke = (kw + 0.045) / 2;
  merlons(k, -ke, kz - ke, ke, kz - ke, 0.03 + kh + 0.04, [0, -1]);
  merlons(k, -ke, kz + ke, ke, kz + ke, 0.03 + kh + 0.04, [0, 1]);
  merlons(k, -ke, kz - ke, -ke, kz + ke, 0.03 + kh + 0.04, [-1, 0]);
  merlons(k, ke, kz - ke, ke, kz + ke, 0.03 + kh + 0.04, [1, 0]);
  k.box(kw, 0.01, kw, 0, 0.03 + kh + 0.035, kz, C.stoneDark, { mat: MAT.COBBLE });
  const tx = kw / 2 - 0.05, tz = kz - kw / 2 + 0.05;
  k.box(0.11, 0.2, 0.11, tx, 0.03 + kh, tz, C.stone, { mat: MAT.STONE }, 0, 0.006);
  k.box(0.13, 0.03, 0.13, tx, 0.03 + kh + 0.2, tz, C.stoneDark, { mat: MAT.STONE }, 0, 0.005);
  merlons(k, tx - 0.065, tz - 0.065, tx + 0.065, tz - 0.065, 0.03 + kh + 0.23, [0, -1], 0.8);
  merlons(k, tx - 0.065, tz + 0.065, tx + 0.065, tz + 0.065, 0.03 + kh + 0.23, [0, 1], 0.8);
  merlons(k, tx + 0.065, tz - 0.065, tx + 0.065, tz + 0.065, 0.03 + kh + 0.23, [1, 0], 0.8);
  flag(k, tx, 0.03 + kh + 0.23, tz, 0.28, 0.17, 0.1);
  // Keep windows (tall, glowing) and big tribe banners on the front.
  for (const x of [-0.09, 0.09]) {
    windowAt(k, x, 0.03 + 0.6, kz + kw / 2 + 0.002, 0, 0.035, 0.075);
    banner(k, x, 0.03 + 0.5, kz + kw / 2 + 0.004, 0, 0.085, 0.26);
  }
  for (const s of [-1, 1]) windowAt(k, s * (kw / 2 + 0.002), 0.03 + 0.6, kz, (s * Math.PI) / 2, 0.035, 0.075);
  windowAt(k, 0, 0.03 + 0.6, kz - kw / 2 - 0.002, Math.PI, 0.035, 0.075);
  k.box(0.09, 0.15, 0.012, 0, 0.03, kz + kw / 2 + 0.003, C.door, { mat: MAT.PLANK });
  // Gatehouse: two square towers flanking an arched gate with a portcullis.
  for (const s of [-1, 1]) {
    k.box(0.13, 0.48, 0.16, s * 0.13, 0.03, half + 0.01, C.stone, { mat: MAT.STONE }, 0, 0.008);
    k.box(0.15, 0.035, 0.18, s * 0.13, 0.51, half + 0.01, C.stoneDark, { mat: MAT.STONE }, 0, 0.005);
    merlons(k, s * 0.13 - 0.075, half + 0.1, s * 0.13 + 0.075, half + 0.1, 0.545, [0, 1]);
    merlons(k, s * 0.13 + s * 0.075, half - 0.08, s * 0.13 + s * 0.075, half + 0.1, 0.545, [s, 0]);
    k.boxAt(0.014, 0.05, 0.01, [s * 0.13, 0.36, half + 0.093], [0, 0, 0], '#1e1812', { mat: MAT.PLAIN });
  }
  k.box(0.14, 0.14, 0.14, 0, 0.3, half + 0.01, C.stone, { mat: MAT.STONE }, 0, 0.006);
  merlons(k, -0.07, half + 0.08, 0.07, half + 0.08, 0.44, [0, 1]);
  // Arch: dark gate opening with a round head, stone voussoir ring.
  k.boxAt(0.12, 0.2, 0.01, [0, 0.03 + 0.1, half + 0.083], [0, 0, 0], '#1a1410', { mat: MAT.PLAIN });
  const archG = new THREE.CylinderGeometry(0.06, 0.06, 0.01, 14, 1, false, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2);
  k.add(archG, '#1a1410', [0, 0.23, half + 0.083], [0, 0, 0], { mat: MAT.PLAIN });
  const ring = new THREE.TorusGeometry(0.068, 0.014, 4, 12, Math.PI);
  k.add(ring, C.stoneWarm, [0, 0.23, half + 0.088], [0, 0, 0], { mat: MAT.STONE });
  for (let i = 0; i < 5; i++) k.boxAt(0.007, 0.2, 0.007, [-0.048 + i * 0.024, 0.15, half + 0.09], [0, 0, 0], C.iron, { mat: MAT.METAL });
  for (let i = 0; i < 3; i++) k.boxAt(0.11, 0.007, 0.007, [0, 0.09 + i * 0.06, half + 0.09], [0, 0, 0], C.iron, { mat: MAT.METAL });
  banner(k, 0, 0.42, half + 0.09, 0, 0.09, 0.11);
  // Banners hanging on the front curtain walls.
  for (const s of [-1, 1]) banner(k, s * 0.34, 0.03 + wallH - 0.01, half + wallT / 2 + 0.004, 0, 0.07, 0.19);
  for (const s of [-1, 1]) banner(k, s * (half + wallT / 2 + 0.004), 0.03 + wallH - 0.01, 0.0, (s * Math.PI) / 2, 0.07, 0.19);
  // Courtyard: well, supplies, stable lean-to.
  k.cyl(0.045, 0.05, 0.05, 12, -0.27, 0.035, 0.26, C.stone, { mat: MAT.STONE });
  k.cyl(0.036, 0.036, 0.004, 12, -0.27, 0.083, 0.26, '#2a4050', { mat: MAT.GLASS });
  barrel(k, 0.3, 0.035, 0.3);
  barrel(k, 0.33, 0.035, 0.22, 0.03, 0.07);
  crate(k, 0.25, 0.035, 0.34, 0.05, 0.2);
  k.box(0.12, 0.06, 0.07, -0.3, 0.035, -0.32, C.hay, { mat: MAT.THATCH }, 0.2, 0.02);
  return k.build(TIER_SCALE[4]);
}

/** House geometries for one tribe, indexed by level - 1 (1 tent, 2 hut, 3 cottage, 4 manor, 5 castle). */
export function makeHouseGeometries(tribe: Tribe = 0): THREE.BufferGeometry[] {
  return [tent(tribe), hut(tribe), cottage(tribe), manor(tribe), castle(tribe)];
}

/**
 * Low-poly far LOD silhouettes for house tiers 1..5 (~40-200 tris vs 10-30k on high tiers).
 * Keeps identical footprint, height, wall/roof palette and tribe roof/banner accents so distant
 * villages and ocean reflections read identically at a fraction of the triangle count.
 */
export function makeHouseLodGeometries(tribe: Tribe = 0): THREE.BufferGeometry[] {
  const red = tribe === 1;
  const wall = red ? C.stone : C.plaster;
  const wallMat = red ? MAT.STONE : MAT.PLASTER;
  const cottageRoof = red ? C.roofShingle : C.thatch;
  const cottageRoofMat = red ? MAT.SHINGLE : MAT.THATCH;
  const manorRoof = red ? C.roofSlateWarm : C.roofSlate;
  const manorRoofMat = MAT.TILE;

  // Tier 1: tent
  const t1 = new Kit();
  t1.prism(0.36, 0.3, 0.44, -0.04, 0, -0.06, 0, C.canvas, { mat: MAT.CLOTH });
  t1.box(0.37, 0.04, 0.45, -0.04, 0.005, -0.06, C.white, { mat: MAT.CLOTH, tribe: true });
  const g1 = t1.build(TIER_SCALE[0]);

  // Tier 2: hut
  const t2 = new Kit();
  t2.box(0.4, 0.24, 0.36, 0, 0, 0, wall, { mat: wallMat });
  gableRoof(t2, 0, 0.23, 0, 0.4, 0.38, 0.22, { color: cottageRoof, mat: cottageRoofMat, overhang: 0.05, thick: 0.03, trim: false, fill: wall, fillMat: wallMat });
  const g2 = t2.build(TIER_SCALE[1]);

  // Tier 3: cottage
  const t3 = new Kit();
  t3.box(0.56, 0.34, 0.44, 0, 0, 0, wall, { mat: wallMat });
  gableRoof(t3, 0, 0.33, 0, 0.44, 0.58, 0.28, { color: cottageRoof, mat: cottageRoofMat, overhang: 0.05, thick: 0.03, trim: false, fill: wall, fillMat: wallMat });
  t3.box(0.08, 0.2, 0.08, 0.16, 0.45, -0.06, C.stoneDark, { mat: MAT.STONE });
  t3.boxAt(0.68, 0.05, 0.07, [0, 0.635, 0], [0, 0, 0], C.white, { mat: MAT.PLAIN, tribe: true });
  t3.box(0.12, 0.075, 0.02, -0.28, 0.45, 0.2, C.white, { mat: MAT.CLOTH, tribe: true });
  const g3 = t3.build(TIER_SCALE[2]);

  // Tier 4: manor (main hall + cross wing + tower)
  const t4 = new Kit();
  t4.box(0.92, 0.5, 0.5, 0, 0, -0.08, wall, { mat: wallMat });
  gableRoof(t4, 0, 0.49, -0.08, 0.5, 0.94, 0.34, { color: manorRoof, mat: manorRoofMat, overhang: 0.05, thick: 0.035, trim: false, fill: wall, fillMat: wallMat });
  t4.boxAt(1.04, 0.055, 0.08, [0, 0.86, -0.08], [0, 0, 0], C.white, { mat: MAT.PLAIN, tribe: true });
  t4.box(0.42, 0.44, 0.42, -0.26, 0, 0.24, wall, { mat: wallMat });
  gableRoof(t4, -0.26, 0.43, 0.24, 0.42, 0.44, 0.26, { color: manorRoof, mat: manorRoofMat, overhang: 0.04, thick: 0.03, ry: Math.PI / 2, trim: false, fill: wall, fillMat: wallMat });
  t4.boxAt(0.08, 0.05, 0.52, [-0.26, 0.72, 0.24], [0, 0, 0], C.white, { mat: MAT.PLAIN, tribe: true });
  t4.box(0.24, 0.78, 0.24, 0.38, 0, 0.14, C.stone, { mat: MAT.STONE });
  t4.cone(0.19, 0.28, 4, 0.38, 0.78, 0.14, manorRoof, { mat: manorRoofMat });
  t4.box(0.14, 0.2, 0.02, -0.1, 0.32, 0.19, C.white, { mat: MAT.CLOTH, tribe: true });
  const g4 = t4.build(TIER_SCALE[3]);

  // Tier 5: castle (curtain wall + keep + 4 corner towers)
  const t5 = new Kit();
  t5.box(1.24, 0.34, 1.24, 0, 0, 0, C.stone, { mat: MAT.STONE });
  t5.box(0.58, 0.92, 0.54, 0, 0.06, -0.08, C.stoneWarm, { mat: MAT.STONE });
  gableRoof(t5, 0, 0.96, -0.08, 0.54, 0.6, 0.32, { color: manorRoof, mat: manorRoofMat, overhang: 0.04, thick: 0.035, trim: false, fill: C.stoneWarm, fillMat: MAT.STONE });
  for (const [tx, tz] of [[-0.58, -0.58], [0.58, -0.58], [-0.58, 0.58], [0.58, 0.58]] as const) {
    t5.cyl(0.14, 0.15, 0.62, 6, tx, 0, tz, C.stone, { mat: MAT.STONE });
    t5.cone(0.18, 0.26, 6, tx, 0.62, tz, manorRoof, { mat: manorRoofMat });
  }
  t5.box(0.22, 0.14, 0.02, 0.18, 1.18, -0.08, C.white, { mat: MAT.CLOTH, tribe: true });
  t5.box(0.16, 0.26, 0.02, 0, 0.42, 0.21, C.white, { mat: MAT.CLOTH, tribe: true });
  const g5 = t5.build(TIER_SCALE[4]);

  return [g1, g2, g3, g4, g5];
}

/**
 * Villager / Castle Soldier. Origin at the feet, facing +Z, ~0.3 tall. Chunky proportions (big head, broad shoulders)
 * so the silhouette reads from the game camera.
 * - Variant 0: tunic, belt and trousers (settler)
 * - Variant 1: long dress with an apron and a headscarf (settler)
 * - Variant 2: Castle Soldier — steel kettle helmet, breastplate over tribe surcoat, buckler shield & iron spear
 *   (distinct from regular settlers and from the separate Knight mechanic).
 * Tribe-tagged parts take the instance colour; legs/arms carry aSwing for the walk cycle.
 */
export function makeWalkerGeometry(variant = 0, lo = false): THREE.BufferGeometry {
  // `lo`: distance LOD (~1/6 of the triangles): fewer segments, no face details or small trims.
  const k = new Kit();
  const soldier = variant === 2;
  const hip = 0.1, shoulder = 0.19;
  for (const s of [-1, 1]) {
    const legSwing: [number, number] = [s, hip];
    k.add(
      new THREE.CapsuleGeometry(0.019, 0.06, lo ? 1 : 2, lo ? 4 : 6),
      soldier ? '#4c535c' : C.trousers,
      [s * 0.024, 0.055, 0],
      [0, 0, 0],
      { mat: soldier ? MAT.METAL : MAT.CLOTH, swing: legSwing },
    );
    if (!lo) k.box(0.034, 0.024, 0.05, s * 0.024, 0, 0.008, C.boots, { mat: MAT.PLAIN, swing: legSwing }, 0, 0.009);
    const armSwing: [number, number] = [-s, shoulder];
    k.add(
      new THREE.CapsuleGeometry(0.016, 0.06, lo ? 1 : 2, lo ? 4 : 6),
      soldier ? '#7d8691' : C.white,
      [s * 0.064, shoulder - 0.046, 0],
      [0, 0, s * 0.14],
      { mat: soldier ? MAT.METAL : MAT.CLOTH, tribe: !soldier, swing: armSwing },
    );
    if (!lo) k.sphere(0.016, s * 0.071, shoulder - 0.094, 0, soldier ? '#5a5046' : C.skin, { mat: MAT.PLAIN, swing: armSwing }, 6, 4);
    if (soldier) {
      // Shoulder pauldron
      k.sphere(0.024, s * 0.062, shoulder - 0.005, 0, '#96a0ac', { mat: MAT.METAL, swing: armSwing }, lo ? 5 : 8, lo ? 3 : 5);
    }
  }
  if (soldier) {
    // Left arm (-1): round buckler shield with steel rim and tribe-colored centre.
    const shieldSwing: [number, number] = [1, shoulder];
    k.add(
      new THREE.CylinderGeometry(0.062, 0.062, 0.014, lo ? 6 : 10),
      '#8b95a2',
      [-0.088, shoulder - 0.055, 0.03],
      [Math.PI / 2, 0, 0.35],
      { mat: MAT.METAL, swing: shieldSwing },
    );
    k.add(
      new THREE.CylinderGeometry(0.046, 0.046, 0.018, lo ? 6 : 10),
      C.white,
      [-0.09, shoulder - 0.055, 0.032],
      [Math.PI / 2, 0, 0.35],
      { mat: MAT.WOOD, tribe: true, swing: shieldSwing },
    );
    // Right arm (+1): infantry spear held angled forward.
    const spearSwing: [number, number] = [-1, shoulder];
    k.add(
      new THREE.CylinderGeometry(0.006, 0.007, 0.34, lo ? 4 : 6),
      '#6b4a2b',
      [0.078, shoulder + 0.02, 0.045],
      [0.24, 0, -0.08],
      { mat: MAT.WOOD, swing: spearSwing },
    );
    k.add(
      new THREE.ConeGeometry(0.014, 0.062, lo ? 4 : 6),
      '#cfd8e2',
      [0.088, shoulder + 0.21, 0.09],
      [0.24, 0, -0.08],
      { mat: MAT.METAL, swing: spearSwing },
    );
  }
  const prof = (variant === 1
    ? [[0.0, 0.03], [0.066, 0.03], [0.058, 0.08], [0.048, 0.14], [0.054, 0.185], [0.04, 0.205], [0.0, 0.212]]
    : [[0.0, 0.085], [0.054, 0.082], [0.057, 0.1], [0.05, 0.15], [0.056, 0.185], [0.04, 0.205], [0.0, 0.212]]
  ).map(([r, y]) => new THREE.Vector2(r, y));
  const body = new THREE.LatheGeometry(lo ? prof.filter((_, i) => i !== 2 && i !== 4) : prof, lo ? 6 : 10);
  body.scale(soldier ? 1.08 : 1, 1, 0.82);
  k.add(body, C.white, [0, 0, 0], [0, 0, 0], { mat: MAT.CLOTH, tribe: true });
  if (soldier) {
    // Steel breastplate leaving the lower tribe surcoat visible.
    k.box(0.096, 0.088, 0.076, 0, 0.125, 0, '#9aa4b0', { mat: MAT.METAL }, 0, 0.01);
  }
  if (lo) {
    k.sphere(0.042, 0, 0.25, 0.002, C.skin, { mat: MAT.PLAIN }, 6, 4, 1.04);
    if (soldier) {
      // Wide-brimmed kettle helmet
      k.add(new THREE.SphereGeometry(0.048, 6, 3, 0, Math.PI * 2, 0, Math.PI * 0.55), '#959fa9', [0, 0.256, 0], [0, 0, 0], { mat: MAT.METAL });
      k.cyl(0.07, 0.074, 0.012, 6, 0, 0.254, 0, '#85909b', { mat: MAT.METAL });
    } else {
      k.add(new THREE.SphereGeometry(0.046, 6, 3, 0, Math.PI * 2, 0, Math.PI * 0.55), variant === 0 ? C.hair : '#e8dcc0', [0, 0.255, -0.006], [-0.35, 0, 0], { mat: variant === 0 ? MAT.PLAIN : MAT.CLOTH });
    }
    return k.build(1, 0);
  }
  if (soldier) {
    k.cyl(0.056, 0.058, 0.014, 10, 0, 0.12, 0, C.leather, { mat: MAT.PLAIN });
    k.box(0.018, 0.018, 0.005, 0, 0.119, 0.046, '#e2b857', { mat: MAT.METAL });
  } else if (variant === 0) {
    k.cyl(0.052, 0.054, 0.013, 10, 0, 0.12, 0, C.leather, { mat: MAT.PLAIN }).scale(1, 1, 1);
    k.box(0.016, 0.016, 0.004, 0, 0.119, 0.043, '#d8b050', { mat: MAT.METAL });
    k.box(0.022, 0.03, 0.012, 0.045, 0.1, 0.02, C.leather, { mat: MAT.PLAIN }, 0.4, 0.004); // pouch
  } else {
    k.boxAt(0.06, 0.1, 0.006, [0, 0.1, 0.045], [-0.12, 0, 0], '#efe6d0', { mat: MAT.CLOTH }, 0.003); // apron
    k.cyl(0.05, 0.052, 0.01, 10, 0, 0.145, 0, '#efe6d0', { mat: MAT.CLOTH });
  }
  k.cyl(0.014, 0.016, 0.02, 6, 0, 0.2, 0, C.skin, { mat: MAT.PLAIN });
  k.sphere(0.042, 0, 0.25, 0.002, C.skin, { mat: MAT.PLAIN }, 12, 8, 1.04);
  if (soldier) {
    // Infantry kettle helmet with riveted steel brim (distinct from knight visor/plume).
    k.add(new THREE.SphereGeometry(0.048, 12, 5, 0, Math.PI * 2, 0, Math.PI * 0.56), '#9aa4b0', [0, 0.256, 0], [0, 0, 0], { mat: MAT.METAL });
    k.cyl(0.068, 0.075, 0.013, 12, 0, 0.252, 0, '#808b97', { mat: MAT.METAL });
    k.box(0.012, 0.048, 0.012, 0, 0.278, 0, '#b5c0cc', { mat: MAT.METAL });
  } else if (variant === 0) {
    const hair = new THREE.SphereGeometry(0.045, 12, 5, 0, Math.PI * 2, 0, Math.PI * 0.55);
    k.add(hair, C.hair, [0, 0.255, -0.006], [-0.3, 0, 0], { mat: MAT.PLAIN });
  } else {
    const scarf = new THREE.SphereGeometry(0.047, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.6);
    k.add(scarf, '#e8dcc0', [0, 0.252, -0.008], [-0.45, 0, 0], { mat: MAT.CLOTH });
  }
  k.sphere(0.007, 0, 0.248, 0.043, '#d89a78', { mat: MAT.PLAIN }, 4, 3);
  for (const s of [-1, 1]) k.sphere(0.004, s * 0.015, 0.258, 0.039, '#2a1e16', { mat: MAT.PLAIN }, 4, 3);
  return k.build(1, 0);
}

// ---------------------------------------------------------------------------------------------
// Instanced entity layer (houses + walkers + settlement props). worldView calls update() once per frame.
// ---------------------------------------------------------------------------------------------

export interface WalkerVis {
  x: number;
  z: number;
  simX: number;
  simZ: number;
  fromX: number;
  fromZ: number;
  t: number;
  sinceStep: number;
  stepDur: number;
  yaw: number;
  phase: number;
  bob: number;
  seen: number;
}

/**
 * Constant-velocity visual interpolation for tile-stepping walkers (#39).
 * Adapts to the observed inter-step interval so walkers glide continuously across tiles at any game
 * speed (0.25x..20x), on roads, and while marching — instead of lunging and pausing every tile.
 */
export function stepWalkerVisual(v: WalkerVis, targetX: number, targetZ: number, dt: number): void {
  const safeDt = Math.max(0, dt);
  if (v.sinceStep >= 0) v.sinceStep += safeDt;
  if (targetX !== v.simX || targetZ !== v.simZ) {
    const jump = Math.hypot(targetX - v.x, targetZ - v.z);
    if (jump > 3.5) {
      v.x = targetX;
      v.z = targetZ;
      v.fromX = targetX;
      v.fromZ = targetZ;
      v.t = 1;
    } else {
      // Only adapt stepDur after a previous step (ignore initial idle time before first move).
      if (v.sinceStep > 0.04 && v.sinceStep < 3.0) {
        v.stepDur = Math.max(0.06, Math.min(2.0, v.stepDur * 0.65 + v.sinceStep * 0.35));
      }
      v.fromX = v.x;
      v.fromZ = v.z;
      v.t = 0;
    }
    v.simX = targetX;
    v.simZ = targetZ;
    v.sinceStep = 0;
  }

  const segDx = v.simX - v.fromX;
  const segDz = v.simZ - v.fromZ;
  const segLen = Math.hypot(segDx, segDz);
  const segDur = Math.max(0.06, v.stepDur * 0.96);
  const prevX = v.x, prevZ = v.z;
  if (segLen > 1e-4 && v.t < 1) {
    v.t = Math.min(1, v.t + safeDt / segDur);
    v.x = v.fromX + segDx * v.t;
    v.z = v.fromZ + segDz * v.t;
  }
  const moved = Math.hypot(v.x - prevX, v.z - prevZ);
  const moving = segLen > 0.02 && v.t < 0.999;
  if (moving) {
    const desiredYaw = Math.atan2(segDx, segDz);
    let d = desiredYaw - v.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    v.yaw += d * (1 - Math.exp(-safeDt * 12));
  }
  v.phase += moved * 28;
  v.bob += ((moving ? 1 : 0) - v.bob) * (1 - Math.exp(-safeDt * 10));
}

/** Minimal shapes of the sim state this layer reads. */
export interface EntityWorld {
  terrain: { readonly size: number; readonly heights: Float32Array; heightAt(x: number, z: number): number; isFlat(x: number, z: number): boolean };
  houses: readonly { id: number; tribe: 0 | 1; x: number; z: number; level: number }[];
  walkers: readonly { id: number; tribe: 0 | 1; x: number; z: number; strength: number; soldier?: boolean }[];
  swamps?: readonly { x: number; z: number }[];
  /** Burning houses and ruins (#77): stage 1 draws the intact house, 2 the burning shell, 3 the charred ruin. */
  fires?: readonly { id: number; tribe: 0 | 1; x: number; z: number; level: number; stage: number }[];
  ecology?: { readonly size: number; readonly bridges?: Uint8Array; readonly waterSurface?: Float32Array };
}

export interface EntityLayer {
  /**
   * `terrainChanged`: heights changed since the last call (houses are re-placed on the ground).
   * Pass `housesDirty` / `layoutDirty` when driven by sim events to skip per-frame house/prop hashing.
   */
  update(
    world: EntityWorld,
    dt: number,
    ground: (x: number, z: number) => number,
    terrainChanged?: boolean,
    housesDirty?: boolean,
    layoutDirty?: boolean,
  ): void;
  /** Per frame: chunk LOD / distance culling. Returns true if shadow casters changed. */
  updateView(cameraPos: THREE.Vector3): boolean;
  /** Force all visible houses to low-poly LOD (used by the ocean reflection pass). */
  setForceLod(forceLo: boolean): void;
  /** Settlement props (fields, animals, fences, mills...) on/off. */
  setProps(on: boolean): void;
  /** Bumped when shadow-casting instances (houses, static props) change. */
  readonly version: number;
  /** Per tier (index level - 1): top height and footprint half-extent of the tribe-0 house model, world units. */
  readonly tierBounds: readonly { topY: number; radius: number }[];
  /** Contact-shadow skirt footprints per tribe and tier ([tribe][level - 1]), in the house's local frame. */
  readonly skirtFootprints: readonly (readonly SkirtFootprint[])[];
  stats(): Record<string, [number, number, number]>;
  dispose(): void;
}

/** Rotation (radians) a house of this id is drawn with; props lay out in the same frame. */
export function houseYaw(id: number): number {
  return ((id * 7) % 4) * (Math.PI / 2);
}

/** Lowest rendered corner height of the house tile, so nothing floats if the tile is no longer flat. */
export function houseBaseY(x: number, z: number, ground: (x: number, z: number) => number): number {
  const tx = Math.floor(x), tz = Math.floor(z);
  return Math.min(ground(tx, tz), ground(tx + 1, tz), ground(tx, tz + 1), ground(tx + 1, tz + 1));
}

/** Walkers switch to the low-poly villager beyond this distance (world units). */
const WALKER_LOD_DISTANCE = 18;
/** ...and are not drawn at all beyond this (a villager is under ~2 px there at 1080p). */
const WALKER_MAX_DISTANCE = 160;
/** Houses switch to simplified far silhouettes beyond this distance (world units). */
const HOUSE_LOD_DISTANCE = 40;

/** Walker contact blobs are not drawn beyond this (world units); a blob is a few pixels there. */
const WALKER_SKIRT_DISTANCE = 90;
/** Skirt strength multiplier per fire stage 1..3 (stage 3 ruins are lower, so they ground less). */
const FIRE_SKIRT_MUL = [1, 1, 1.1, 0.8];

/**
 * `skirtMaterial`: shared contact-shadow material (worldView passes one that drapes over the height field); without
 * it the layer makes its own, which lies flat at each object's base height.
 */
export function createEntityLayer(scene: THREE.Scene, maxHouses: number, maxWalkers: number, skirtMaterial?: ContactShadowMaterial): EntityLayer {
  const houseMat = makeEntityMaterial('instanced');
  const walkerMat = makeEntityMaterial('walker');
  // houseLayers[tribe][level - 1]; static (re-filled only when houses or terrain change).
  // 32-tile chunks: ten house meshes would otherwise cost many small draws.
  const houseGeos = ([0, 1] as const).map((tribe) => makeHouseGeometries(tribe));
  const houseLodGeos = ([0, 1] as const).map((tribe) => makeHouseLodGeometries(tribe));
  const houseLayers = ([0, 1] as const).map((tribe) =>
    houseGeos[tribe].map((g, i) => new ChunkedInstances(scene, {
      name: `houses-${i + 1}-${tribe ? 'red' : 'blue'}`,
      geometry: g,
      lodGeometry: houseLodGeos[tribe][i],
      lodDistance: HOUSE_LOD_DISTANCE,
      material: houseMat,
      chunk: 32,
    })),
  );
  // Fire stages (#77): burning shells (stage 2) and charred ruins (stage 3) reuse each tier's geometry with the
  // charred materials. The cut-out heights come from the group's userData.topY (see fireLook.ts). Ruins cast no
  // shadow: the shadow pass would not see their cut-outs.
  const burnMats = [makeCharredMaterial(2), makeCharredMaterial(3)] as const;
  const fireLayers = ([0, 1] as const).map((stage) => ([0, 1] as const).map((tribe) =>
    houseGeos[tribe].map((g, i) => {
      if (!g.boundingBox) g.computeBoundingBox();
      const l = new ChunkedInstances(scene, {
        name: `houses-${stage === 0 ? 'burning' : 'ruin'}-${i + 1}-${tribe ? 'red' : 'blue'}`,
        geometry: g,
        lodGeometry: houseLodGeos[tribe][i],
        lodDistance: HOUSE_LOD_DISTANCE,
        material: burnMats[stage],
        chunk: 32,
        castShadow: stage === 0,
      });
      l.group.userData.topY = g.boundingBox!.max.y;
      return l;
    })));
  const allFireLayers = fireLayers.flat(2);
  const tierBounds = houseGeos[0].map((g) => {
    if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox!;
    return { topY: b.max.y, radius: Math.max(-b.min.x, b.max.x, -b.min.z, b.max.z) };
  });
  const WV = 3; // walker variants: 0..1 settlers, 2 castle soldier
  const walkerGeos = Array.from({ length: WV }, (_, v) => [makeWalkerGeometry(v), makeWalkerGeometry(v, true)]);
  // Walkers don't cast shadows: they are tiny, move every frame (which would force a shadow-map
  // re-render each frame) and the AO pass already grounds them.
  const walkerLayers = walkerGeos.map(([hi, lo], v) => new ChunkedInstances(scene, {
    name: `walkers-${v}`, geometry: hi, lodGeometry: lo, lodDistance: WALKER_LOD_DISTANCE, maxDistance: WALKER_MAX_DISTANCE,
    // aWalk = [phase, amount, tribe, 0]; no instanceColor so walkers stay within WebGPU's vertex-buffer limit.
    material: walkerMat, chunk: 16, castShadow: false, dynamic: true, color: false, extras: { aWalk: 4 },
  }));
  const props = createPropsLayer(scene, houseMat, houseMat);
  // Contact-shadow skirts (#103): one static layer for houses, ruins and yard props (rebuilt with them), and one
  // dynamic layer of round blobs under walkers. 32-tile chunks keep the extra draws to a handful.
  const ownSkirtMat = skirtMaterial ? null : createContactShadowMaterial();
  const skirtMat = skirtMaterial ?? ownSkirtMat!;
  const skirtFootprints = houseGeos.map((geos) => geos.map((g, i) => {
    if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox!;
    return houseSkirtFootprint(i + 1, { minX: b.min.x, maxX: b.max.x, minZ: b.min.z, maxZ: b.max.z });
  }));
  const staticSkirts = new ContactSkirts(scene, { name: 'skirts-houses', material: skirtMat, segments: 6, chunk: 32 });
  const walkerSkirts = new ContactSkirts(scene, {
    name: 'skirts-walkers', material: skirtMat, segments: 1, chunk: 32, maxDistance: WALKER_SKIRT_DISTANCE, dynamic: true,
  });
  const walkerShape: SkirtShape = [WALKER_SKIRT[1], 1, 0.8, 0];
  const propShapes = {} as Record<SkirtPropKind, SkirtShape>;
  for (const [k, v] of Object.entries(PROP_SKIRTS) as [SkirtPropKind, (typeof PROP_SKIRTS)[SkirtPropKind]][]) propShapes[k] = [v[2], v[3], v[4], v[5]];
  let skirtsDirty = true;
  const allHouseLayers = [...houseLayers[0], ...houseLayers[1], ...allFireLayers];
  const allLayers = [...allHouseLayers, ...walkerLayers];

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const walkExtra = new Float32Array(4);
  const perVariant = new Int32Array(WV);
  const vis = new Map<number, WalkerVis>();
  let frame = 0;
  let time = 0;
  let size = -1;
  let houseKey = -1;
  let version = 0;
  const warned = { houses: false, walkers: false };

  function putWalker(x: number, y: number, z: number, yaw: number, sc: number, tribe: 0 | 1, phase: number, amount: number, variant: number, groundAt: number, skirt = true): void {
    const v = variant % WV;
    if (perVariant[v] >= maxWalkers) return;
    perVariant[v]++;
    const r = WALKER_SKIRT[0] * sc;
    if (skirt) walkerSkirts.add(x, groundAt, z, 0, r, r, walkerShape);
    p.set(x, y, z);
    q.setFromAxisAngle(up, yaw);
    s.set(sc, sc, sc);
    m4.compose(p, q, s);
    walkExtra[0] = phase;
    walkExtra[1] = amount;
    walkExtra[2] = tribe;
    walkerLayers[v].push(m4.elements, undefined, walkExtra, sc);
  }

  function houseStateKey(world: EntityWorld, hc: number): number {
    let k = Math.imul(hc + 1, 2654435761);
    for (let i = 0; i < hc; i++) {
      const h = world.houses[i];
      k = Math.imul(k ^ (h.id * 31 + Math.round(h.x * 64) * 73856093 + Math.round(h.z * 64) * 19349663 + Math.round(h.level) * 83492791 + h.tribe * 7), 16777619);
    }
    for (const f of world.fires ?? []) k = Math.imul(k ^ (f.id * 131 + f.stage * 7919 + Math.round(f.x * 64) * 73856093 + Math.round(f.z * 64) * 19349663), 16777619);
    return k >>> 0;
  }

  function update(
    world: EntityWorld,
    dt: number,
    ground: (x: number, z: number) => number,
    terrainChanged = false,
    housesDirty?: boolean,
    layoutDirty?: boolean,
  ): void {
    frame++;
    time += dt;
    if (world.terrain.size !== size) {
      size = world.terrain.size;
      for (const l of allLayers) l.setMapSize(size);
      staticSkirts.setMapSize(size);
      walkerSkirts.setMapSize(size);
      houseKey = -1;
    }
    if (world.houses.length > maxHouses && !warned.houses) {
      warned.houses = true;
      console.warn(`[render] ${world.houses.length} houses exceeds render cap ${maxHouses}; extra houses are not drawn.`);
    }
    const hc = Math.min(world.houses.length, maxHouses);
    let rebuildHouses = false;
    if (housesDirty !== undefined) {
      rebuildHouses = housesDirty || terrainChanged || houseKey === -1;
      if (rebuildHouses) houseKey = 0;
    } else {
      const hk = houseStateKey(world, hc);
      if (hk !== houseKey || terrainChanged) {
        houseKey = hk;
        rebuildHouses = true;
      }
    }
    if (rebuildHouses) {
      for (const l of allHouseLayers) l.begin();
      for (let i = 0; i < hc; i++) {
        const h = world.houses[i];
        const li = Math.min(4, Math.max(0, Math.round(h.level) - 1));
        const tribe = h.tribe === 1 ? 1 : 0;
        p.set(h.x, houseBaseY(h.x, h.z, ground), h.z);
        q.setFromAxisAngle(up, houseYaw(h.id));
        s.set(1, 1, 1);
        m4.compose(p, q, s);
        houseLayers[tribe][li].push(m4.elements, TRIBE_COLORS[h.tribe]);
      }
      for (const f of world.fires ?? []) {
        if (f.level < 1) continue; // forest fires have no building
        const li = Math.min(4, Math.max(0, Math.round(f.level) - 1));
        const tribe = f.tribe === 1 ? 1 : 0;
        p.set(f.x, houseBaseY(f.x, f.z, ground), f.z);
        q.setFromAxisAngle(up, houseYaw(f.id));
        s.set(1, 1, 1);
        m4.compose(p, q, s);
        const layer = f.stage <= 1 ? houseLayers[tribe][li] : fireLayers[f.stage === 2 ? 0 : 1][tribe][li];
        layer.push(m4.elements, TRIBE_COLORS[tribe]);
      }
      for (const l of allHouseLayers) l.end();
      version++;
    }

    const propsRebuilt = props.update(world, time, ground, layoutDirty);
    if (propsRebuilt) version++;
    if (rebuildHouses || propsRebuilt || skirtsDirty) {
      skirtsDirty = false;
      rebuildStaticSkirts(world, hc, ground);
    }

    if (world.walkers.length > maxWalkers && !warned.walkers) {
      warned.walkers = true;
      console.warn(`[render] ${world.walkers.length} walkers exceeds render cap ${maxWalkers}; extra walkers are not drawn.`);
    }
    perVariant.fill(0);
    for (const l of walkerLayers) l.begin();
    walkerSkirts.begin();
    // Constant-velocity interpolation paced by each walker's sim step cadence (#39),
    // routing Level 5 Castle soldiers to variant 2 (#41).
    const wc = Math.min(world.walkers.length, maxWalkers);
    for (let i = 0; i < wc; i++) {
      const w = world.walkers[i];
      let v = vis.get(w.id);
      if (!v) {
        v = {
          x: w.x, z: w.z, simX: w.x, simZ: w.z, fromX: w.x, fromZ: w.z,
          t: 1, sinceStep: -1, stepDur: 1.35,
          yaw: (w.id * 2.39996) % (Math.PI * 2), phase: w.id * 1.7, bob: 0, seen: frame,
        };
        vis.set(w.id, v);
      }
      v.seen = frame;
      stepWalkerVisual(v, w.x, w.z, dt);
      const sc = 1.0 + Math.min(0.24, Math.max(0, w.strength) * 0.025);
      const bobY = Math.abs(Math.sin(v.phase)) * 0.012 * v.bob;
      const variant = w.soldier ? 2 : (w.id & 1);
      const gy = ground(v.x, v.z);
      let wy = gy;
      const eco = world.ecology;
      if (eco?.bridges) {
        const btx = Math.floor(v.x), btz = Math.floor(v.z);
        if (btx >= 0 && btz >= 0 && btx < eco.size && btz < eco.size) {
          const bti = btz * eco.size + btx;
          const axis = eco.bridges[bti]!;
          if (axis === 1 || axis === 2) {
            const ws = eco.waterSurface?.[bti];
            const base = ws !== undefined && Number.isFinite(ws) ? Math.max(wy + 0.02, ws - 0.03) : wy + 0.04;
            const frac = axis === 1 ? (v.x - btx) : (v.z - btz);
            const arch = Math.sin(Math.max(0, Math.min(1, frac)) * Math.PI) * 0.14;
            wy = Math.max(wy, base + 0.05 + arch);
          }
        }
      }
      // On a bridge deck there is no ground to darken: the skirt would drape onto the bank or bed below (review on #113).
      putWalker(v.x, wy + bobY, v.z, v.yaw, sc, w.tribe, v.phase, v.bob, variant, wy, wy <= gy + 1e-3);
    }
    if (vis.size > wc) for (const [id, v] of vis) if (v.seen !== frame) vis.delete(id);

    // Decorative villagers doing chores around their houses (from the props layout).
    const vs = props.villagers;
    for (let i = 0; i < vs.length; i++) {
      const c = vs[i];
      const len = Math.hypot(c.bx - c.ax, c.bz - c.az);
      const walkT = len / c.speed;
      const period = 2 * (walkT + c.pause);
      let tt = (time + c.phase * period) % period;
      let fx = c.ax, fz = c.az, tx = c.bx, tz = c.bz;
      if (tt >= walkT + c.pause) {
        tt -= walkT + c.pause;
        fx = c.bx; fz = c.bz; tx = c.ax; tz = c.az;
      }
      const moving = tt < walkT;
      const f = moving ? tt / walkT : 1;
      const x = fx + (tx - fx) * f, z = fz + (tz - fz) * f;
      const yaw = moving ? Math.atan2(tx - fx, tz - fz) : Math.atan2(c.lookX - x, c.lookZ - z);
      const phase = moving ? (f * len) * 36 : 0;
      const bobY = moving ? Math.abs(Math.sin(phase)) * 0.012 : 0;
      const cy = ground(x, z);
      putWalker(x, cy + bobY, z, yaw, 1, c.tribe, phase, moving ? 1 : 0, c.variant & 1, cy);
    }

    for (const l of walkerLayers) l.end();
    walkerSkirts.end();
  }

  /** Skirts under houses (every tier), burning shells, ruins and yard props; follows every house/prop rebuild. */
  function rebuildStaticSkirts(world: EntityWorld, hc: number, ground: (x: number, z: number) => number): void {
    staticSkirts.begin();
    for (let i = 0; i < hc; i++) {
      const h = world.houses[i];
      const li = Math.min(4, Math.max(0, Math.round(h.level) - 1));
      staticSkirts.addFootprint(h.x, houseBaseY(h.x, h.z, ground), h.z, houseYaw(h.id), skirtFootprints[h.tribe === 1 ? 1 : 0][li]);
    }
    for (const f of world.fires ?? []) {
      if (f.level < 1) continue;
      const li = Math.min(4, Math.max(0, Math.round(f.level) - 1));
      const mul = FIRE_SKIRT_MUL[Math.min(3, Math.max(1, f.stage))];
      staticSkirts.addFootprint(f.x, houseBaseY(f.x, f.z, ground), f.z, houseYaw(f.id), skirtFootprints[f.tribe === 1 ? 1 : 0][li], mul);
    }
    if (props.enabled) {
      for (const pr of props.placements) {
        const k = pr.kind as SkirtPropKind;
        const def = PROP_SKIRTS[k];
        if (!def) continue; // fields are flat
        staticSkirts.add(pr.x, ground(pr.x, pr.z), pr.z, pr.rot, def[0], def[1], propShapes[k]);
      }
    }
    staticSkirts.end();
  }

  function updateView(cam: THREE.Vector3): boolean {
    let changed = false;
    for (const l of allLayers) if (l.updateView(cam)) changed = true;
    if (props.updateView(cam)) changed = true;
    staticSkirts.updateView(cam);
    walkerSkirts.updateView(cam);
    return changed;
  }

  function setForceLod(forceLo: boolean): void {
    for (const l of allHouseLayers) l.setForceLod(forceLo);
  }

  function stats(): Record<string, [number, number, number]> {
    const out: Record<string, [number, number, number]> = {};
    houseLayers.forEach((ls, t) => ls.forEach((l, i) => (out[`house${i + 1}-${t}`] = l.stats())));
    fireLayers.forEach((st, k) => st.forEach((ls, t) => ls.forEach((l, i) => (out[`house${k ? 'Ruin' : 'Burning'}${i + 1}-${t}`] = l.stats()))));
    walkerLayers.forEach((l, v) => (out[`walker${v}`] = l.stats()));
    out.skirtsStatic = staticSkirts.stats();
    out.skirtsWalkers = walkerSkirts.stats();
    return out;
  }

  function dispose(): void {
    props.dispose();
    staticSkirts.dispose();
    walkerSkirts.dispose();
    ownSkirtMat?.dispose();
    for (const l of allLayers) l.dispose();
    for (const g of [...houseGeos[0], ...houseGeos[1], ...houseLodGeos[0], ...houseLodGeos[1], ...walkerGeos.flat()]) g.dispose();
    houseMat.dispose();
    walkerMat.dispose();
    for (const m of burnMats) m.dispose();
  }

  return {
    update, updateView, setForceLod, stats, dispose,
    setProps: (on) => {
      if (on !== props.enabled) skirtsDirty = true;
      props.setEnabled(on);
    },
    get version() { return version; },
    tierBounds,
    skirtFootprints,
  };
}
