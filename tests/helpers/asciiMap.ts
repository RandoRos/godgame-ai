import { isWaterTile, tileAvgHeight } from '../../src/sim';
import type { WorldState } from '../../src/sim';

/**
 * ASCII map of a world, one character per tile (row = z, column = x):
 * `.` sea, `~` river (flowing freshwater, including wetted banks), `O` lake/pool (freshwater with flowDir -1),
 * `S` spring, `A`/`B` tribe 0/1 walkers, otherwise the rounded average tile height (0-9, then a-c for 10-12).
 * With `markFlat`, land tiles that are not `isFlat` print as `/`, so the digits show buildable land only.
 * Print real islands with `PRINT_MAP='1,1' pnpm vitest run tests/printMap.test.ts`.
 */
export function asciiMap(world: WorldState, markFlat = false): string {
  const t = world.terrain;
  const eco = world.ecology;
  const size = t.size;
  const rows: string[] = [];
  const marks = new Map<number, string>();
  for (const w of world.walkers) marks.set(Math.floor(w.z) * size + Math.floor(w.x), w.tribe === 0 ? 'A' : 'B');
  if (eco) for (const s of eco.springs) marks.set(s.z * size + s.x, 'S');
  for (let z = 0; z < size; z++) {
    let row = '';
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      const m = marks.get(i);
      if (m) { row += m; continue; }
      if (isWaterTile(t, x, z)) { row += '.'; continue; }
      if (eco && eco.flow[i]! > 0) { row += eco.flowDir[i] === -1 ? 'O' : '~'; continue; }
      if (markFlat && !t.isFlat(x, z)) { row += '/'; continue; }
      const h = Math.max(0, Math.round(tileAvgHeight(t, x, z)));
      row += h < 10 ? String(h) : String.fromCharCode(97 + h - 10);
    }
    rows.push(row);
  }
  return rows.join('\n');
}
