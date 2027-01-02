// Headless passive-player game runner for multi-seed balance checks (#65). The player never acts; the rival AI
// plays normally. Collects pacing milestones and peacetime-violence counters from the event log.
import {
  GRID_SIZE, aiMemory, createTerrain, createWorld, drainEvents, housePopulation, isRiverTile, isWaterBlocked, mulberry32, tickWorld,
} from '../../src/sim';
import type { WorldState } from '../../src/sim';

export const MIN = 600; // ticks per game minute at 1x

/** Seed pairs (terrain seed, world seed) used by the balance checks; (1,1) is the default game in main.ts. */
export const BALANCE_SEEDS: ReadonlyArray<readonly [number, number]> = [[1, 1], [2, 7], [42, 3], [3, 5], [7, 11], [10, 3]];

export interface BalanceStats {
  seed: readonly [number, number];
  ticks: number;
  /** Tick of the rival's first attack order, or null. */
  firstWave: number | null;
  /** Rival attack orders issued. */
  waves: number;
  /** Tick of the rival's first power cast, or null. */
  firstPower: number | null;
  /** Tick at which the passive player was eliminated, or null if alive at the end. */
  eliminated: number | null;
  /** Combat hits (walker or garrison) while both tribes were in 'settle'. */
  peaceCombat: number;
  /** House damage events while both tribes were in 'settle'. */
  peaceRaids: number;
  /** Houses set on fire while both tribes were in 'settle' (settlers burning in the enemy heartland). */
  peaceBurns: number;
  /** Houses burned per tribe (index = the tribe that lost the house), any stance. */
  burned: [number, number];
  /** Houses that changed tribe during the run (must stay 0: no capture, #77). */
  tribeFlips: number;
  /** Most fires and ruins on the map at once. */
  maxFires: number;
  /** Houses per tribe at 15, 30 and 60 game minutes (null when the run ended before). */
  housesAt: Record<15 | 30 | 60, [number, number] | null>;
  /** Tick at which the rival was first provoked (aiMemory.provokedAt[1]), or null if never. */
  rivalProvoked: number | null;
  /** Rival houses washed away by rivers (destroyed on a river tile). */
  rivalHousesToWater: number;
  /** Most walkers standing on blocked water at any sampled tick. */
  maxTrapped: number;
  /** Final people per tribe (house population + walker strength). */
  people: [number, number];
  houses: [number, number];
  /** Deterministic fingerprint of the final state. */
  hash: number;
  usPerTick: number;
  /** Earthquakes cast by the rival (all of them hit the player in a passive game). */
  quakes: number;
  /** People killed by earthquakes (#99), per tribe, from `disasterCasualties` events. */
  quakeKills: [number, number];
  /** Tsunamis cast by the rival (#44). */
  tsunamis: number;
  /** People killed and houses destroyed by tsunamis, per tribe (`tsunamiEnded` totals). */
  tsunamiKills: [number, number];
  tsunamiHouses: [number, number];
  /** Mean tickWorld cost over the last 15 game minutes of the run (or the whole run if shorter). */
  usPerTickLate: number;
}

function fingerprint(w: WorldState): number {
  let h = 2166136261;
  const mix = (v: number) => { h = Math.imul(h ^ (Math.round(v * 1000) | 0), 16777619); };
  mix(w.tick); mix(w.mana[0]); mix(w.mana[1]);
  for (const k of w.walkers) { mix(k.id); mix(k.x); mix(k.z); mix(k.strength); mix(k.tribe); }
  for (const k of w.houses) { mix(k.id); mix(k.x); mix(k.z); mix(k.level); mix(k.tribe); mix(housePopulation(k)); }
  for (const f of w.fires ?? []) { mix(f.id); mix(f.x); mix(f.z); mix(f.stage); mix(f.ticksLeft); mix(f.tribe); }
  for (let i = 0; i < w.terrain.heights.length; i++) mix(w.terrain.heights[i]!);
  return h >>> 0;
}

