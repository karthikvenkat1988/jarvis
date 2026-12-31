// Jarvis main process: the see-through overlay window, tray icon, global shortcuts,
// reminders, settings, and the bridge between the HUD, the speech model and Claude.
const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, screen, shell, session, nativeImage,
  Notification, safeStorage, utilityProcess, systemPreferences, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');
const { Apps } = require('./apps');
const { Brain, DEFAULT_MODEL } = require('./brain');
const { Connect } = require('./connect');
const { Handwriting, TRAINING_WORDS } = require('./handwriting');

const ROOT = path.join(__dirname, '..');
const ASR_MODEL = 'onnx-community/whisper-base';
if (process.env.JARVIS_DATA_DIR) app.setPath('userData', process.env.JARVIS_DATA_DIR);
const DATA = app.getPath('userData');

if (process.platform === 'linux') app.commandLine.appendSwitch('enable-transparent-visuals');

// The HUD is served from app://jarvis/... instead of file://, because Chromium won't fetch() local files
// (the hand-tracking engine needs to), and camera access needs a secure page.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);
const SERVED = ['renderer', 'assets', path.join('node_modules', '@mediapipe', 'tasks-vision')].map((d) => path.join(ROOT, d) + path.sep);
function serveAppProtocol() {
  protocol.handle('app', (req) => {
    const { host, pathname } = new URL(req.url);
    const file = path.normalize(path.join(ROOT, decodeURIComponent(pathname)));
    // only the HUD's own folders, never anything else on disk
    if (host !== 'jarvis' || !SERVED.some((d) => file.startsWith(d))) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}
const HUD_URL = (page) => `app://jarvis/renderer/${page}` + (process.env.JARVIS_TEST ? '?test=1' : '');
if (!app.requestSingleInstanceLock()) app.quit();

// ---------- settings ----------
const SETTINGS_FILE = path.join(DATA, 'settings.json');
const DEFAULT_SETTINGS = {
  model: DEFAULT_MODEL, speak: true, showCamera: true, apiKey: null,
  wakeWord: false,          // listen for "Jarvis…" all the time (on-device only)
  calendar: 'google',       // 'google' (opens Google Calendar) or 'app' (opens an .ics in your calendar app)
  email: 'default',         // 'default' (your mail app) or 'gmail'
  notionToken: null, notionPage: '',
};
let settings = { ...DEFAULT_SETTINGS };
try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }; } catch {}

function saveSettings() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}
// Keys and tokens are encrypted with the OS keychain when one is available.
function getSecret(name) {
  const k = settings[name];
  if (!k) return null;
  try {
    if (k.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(k.slice(4), 'base64'));
    if (k.startsWith('plain:')) return Buffer.from(k.slice(6), 'base64').toString();
  } catch {}
  return null;
}
function setSecret(name, value) {
  if (!value) settings[name] = null;
  else if (safeStorage.isEncryptionAvailable()) settings[name] = 'enc:' + safeStorage.encryptString(value).toString('base64');
  else settings[name] = 'plain:' + Buffer.from(value).toString('base64');
  saveSettings();
}
const getApiKey = () => getSecret('apiKey');
const hasCredentials = () => !!(getApiKey() || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE || hasAntProfile());
function hasAntProfile() {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  return fs.existsSync(path.join(home, '.config', 'anthropic'));
}

// ---------- data ----------
const APPS_FILE = path.join(DATA, 'apps.json');
fs.mkdirSync(DATA, { recursive: true });
if (!fs.existsSync(APPS_FILE)) fs.copyFileSync(path.join(ROOT, 'assets', 'apps.default.json'), APPS_FILE);
const store = new Store(DATA);
const apps = new Apps(APPS_FILE);
// In tests, links and files are recorded instead of opened.
const openedLog = path.join(DATA, 'opened.log');
const openExternal = process.env.JARVIS_TEST ? async (u) => fs.appendFileSync(openedLog, u + '\n') : (u) => shell.openExternal(u);
const openPath = process.env.JARVIS_TEST ? async (f) => { fs.appendFileSync(openedLog, f + '\n'); return ''; } : (f) => shell.openPath(f);
const handwriting = new Handwriting(DATA);
const connect = new Connect({
  dataDir: DATA,
  getConfig: () => ({ calendar: settings.calendar, email: settings.email, notionToken: getSecret('notionToken'), notionPage: settings.notionPage }),
  openExternal,
  openPath,
});
const brain = new Brain({ store, apps, connect, handwriting, openUrl: openExternal, getApiKey, getModel: () => settings.model });

let hud = null;
let tray = null;
let settingsWin = null;
const send = (ch, payload) => hud && !hud.isDestroyed() && hud.webContents.send(ch, payload);
store.on('changed', () => send('notes-changed'));

