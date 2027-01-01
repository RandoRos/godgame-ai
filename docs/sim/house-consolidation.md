# Friendly house consolidation (`stepHouseConsolidation` in `src/sim/people.ts`)

**Purpose.** Since #55 (issue #54), a cottage or manor whose only obstacle to a bigger tier is crowding by its own tribe's
houses absorbs one of them, Populous-style. Without it, tents that settled inside a flat 5×5 kept the plateau from ever
growing a castle.

## When it runs

In [`stepPeople`](../../src/sim/people.ts#L1284), after raids and before the house update, on ticks where `tick > 0`,
`tick % houseMergePeriodTicks === 0` ([`houseMergePeriodTicks`](../../src/sim/pacing.ts#L151) = 300, every 30 s) and there are
at least two houses. It applies to both tribes.

## Who absorbs whom

Houses are ranked by `outranks`: higher level, then more people, then older (`age`), then lower id. Hubs are visited in
that order, and each hub absorbs at most one house per check.

A house is a **hub** when:

- its level is 3 (cottage) or 4 (manor);
- its `age` is at least `houseMergePeriodTicks` (300);
- it hasn't been absorbed in this check;
- its *potential* level is higher than both its current level and what its land supports now, and at least one friendly
  house is in the way.

The potential level repeats the [tier land rules](people-and-houses.md#house-tiers) over the 5×5 around the hub, but counts a
tile holding only friendly houses as free (those houses are the *blockers*). Tiles must still be flat at the hub's height and
free of swamps, rivers and enemy houses.

The **victim** is the lowest-ranked blocker that the hub outranks and that hasn't been absorbed yet.

## What happens

1. `transfer = max(1, population of the victim)`; `intoHub = min(capacity(hub level) − hub pop, transfer)`.
2. The hub gains `intoHub` people, takes `max(hub age, victim age)`, and gets
   [`houseMergeBuildBonus`](../../src/sim/pacing.ts#L153) (100) build progress.
3. `floor(transfer − intoHub)` people that don't fit leave as one walker on the victim's tile, strength capped at
   `maxStrength` (8), with a `walkerSpawned` event (reason `evict`).
4. The victim is removed (`houseDestroyed` event, so render plays the destroy effect) and its tile is freed in the
   spatial index.

The doc comment says no people are lost, but the arithmetic can drop a few: the victim's fractional population, the
fraction left by the `floor`, and any overflow above 8 (possible when a full manor absorbs another manor with up to 12 people).

## Effect on pacing

Together with shorter `upgradeTicks` (`[0, 0, 450, 850, 1500, 1800]`, about 7.6 min from tent to castle) this lets a
crowded plateau become a manor and then a castle once the land around the hub is flat. It doesn't flatten land: on the
default seeds a passive player still never got above cottage in 60 game minutes ([pacing](pacing.md#measured-pacing-default-game)).

Tests: `tests/pacing.test.ts` "a Cottage on a flat 5x5 plateau absorbs crowding friendly tents/huts and upgrades to Castle (#54)"
and "two equal Cottages crowding one flat 5x5 plateau consolidate deterministically; enemy houses are never absorbed (#54)".
