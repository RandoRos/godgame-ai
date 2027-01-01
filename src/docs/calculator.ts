// Pacing calculator: how long things take in real time at a given game speed, frame rate and village size.
// All inputs come from the real PACING / POWER_COST / ECO_PERIOD values.
import { PACING, POWER_COST, ECO_PERIOD, ECO_PUBLISH_PERIOD, HOUSE_LEVELS } from '../sim';
import { HOUSE_LEVEL_NAMES, SPEED_MAX, SPEED_MIN, SLIDER_STEPS, sliderToSpeed, speedToSlider, formatSpeed } from '../ui/debugPanelLogic';
import { MAX_STEPS_PER_FRAME, TICK_MS, TICKS_PER_SEC } from './data';
import { fmtSeconds, h } from './dom';

interface Row { what: string; ticks: number; note?: string }

function rows(fertility: number, timber: number, housed: number): { group: string; items: Row[] }[] {
  const P = PACING;
  const roadStep = (t: number) => Math.max(4, Math.round(t * 0.75));
  const houses: Row[] = [];
  let total = 0;
  for (let l = 2; l <= HOUSE_LEVELS; l++) {
    const t = P.upgradeTicks[l]! / timber;
    total += t;
    houses.push({ what: `${HOUSE_LEVEL_NAMES[l - 2]} → ${HOUSE_LEVEL_NAMES[l - 1]}`, ticks: t, note: `upgradeTicks[${l}] / timber` });
  }
  houses.push({ what: 'Tent → Castle (total build time)', ticks: total, note: 'land must allow each tier' });
  const growth: Row[] = [];
  for (let l = 1; l <= HOUSE_LEVELS; l++) {
    const per = P.growthTicks[l]! / fertility;
    growth.push({ what: `${HOUSE_LEVEL_NAMES[l - 1]}: one person / fill ${P.capacity[l]} from 1`, ticks: per, note: `fill: ${fmtSeconds(((P.capacity[l]! - 1) * per) / TICKS_PER_SEC)} at 1×` });
  }
  const income = housed * P.manaPerPop; // mana per tick, houses only
  const mana: Row[] = (Object.keys(POWER_COST) as (keyof typeof POWER_COST)[]).map((p) => ({
    what: `Afford ${p} (${POWER_COST[p]} mana) from 0`, ticks: income > 0 ? POWER_COST[p] / income : Infinity,
    note: `${housed} housed people × ${P.manaPerPop}/tick`,
  }));
  mana.push({ what: `Fill to maxMana (${P.maxMana})`, ticks: income > 0 ? P.maxMana / income : Infinity });
  return [
    { group: 'Walkers', items: [
      { what: 'Step one tile (settle)', ticks: P.walkerMoveTicks },
      { what: 'Step one tile on a road (settle)', ticks: roadStep(P.walkerMoveTicks) },
      { what: 'Step one tile (orders, engaging, recall, expand)', ticks: P.marchMoveTicks },
      { what: 'Mean wait before founding a tent on a free site', ticks: 1 / P.settleChance, note: '1 / settleChance' },
    ] },
    { group: 'Houses (build)', items: houses },
    { group: 'Houses (growth)', items: growth },
    { group: 'Houses (veterans, consolidation)', items: [
      { what: '+1 veteran combat strength', ticks: P.houseVeteranTicks, note: `cap per tier: ${P.houseMaxBonus.slice(1).join(', ')}` },
      { what: 'Consolidation check', ticks: P.houseMergePeriodTicks },
    ] },
    { group: 'Mana', items: mana },
    { group: 'Combat', items: [
      { what: 'Melee round', ticks: P.combatPeriodTicks },
      { what: 'Raid round', ticks: P.raidPeriodTicks },
      { what: 'Muster a fighter (per house)', ticks: P.musterPeriodTicks },
      { what: 'Recall window', ticks: P.recallDurationTicks },
      { what: 'Village alarm after the last enemy hit', ticks: P.alarmTicks },
    ] },
    { group: 'Fire', items: [
      { what: 'Ignition (house still standing, flames on the roof)', ticks: P.fireStageTicks[1] },
      { what: 'Fully engulfed', ticks: P.fireStageTicks[2] },
      { what: 'Smoldering ruin (blocks building on its tile)', ticks: P.fireStageTicks[3] },
      { what: 'From the fall to a buildable tile', ticks: P.fireStageTicks[1] + P.fireStageTicks[2] + P.fireStageTicks[3] },
    ] },
    { group: 'Rival AI', items: [
      { what: 'AI decision step', ticks: P.aiPeriod },
      { what: 'Earliest attack wave', ticks: P.aiAttackGraceTicks, note: 'unless provoked' },
      { what: 'Earliest power (Swamp)', ticks: P.aiPowerGraceTicks, note: 'unless provoked' },
      { what: 'Earliest Earthquake', ticks: P.aiEarthquakeGraceTicks, note: 'unless provoked' },
      { what: 'Wave length at dominance 1', ticks: P.aiWaveMaxTicks, note: '× dominance, up to aiMaxDominance' },
      { what: 'Cooldown after a wave at dominance 1', ticks: P.aiWaveCooldownTicks, note: '÷ dominance' },
      { what: 'Power consideration period', ticks: P.aiPowerPeriodTicks },
      { what: 'Starts flattening 5×5 yards', ticks: P.aiBigYardAfterTick },
    ] },
    { group: 'Ecology', items: [
      { what: 'Ecology step', ticks: ECO_PERIOD },
      { what: 'Forest/road changes reach the renderer (up to)', ticks: ECO_PUBLISH_PERIOD },
    ] },
  ];
}