// ---------- speech recognition (utility process) ----------
let asrProc = null;
let asrState = { state: 'loading', pct: 0 };
const asrJobs = new Map();
let asrSeq = 0;
function startAsr() {
  asrProc = utilityProcess.fork(path.join(__dirname, 'asr.mjs'), [], { serviceName: 'jarvis-speech', stdio: 'inherit' });
  asrProc.on('message', (m) => {
    if (m.type === 'progress') asrState = { state: 'downloading', pct: m.pct };
    else if (m.type === 'ready') asrState = { state: 'ready', pct: 100 };
    else if (m.type === 'result' || (m.type === 'error' && m.id)) {
      const job = asrJobs.get(m.id);
      asrJobs.delete(m.id);
      if (job) m.type === 'result' ? job.resolve(m.text) : job.reject(new Error(m.message));
      return;
    } else if (m.type === 'error') asrState = { state: 'error', message: m.message };
    send('asr-status', asrState);
  });
  asrProc.on('exit', (code) => {
    for (const job of asrJobs.values()) job.reject(new Error('Speech engine stopped'));
    asrJobs.clear();
    if (!app.isQuitting) {
      asrState = { state: 'error', message: `Speech engine stopped (${code}), restarting…` };
      send('asr-status', asrState);
      setTimeout(startAsr, 2000);
    }
  });
  asrProc.postMessage({ type: 'init', cacheDir: process.env.JARVIS_MODEL_CACHE || path.join(DATA, 'models'), model: ASR_MODEL });
}
function transcribe(audio) {
  const id = ++asrSeq;
  return new Promise((resolve, reject) => {
    asrJobs.set(id, { resolve, reject });
    asrProc.postMessage({ type: 'transcribe', id, audio });
  });
}

// ---------- assistant ----------
let askAbort = null;
async function ask(input) {
  askAbort?.abort();
  askAbort = new AbortController();
  try {
    return await brain.ask(input, { signal: askAbort.signal });
  } catch (e) {
    // No Claude key: still useful for speech. App commands and plain notes work offline.
    if (e.kind === 'no-key' && input.text) return localAssist(input.text);
    return { reply: e.message, actions: [], error: e.kind || 'other' };
  }
}
async function localAssist(text) {
  const m = text.trim().match(/^(open|launch|start|close|quit)\s+(.+?)[.!?]*$/i);
  if (m) {
    try {
      const msg = /^(close|quit)$/i.test(m[1]) ? await apps.close(m[2]) : await apps.open(m[2]);
      return { reply: msg + '.', actions: [{ type: 'app', text: msg }] };
    } catch (e) {
      return { reply: e.message, actions: [], error: 'app' };
    }
  }
  const n = store.add({ text, tags: [], source: 'voice' });
  return { reply: `Noted: ${n.text}. Add a Claude key in Settings for reminders and smarter answers.`, actions: [{ type: 'saved', id: n.id, text: n.text }], offline: true };
}

// ---------- reminders ----------
function checkReminders() {
  for (const n of store.takeDue()) {
    send('reminder', n);
    if (Notification.isSupported()) new Notification({ title: 'Jarvis reminder', body: n.text, silent: false }).show();
  }
}

// ---------- windows ----------
function createHud() {
  const { bounds } = screen.getPrimaryDisplay();
  hud = new BrowserWindow({
    ...bounds,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false, // never steals your keyboard
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false, // keep tracking hands while other apps are focused
    },
  });
  hud.setAlwaysOnTop(true, 'screen-saver');
  hud.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  hud.setIgnoreMouseEvents(true, { forward: true }); // clicks pass through to your desktop
  hud.loadURL(HUD_URL('index.html'));
  hud.once('ready-to-show', () => hud.showInactive());
  if (process.env.JARVIS_DEVTOOLS) hud.webContents.openDevTools({ mode: 'detach' });
}

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) return settingsWin.focus();
  settingsWin = new BrowserWindow({
    width: 560, height: 820, title: 'Jarvis settings', backgroundColor: '#05080d', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  settingsWin.loadURL(HUD_URL('settings.html'));
}

function toggleHud() {
  if (!hud) return;
  if (hud.isVisible()) { hud.hide(); send('hud-hidden', true); }
  else { hud.showInactive(); send('hud-hidden', false); }
  buildTray();
}

function buildTray() {
  const icon = nativeImage.createFromPath(path.join(ROOT, 'assets', 'tray.png'));
  if (!tray) {
    tray = new Tray(icon);
    tray.setToolTip('Jarvis');
  }
  const accel = process.platform === 'darwin' ? 'Cmd' : 'Ctrl';
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: hud?.isVisible() ? `Hide HUD   (${accel}+Shift+J)` : `Show HUD   (${accel}+Shift+J)`, click: toggleHud },
    { label: `Talk to Jarvis   (${accel}+Shift+Space)`, click: () => send('ptt') },
    { type: 'separator' },
    { label: 'Train my handwriting…', click: () => { if (!hud.isVisible()) toggleHud(); send('train'); } },
    { label: 'Settings…', click: openSettings },
    { label: 'Open notes file', click: () => shell.openPath(store.mdFile) },
    { label: 'Edit apps list', click: () => shell.openPath(APPS_FILE) },
    { type: 'separator' },
    { label: 'Quit Jarvis', click: () => app.quit() },
  ]));
}

