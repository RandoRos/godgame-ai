import * as THREE from 'three';

/**
 * Spatially chunked instancing.
 *
 * One InstancedMesh per kind covering the whole map can't be frustum culled (three culls per
 * object), so each kind is split into square chunks of `chunk` tiles, each its own InstancedMesh
 * with a bounding sphere around its instances. Per chunk, an optional low-poly geometry takes
 * over beyond `lodDistance`, and the chunk is hidden beyond `maxDistance` (e.g. grass tufts).
 *
 * Usage per rebuild (or per frame for moving things): begin(), push() each instance, end().
 * Only the used prefix of each chunk's buffers is uploaded (addUpdateRange).
 * Partial rebuild: begin([chunk indices]) resets only those chunks; push() drops instances that
 * fall in other chunks, and end() uploads only the listed chunks.
 */

export interface ChunkedInstancesOptions {
  name: string;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  /** Low-poly stand-in drawn beyond `lodDistance`. */
  lodGeometry?: THREE.BufferGeometry;
  lodDistance?: number;
  /** Chunks farther than this from the camera are not drawn. */
  maxDistance?: number;
  /** Tiles per chunk side. */
  chunk?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** Per-instance colour (InstancedMesh.instanceColor). */
  color?: boolean;
  /** Extra per-instance float attributes: name -> item size. */
  extras?: Record<string, number>;
  /** Buffers re-filled every frame (walkers, animals). */
  dynamic?: boolean;
}

interface Chunk {
  hi: THREE.InstancedMesh | null;
  lo: THREE.InstancedMesh | null;
  hiGeo: THREE.BufferGeometry | null;
  loGeo: THREE.BufferGeometry | null;
  extras: Record<string, THREE.InstancedBufferAttribute>;
  cap: number;
  count: number;
  /** Staging data for the current begin()/end() pass. */
  mat: Float32Array;
  col: Float32Array;
  ext: Record<string, Float32Array>;
  min: THREE.Vector3;
  max: THREE.Vector3;
  maxScale: number;
  sphere: THREE.Sphere;
  /** 0 hidden, 1 hi, 2 lo (last view state). */
  state: number;
}

const _v = new THREE.Vector3();

function wrapGeometry(base: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(base.attributes)) g.setAttribute(k, a);
  g.setIndex(base.index);
  g.groups = base.groups;
  if (!base.boundingSphere) base.computeBoundingSphere();
  g.boundingSphere = base.boundingSphere;
  g.boundingBox = base.boundingBox;
  return g;
}

export class ChunkedInstances {
  readonly group = new THREE.Group();
  private opts: Required<Omit<ChunkedInstancesOptions, 'lodGeometry'>> & { lodGeometry?: THREE.BufferGeometry };
  private chunks: Chunk[] = [];
  /** [name, itemSize] of the extra attributes, precomputed so push() doesn't allocate. */
  private extraList: [string, number][];
  private perSide = 0;
  private geoRadius: number;
  private enabled = true;
  private staticVersion = 0;
  /** Chunks being rebuilt in a partial pass (null = all). */
  private active: Uint8Array | null = null;
  /** Instances pushed in the current pass, all chunks. */
  total = 0;

  constructor(parent: THREE.Object3D, o: ChunkedInstancesOptions) {
    this.opts = {
      lodDistance: Infinity, maxDistance: Infinity, chunk: 16, castShadow: true, receiveShadow: true,
      color: true, extras: {}, dynamic: false, ...o,
    };
    this.extraList = Object.entries(this.opts.extras);
    if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
    let r = o.geometry.boundingSphere!.radius + o.geometry.boundingSphere!.center.length();
    if (o.lodGeometry) {
      if (!o.lodGeometry.boundingSphere) o.lodGeometry.computeBoundingSphere();
      r = Math.max(r, o.lodGeometry.boundingSphere!.radius + o.lodGeometry.boundingSphere!.center.length());
    }
    this.geoRadius = r;
    this.group.name = o.name;
    parent.add(this.group);
  }

  /** Bumped whenever a non-dynamic layer's instances change (shadow cache invalidation). */
  get version(): number { return this.staticVersion; }

  setMapSize(size: number): void {
    const n = Math.max(1, Math.ceil(size / this.opts.chunk));
    if (n === this.perSide) return;
    this.disposeChunks();
    this.perSide = n;
    for (let i = 0; i < n * n; i++) {
      this.chunks.push({
        hi: null, lo: null, hiGeo: null, loGeo: null, extras: {}, cap: 0, count: 0,
        mat: new Float32Array(0), col: new Float32Array(0), ext: {},
        min: new THREE.Vector3(), max: new THREE.Vector3(), maxScale: 1, sphere: new THREE.Sphere(), state: -1,
      });
    }
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.group.visible = on;
  }

  setShadow(cast: boolean): void {
    this.opts.castShadow = cast;
    for (const c of this.chunks) {
      if (c.hi) c.hi.castShadow = cast;
      if (c.lo) c.lo.castShadow = cast;
    }
  }

