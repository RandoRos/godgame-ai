// Dev sandbox (`/?sandbox`): URL parsing, cheats, and a guard that the default sandbox world still has Tsunami targets.
import { describe, expect, it } from 'vitest';
import {
  MAX_MANA, createTerrain, createWorld, drainEvents, mulberry32, predictTsunami, queueAction, tickWorld, tsunamiTarget,
} from '../src/sim';
import type { WorldState } from '../src/sim';
import {
  SANDBOX_MAX_WARP_MINUTES, SANDBOX_WARP_MINUTES, SANDBOX_WORLD_SEED, applySandboxCheats, parseSandbox,
} from '../src/ui/devSandboxLogic';

const TICKS_PER_MINUTE = 600;
const DEFAULT = { worldSeed: SANDBOX_WORLD_SEED, warpTicks: SANDBOX_WARP_MINUTES * TICKS_PER_MINUTE };

describe('parseSandbox', () => {
  it('is null outside dev builds, even with ?sandbox', () => {
    expect(parseSandbox(false, '?sandbox')).toBeNull();
    expect(parseSandbox(false, '?sandbox=1&seed=7&warp=2')).toBeNull();
  });

  it('is null for an empty search or when sandbox is absent', () => {
    expect(parseSandbox(true, '')).toBeNull();
    expect(parseSandbox(true, '?')).toBeNull();
    expect(parseSandbox(true, '?seed=7&warp=2')).toBeNull();
    expect(parseSandbox(true, '?view=village')).toBeNull();
  });

  it.each(['0', 'false', 'FALSE', 'False', ' 0 ', ' false ', '%20False%20'])('is null for sandbox=%s', (v) => {
    expect(parseSandbox(true, `?sandbox=${v}`)).toBeNull();
  });

  it.each(['?sandbox', '?sandbox=1', '?sandbox=powers', '?sandbox=', 'sandbox', '?x=1&sandbox'])(
    'enables the default config for %s',
    (search) => {
      expect(parseSandbox(true, search)).toEqual(DEFAULT);
    },
  );

  it('default config is SANDBOX_WORLD_SEED and SANDBOX_WARP_MINUTES * 600 ticks', () => {
    expect(parseSandbox(true, '?sandbox')).toEqual({ worldSeed: SANDBOX_WORLD_SEED, warpTicks: SANDBOX_WARP_MINUTES * 600 });
  });

  it('seed= overrides the world seed', () => {
    expect(parseSandbox(true, '?sandbox&seed=7')).toEqual({ ...DEFAULT, worldSeed: 7 });
    expect(parseSandbox(true, '?seed=42&sandbox=1')).toEqual({ ...DEFAULT, worldSeed: 42 });
  });

  it.each(['0', '-2', '1.5', 'abc', ''])('seed=%s falls back to the default seed', (v) => {
    expect(parseSandbox(true, `?sandbox&seed=${v}`)).toEqual(DEFAULT);
  });

  it('warp= sets the warp in game minutes (600 ticks each)', () => {
    expect(parseSandbox(true, '?sandbox&warp=2')!.warpTicks).toBe(1200);
    expect(parseSandbox(true, '?sandbox&warp=0')!.warpTicks).toBe(0);
    expect(parseSandbox(true, '?sandbox&warp=0.5')!.warpTicks).toBe(300);
  });

  it('warp= clamps to 0..SANDBOX_MAX_WARP_MINUTES', () => {
    expect(parseSandbox(true, '?sandbox&warp=999')!.warpTicks).toBe(SANDBOX_MAX_WARP_MINUTES * 600);
    expect(parseSandbox(true, '?sandbox&warp=-3')!.warpTicks).toBe(0);
    expect(parseSandbox(true, `?sandbox&warp=${SANDBOX_MAX_WARP_MINUTES}`)!.warpTicks).toBe(SANDBOX_MAX_WARP_MINUTES * 600);
  });

  it.each(['abc', '', '%20'])('warp=%s falls back to the default warp', (v) => {
    expect(parseSandbox(true, `?sandbox&warp=${v}`)).toEqual(DEFAULT);
  });

  it('seed and warp are independent', () => {
    expect(parseSandbox(true, '?sandbox&seed=9&warp=abc')).toEqual({ worldSeed: 9, warpTicks: DEFAULT.warpTicks });
    expect(parseSandbox(true, '?sandbox&seed=abc&warp=1')).toEqual({ worldSeed: SANDBOX_WORLD_SEED, warpTicks: 600 });
  });
});

