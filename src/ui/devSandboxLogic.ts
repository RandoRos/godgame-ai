// Dev sandbox (dev builds only): `/?sandbox` starts a premade world for testing expensive powers.
import { MAX_MANA, type TribeId, type WorldState } from '../sim';
import { TICKS_PER_SECOND } from './debugPanelLogic';

/** What `/?sandbox` changes at boot. */
export interface SandboxConfig {
  /** Seed passed to `createWorld` (start sites). The terrain stays the default island. */
  worldSeed: number;
  /** Ticks simulated headless before the reveal, so both villages have grown. */
  warpTicks: number;
}

/** World seed 3 puts both villages on the coast of the default island, so each has a Tsunami target after the warp. */
export const SANDBOX_WORLD_SEED = 3;
/** Game minutes simulated before the reveal: villages have grown, and the rival's power grace (6 min) is still on. */
export const SANDBOX_WARP_MINUTES = 5;
/** Upper bound for `warp=`. */
export const SANDBOX_MAX_WARP_MINUTES = 30;

/**
 * Parse the sandbox from the URL. Null unless `isDev` and `sandbox` is present (`sandbox=0` or `sandbox=false` turn it off).
 * Optional overrides: `seed=<world seed>` (positive integer) and `warp=<game minutes>` (0 to `SANDBOX_MAX_WARP_MINUTES`).
 * Bad values fall back to the defaults.
 */
export function parseSandbox(isDev: boolean, search: string): SandboxConfig | null {
  if (!isDev || !search) return null;
  const q = new URLSearchParams(search);
  if (!q.has('sandbox')) return null;
  const v = (q.get('sandbox') ?? '').trim().toLowerCase();
  if (v === '0' || v === 'false') return null;
  const seed = Number(q.get('seed'));
  const warpRaw = (q.get('warp') ?? '').trim();
  const warp = Number(warpRaw);
  const worldSeed = q.has('seed') && Number.isInteger(seed) && seed >= 1 && seed <= 0x7fffffff ? seed : SANDBOX_WORLD_SEED;
  const minutes = warpRaw !== '' && Number.isFinite(warp)
    ? Math.min(Math.max(warp, 0), SANDBOX_MAX_WARP_MINUTES)
    : SANDBOX_WARP_MINUTES;
  return { worldSeed, warpTicks: Math.round(minutes * 60 * TICKS_PER_SECOND) };
}

/**
 * Sandbox cheats for `tribe` (the player by default), applied after every tick: mana held at `MAX_MANA` and no power
 * cooldowns. Dev only; it writes world state directly, outside the action queue.
 */
export function applySandboxCheats(world: WorldState, tribe: TribeId = 0): void {
  world.mana[tribe] = MAX_MANA;
  if (world.powerReadyAt) world.powerReadyAt[tribe] = {};
}