export function renderCalculator(root: HTMLElement): void {
  const speedIn = h('input', { type: 'range', min: 0, max: SLIDER_STEPS, value: speedToSlider(1), 'aria-label': 'Game speed' });
  const fpsIn = h('input', { type: 'range', min: 10, max: 144, value: 60, 'aria-label': 'Frame rate' });
  const fertIn = h('input', { type: 'range', min: 0.85, max: 1.35, step: 0.01, value: 1, 'aria-label': 'Fertility multiplier' });
  const timberIn = h('input', { type: 'range', min: 1, max: 1.2, step: 0.01, value: 1, 'aria-label': 'Timber multiplier' });
  const popIn = h('input', { type: 'range', min: 1, max: 200, value: 10, 'aria-label': 'Housed population' });
  const out = { speed: h('output'), fps: h('output'), fert: h('output'), timber: h('output'), pop: h('output'), eff: h('div', { class: 'dz-eff' }) };
  const tbody = h('tbody');

  function draw(): void {
    const speed = sliderToSpeed(Number(speedIn.value));
    const fps = Number(fpsIn.value);
    const fert = Number(fertIn.value), timber = Number(timberIn.value), pop = Number(popIn.value);
    // advanceClock runs at most MAX_STEPS_PER_FRAME ticks per frame and drops the rest.
    const wanted = speed * TICKS_PER_SEC;
    const cap = fps * MAX_STEPS_PER_FRAME;
    const real = Math.min(wanted, cap);
    const eff = real / TICKS_PER_SEC;
    out.speed.textContent = formatSpeed(speed);
    out.fps.textContent = `${fps} fps`;
    out.fert.textContent = `${fert.toFixed(2)}×`;
    out.timber.textContent = `${timber.toFixed(2)}×`;
    out.pop.textContent = String(pop);
    out.eff.replaceChildren(
      h('b', {}, `Effective speed ${Number(eff.toPrecision(3))}×`),
      ` — ${Number(real.toPrecision(4))} ticks/s (TICK_MS ${TICK_MS} ms, max ${MAX_STEPS_PER_FRAME} ticks/frame = ${cap} ticks/s at ${fps} fps)`,
      wanted > cap ? h('span', { class: 'dz-warn' }, ' · capped: the backlog is dropped, so the game runs slower than the slider') : '',
    );
    tbody.replaceChildren();
    for (const g of rows(fert, timber, pop)) {
      tbody.append(h('tr', { class: 'dz-group' }, h('th', { colspan: 5 }, g.group)));
      for (const r of g.items) {
        tbody.append(h('tr', {},
          h('td', {}, r.what),
          h('td', { class: 'dz-val' }, Number.isFinite(r.ticks) ? String(Math.round(r.ticks * 10) / 10) : '∞'),
          h('td', { class: 'dz-sec' }, fmtSeconds(r.ticks / TICKS_PER_SEC)),
          h('td', { class: 'dz-sec dz-hl' }, fmtSeconds(r.ticks / real)),
          h('td', { class: 'dz-note' }, r.note ?? ''),
        ));
      }
    }
  }
  for (const i of [speedIn, fpsIn, fertIn, timberIn, popIn]) i.addEventListener('input', draw);

  const field = (label: string, input: HTMLInputElement, o: HTMLOutputElement, hint: string) =>
    h('label', { class: 'dz-field' }, h('span', {}, label), input, o, h('small', {}, hint));
  root.append(
    h('div', { class: 'dz-fields' },
      field('Game speed', speedIn, out.speed, `debug panel slider, ${SPEED_MIN}×..${SPEED_MAX}× (log, snaps)`),
      field('Frame rate', fpsIn, out.fps, 'limits catch-up ticks per frame'),
      field('Fertility', fertIn, out.fert, 'fertilityMultiplier: 0.85 dry .. 1.35 river valley'),
      field('Timber bonus', timberIn, out.timber, 'timberMultiplier: up to 1.2 near woodland'),
      field('Housed people', popIn, out.pop, 'for mana income (walkers ignored)'),
    ),
    out.eff,
    h('div', { class: 'dz-scroll' }, h('table', { class: 'dz-table dz-calc' },
      h('thead', {}, h('tr', {}, h('th', {}, 'What'), h('th', {}, 'Ticks'), h('th', {}, 'At 1×'), h('th', {}, 'Real time now'), h('th', {}, 'Note'))),
      tbody)),
  );
  draw();
}
