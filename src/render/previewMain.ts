import { startPreview } from './preview';
import { createAudio } from '../ui/audio';
import { createFireAudio } from '../ui/fireAudio';

const el = document.getElementById('app')!;
// view=fire: fire crackle, audible only after a click or key press (the AudioContext unlocks on a user gesture).
// Wired here, in the entry point, so preview.ts stays render-only. `__audio` exposes the engine for checks.
const fireView = new URLSearchParams(location.search).get('view') === 'fire';
const audio = fireView ? createAudio() : null;
const fireAudio = audio ? createFireAudio(audio, import.meta.env.BASE_URL) : null;
Object.assign(window as object, { __audio: audio, __fireAudio: fireAudio });
startPreview(el, { onFrame: (view) => fireAudio?.update(view.fireSounds(), view.camera) });