  setDistances(lodDistance: number, maxDistance: number): void {
    this.opts.lodDistance = lodDistance;
    this.opts.maxDistance = maxDistance;
  }

  /** Chunks per map side (after setMapSize). */
  get chunksPerSide(): number { return this.perSide; }

  /** Chunk index containing world position (x, z); positions off the map clamp to the edge chunks. */
  chunkIndexAt(x: number, z: number): number {
    const s = this.opts.chunk, n = this.perSide;
    const cx = Math.min(n - 1, Math.max(0, Math.floor(x / s)));
    const cz = Math.min(n - 1, Math.max(0, Math.floor(z / s)));
    return cz * n + cx;
  }

  /** Starts a pass. With `only`, just those chunks are cleared and rebuilt; the rest keep their instances. */
  begin(only?: readonly number[]): void {
    this.total = 0;
    this.active = null;
    if (only) {
      this.active = new Uint8Array(this.chunks.length);
      for (const i of only) if (i >= 0 && i < this.chunks.length) this.active[i] = 1;
    }
    for (let ci = 0; ci < this.chunks.length; ci++) {
      if (this.active && !this.active[ci]) continue;
      const c = this.chunks[ci];
      c.count = 0;
      c.maxScale = 0;
      c.min.set(Infinity, Infinity, Infinity);
      c.max.set(-Infinity, -Infinity, -Infinity);
    }
  }

  private grow(c: Chunk, need: number): void {
    let cap = Math.max(16, c.mat.length / 16);
    while (cap < need) cap *= 2;
    if (cap * 16 === c.mat.length) return;
    const m = new Float32Array(cap * 16);
    m.set(c.mat);
    c.mat = m;
    if (this.opts.color) {
      const col = new Float32Array(cap * 3);
      col.set(c.col);
      c.col = col;
    }
    for (const [k, size] of this.extraList) {
      const e = new Float32Array(cap * size);
      if (c.ext[k]) e.set(c.ext[k]);
      c.ext[k] = e;
    }
  }

  /**
   * Adds one instance. `m` is a column-major 4x4 matrix (Matrix4.elements). `scale` is the largest
   * axis scale (for the bounding sphere). `extra` holds the extra attribute values in option order.
   */
  push(m: ArrayLike<number>, color?: THREE.Color, extra?: ArrayLike<number>, scale = 1): void {
    if (!this.perSide) return;
    const x = m[12], y = m[13], z = m[14];
    const ci = this.chunkIndexAt(x, z);
    if (this.active && !this.active[ci]) return;
    const c = this.chunks[ci];
    const i = c.count;
    if ((i + 1) * 16 > c.mat.length) this.grow(c, i + 1);
    for (let k = 0; k < 16; k++) c.mat[i * 16 + k] = m[k];
    if (this.opts.color && color) {
      c.col[i * 3] = color.r;
      c.col[i * 3 + 1] = color.g;
      c.col[i * 3 + 2] = color.b;
    }
    if (extra) {
      let o = 0;
      for (const [k, size] of this.extraList) {
        const e = c.ext[k];
        for (let j = 0; j < size; j++) e[i * size + j] = extra[o++];
      }
    }
    c.count = i + 1;
    if (x < c.min.x) c.min.x = x;
    if (y < c.min.y) c.min.y = y;
    if (z < c.min.z) c.min.z = z;
    if (x > c.max.x) c.max.x = x;
    if (y > c.max.y) c.max.y = y;
    if (z > c.max.z) c.max.z = z;
    if (scale > c.maxScale) c.maxScale = scale;
    this.total++;
  }

  private makeMeshes(c: Chunk, cap: number): void {
    // Growth keeps the wrapper geometries: disposing one would delete GL buffers of the shared base
    // attributes that other chunks' VAOs still point at. Replaced extras attributes are disposed explicitly.
    for (const m of [c.hi, c.lo]) {
      if (!m) continue;
      this.group.remove(m);
      m.dispose();
    }
    const o = this.opts;
    c.cap = cap;
    c.hiGeo ??= wrapGeometry(o.geometry);
    for (const [k, size] of this.extraList) {
      const prev = c.extras[k];
      if (prev) prev.dispose();
      const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size);
      if (o.dynamic) a.setUsage(THREE.DynamicDrawUsage);
      c.extras[k] = a;
      c.hiGeo.setAttribute(k, a);
    }
    const mk = (geo: THREE.BufferGeometry): THREE.InstancedMesh => {
      const m = new THREE.InstancedMesh(geo, o.material, cap);
      m.name = o.name;
      m.castShadow = o.castShadow;
      m.receiveShadow = o.receiveShadow;
      m.frustumCulled = true;
      m.count = 0;
      m.boundingSphere = c.sphere;
      if (o.dynamic) m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(m);
      return m;
    };
    c.hi = mk(c.hiGeo);
    if (o.color) {
      c.hi.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      if (o.dynamic) c.hi.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    if (o.lodGeometry) {
      c.loGeo ??= wrapGeometry(o.lodGeometry);
      for (const [k, a] of Object.entries(c.extras)) c.loGeo.setAttribute(k, a);
      c.lo = mk(c.loGeo);
      c.lo.instanceMatrix = c.hi.instanceMatrix;
      c.lo.instanceColor = c.hi.instanceColor;
    }
  }

