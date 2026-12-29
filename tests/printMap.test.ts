// Prints ASCII maps of real islands. Skipped unless PRINT_MAP is set, e.g.
//   PRINT_MAP='1,1;42,7' pnpm vitest run tests/printMap.test.ts      (terrainSeed,worldSeed pairs; MARK_FLAT=1 shows slopes)
import { it } from 'vitest';
import { GRID_SIZE, createTerrain, createWorld } from '../src/sim';
import { asciiMap } from './helpers/asciiMap';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

it.runIf(env.PRINT_MAP)('print ASCII maps', () => {
  for (const pair of (env.PRINT_MAP ?? '1,1').split(';')) {
    const [ts, ws] = pair.split(',').map(Number) as [number, number];
    const w = createWorld(createTerrain(GRID_SIZE, ts), ws);
    console.log(`terrain seed ${ts}, world seed ${ws}\n${asciiMap(w, env.MARK_FLAT === '1')}`);
  }
});