// ---------- IPC ----------
ipcMain.handle('ask', (_e, input) => ask(input));
ipcMain.handle('cancel', () => askAbort?.abort());
ipcMain.handle('transcribe', async (_e, audio) => transcribe(audio));
ipcMain.handle('notes:list', () => store.list());
ipcMain.handle('notes:archive', (_e, id) => store.update(id, { archived: true }));
ipcMain.handle('notes:delete', (_e, id) => store.remove(id));
ipcMain.handle('info', () => ({
  hasKey: hasCredentials(), model: settings.model, speak: settings.speak, showCamera: settings.showCamera,
  platform: process.platform, asr: asrState, apps: apps.names(), dataDir: DATA,
  wakeWord: settings.wakeWord, handwritingSamples: handwriting.count, notion: connect.notionReady,
}));
ipcMain.handle('handwriting:words', () => TRAINING_WORDS);
ipcMain.handle('handwriting:add', (_e, image, text) => { handwriting.add(image, text, 'training'); return handwriting.count; });
ipcMain.handle('handwriting:clear', () => { handwriting.clear(); return 0; });
ipcMain.on('mouse-capture', (_e, on) => hud && hud.setIgnoreMouseEvents(!on, { forward: true }));
ipcMain.on('open-settings', openSettings);
ipcMain.handle('settings:get', () => ({
  model: settings.model, speak: settings.speak, showCamera: settings.showCamera,
  hasSavedKey: !!getApiKey(), hasEnvKey: !getApiKey() && hasCredentials(),
  keyEncrypted: (settings.apiKey || '').startsWith('enc:'), dataDir: DATA,
  wakeWord: settings.wakeWord, calendar: settings.calendar, email: settings.email,
  notionPage: settings.notionPage, hasNotionToken: !!getSecret('notionToken'), handwritingSamples: handwriting.count,
}));
ipcMain.handle('settings:set', (_e, s) => {
  if (typeof s.model === 'string' && s.model.trim()) settings.model = s.model.trim();
  if (typeof s.speak === 'boolean') settings.speak = s.speak;
  if (typeof s.showCamera === 'boolean') settings.showCamera = s.showCamera;
  if (typeof s.wakeWord === 'boolean') settings.wakeWord = s.wakeWord;
  if (['google', 'app'].includes(s.calendar)) settings.calendar = s.calendar;
  if (['default', 'gmail'].includes(s.email)) settings.email = s.email;
  if (typeof s.notionPage === 'string') settings.notionPage = s.notionPage.trim();
  if (s.apiKey !== undefined) setSecret('apiKey', s.apiKey ? String(s.apiKey).trim() : null);
  if (s.notionToken !== undefined) setSecret('notionToken', s.notionToken ? String(s.notionToken).trim() : null);
  if (s.clearHandwriting) handwriting.clear();
  saveSettings();
  send('settings-changed');
  return true;
});

// ---------- startup ----------
app.whenReady().then(async () => {
  serveAppProtocol();
  if (process.platform === 'darwin') {
    app.dock?.hide(); // lives in the menu bar, not the Dock
    await systemPreferences.askForMediaAccess('camera').catch(() => {});
    await systemPreferences.askForMediaAccess('microphone').catch(() => {});
  }
  // The HUD may use the camera and microphone; nothing else is granted.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => perm === 'media');

  startAsr();
  // Linux compositors need a moment before a transparent window can be created.
  setTimeout(createHud, process.platform === 'linux' ? 300 : 0);
  setTimeout(buildTray, process.platform === 'linux' ? 400 : 0);
  globalShortcut.register('CommandOrControl+Shift+J', toggleHud);
  globalShortcut.register('CommandOrControl+Shift+Space', () => send('ptt'));
  setInterval(checkReminders, 10_000);
  checkReminders();
});
app.on('second-instance', () => hud && hud.showInactive());
app.on('before-quit', () => { app.isQuitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); asrProc?.kill(); });
app.on('window-all-closed', (e) => e.preventDefault?.()); // keep running in the tray
