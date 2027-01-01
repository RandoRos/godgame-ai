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
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn, attribute, cameraPosition, clamp, dot, float, floor, fract, length, max, min, mix, normalWorldGeometry, normalize, positionWorld,
  pow, reference, reflect, smoothstep, sqrt, step, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { overlayMRT } from './sceneNormals';
import { makeFoamTexture, makeWaterNormalTexture } from './oceanTextures';
import { makeSprayAtlas } from './tsunamiTextures';
import { DEFAULT_LOOK, seaWaterPalette, type LookSettings } from './look';
import type { FreshwaterLightUniforms } from './freshwater';
import type { RenderSettings } from './settings';
import type { Terrain } from '../sim/types';
import {
  CREST_HALF_W, FRONT_JITTER, GRID_DV, GRID_HALF_W, GRID_NU_MAX, GRID_NV, SEA_Y, buildWaveField, createWaveField,
  crestHeightAt, crestTaper, crestU, firstTileAt, fxPhase, gridX, gridZ, hash2, sampleWater, waterBase, waveClock,
  type TsunamiFxSource, type WaveClock, type WaveField,
} from './tsunamiFxLogic';

/** Waves drawn at once; a fourth simultaneous wave takes the slot of the oldest. */
export const MAX_WAVES = 3;
/** Spray sprites shared by all waves. */
export const MAX_SPRAY = 1024;

export interface TsunamiFxStats { waves: number; spray: number; draws: number }

