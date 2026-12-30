// Multi-seed passive-player balance invariants (#56, #65, settler combat). The player never acts; the rival AI plays normally.
// Default: 30 game minutes per seed. BALANCE_LONG=1 plays 60 minutes. The table itself: tests/balanceReport.test.ts.
import { describe, expect, it } from 'vitest';
import { PACING } from '../src/sim';
import { BALANCE_SEEDS, MIN, formatBalanceTable, runPassiveGame, type BalanceStats } from './helpers/balanceRun';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const MINUTES = env.BALANCE_LONG ? 60 : 30;
/** Cap on captures of any single house per run (60 min worst case so far: 5; the cooldown alone would allow 30). */
const MAX_CAPTURES_PER_HOUSE = 8;

describe(`passive-player balance over ${BALANCE_SEEDS.length} seeds (${MINUTES} game min each)`, () => {
  const rows: BalanceStats[] = [];

  it.each(BALANCE_SEEDS.map((s) => [`(${s[0]},${s[1]})`, s] as const))('seed %s: no capture ping-pong, no unprovoked early wave', (_name, seed) => {
    const r = runPassiveGame(seed, MINUTES * MIN);
    rows.push(r);
    // Settlers fight and raid on their own now (peacetime combat is intended), but a house never changes owner
    // again within recaptureCooldownTicks, and no house is captured more than a few times. The worst seed over
    // 60 min, (42,3), captures one house 5 times; before the cooldown border houses changed owner 73-74 times.
    if (r.minRecaptureGap !== null) expect(r.minRecaptureGap).toBeGreaterThanOrEqual(PACING.recaptureCooldownTicks);
    expect(r.maxCapturesPerHouse).toBeLessThanOrEqual(MAX_CAPTURES_PER_HOUSE);
    expect(r.maxTrapped).toBe(0);
    // No wave before the grace period ends unless the rival was provoked first.
    if (r.firstWave !== null && r.firstWave < PACING.aiAttackGraceTicks) {
      expect(r.rivalProvoked).not.toBeNull();
      expect(r.rivalProvoked!).toBeLessThanOrEqual(r.firstWave);
    }
  }, 120_000);

  it('is deterministic: the same seed replays to the same state', () => {
    const a = runPassiveGame([42, 3], 10 * MIN);
    const b = runPassiveGame([42, 3], 10 * MIN);
    expect(b.hash).toBe(a.hash);
    expect(b.people).toEqual(a.people);
    if (rows.length > 0) console.log(`\n[balance] passive player, ${MINUTES} min\n${formatBalanceTable(rows)}\n`);
  }, 60_000);
});