  /** Uploads the pass's instances (only the used ranges) and refits chunk bounds. */
  end(): void {
    for (let ci = 0; ci < this.chunks.length; ci++) {
      if (this.active && !this.active[ci]) continue;
      const c = this.chunks[ci];
      if (c.count > c.cap) {
        let cap = Math.max(16, c.cap);
        while (cap < c.count) cap *= 2;
        this.makeMeshes(c, cap);
      }
      if (!c.hi) continue;
      const n = c.count;
      const im = c.hi.instanceMatrix;
      (im.array as Float32Array).set(c.mat.subarray(0, n * 16));
      im.clearUpdateRanges();
      im.addUpdateRange(0, n * 16);
      im.needsUpdate = n > 0 || c.hi.count > 0;
      if (this.opts.color && c.hi.instanceColor) {
        const ic = c.hi.instanceColor;
        (ic.array as Float32Array).set(c.col.subarray(0, n * 3));
        ic.clearUpdateRanges();
        ic.addUpdateRange(0, n * 3);
        ic.needsUpdate = n > 0;
      }
      for (const [k, size] of this.extraList) {
        const a = c.extras[k];
        (a.array as Float32Array).set(c.ext[k].subarray(0, n * size));
        a.clearUpdateRanges();
        a.addUpdateRange(0, n * size);
        a.needsUpdate = n > 0;
      }
      c.hi.count = n;
      if (c.lo) c.lo.count = n;
      if (n > 0) {
        c.sphere.center.addVectors(c.min, c.max).multiplyScalar(0.5);
        c.sphere.radius = _v.subVectors(c.max, c.min).length() / 2 + this.geoRadius * Math.max(1, c.maxScale);
      }
      c.state = -1;
    }
    this.active = null;
    if (!this.opts.dynamic) this.staticVersion++;
  }

  /**
   * Per frame: chooses hi/lo/hidden per chunk from the camera distance to the chunk's bounds.
   * Returns true if any chunk switched (shadow casters may have changed).
   */
  updateView(cameraPos: THREE.Vector3): boolean {
    if (!this.enabled) return false;
    let changed = false;
    const { lodDistance, maxDistance } = this.opts;
    for (const c of this.chunks) {
      if (!c.hi) continue;
      let state = 0;
      if (c.count > 0) {
        const d = Math.max(0, cameraPos.distanceTo(c.sphere.center) - c.sphere.radius);
        state = d > maxDistance ? 0 : c.lo && d > lodDistance ? 2 : 1;
      }
      if (state === c.state) continue;
      c.state = state;
      c.hi.visible = state === 1;
      if (c.lo) c.lo.visible = state === 2;
      changed = true;
    }
    return changed && this.opts.castShadow;
  }

  /**
   * Temporarily force all visible chunks to their low-poly LOD (e.g. during ocean reflection pass)
   * and restore normal per-chunk state when called with `false`.
   */
  setForceLod(forceLo: boolean): void {
    if (!this.enabled) return;
    for (const c of this.chunks) {
      if (!c.hi || !c.lo || c.state === 0) continue;
      if (forceLo) {
        c.hi.visible = false;
        c.lo.visible = true;
      } else {
        c.hi.visible = c.state === 1;
        c.lo.visible = c.state === 2;
      }
    }
  }

  /** Instances drawn per level for the last view: [hi, lo, hidden]. */
  stats(): [number, number, number] {
    const s: [number, number, number] = [0, 0, 0];
    for (const c of this.chunks) s[c.state === 1 ? 0 : c.state === 2 ? 1 : 2] += c.count;
    return s;
  }

  /** Only called for all chunks at once (wrappers share the base attributes' GL buffers). */
  private disposeChunkMeshes(c: Chunk): void {
    for (const m of [c.hi, c.lo]) {
      if (!m) continue;
      this.group.remove(m);
      m.dispose();
    }
    for (const a of Object.values(c.extras)) a.dispose();
    c.hiGeo?.dispose();
    c.loGeo?.dispose();
    c.hi = c.lo = null;
    c.hiGeo = c.loGeo = null;
    c.extras = {};
    c.cap = 0;
  }

  private disposeChunks(): void {
    for (const c of this.chunks) this.disposeChunkMeshes(c);
    this.chunks = [];
    this.perSide = 0;
  }

  dispose(): void {
    this.disposeChunks();
    this.group.removeFromParent();
  }
}
