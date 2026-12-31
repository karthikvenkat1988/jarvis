// End-to-end test of the stage-2 features in the real app: the "Jarvis" wake word, handwriting
// training and correction, calendar, email and Notion. Stand-ins: a synthetic camera, a WAV file as the
// microphone, and a local server playing both Claude and Notion. Links and files Jarvis would open are
// recorded to opened.log instead (JARVIS_TEST).
// Usage: xvfb-run -a node test/e2e-stage2.cjs <empty-data-dir> <model-cache-dir> <"Jarvis, add lunch…".wav>
const { _electron } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { hand } = require('./helpers.cjs');

const [dataDir, modelCache, wav] = process.argv.slice(2);
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// start with the wake word switched on
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ wakeWord: true, speak: false }));

const claude = [], notion = [];
function nextFriday1pm() {
  const d = new Date();
  d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7 || 7));
  d.setHours(13, 0, 0, 0);
  return d.toISOString();
}
function server(req, res) {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const b = JSON.parse(body || '{}');
    const json = (obj, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/v1/pages') {
      notion.push({ headers: req.headers, body: b });
      return json({ object: 'page', id: 'abc123', url: 'https://www.notion.so/Shopping-abc123' });
    }
    claude.push({ headers: req.headers, body: b });
    const last = b.messages.at(-1);
    const blocks = Array.isArray(last.content) ? last.content : [{ type: 'text', text: last.content }];
    const reply = (content, stop) => json({ id: 'msg_' + claude.length, type: 'message', role: 'assistant', model: b.model, content,
      stop_reason: stop, stop_sequence: null, usage: { input_tokens: 50, output_tokens: 20 } });
    const tool = (name, input) => reply([{ type: 'tool_use', id: 'toolu_' + claude.length, name, input }], 'tool_use');
    const result = blocks.find((x) => x.type === 'tool_result');
    if (result) return reply([{ type: 'text', text: `Done: ${String(result.content).slice(0, 80)}` }], 'end_turn');
    if (blocks.some((x) => x.type === 'image')) return tool('save_note', { text: 'oat mlk', tags: ['shopping'], remind_at: null });
    const text = blocks.map((x) => x.text || '').join(' ');
    if (/it says/i.test(text)) return tool('learn_handwriting', { correct_text: 'oat milk' });
    if (/email/i.test(text)) return tool('draft_email', { to: 'sam@example.com', subject: 'Running late', body: 'Hi Sam, running ten minutes late. See you soon.' });
    if (/notion/i.test(text)) return tool('send_to_notion', { title: 'Shopping', body: 'oat milk\n\neggs', tags: ['shopping'] });
    if (/lunch|calendar/i.test(text)) return tool('add_to_calendar', { title: 'Lunch with Priya', start: nextFriday1pm(), end: null, details: null });
    reply([{ type: 'text', text: 'Hello.' }], 'end_turn');
  });
}

