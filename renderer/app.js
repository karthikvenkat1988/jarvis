// The HUD: ties together hand tracking, the ink, voice, Claude, note cards and reminders.
import { HandTracker } from './hands.js';
import { FX } from './fx.js';
import { Mic } from './voice.js';
import { Cards } from './cards.js';

const J = window.jarvis;
const $ = (id) => document.getElementById(id);
const TEST = new URLSearchParams(location.search).has('test');

const fx = new FX($('fx'));
const mic = new Mic();
const tracker = new HandTracker($('video'));
const cards = new Cards($('cards'), {
  onArchive: async (id) => { await J.notes.archive(id); refreshNotes(); },
  setMouseCapture: (on) => J.setMouseCapture(on),
});

let info = { asr: { state: 'loading' } };
let state = 'idle'; // idle | listening | transcribing | thinking | speaking | error | training
let level = 0; // 0..1, drives the orb
let lastFrame = null;
let camError = null;

// ---------- orb + captions ----------
const LABELS = { idle: 'STANDBY', listening: 'LISTENING', transcribing: 'TRANSCRIBING', thinking: 'THINKING', speaking: 'SPEAKING', error: 'ERROR', training: 'LEARNING' };
function setState(s) {
  state = s;
  $('core').className = s;
  $('state').textContent = LABELS[s];
}

let fadeTimer = null, typeTimer = null;
function showYou(text) {
  $('you').textContent = text;
  keepCaptions();
}
function showReply(text, { err = false } = {}) {
  clearInterval(typeTimer);
  const el = $('reply');
  el.classList.toggle('err', err);
  el.textContent = '';
  // typed out like a terminal, ~120 characters a second, by the clock (a busy page can't slow it down)
  const t0 = performance.now();
  typeTimer = setInterval(() => {
    const i = Math.ceil((performance.now() - t0) * 0.12);
    el.textContent = text.slice(0, i);
    if (i >= text.length) clearInterval(typeTimer);
  }, 16);
  keepCaptions();
}
function keepCaptions() {
  $('captions').classList.remove('faded');
  clearTimeout(fadeTimer);
  fadeTimer = setTimeout(() => state === 'idle' && $('captions').classList.add('faded'), 10_000);
}
function fail(message) {
  showReply(message, { err: true });
  setState('error');
  setTimeout(() => state === 'error' && setState('idle'), 2500);
}

// ---------- speech out ----------
let voice = null;
function pickVoice() {
  const voices = speechSynthesis.getVoices();
  const prefer = ['Daniel', 'Google UK English Male', 'Microsoft Ryan', 'Microsoft George', 'Arthur', 'Oliver'];
  return prefer.map((n) => voices.find((v) => v.name.includes(n))).find(Boolean)
    || voices.find((v) => v.lang === 'en-GB') || voices.find((v) => v.lang.startsWith('en')) || null;
}
function speak(text) {
  if (!info.speak || !('speechSynthesis' in window)) return Promise.resolve();
  return new Promise((resolve) => {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    voice = voice || pickVoice();
    if (voice) u.voice = voice;
    u.rate = 1.04;
    u.pitch = 0.95;
    u.onend = u.onerror = () => resolve();
    speechSynthesis.speak(u);
    setTimeout(resolve, Math.min(20_000, 1500 + text.length * 85)); // some systems never fire onend
  });
}
const stopSpeaking = () => 'speechSynthesis' in window && speechSynthesis.cancel();

// ---------- talking to Jarvis ----------
async function listen() {
  if ((mic.listening && !wake.segment) || state === 'thinking' || state === 'transcribing' || state === 'training') return;
  if (info.asr?.state !== 'ready') {
    return fail(info.asr?.state === 'downloading'
      ? `Still downloading my speech model (${info.asr.pct}%). One moment.`
      : info.asr?.message || 'My speech model is still loading.');
  }
  if (mic.listening && wake.segment) mic.abort(); // the wake-word listener gives up the microphone
  stopSpeaking();
  setState('listening');
  showYou('');
  showReply('');
  let audio;
  try {
    audio = await mic.listen({ onLevel: (v) => { level = v; } });
  } catch (e) {
    return fail(`I can't open the microphone: ${e.message}`);
  }
  if (!audio) { setState('idle'); return showReply("I didn't hear anything."); }
  setState('transcribing');
  let text;
  try {
    text = (await J.transcribe(audio)).trim();
  } catch (e) {
    return fail(`Speech recognition failed: ${e.message}`);
  }
  if (!text) { setState('idle'); return showReply("Sorry, I didn't catch that."); }
  showYou(text);
  await think({ text });
}

async function sendHandwriting() {
  const image = fx.inkToPng();
  if (!image) return;
  const r = $('orb').getBoundingClientRect();
  fx.dissolveInto(r.left + r.width / 2, r.top + r.height / 2);
  showYou('✍ handwriting');
  showReply('');
  await think({ image });
}

