// Charred house looks for the fire stages (#77): the regular entity material with the house cut open, blackened and
// glowing. Stage 2 (fully engulfed) burns the roof away to its rafters and lights the windows and cracks; stage 3
// (smoldering ruin) keeps jagged wall stubs, a few standing corners or chimneys, and glowing embers along the breaks.
// Every house tier and tribe style gets the same treatment from its own geometry, so no extra models are needed.
import * as THREE from 'three';
import type { MeshStandardNodeMaterial, Node } from 'three/webgpu';
import {
  abs, dot, float, floor, fract, instanceColor, max, mix, mx_noise_float, positionGeometry, select, sin, smoothstep, time, uniform, vec2, vec3,
} from 'three/tsl';
import { makeEntityMaterial } from './propsKit';

/** Charcoal and ember colours (linear). */
const CHAR = new THREE.Color('#141110');
const EMBER = new THREE.Color('#ff6a1c');

/**
 * Entity material for burning (stage 2) or ruined (stage 3) houses. Cut heights are relative to the house's top,
 * read per mesh from `object.parent.userData.topY` (the ChunkedInstances group of one tier), so one material serves
 * every tier. Double-sided so the cut walls show their charred inside. Uses alphaTest cut-outs, not blending, so it
 * stays an opaque material for GTAO and TRAA.
 */
export function makeCharredMaterial(stage: 2 | 3): MeshStandardNodeMaterial {
  const mat = makeEntityMaterial('instanced');
  mat.name = stage === 2 ? 'house-burning' : 'house-ruin';
  mat.side = THREE.DoubleSide;
  mat.alphaTest = 0.5;
  const topY = uniform(1).onObjectUpdate(({ object }) => Math.max(0.05, (object?.parent?.userData.topY as number | undefined) ?? 1));
  const baseColor = mat.colorNode as Node<'vec3'>;
  const baseEmit = mat.emissiveNode as Node<'vec3'>;
  const p = positionGeometry; // raw model coords: positionLocal already includes the instance matrix
  const h = p.y.div(topY); // 0 at the base, 1 at the top of the tier
  const n = mx_noise_float(p.mul(7.0)); // about -1..1, coarse breakup
  const fine = mx_noise_float(p.mul(23.0).add(vec3(3.1, 0, 1.7)));
  const flick = float(0.75).add(sin(time.mul(9.0).add(p.x.mul(13.0)).add(p.z.mul(7.0))).mul(0.15))
    .add(sin(time.mul(23.0).add(p.y.mul(17.0))).mul(0.1));
  // setupDiffuseColor multiplies colorNode by the tribe tint (instanceColor) afterwards; colours mixed in here are
  // divided by it first so charcoal and ash stay neutral (baseColor is already divided, see makeEntityMaterial).
  const safeTint = select(dot(instanceColor, vec3(1.0)).greaterThan(1e-4), max(instanceColor, vec3(1e-4)), vec3(1.0));
  const charC = vec3(CHAR.r, CHAR.g, CHAR.b).div(safeTint);
  const emberC = vec3(EMBER.r, EMBER.g, EMBER.b);

  if (stage === 2) {
    // Roof burns away above ~60% height except along rafters (thin stripes across the local x axis).
    const rafter = smoothstep(0.82, 0.9, fract(p.x.mul(5.0).add(0.5)));
    const holes = h.greaterThan(float(0.58).add(n.mul(0.08))).and(n.greaterThan(-0.25)).and(rafter.lessThan(0.5));
    mat.opacityNode = select(holes, float(0), float(1));
    const charAmt = smoothstep(0.1, 0.75, h.add(n.mul(0.3))).mul(0.85).add(0.12);
    mat.colorNode = mix(baseColor, charC, charAmt);
    // Glowing cracks over the charred walls, brightest high up, plus the windows burning bright.
    const cracks = smoothstep(0.09, 0.0, abs(fine)).mul(smoothstep(0.3, 0.75, charAmt));
    mat.emissiveNode = baseEmit.mul(2.6).add(emberC.mul(cracks.mul(1.8).mul(flick)));
    return mat;
  }

  // Ruin: jagged wall stubs at 18-38% of the height; on a coarse grid a few cells stand taller (corners, chimneys).
  const cell = floor(vec2(p.x, p.z).mul(3.2));
  const pick = fract(sin(cell.x.mul(127.1).add(cell.y.mul(311.7))).mul(43758.5453));
  const pillar = pick.greaterThan(0.84);
  const cut = select(pillar, float(0.62).add(n.mul(0.1)), float(0.27).add(n.mul(0.1)));
  mat.opacityNode = select(h.greaterThan(cut), float(0), float(1));
  const ash = smoothstep(0.3, 0.9, fine.mul(0.5).add(0.5)).mul(0.18);
  mat.colorNode = mix(mix(baseColor.mul(0.55), charC, 0.82), vec3(0.32, 0.3, 0.28).div(safeTint), ash);
  // Embers glow along the broken tops and in low cracks near the ground.
  const edge = smoothstep(0.07, 0.0, cut.sub(h));
  const low = smoothstep(0.12, 0.0, h).mul(smoothstep(0.25, 0.6, fine));
  const glow = max(edge.mul(smoothstep(-0.2, 0.4, fine)), low);
  mat.emissiveNode = emberC.mul(glow.mul(1.6).mul(flick));
  mat.roughnessNode = float(0.95);
  return mat;
}