(async () => {
  const srv = http.createServer(server).listen(0);
  const port = srv.address().port;
  const app = await _electron.launch({
    // JARVIS_EXE=dist/linux-unpacked/jarvis tests the packaged app instead of the source
    executablePath: process.env.JARVIS_EXE || require('electron'),
    args: [...(process.env.JARVIS_EXE ? [] : ['.']), '--no-sandbox', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`],
    env: { ...process.env, JARVIS_TEST: '1', JARVIS_DATA_DIR: dataDir, JARVIS_MODEL_CACHE: modelCache,
      ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, JARVIS_NOTION_BASE_URL: `http://127.0.0.1:${port}` },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const W = await win.evaluate(() => innerWidth), H = await win.evaluate(() => innerHeight);
  const inject = (sx, sy, kind) => win.evaluate((l) => window.jarvisTest.tracker.inject(l), hand(sx, sy, kind, W, H));
  const frames = async (n, fn) => { for (let i = 0; i < n; i++) { await fn(i); await win.waitForTimeout(25); } };
  const until = async (fn, ms, label, arg) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const v = await win.evaluate(fn, arg).catch(() => null); if (v) return v; await win.waitForTimeout(250); }
    throw new Error('timed out waiting for ' + label);
  };
  const opened = () => { try { return fs.readFileSync(path.join(dataDir, 'opened.log'), 'utf8').trim().split('\n'); } catch { return []; } };
  const untilNode = async (fn, ms, label) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 250)); }
    throw new Error('timed out waiting for ' + label);
  };
  const write = async (x, y) => {
    await frames(8, () => inject(x, y, 'point'));
    await frames(16, (i) => inject(x + i * 8, y + Math.sin(i / 2) * 30, 'point'));
    await frames(8, () => inject(x + 130, y, 'rest'));
  };
  const ask = (text) => win.evaluate((t) => window.jarvis.ask({ text: t }), text);

  try {
    await until(() => document.getElementById('s-voice').textContent.includes('Jarvis'), 60_000, 'speech model with wake word');
    check('Status shows the wake word is on', true, await win.evaluate(() => document.getElementById('s-voice').textContent));

    // ---- 1. "Jarvis, add lunch with Priya on Friday at 1 to my calendar." (heard through the microphone) ----
    const cal = await untilNode(() => opened().find((l) => l.includes('calendar.google.com')), 60_000, 'calendar link');
    const heard = claude[0].body.messages.at(-1).content[0].text;
    check('Wake word: hands-free request reaches Claude without the name', /add lunch/i.test(heard) && !/jarvis/i.test(heard.split('\n')[1]), JSON.stringify(heard.split('\n')[1]));
    const q = new URL(cal).searchParams;
    const [s, e] = q.get('dates').split('/');
    check('Calendar: Google Calendar event filled in (title, 30 min)', q.get('text') === 'Lunch with Priya' && /^\d{8}T\d{6}Z$/.test(s)
      && (Date.parse(e.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, '$1-$2-$3T$4:$5:$6Z')) - Date.parse(s.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, '$1-$2-$3T$4:$5:$6Z'))) === 30 * 60_000, q.get('dates'));
    // turn the wake word off for the rest (the test microphone repeats the same sentence forever)
    await win.evaluate(() => window.jarvis.settings.set({ wakeWord: false }));
    await until(() => !window.jarvisTest.wake.running, 20_000, 'wake loop to stop');
    await until(() => window.jarvisTest.state === 'idle', 20_000, 'idle');
    const n = claude.length;
    await win.waitForTimeout(12_000);
    check('Wake word off: the microphone is no longer listened to', claude.length === n && !(await win.evaluate(() => window.jarvisTest.mic.listening)));

    // ---- 2. handwriting training: 3 words, then two fingers with no ink stops ----
    await win.evaluate(() => window.jarvisTest.startTraining());
    const word1 = await until(() => !document.getElementById('train').hidden && document.getElementById('train-word').textContent, 5000, 'training word');
    check('Training shows a word to write', !!word1, word1);
    for (let k = 0; k < 3; k++) {
      await write(600, 400);
      await frames(36, () => inject(740, 400, 'palm'));
      await frames(6, () => inject(740, 400, 'rest'));
    }
    const step = await win.evaluate(() => document.getElementById('train-step').textContent);
    check('Each palm saves a sample and moves to the next word', /^4 \/ 12/.test(step), step);
    await frames(30, () => inject(700, 400, 'two'));
    await frames(6, () => inject(700, 400, 'rest'));
    const samples = JSON.parse(fs.readFileSync(path.join(dataDir, 'handwriting', 'samples.json'), 'utf8'));
    check('Two fingers end training; 3 labelled samples saved with pictures', samples.length === 3 && samples.every((x) => fs.existsSync(path.join(dataDir, 'handwriting', x.id + '.png')))
      && (await win.evaluate(() => document.getElementById('train').hidden && !window.jarvisTest.training)), samples.map((x) => x.text).join(', '));
    await until(() => /3 samples/.test(document.getElementById('s-ink').textContent), 3000, 'INK status').catch(() => {});
    check('Status shows Jarvis knows your writing', /3 samples/.test(await win.evaluate(() => document.getElementById('s-ink').textContent)));

    // ---- 3. air writing now comes with your samples ----
    const before = claude.length;
    await write(600, 400);
    await frames(36, () => inject(740, 400, 'palm'));
    await until(() => /oat mlk|Done/.test(document.getElementById('reply').textContent) && window.jarvisTest.state === 'idle', 20_000, 'handwriting reply');
    const imgReq = claude[before].body;
    const ex = imgReq.messages[0].content;
    check('Claude sees your 3 samples (with labels) before the new writing', ex.filter((b) => b.type === 'image').length === 3
      && ex.filter((b) => /That says: "/.test(b.text || '')).length === 3 && imgReq.messages.at(-1).content[0].type === 'image');
    check('Samples are cached (cache_control on the last sample)', ex.at(-1).cache_control?.type === 'ephemeral');

    // ---- 4. correction: "No, it says oat milk" ----
    const corr = await ask('No, it says oat milk');
    const tools = claude.at(-2).body.tools.map((t) => t.name);
    const after = JSON.parse(fs.readFileSync(path.join(dataDir, 'handwriting', 'samples.json'), 'utf8'));
    check('Correction is learned as a new sample', tools.includes('learn_handwriting') && after.length === 4 && after.at(-1).text === 'oat milk' && after.at(-1).source === 'correction', corr.reply);

    // ---- 5. email draft ----
    await ask('Email sam@example.com that I am running late');
    const mail = opened().find((l) => l.startsWith('mailto:'));
    check('Email: draft opened in the mail app, not sent', !!mail && mail.startsWith('mailto:sam%40example.com?subject=Running%20late&body=Hi%20Sam'), mail);
    await win.evaluate(() => window.jarvis.settings.set({ email: 'gmail' }));
    await ask('Email sam@example.com that I am running late');
    const gm = opened().filter((l) => l.includes('mail.google.com')).at(-1);
    check('Email: Gmail compose when chosen in Settings', !!gm && new URL(gm).searchParams.get('to') === 'sam@example.com', gm && gm.slice(0, 80));

    // ---- 6. Notion ----
    const before6 = claude.length;
    await ask('Send my shopping list to Notion');
    check('Notion: not offered until connected', !claude[before6].body.tools.some((t) => t.name === 'send_to_notion'));
    await win.evaluate(() => window.jarvis.settings.set({ notionToken: 'ntn_test_secret', notionPage: 'https://www.notion.so/My-Inbox-0123456789abcdef0123456789abcdef' }));
    const nr = await ask('Send my shopping list to Notion');
    const np = notion[0];
    check('Notion: page created under your chosen page', !!np && np.body.parent.page_id === '0123456789abcdef0123456789abcdef'
      && np.body.properties.title.title[0].text.content === 'Shopping' && np.body.children.length === 3, nr.reply);
    check('Notion: token sent only to Notion, with the API version', np?.headers.authorization === 'Bearer ntn_test_secret' && np.headers['notion-version'] === '2022-06-28'
      && !claude.some((c) => JSON.stringify(c).includes('ntn_test_secret')));
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
    check('Notion token is not stored as readable text (keychain-encrypted where available)', !JSON.stringify(saved).includes('ntn_test_secret'), String(saved.notionToken).slice(0, 10) + '…');

    // ---- 7. calendar app (.ics) ----
    await win.evaluate(() => window.jarvis.settings.set({ calendar: 'app' }));
    await ask('Add lunch with Priya on Friday at 1 to my calendar');
    const ics = opened().find((l) => l.endsWith('.ics'));
    const icsText = ics ? fs.readFileSync(ics, 'utf8') : '';
    check('Calendar: .ics event opened in your calendar app', /BEGIN:VEVENT[\s\S]*SUMMARY:Lunch with Priya[\s\S]*END:VCALENDAR/.test(icsText) && /DTSTART:\d{8}T\d{6}Z/.test(icsText), ics && path.basename(ics));

    check('No page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
  } catch (e) {
    check('Test ran to completion', false, e.message);
  }
  await app.close();
  srv.close();
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