async function think(input) {
  setState('thinking');
  const res = await J.ask(input);
  if (res.error === 'cancelled') return setState('idle');
  const fresh = res.actions.filter((a) => a.id && a.type !== 'deleted').map((a) => a.id);
  await refreshNotes(fresh);
  if (res.actions.some((a) => a.type === 'learned')) info = await J.info();
  if (res.error) return fail(res.reply);
  showReply(res.reply);
  setState('speaking');
  await speak(res.reply);
  if (state === 'speaking') setState('idle');
}

// ---------- gestures ----------
const HOLD = { palm: 700, two: 600 };
let held = { kind: null, since: 0, fired: false };
let pinching = false;

function onPalm() {
  if (!$('alert').hidden) return dismissAlert();
  if (training) return fx.hasInk && saveTrainingSample();
  if (mic.listening) return mic.stop(); // second palm: "I'm done talking"
  if (fx.hasInk) return sendHandwriting();
  if (state === 'idle' || state === 'speaking' || state === 'error') listen();
}
function onTwo() {
  if (!$('alert').hidden) return dismissAlert();
  if (training) return fx.hasInk ? fx.clearInk() : stopTraining('Training stopped.');
  if (mic.listening) mic.abort();
  if (state === 'thinking') J.cancel();
  stopSpeaking();
  fx.clearInk();
  showYou('');
  showReply('');
  if (state !== 'thinking') setState('idle');
}

tracker.onFrame((f) => {
  lastFrame = f;
  const { gesture, cursor } = f;

  // ☝ write
  if (gesture === 'point' && !pinching) {
    if (cursor) fx.cur ? fx.penMove(cursor.x, cursor.y, f.raw === 'point') : fx.penDown(cursor.x, cursor.y);
  } else if (fx.cur) fx.penUp();

  // 🤏 grab, drag, release (fling right to archive)
  if (gesture === 'pinch' && cursor) {
    if (!pinching) { pinching = true; cards.grab(cursor.x, cursor.y); }
    else cards.drag(cursor.x, cursor.y);
  } else if (pinching && gesture !== 'pinch') {
    pinching = false;
    cards.release();
  }
  cards.hover(cursor && gesture !== 'pinch' ? cursor.x : null, cursor?.y);

  // ✋ / ✌ hold to act; the ring around the cursor fills while you hold
  let hold = 0;
  if (HOLD[gesture]) {
    if (held.kind !== gesture) held = { kind: gesture, since: f.now, fired: false };
    if (!held.fired) {
      hold = Math.min(1, (f.now - held.since) / HOLD[gesture]);
      if (hold >= 1) {
        held.fired = true;
        hold = 0;
        gesture === 'palm' ? onPalm() : onTwo();
      }
    }
  } else held = { kind: null, since: 0, fired: false };

  fx.hand = { landmarks: f.landmarks, gesture, cursor, hold, holdKind: gesture };
});

// ---------- handwriting training ----------
// Jarvis shows a word, you write it in the air, a palm saves it. The samples teach Claude your handwriting.
let training = null;
async function startTraining() {
  if (training) return;
  if (mic.listening) mic.abort();
  stopSpeaking();
  fx.clearInk(false);
  training = { words: await J.handwriting.words(), i: 0 };
  setState('training');
  showYou('');
  promptTrainingWord();
  speak('Let me learn your handwriting. Write each word I show you, then hold up your palm.');
}
function promptTrainingWord() {
  const { words, i } = training;
  $('train').hidden = false;
  $('train-word').textContent = words[i];
  $('train-step').textContent = `${i + 1} / ${words.length}  ·  ✋ save  ·  ✌ redo / stop`;
  showYou('');
  showReply('');
}
async function saveTrainingSample() {
  const image = fx.inkToPng();
  if (!image) return;
  const r = $('orb').getBoundingClientRect();
  fx.dissolveInto(r.left + r.width / 2, r.top + r.height / 2);
  const total = await J.handwriting.add(image, training.words[training.i]);
  training.i++;
  if (training.i >= training.words.length) stopTraining(`Thank you. I've learned from ${total} samples of your handwriting.`);
  else promptTrainingWord();
}
function stopTraining(message) {
  training = null;
  $('train').hidden = true;
  setState('idle');
  showYou('');
  showReply(message);
  speak(message);
  J.info().then((i) => { info = i; });
}
J.on.train(startTraining);

