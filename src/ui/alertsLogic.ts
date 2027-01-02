// Pure alert rules for divine powers (#44), kept apart from the DOM toasts in alerts.ts so tests can run headless.
import { MAJOR_POWERS } from '../sim/powers';
import type { PowerId, SimEvent } from '../sim/types';

/** Display name per power. */
export const POWER_LABEL: Record<PowerId, string> = {
  swamp: 'Swamp',
  earthquake: 'Earthquake',
  tsunami: 'Tsunami',
};

/** One toast: text, style, and the world point a click focuses. */
export interface PowerAlert {
  text: string;
  tone: 'danger';
  x: number;
  z: number;
}

/**
 * Ticks in `events` on which a disaster (Earthquake, Tsunami) killed people. Their `houseDamaged` events are disaster
 * losses, not raids, so the feed skips "Your house is under attack!" for them (the power alerts cover it).
 */
export function disasterTicks(events: readonly SimEvent[]): Set<number> {
  const out = new Set<number>();
  for (const e of events) if (e.kind === 'disasterCasualties') out.add(e.tick);
  return out;
}

/**
 * The alert for a rival power event, or null. Only major powers (`MAJOR_POWERS`) alert; Swamp never does.
 * Tsunami: a warning at the cast (`tsunamiIncoming`, before the wave lands) and a second alert at landfall
 * (`tsunamiHit`); its `powerCast` is skipped so the warning is not doubled. Other major powers alert on `powerCast`.
 */
export function powerAlert(e: SimEvent): PowerAlert | null {
  if (e.kind === 'powerCast') {
    if (e.tribe !== 1 || e.power === 'tsunami' || !MAJOR_POWERS.has(e.power)) return null;
    return { text: `Rival deity cast ${POWER_LABEL[e.power]}!`, tone: 'danger', x: e.x, z: e.z };
  }
  if (e.kind === 'tsunamiIncoming' && e.tribe === 1 && MAJOR_POWERS.has('tsunami')) {
    return { text: 'Tsunami incoming! The rival deity called a wave', tone: 'danger', x: e.x, z: e.z };
  }
  if (e.kind === 'tsunamiHit' && e.tribe === 1 && MAJOR_POWERS.has('tsunami')) {
    return { text: 'Tsunami struck the coast!', tone: 'danger', x: e.x, z: e.z };
  }
  return null;
}