export interface TsunamiLayer {
  /**
   * Sync with the sim's waves. `tick` = world.tick, `alpha` = 0..1 fraction of the next tick elapsed (render
   * interpolation). `terrainChanged` rebuilds the ground under active waves (e.g. an Earthquake mid-wave).
   */
  update(
    waves: readonly TsunamiFxSource[] | undefined, tick: number, alpha: number, terrain: Terrain,
    ground: (x: number, z: number) => number, camera: THREE.Camera, terrainChanged: boolean,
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
  const aTsu = attribute('aTsu', 'vec4'); // x foam, y wet, z water height, w edge alpha (cover x taper)
  const aFlow = attribute('aFlow', 'vec4'); // xy flow dir (signed: inland or draining), z crest translucency, w sea
  const sheetShade = Fn(() => {
    const P = positionWorld;
    const toCam = cameraPosition.sub(P);
    const V = toCam.div(max(length(toCam), 1e-4));
    const foamA = aTsu.x, wet = aTsu.y, h = aTsu.z, edge = aTsu.w;
    const crest = aFlow.z, sea = aFlow.w;
    const land = float(1.0).sub(sea);
    const dir = normalize(vec2(aFlow.x, aFlow.y).add(vec2(1e-4, 0.0)));
    const across = vec2(dir.y.negate(), dir.x);
    const t = uTime;
    const Ng = normalize(normalWorldGeometry); // unflipped: DoubleSide would turn the back-facing grid upside down
    // Cascade: land water on a steep slope (a terrace step or a sea cliff the flood pours over), not the rising face.
    const fall = land.mul(smoothstep(0.8, 0.4, Ng.y)).mul(float(1.0).sub(smoothstep(0.05, 0.3, crest)));
    // Flow-map advection along the wave (two cross-faded phases), fast and churning.
    const ph0 = fract(t.mul(0.55));
    const ph1 = fract(ph0.add(0.5));
    const w0 = float(1.0).sub(ph0.mul(2.0).sub(1.0).abs());
    const w1 = float(1.0).sub(w0);
    const vel = dir.mul(2.4);
    // Steep faces (crest, cliff surges) shift the pattern with height so it doesn't smear into vertical streaks.
    // Rotated off the tile grid so the texture repeats never line up with the tile-aligned flood outline.
    const Pg = P.xz.add(dir.mul(P.y.mul(0.9)));
    const Pf = vec2(Pg.x.mul(0.883).sub(Pg.y.mul(0.469)), Pg.x.mul(0.469).add(Pg.y.mul(0.883)));
    const q0 = Pf.sub(vel.mul(ph0));
    const q1 = Pf.sub(vel.mul(ph1)).add(vec2(0.37, 0.61));
    const nrm = (p: Node<'vec2'>) => {
      const n = normalNode.sample(p).xyz.mul(2.0).sub(1.0);
      return n.xy.div(max(n.z, 0.25));
    };
    const sT = nrm(q0.mul(0.29)).mul(w0).add(nrm(q1.mul(0.29)).mul(w1)).mul(0.6)
      .add(nrm(q0.mul(0.67).add(0.3)).mul(w0).add(nrm(q1.mul(0.67).add(0.3)).mul(w1)).mul(0.4))
      .mul(float(0.13).add(foamA.mul(0.2)).add(sea.mul(0.06)).add(land.mul(0.2)));
    const pw = across.mul(sT.x).add(dir.mul(sT.y));
    const N = normalize(Ng.add(vec3(pw.x, 0.0, pw.y)));
    const NdV = clamp(dot(N, V), 0.04, 1.0);
    // Turbulent land water scatters more than it mirrors: a weaker sky reflection than the smooth sea face.
    const F = float(0.02).add(pow(float(1.0).sub(NdV), 5.0).mul(0.98)).mul(mix(float(1.0), float(0.45), land));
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

    // Body. Sea swell: deep teal at the foot of the face, bright turquoise where the face thins under the lip.
    // Land: clear turquoise over the ground, deepening a little where it runs deep, a trace of silt.
    const silt = lin(vec3(0.36, 0.44, 0.32)).mul(0.7);
    const seaBody = mix(uDeep.mul(0.75), mix(uDeep, uShallow, 0.55), crest);
    const landBody = mix(mix(uShallow.mul(1.08), silt, 0.1), uDeep, smoothstep(0.1, 1.2, h).mul(0.6));
    const body = mix(landBody, seaBody, sea);
    // At sea the sheet only shows where it stands clear of the ocean surface; on land even a film shows.
    // Ragged edges: break the tile-aligned outline of the flooded band with two scales of noise, and froth it.
    const brkE = foamNode.sample(P.xz.mul(0.13)).g.mul(0.6).add(foamNode.sample(P.xz.mul(0.47).add(0.3)).g.mul(0.4));
    // A third, broad scale (~15 tiles) pushes the outline in and out by more than a tile, strongest at the edge
    // itself so the band's core never gets holes.
    const brkL = foamNode.sample(P.xz.mul(0.065).add(0.71)).g;
    const edgeN = smoothstep(0.3, 0.45, edge.add(brkE.sub(0.5).mul(1.5)).add(brkL.sub(0.5).mul(float(1.0).sub(edge).mul(1.6))));
    // Shallow land water breaks into puddles as it drains (noise threshold on the depth).
    const pn = foamNode.sample(P.xz.mul(0.31).add(0.11)).g;
    const landVis = smoothstep(pn.mul(0.06).add(0.004), pn.mul(0.06).add(0.03), h);
    const waterVis = mix(landVis, smoothstep(0.05, 0.45, h), sea).mul(edgeN);
    const opac = mix(
      mix(float(0.3), float(0.7), smoothstep(0.03, 0.6, h)).add(fall.mul(0.3)),
      mix(float(0.86), float(0.97), smoothstep(0.1, 1.2, h)),
      sea,
    );
    // Sun through the thin rising face: the bright green-turquoise band under the lip.
    const back = pow(max(dot(V.negate(), Ld), 0.0), 2.0);
    const trans = uSub.mul(sunIrr.add(ambient.mul(0.4))).mul(crest.mul(crest)).mul(float(0.6).add(back.mul(1.2)));
    const colW = body.mul(lit).mul(float(1.0).sub(F)).add(reflSky.mul(F)).add(spec).add(trans.mul(0.5));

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
    const cov = clamp(max(max(mix(min(foamA.mul(1.8), float(0.86)), foamA, sea), rim.mul(smoothstep(0.005, 0.05, h))), fall.mul(0.7)).mul(uFoamAmt), 0.0, 1.0);
    const foam = max(smoothstep(float(1.0).sub(cov), float(1.0).sub(cov).add(0.14), pat), smoothstep(0.93, 1.0, cov)).mul(smoothstep(0.0, 0.08, cov))
      .mul(max(waterVis, wet.mul(0.9)));
    // Streaks of white water sliding down the wave face under the lip, and down cascades.
    const tanF = normalize(vec2(Ng.z.negate(), Ng.x).add(vec2(1e-4, 0.0)));
    const streak = foamNode.sample(vec2(dot(P.xz, across).mul(1.6), P.y.mul(0.5).sub(t.mul(0.5)))).g;
    const faceFoam = crest.mul(smoothstep(0.58, 0.8, streak)).mul(0.45).mul(waterVis);
    const fallPat = foamNode.sample(vec2(dot(P.xz, tanF).mul(2.4), P.y.mul(0.42).add(t.mul(1.1)))).r;
    const fallFoam = fall.mul(smoothstep(0.15, 0.55, fallPat.add(0.25))).mul(waterVis).mul(uFoamAmt);
    // Churned streaks always present in the land body, drawn out along the flow, thinning in shallow water.
    const landStreak = land.mul(smoothstep(0.6, 0.82, str.mul(0.75).add(strN.mul(0.45)))).mul(smoothstep(0.02, 0.25, h))
      .mul(0.75).mul(waterVis).mul(uFoamAmt);
    const foamAll = clamp(max(max(max(foam, faceFoam), fallFoam), landStreak), 0.0, 1.0);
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
    const wn = foamNode.sample(P.xz.mul(0.083).add(0.5)).g;
    const wetEdge = smoothstep(0.3, 0.75, edge.add(wn.sub(0.5).mul(1.1)).add(brkE.sub(0.5).mul(0.5)));
    const wetA = wet.mul(0.5).mul(float(0.55).add(wn.mul(0.6))).mul(float(1.0).sub(a1)).mul(wetEdge);
    const wetCol = lin(vec3(0.1, 0.095, 0.07)).mul(lit).mul(0.25).add(spec.mul(0.15));
    const col = col1.add(wetCol.mul(wetA));
    const alpha = clamp(a1.add(wetA), 0.0, 1.0);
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
    slots.push({ wave: null, field: createWaveField(), mesh, pos, nrm, tsu, flow, attrs, seen: -1 });
  }

  // ---- Spray material ----------------------------------------------------------------------------------------------
  // aSpray: x alpha, y atlas cell + seed (integer part = cell 0..3, fraction = seed), z age 0..1, w lift (sunlit top).
  const aSpray = attribute('aSpray', 'vec4');
  const sprayAtlas = makeSprayAtlas(256, 44);
  const atlasNode = texture(sprayAtlas);
  const sprayShade = Fn(() => {
    const cell = floor(aSpray.y);
    const seed = fract(aSpray.y);
    const u0 = uv();
    // Mirror half the sprites so the four cells don't repeat visibly.
    const ux = mix(u0.x, float(1.0).sub(u0.x), step(0.5, seed));
    const cx = cell.sub(floor(cell.mul(0.5)).mul(2.0)), cy = floor(cell.mul(0.5));
    const at = atlasNode.sample(vec2(cx.add(ux), cy.add(float(1.0).sub(u0.y))).mul(0.5));
    const age = aSpray.z;
    // Sharp clumps that erode into droplets as they age (threshold climbs with age), not soft fading puffs.
    const thr = age.mul(age).mul(0.75);
    const a = smoothstep(thr, thr.add(0.22), at.a).mul(aSpray.x);
    const Ld = normalize(uSunDir);
    const sunIrr = uSunColor.mul(max(Ld.y, 0.0)).mul(0.3183);
    const ambient = mix(uZenith, uHorizon, 0.45).mul(0.9);
    // Thick cores read slightly grey-blue (self-shadowed), thin droplets and the top catch the sun.
    const shade = mix(float(1.0), float(0.72), at.r.mul(float(1.0).sub(aSpray.w.mul(0.5))));
    const tint = mix(vec3(0.78, 0.88, 0.93), vec3(0.96, 0.98, 1.0), float(1.0).sub(at.r).mul(0.6).add(aSpray.w.mul(0.4)));
    const col = tint.mul(sunIrr.mul(float(0.6).add(aSpray.w.mul(0.3))).add(ambient)).mul(shade);
    return vec4(col, clamp(a, 0.0, 1.0));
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

  let tileTick = new Float32Array(0), tileD = new Float32Array(0);
  const sample = new Float32Array(6);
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
  const camR = new THREE.Vector3(), camU = new THREE.Vector3(), camB = new THREE.Vector3();

  function assign(w: TsunamiFxSource, terrain: Terrain, ground: (x: number, z: number) => number, tick: number): void {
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
        sampleWater(clock, f.arrival[k]! - (sea ? 0 : f.jit[k]! * FRONT_JITTER), f.d[k]!, f.cover[k]!, sea, f.taper[k]!, f.ground[k]!, sample, f.shore[k]!, f.burst[k]!);
        const base = waterBase(f.ground[k]!, sea);
        // At cliff faces the sheet is cut (edge alpha 0); sink it onto the ground there as well, so the cut never shows
        // as a raised glass slab edge over a terrace step.
        const fl = f.flat[k]!;
        sample[0] = sample[0]! * fl;
        const fwd = sample[1]! * fl;
        pos[k * 3] = gridX(fr, i, j) + fr.dx * fwd;
        // Dry land (no water at all): tuck the vertex under the sea surface, so triangles from the sea to a dry cliff
        // fold into the rock instead of standing up its face as foam fins.
        pos[k * 3 + 1] = !sea && f.cover[k]! <= 0 ? SEA_Y - 0.08 : base + sample[0]! + (sea ? 0 : fwd * 0.25);
        pos[k * 3 + 2] = gridZ(fr, i, j) + fr.dz * fwd;
        tsu[k * 4] = sample[2]!;
        tsu[k * 4 + 1] = sample[3]!;
        tsu[k * 4 + 2] = sample[0]!;
        tsu[k * 4 + 3] = (sea ? f.taper[k]! : f.cover[k]! * sideFade[j]!) * fl;
        const sg = sample[5]!;
        flow[k * 4] = fr.dx * sg;
        flow[k * 4 + 1] = fr.dz * sg;
        flow[k * 4 + 2] = sample[4]!;
        flow[k * 4 + 3] = sea ? 1 : 0;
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
        // n = v x u points up for (u along dir, v across = dir rotated +90°).
        let nx = vy * uz - vz * uy, ny = vz * ux - vx * uz, nz = vx * uy - vy * ux;
        if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
        const l = Math.hypot(nx, ny, nz) || 1;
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
    alpha: number, cell: number, seed: number, age: number, lift: number,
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
    sprayData[a] = alpha; sprayData[a + 1] = cell + seed * 0.998; sprayData[a + 2] = age; sprayData[a + 3] = lift;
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
  const curlAt = (w: TsunamiFxSource, t: number): number => {
    const p = Math.min(1, Math.max(0, (t - w.castTick) / Math.max(1, w.landfallTick - w.castTick)));
    const e = Math.min(1, Math.max(0, (p - 0.3) / 0.65));
    return 0.45 + 0.55 * e * e * (3 - 2 * e);
  };

  /** Stateless spray: every particle is a hash of (wave, emitter, index) and the wave's timeline. */
  function emitSpray(slot: Slot, now: number, ground: (x: number, z: number) => number): void {
    const w = slot.wave!, f = slot.field, fr = f.frame, id = w.id;
    const halfW = CREST_HALF_W + 1.8;
    const S = sprayScale;
    // A1. Whitewater riding the lip: dense clumps along the crest, thickening the white top of the wave.
    if (now < w.landfallTick + 2) {
      const rate = 40 * S, life = 3.2;
      span(now, rate, life, w.castTick + 2, w.landfallTick + 1.5);
      const uNow = crestU(w, fr, now);
      for (let j = j0; j <= j1 && uNow > -1e9; j++) {
        const b = w.castTick + 2 + j / rate, age = now - b;
        if (age < 0 || age > life) continue;
        const h1 = hash2(id * 13 + 1, j), h2 = hash2(id * 13 + 2, j), h3 = hash2(id * 13 + 3, j);
        const v = (h1 - 0.5) * 2 * halfW, tp = crestTaper(v);
        if (tp < 0.08) continue;
        const H = crestHeightAt(w, now) * tp;
        if (H < 0.2) continue;
        const u = uNow + curlAt(w, now) * H * 0.3 * (0.5 + 0.5 * h2) - age * 0.08;
        const x = fr.ox + fr.dx * u + fr.px * v, z = fr.oz + fr.dz * u + fr.pz * v;
        const y = SEA_Y + H * (0.82 + 0.12 * h3) + age * 0.07;
        const sz = (0.5 + 0.65 * h2) * (0.45 + 0.55 * H / 3.8) * (1 + age * 0.3);
        pushSpray(x, y - sz * 0.4, z, sz * 1.3, sz, 0, 0, 0, 0.92 * fade(age / life), h3 > 0.65 ? 2 : 0, h1, age / life, 0.8);
      }
    }
    // A2. Spindrift torn off the crest and blown up and back in streaky plumes.
    {
      const rate = 10 * S, life = 7;
      span(now, rate, life, w.castTick + 5, w.landfallTick + 1);
      for (let j = j0; j <= j1; j++) {
        const b = w.castTick + 5 + j / rate, age = now - b;
        if (age < 0 || age > life) continue;
        const h1 = hash2(id * 13 + 4, j), h2 = hash2(id * 13 + 5, j), h3 = hash2(id * 13 + 6, j);
        const v = (h1 - 0.5) * 2 * halfW, tp = crestTaper(v);
        const H = crestHeightAt(w, b) * tp;
        if (H < 0.5) continue;
        const ub = crestU(w, fr, b);
        if (ub < -1e9) continue;
        const vu = 0.02 + 0.04 * h3, vy = 0.05 + 0.07 * h2;
        const u = ub + 0.2 + vu * age;
        const x = fr.ox + fr.dx * u + fr.px * v, z = fr.oz + fr.dz * u + fr.pz * v;
        const y = SEA_Y + H * 0.95 + vy * age - 0.007 * age * age;
        const sz = (0.35 + 0.5 * h2) * (0.5 + 0.5 * H / 3.8) * (1 + age * 0.14);
        const ay = vy - 0.014 * age;
        pushSpray(x, y, z, sz, sz * 1.5, fr.dx * (vu - 0.09), ay, fr.dz * (vu - 0.09), 0.42 * fade(age / life), h3 > 0.25 ? 2 : 0, h2, age / life, 1);
      }
    }
    const nCoast = firstTileAt(w.tiles, w.landfallTick + 1);
    if (nCoast > 0) {
      // B1. Landfall plumes: spray shot high along the coast where the wave breaks, stretched along their flight.
      {
        const rate = 36 * S, life = 10, b0 = w.landfallTick - 1.5, b1 = w.landfallTick + 3.5;
        span(now, rate, life, b0, b1);
        for (let j = j0; j <= j1; j++) {
          const b = b0 + j / rate, age = now - b;
          if (age < 0 || age > life) continue;
          const h1 = hash2(id * 13 + 7, j), h2 = hash2(id * 13 + 8, j), h3 = hash2(id * 13 + 9, j), h4 = hash2(id * 13 + 10, j);
          const t = w.tiles[Math.min(nCoast - 1, Math.floor(h1 * nCoast))]!;
          const jx = (h3 - 0.5) * 1.2, jz = (h4 - 0.5) * 1.2;
          const vUp = 0.3 + 0.36 * h2 * h2, vF = 0.015 + 0.05 * h3, g = 0.045;
          const bx = t.x + 0.5 + jx - fr.dx * 0.6, bz = t.z + 0.5 + jz - fr.dz * 0.6;
          const gy = Math.max(ground(t.x + 0.5, t.z + 0.5), SEA_Y);
          const x = bx + fr.dx * vF * age + jx * age * 0.02, z = bz + fr.dz * vF * age + jz * age * 0.02;
          const y = gy + 0.1 + vUp * age - 0.5 * g * age * age;
          if (y < gy - 0.3) continue;
          const vy = vUp - g * age;
          const sp = Math.sqrt(vy * vy + vF * vF);
          const sz = (0.55 + 0.8 * h4) * (1 + age * 0.09);
          const cell = h3 < 0.3 ? 3 : h3 < 0.72 ? 0 : 2;
          pushSpray(x, Math.max(gy - 0.2, y - sz * 0.5), z, sz, sz * (1 + sp * 2.2), fr.dx * vF, vy, fr.dz * vF, 0.95 * Math.pow(fade(age / life), 1.5), cell, h1, age / life, 1);
        }
      }
      // B2. Sheets of white water thrown up along the coast as the crest slams down.
      {
        const rate = 7 * S, life = 7, b0 = w.landfallTick - 1, b1 = w.landfallTick + 4;
        span(now, rate, life, b0, b1);
        for (let j = j0; j <= j1; j++) {
          const b = b0 + j / rate, age = now - b;
          if (age < 0 || age > life) continue;
          const h1 = hash2(id * 13 + 11, j), h2 = hash2(id * 13 + 12, j), h3 = hash2(id * 13 + 13, j);
          const t = w.tiles[Math.min(nCoast - 1, Math.floor(h1 * nCoast))]!;
          const x = t.x + 0.5 + (h2 - 0.5) * 1.1 - fr.dx * 0.55, z = t.z + 0.5 + (h3 - 0.5) * 1.1 - fr.dz * 0.55;
          const gy = Math.max(ground(t.x + 0.5, t.z + 0.5), SEA_Y);
          const a = age / life;
          const hgt = (0.8 + 2.6 * Math.sqrt(a)) * (0.6 + 0.5 * h2);
          pushSpray(x, gy - 0.15, z, (1.4 + 1.2 * h3) * (1 + a * 0.5), hgt, fr.dx * 0.25, 1, fr.dz * 0.25, 0.9 * fade(a), 1, h3, a, 1);
        }
      }
    }
    // C. Spray kicked up by the front as it runs inland (tiles the sim hits around this moment).
    {
      const rate = 7 * S, life = 7, b0 = w.landfallTick + 3, b1 = w.endTick;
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
        pushSpray(x, Math.max(g, y), z, sz, sz * 1.8, fr.dx * 0.08, vyNow, fr.dz * 0.08, 0.75 * fade(age / life), h3 > 0.7 ? 0 : 2, h3, age / life, 0.3);
      }
    }
    // D. Cascades: white water and mist where the flood pours over a terrace edge or a sea cliff, while water is there.
    for (let p = 0; p < f.nFalls; p++) {
      const o = p * 4, k = f.falls[o + 3]!;
      const hw = slot.tsu[k * 4 + 2]!;
      if (hw < 0.04) continue;
      const fx = f.falls[o]!, fz = f.falls[o + 1]!, drop = f.falls[o + 2]!;
      const top = f.ground[k]!;
      const pres = Math.min(1, (hw - 0.04) / 0.1);
      const rate = 0.9 * S, life = 6, b0 = w.landfallTick;
      span(now, rate, life, b0, w.recedeTick);
      for (let j = j0; j <= j1; j++) {
        const b = b0 + j / rate, age = now - b;
        if (age < 0 || age > life) continue;
        const h1 = hash2(id * 131 + p, j), h2 = hash2(id * 137 + p, j);
        const a = age / life;
        const x = fx + (h1 - 0.5) * 0.5, z = fz + (h2 - 0.5) * 0.5;
        if (j % 2 === 0) {
          pushSpray(x, top - drop - 0.05, z, 0.55 + 0.4 * h1, drop * 1.15, 0, 1, 0, 0.55 * pres * fade(a), 1, h2, a * 0.6, 0.6);
        } else {
          const sz = (0.3 + 0.35 * h2) * (1 + 0.6 * a);
          pushSpray(x, top - drop + a * 0.35, z, sz, sz, 0, 0, 0, 0.5 * pres * fade(a), 2, h1, a, 0.2);
        }
      }
    }
  }

  function update(
    waves: readonly TsunamiFxSource[] | undefined, tick: number, alpha: number, terrain: Terrain,
    ground: (x: number, z: number) => number, camera: THREE.Camera, terrainChanged: boolean,
  ): void {
    const now = tick + Math.min(0.999, Math.max(0, alpha));
    if (waves) {
      for (let i = 0; i < waves.length; i++) {
        const w = waves[i]!;
        let slot: Slot | null = null;
        for (const s of slots) if (s.wave !== null && s.wave.id === w.id) slot = s;
        if (slot) { slot.wave = w; slot.seen = tick; } else assign(w, terrain, ground, tick);
      }
    }
    activeWaves = 0;
    nSpray = 0;
    camera.matrixWorld.extractBasis(camR, camU, camB);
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
      writeSheet(slot, now);
      slot.mesh.visible = true;
      activeWaves++;
      emitSpray(slot, now, ground);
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
    stats: () => ({ waves: activeWaves, spray: nSpray, draws: activeWaves + (nSpray > 0 ? 1 : 0) }),
    dispose() {
      for (const s of slots) { scene.remove(s.mesh); s.mesh.geometry.dispose(); }
      scene.remove(spray);
      spray.dispose();
      sprayGeo.dispose();
      sheetMat.dispose();
      sprayMat.dispose();
      sprayAtlas.dispose();
      normalMap.dispose();
      foamTex.dispose();
    },
  };
}