// ---------- wake word ----------
// When switched on in Settings: Jarvis listens for its name. Each burst of sound is transcribed
// on this computer; anything that doesn't start with "Jarvis" is thrown away and never leaves it.
const WAKE = /^\W*(?:(?:hey|ok|okay|hi|yo)[ ,]+)?(?:jarvis|jarvas|jervis|javis|arvis|garvis|jarvys)\b[\s,.!?:-]*(.*)$/i;
const wake = { running: false, segment: false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wakeLoop() {
  if (wake.running) return;
  wake.running = true;
  while (info.wakeWord) {
    if (state !== 'idle' || mic.listening || info.asr?.state !== 'ready' || document.body.classList.contains('hud-hidden')) { await sleep(400); continue; }
    let audio = null;
    wake.segment = true;
    try {
      audio = await mic.listen({ noSpeechMs: 30_000, maxMs: 8000, silenceMs: 700 });
    } catch (e) {
      console.warn('wake word: microphone unavailable', e.message);
      await sleep(5000);
    } finally {
      wake.segment = false;
    }
    if (!audio || audio.length < 0.4 * 16000 || state !== 'idle' || !info.wakeWord) continue;
    const heard = (await J.transcribe(audio).catch(() => '')).trim();
    const m = WAKE.exec(heard);
    if (!m || state !== 'idle') continue;
    const rest = m[1].trim();
    if (rest.split(/\s+/).filter(Boolean).length >= 2) {
      // "Jarvis, remind me to…": the request came with the name
      showYou(rest);
      showReply('');
      await think({ text: rest });
    } else listen(); // just "Jarvis": now listen for the request
  }
  wake.running = false;
}

// ---------- notes + reminders ----------
async function refreshNotes(fresh = []) {
  cards.render(await J.notes.list(), fresh);
}
function showAlert(text) {
  $('alert-text').textContent = text;
  $('alert').hidden = false;
  clearTimeout(showAlert.t);
  showAlert.t = setTimeout(dismissAlert, 15_000);
}
function dismissAlert() {
  $('alert').hidden = true;
  J.setMouseCapture(false);
}
J.on.reminder((n) => {
  showAlert(n.text);
  speak(`Reminder: ${n.text}`);
  refreshNotes([n.id]);
});
J.on.notesChanged(() => refreshNotes());
J.on.asrStatus((s) => { info.asr = s; });
J.on.pushToTalk(() => (mic.listening ? mic.stop() : listen()));
J.on.hudHidden((hidden) => document.body.classList.toggle('hud-hidden', hidden));
J.on.settingsChanged(async () => { info = await J.info(); applySettings(); wakeLoop(); });

// mouse: these elements catch clicks; everywhere else clicks go through to your desktop
for (const el of [$('gear'), $('alert')]) {
  el.addEventListener('mouseenter', () => J.setMouseCapture(true));
  el.addEventListener('mouseleave', () => J.setMouseCapture(false));
}
$('gear').addEventListener('click', () => J.openSettings());
$('alert').addEventListener('click', dismissAlert);

function applySettings() {
  $('cam').classList.toggle('hidden', !info.showCamera);
}

// ---------- status readout ----------
function updateStatus() {
  const now = new Date();
  $('clock').textContent = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const cam = $('s-cam');
  if (camError) { cam.textContent = camError; cam.className = 'bad'; }
  else if (lastFrame && !tracker.injected) {
    const fps = lastFrame.fps;
    cam.textContent = `${fps} FPS${fps < 20 ? ' · add light' : ''}${lastFrame.drops ? ` · ${lastFrame.drops} dropouts` : ''}`;
    cam.className = fps < 20 ? 'warn' : '';
  }
  $('s-hand').textContent = lastFrame?.landmarks ? lastFrame.gesture.toUpperCase() : 'not in view';
  const a = info.asr || {}, v = $('s-voice');
  v.textContent = { ready: `Whisper · on-device${info.wakeWord ? ' · say "Jarvis"' : ''}`, downloading: `downloading model ${a.pct}%`, error: a.message || 'error', loading: 'loading…' }[a.state] || '…';
  v.className = a.state === 'error' ? 'bad' : a.state === 'ready' ? '' : 'warn';
  const b = $('s-brain');
  b.textContent = info.hasKey ? `Claude · ${info.model}` : 'no API key · offline mode';
  b.className = info.hasKey ? '' : 'warn';
  const h = $('s-ink');
  h.textContent = info.handwritingSamples ? `knows your writing · ${info.handwritingSamples} samples` : 'untrained · tray → Train';
  h.className = info.handwritingSamples ? '' : 'warn';
}

// ---------- frame loop ----------
let lastT = performance.now(), shown = 0;
function frame(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000);
  lastT = t;
  const target = state === 'listening' ? level : state === 'speaking' ? 0.35 + 0.25 * Math.sin(t / 90) : state === 'thinking' ? 0.3 : 0.08;
  shown += (target - shown) * 0.25;
  document.documentElement.style.setProperty('--level', shown.toFixed(3));
  fx.draw(dt);
  requestAnimationFrame(frame);
}

// ---------- start ----------
(async () => {
  info = await J.info();
  applySettings();
  setState('idle');
  refreshNotes();
  setInterval(updateStatus, 500);
  updateStatus();
  requestAnimationFrame(frame);
  setTimeout(() => $('legend').classList.add('faded'), 30_000);
  showReply(info.hasKey ? `Online. ${info.wakeWord ? 'Say "Jarvis", show' : 'Show'} me an open palm to talk, or point to write.` : 'Online, without a Claude key: I can take voice notes and open apps. Add a key in Settings for the rest.');
  wakeLoop();
  try {
    await tracker.start();
  } catch (e) {
    camError = e.name === 'NotAllowedError' ? 'camera blocked' : e.name === 'NotFoundError' ? 'no camera found' : 'camera error';
    console.error('camera', e);
  }
})();

if (TEST) window.jarvisTest = { tracker, fx, cards, mic, get state() { return state; }, listen, onPalm, onTwo, refreshNotes, startTraining, get training() { return training; }, get wake() { return wake; } };
