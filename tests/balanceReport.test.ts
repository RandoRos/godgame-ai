// Prints the multi-seed passive-player balance table (#65). Opt-in: BALANCE_REPORT=<minutes> pnpm vitest run tests/balanceReport.test.ts
import { it } from 'vitest';
import { BALANCE_SEEDS, MIN, formatBalanceTable, runPassiveGame } from './helpers/balanceRun';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

it.runIf(env.BALANCE_REPORT)('prints the passive-player balance table', () => {
  const minutes = Number(env.BALANCE_REPORT) || 60;
  const rows = BALANCE_SEEDS.map((s) => runPassiveGame(s, minutes * MIN));
  console.log(`\n[balance] passive player, ${minutes} min, rng mulberry32(12345)\n${formatBalanceTable(rows)}\n`);
}, 1_800_000);