export function runPassiveGame(seed: readonly [number, number], ticks: number): BalanceStats {
  const w = createWorld(createTerrain(GRID_SIZE, seed[0]), seed[1]);
  const rng = mulberry32(12345);
  const s: BalanceStats = {
    seed, ticks, firstWave: null, waves: 0, firstPower: null, eliminated: null, peaceCombat: 0, peaceRaids: 0,
    peaceBurns: 0, burned: [0, 0], tribeFlips: 0, maxFires: 0, housesAt: { 15: null, 30: null, 60: null }, rivalProvoked: null, rivalHousesToWater: 0, maxTrapped: 0, people: [0, 0], houses: [0, 0], hash: 0, usPerTick: 0, usPerTickLate: 0,
    quakes: 0, quakeKills: [0, 0], tsunamis: 0, tsunamiKills: [0, 0], tsunamiHouses: [0, 0],
  };
  let time = 0, lateTime = 0, lateTicks = 0;
  const lateFrom = Math.max(0, ticks - 15 * MIN);
  const builtBy = new Map<number, number>(); // house id -> tribe that founded it
  while (w.tick < ticks && w.winner === null) {
    const t0 = performance.now();
    tickWorld(w, rng);
    const dt = performance.now() - t0;
    time += dt;
    if (w.tick > lateFrom) { lateTime += dt; lateTicks++; }
    const peace = w.stances[0] === 'settle' && w.stances[1] === 'settle';
    const events = drainEvents(w);
    // Quake damage to houses is not a raid (#99): skip houseDamaged on ticks with a quake.
    // Tsunami damage (#44) is not a raid either: skip houseDamaged on ticks where a wave killed people.
    const quakeTick = events.some((e) => (e.kind === 'powerCast' && e.power === 'earthquake') ||
      (e.kind === 'disasterCasualties' && e.cause === 'tsunami'));
    for (const e of events) {
      if (e.kind === 'powerCast' && e.tribe === 1 && e.power === 'earthquake') s.quakes++;
      if (e.kind === 'disasterCasualties' && e.cause === 'quake') { s.quakeKills[0] += e.killed[0]; s.quakeKills[1] += e.killed[1]; }
      if (e.kind === 'powerCast' && e.tribe === 1 && e.power === 'tsunami') s.tsunamis++;
      if (e.kind === 'tsunamiEnded') {
        for (const t of [0, 1] as const) { s.tsunamiKills[t] += e.killed[t]; s.tsunamiHouses[t] += e.housesDestroyed[t]; }
      }
      if (e.kind === 'stanceChanged' && e.tribe === 1 && e.stance === 'attack') { s.waves++; s.firstWave ??= e.tick; }
      else if (e.kind === 'powerCast' && e.tribe === 1) s.firstPower ??= e.tick;
      else if (e.kind === 'gameOver' && e.winner === 1) s.eliminated = e.tick;
      else if (e.kind === 'combatHit' && peace) s.peaceCombat++;
      else if (e.kind === 'houseDamaged' && peace && !quakeTick) s.peaceRaids++;
      else if (e.kind === 'houseBuilt') builtBy.set(e.id, e.tribe);
      else if (e.kind === 'houseIgnited') {
        if (peace) s.peaceBurns++;
        s.burned[e.tribe]++;
      }
      else if (e.kind === 'houseDestroyed' && e.tribe === 1 && isRiverTile(w, Math.floor(e.x), Math.floor(e.z))) s.rivalHousesToWater++;
    }
    if (w.tick % (15 * MIN) === 0 && (w.tick === 15 * MIN || w.tick === 30 * MIN || w.tick === 60 * MIN)) {
      const n: [number, number] = [0, 0];
      for (const k of w.houses) n[k.tribe]++;
      s.housesAt[(w.tick / MIN) as 15 | 30 | 60] = n;
    }
    if ((w.fires?.length ?? 0) > s.maxFires) s.maxFires = w.fires!.length;
    if (w.tick % 100 === 0) {
      for (const k of w.houses) if ((builtBy.get(k.id) ?? k.tribe) !== k.tribe) s.tribeFlips++;
      let trapped = 0;
      for (const k of w.walkers) if (isWaterBlocked(w, Math.floor(k.x), Math.floor(k.z))) trapped++;
      if (trapped > s.maxTrapped) s.maxTrapped = trapped;
    }
  }
  s.ticks = w.tick;
  const provokedAt = aiMemory(w).provokedAt[1];
  s.rivalProvoked = provokedAt >= 0 ? provokedAt : null;
  for (const k of w.walkers) s.people[k.tribe] += k.strength;
  for (const k of w.houses) { s.people[k.tribe] += housePopulation(k); s.houses[k.tribe]++; }
  s.hash = fingerprint(w);
  s.usPerTick = (time * 1000) / Math.max(1, w.tick);
  s.usPerTickLate = lateTicks > 0 ? (lateTime * 1000) / lateTicks : 0;
  return s;
}

const fmtMin = (t: number | null, none: string) => (t === null ? none : (t / MIN).toFixed(1));

/** One markdown table row per run. */
export function formatBalanceTable(rows: readonly BalanceStats[]): string {
  const head = '| Seed | Rival provoked (min) | First wave (min) | Waves | First power (min) | Player eliminated (min) | Peace combat | Peace raids | Peace burns | Burned P/R | Houses P/R @15 / @30 / @60 | Max fires | Rival houses to water | Max trapped | People P/R | Quakes | Quake kills P/R | Tsunamis | Tsunami kills P/R | Tsunami houses P/R | us/tick (all / last 15 min) |';
  const sep = '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';
  const at = (v: [number, number] | null) => (v ? `${v[0]}/${v[1]}` : '-');
  const body = rows.map((r) =>
    `| (${r.seed[0]},${r.seed[1]}) | ${fmtMin(r.rivalProvoked, 'never')} | ${fmtMin(r.firstWave, 'none')} | ${r.waves} | ${fmtMin(r.firstPower, 'none')} | ` +
    `${fmtMin(r.eliminated, `alive at ${(r.ticks / MIN).toFixed(0)}`)} | ${r.peaceCombat} | ${r.peaceRaids} | ${r.peaceBurns} | ` +
    `${r.burned[0]}/${r.burned[1]} | ${at(r.housesAt[15])} / ${at(r.housesAt[30])} / ${at(r.housesAt[60])} | ${r.maxFires} | ${r.rivalHousesToWater} | ${r.maxTrapped} | ${r.people[0]}/${r.people[1]} | ${r.quakes} | ${r.quakeKills[0]}/${r.quakeKills[1]} | ${r.tsunamis} | ${r.tsunamiKills[0]}/${r.tsunamiKills[1]} | ${r.tsunamiHouses[0]}/${r.tsunamiHouses[1]} | ${r.usPerTick.toFixed(0)} / ${r.usPerTickLate.toFixed(0)} |`);
  return [head, sep, ...body].join('\n');
}