describe('applySandboxCheats', () => {
  const mk = (over: Partial<WorldState> = {}): WorldState => {
    const w = createWorld(createTerrain(), 1);
    return Object.assign(w, over);
  };

  it('raises player mana to MAX_MANA and leaves the rival alone', () => {
    const w = mk();
    w.mana[0] = 10;
    w.mana[1] = 123;
    applySandboxCheats(w);
    expect(w.mana[0]).toBe(MAX_MANA);
    expect(w.mana[1]).toBe(123);
  });

  it('keeps mana at MAX_MANA when it is already full', () => {
    const w = mk();
    w.mana[0] = MAX_MANA;
    applySandboxCheats(w);
    expect(w.mana[0]).toBe(MAX_MANA);
  });

  it('clears the player power cooldowns and leaves the rival cooldowns', () => {
    const w = mk({ powerReadyAt: [{ earthquake: 9999, tsunami: 5000 }, { earthquake: 7777, swamp: 1 }] });
    applySandboxCheats(w);
    expect(w.powerReadyAt![0]).toEqual({});
    expect(w.powerReadyAt![1]).toEqual({ earthquake: 7777, swamp: 1 });
  });

  it('does not throw when powerReadyAt is undefined, and leaves it undefined', () => {
    const w = mk();
    delete w.powerReadyAt;
    w.mana[0] = 0;
    expect(() => applySandboxCheats(w)).not.toThrow();
    expect(w.powerReadyAt).toBeUndefined();
    expect(w.mana[0]).toBe(MAX_MANA);
  });

  it('honours the tribe argument', () => {
    const w = mk({ powerReadyAt: [{ earthquake: 100 }, { earthquake: 200 }] });
    w.mana[0] = 5;
    w.mana[1] = 6;
    applySandboxCheats(w, 1);
    expect(w.mana[1]).toBe(MAX_MANA);
    expect(w.mana[0]).toBe(5);
    expect(w.powerReadyAt![1]).toEqual({});
    expect(w.powerReadyAt![0]).toEqual({ earthquake: 100 });
  });
});

/** Mirrors boot() in src/main.ts: default island, sandbox world seed, rng 12345, headless warp, then the cheats. */
function bootSandboxWorld(): { world: WorldState; rng: () => number } {
  const world = createWorld(createTerrain(), SANDBOX_WORLD_SEED);
  const rng = mulberry32(12345);
  const warpTicks = SANDBOX_WARP_MINUTES * TICKS_PER_MINUTE;
  for (let i = 0; i < warpTicks; i++) {
    tickWorld(world, rng);
    if (i % 600 === 0) drainEvents(world);
  }
  drainEvents(world);
  applySandboxCheats(world);
  return { world, rng };
}

describe('default sandbox world', () => {
  it('gives both tribes a Tsunami target (if this fails, pick a new SANDBOX_WORLD_SEED)', () => {
    const { world } = bootSandboxWorld();
    const hint =
      'The default dev sandbox no longer has coastal villages after the warp (a sim change moved or changed them). ' +
      'Pick a new SANDBOX_WORLD_SEED in src/ui/devSandboxLogic.ts (and update docs/ui/debug-panel.md) that gives both tribes a Tsunami target.';

    const toRival = tsunamiTarget(world, 0);
    expect(toRival, hint).not.toBeNull();
    const [x, z] = toRival!;
    const plan = predictTsunami(world, x, z);
    expect(plan, hint).not.toBeNull();
    const n = world.terrain.size;
    const hit = new Set(plan!.tiles.map((c) => c.z * n + c.x));
    const rivalHit = world.houses.filter((h) => h.tribe === 1 && hit.has(Math.floor(h.z) * n + Math.floor(h.x))).length;
    const ownHit = world.houses.filter((h) => h.tribe === 0 && hit.has(Math.floor(h.z) * n + Math.floor(h.x))).length;
    expect(rivalHit, `${hint} (wave from ${x},${z} reaches ${rivalHit} rival houses, need 3)`).toBeGreaterThanOrEqual(3);
    expect(ownHit).toBe(0);

    expect(tsunamiTarget(world, 1), hint).not.toBeNull();
    expect(world.winner).toBeNull();
    expect(world.tick).toBe(SANDBOX_WARP_MINUTES * TICKS_PER_MINUTE);
  });

  it('is deterministic: booting twice gives the same target', () => {
    expect(tsunamiTarget(bootSandboxWorld().world, 0)).toEqual(tsunamiTarget(bootSandboxWorld().world, 0));
  });
});

describe('sandbox integration', () => {
  it('casts Tsunami twice in a row with no mana or cooldown block', () => {
    const { world, rng } = bootSandboxWorld();
    const target = tsunamiTarget(world, 0);
    expect(target, 'no Tsunami target in the default sandbox; pick a new SANDBOX_WORLD_SEED').not.toBeNull();
    const [x, z] = target!;
    expect(world.mana[0]).toBe(MAX_MANA);
    expect(world.tsunamis?.length ?? 0).toBe(0);

    // Same step as main.ts in sandbox mode: tick, then cheats.
    const step = () => { tickWorld(world, rng); applySandboxCheats(world); };

    queueAction(world, { kind: 'power', tribe: 0, power: 'tsunami', x, z });
    step();
    expect(world.tsunamis).toHaveLength(1);
    expect(world.mana[0]).toBe(MAX_MANA);

    queueAction(world, { kind: 'power', tribe: 0, power: 'tsunami', x, z });
    step();
    expect(world.tsunamis).toHaveLength(2);
    expect(world.mana[0]).toBe(MAX_MANA);
  });
});
