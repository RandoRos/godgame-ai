// Multi-seed passive-player balance invariants (#56, #65). The player never acts; the rival AI plays normally.
// Default: 30 game minutes per seed. BALANCE_LONG=1 plays 60 minutes. The table itself: tests/balanceReport.test.ts.
import { describe, expect, it } from 'vitest';
import { PACING } from '../src/sim';
import { BALANCE_SEEDS, MIN, formatBalanceTable, runPassiveGame, type BalanceStats } from './helpers/balanceRun';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const MINUTES = env.BALANCE_LONG ? 60 : 30;

describe(`passive-player balance over ${BALANCE_SEEDS.length} seeds (${MINUTES} game min each)`, () => {
  const rows: BalanceStats[] = [];

  it.each(BALANCE_SEEDS.map((s) => [`(${s[0]},${s[1]})`, s] as const))('seed %s: no peacetime violence, no early wave', (_name, seed) => {
    const r = runPassiveGame(seed, MINUTES * MIN);
    rows.push(r);
    // #56: while both tribes settle, settlers never start fights or raid houses.
    expect(r.peaceCombat).toBe(0);
    expect(r.peaceRaids).toBe(0);
    expect(r.peaceCaptures).toBe(0);
    // A passive player never provokes, so no wave before the grace period ends.
    if (r.firstWave !== null) expect(r.firstWave).toBeGreaterThanOrEqual(PACING.aiAttackGraceTicks);
  }, 120_000);

  it('is deterministic: the same seed replays to the same state', () => {
    const a = runPassiveGame([42, 3], 10 * MIN);
    const b = runPassiveGame([42, 3], 10 * MIN);
    expect(b.hash).toBe(a.hash);
    expect(b.people).toEqual(a.people);
    if (rows.length > 0) console.log(`\n[balance] passive player, ${MINUTES} min\n${formatBalanceTable(rows)}\n`);
  }, 60_000);
});
