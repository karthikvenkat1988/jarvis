// End-to-end test of the real app in Electron, with stand-ins only for what this machine lacks:
// a synthetic camera, a WAV file as the microphone, and a local fake of the Claude API that
// records what the app sends. Hand tracking, Whisper, the tool runner, storage and the HUD are real.
// Usage: xvfb-run -a node test/e2e.cjs <empty-data-dir> <model-cache-dir> <speech.wav> [screenshot.png]
const { _electron } = require('playwright');
const http = require('http');
const fs = require('fs');

const [dataDir, modelCache, wav, shot] = process.argv.slice(2);
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// ---------- fake Claude API ----------
const requests = [];
function fakeClaude(req, res) {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const b = JSON.parse(body);
    requests.push({ headers: req.headers, body: b });
    const last = b.messages[b.messages.length - 1];
    const blocks = Array.isArray(last.content) ? last.content : [{ type: 'text', text: last.content }];
    const reply = (content, stop) => {
      res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_test' });
      res.end(JSON.stringify({ id: 'msg_' + requests.length, type: 'message', role: 'assistant', model: b.model, content,
        stop_reason: stop, stop_sequence: null, usage: { input_tokens: 50, output_tokens: 20 } }));
    };
    if (blocks.some((x) => x.type === 'tool_result')) {
      const r = blocks.find((x) => x.type === 'tool_result');
      const saved = JSON.parse(r.content);
      return reply([{ type: 'text', text: saved.remind_at ? `Reminder set: ${saved.text}.` : `Noted: "${saved.text}".` }], 'end_turn');
    }
    if (blocks.some((x) => x.type === 'image'))
      return reply([{ type: 'tool_use', id: 'toolu_img', name: 'save_note', input: { text: 'buy milk', tags: ['shopping'], remind_at: null } }], 'tool_use');
    const text = blocks.map((x) => x.text || '').join(' ');
    if (/american/i.test(text)) {
      const at = new Date(Date.now() + 12_000).toISOString(); // fires during the test
      return reply([{ type: 'tool_use', id: 'toolu_voice', name: 'save_note', input: { text: 'Ask what you can do for your country', tags: ['speech'], remind_at: at } }], 'tool_use');
    }
    reply([{ type: 'text', text: 'Hello.' }], 'end_turn');
  });
}

const { hand } = require('./helpers.cjs');

(async () => {
  const server = http.createServer(fakeClaude).listen(0);
  const port = server.address().port;
  const app = await _electron.launch({
    // JARVIS_EXE=dist/linux-unpacked/jarvis tests the packaged app instead of the source
    executablePath: process.env.JARVIS_EXE || require('electron'),
    args: [...(process.env.JARVIS_EXE ? [] : ['.']), '--no-sandbox', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`],
    env: { ...process.env, JARVIS_TEST: '1', JARVIS_DATA_DIR: dataDir, JARVIS_MODEL_CACHE: modelCache,
      ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const W = await win.evaluate(() => innerWidth), H = await win.evaluate(() => innerHeight);
  const inject = (sx, sy, kind) => win.evaluate((l) => window.jarvisTest.tracker.inject(l), sx == null ? null : hand(sx, sy, kind, W, H));
  const frames = async (n, fn) => { for (let i = 0; i < n; i++) { await fn(i); await win.waitForTimeout(25); } };
  const until = async (fn, ms, label) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const v = await win.evaluate(fn).catch(() => null); if (v) return v; await win.waitForTimeout(250); }
    throw new Error('timed out waiting for ' + label);
  };
  const text = (id) => win.evaluate((i) => document.getElementById(i).textContent, id);

  try {
    await until(() => document.getElementById('s-voice').textContent.includes('Whisper'), 60_000, 'speech model');
    await until(() => /FPS/.test(document.getElementById('s-cam').textContent), 60_000, 'camera');
    check('HUD starts: speech model ready, hand tracking running on the camera', true, await text('s-cam'));

    // ---- 1. voice -> Whisper -> Claude -> reminder card ----
    await win.evaluate(() => window.jarvisTest.listen());
    await until(() => window.jarvisTest.state === 'idle' && document.getElementById('reply').textContent.length > 5, 60_000, 'voice reply');
    const heard = await text('you');
    check('Microphone speech is transcribed on-device', /fellow american.*ask not what your country/i.test(heard), JSON.stringify(heard));
    // the caption types itself out; wait for the whole line
    const said = await until(() => /Reminder set: .*country/.test(document.getElementById('reply').textContent) && document.getElementById('reply').textContent, 5000, 'full caption').catch(() => '');
    check('Jarvis replies (caption)', !!said, JSON.stringify(said || await text('reply')));
    const first = requests[0];
    check('Claude request: model, adaptive thinking, low effort', first.body.model === 'claude-opus-5-6' && first.body.thinking?.type === 'adaptive' && first.body.output_config?.effort === 'low');
    check('Claude request: refusal fallbacks on, no thread', first.body.fallbacks === 'default' && /server-side-fallback-2026-07-01/.test(first.headers['anthropic-beta'] || '') && first.body.thread === undefined,
      first.headers['anthropic-beta']);
    check('Claude request: 9 strict tools, cached system prompt with the apps list', first.body.tools.length === 9 && first.body.tools.every((t) => t.strict === true)
      && first.body.system[0].cache_control?.type === 'ephemeral' && /chrome, notepad|calculator/.test(first.body.system[0].text));
    check('Claude request: local time sent with the message', /\[Local time: .*UTC[+-]\d\d:\d\d\]/.test(first.body.messages.at(-1).content[0].text));
    check('Tool result goes back to Claude', requests[1]?.body.messages.at(-1).content[0].type === 'tool_result');
    const reminderCard = await until(() => document.querySelector('.card.reminder')?.textContent, 5000, 'reminder card');
    check('Reminder card appears', /Ask what you can do/.test(reminderCard), reminderCard.replace(/\s+/g, ' ').trim());

    // ---- 2. air writing -> palm -> Claude reads the image ----
    await frames(10, () => inject(700, 300, 'point'));
    await frames(18, (i) => inject(700, 300 + i * 12, 'point')); // down
    await frames(18, (i) => inject(700 + i * 10, 516, 'point')); // right
    await frames(10, () => inject(880, 560, 'rest'));
    const ink = await win.evaluate(() => window.jarvisTest.fx.strokes.map((s) => [s[0], s.at(-1), s.length]));
    check('Pointing draws one stroke; folding the finger lifts the pen', ink.length === 1 && ink[0][2] > 10, JSON.stringify(ink));
    const before = requests.length;
    await frames(40, () => inject(880, 560, 'palm'));
    await until(() => document.getElementById('reply').textContent.includes('buy milk'), 30_000, 'handwriting reply');
    const imgReq = requests[before];
    const img = imgReq?.body.messages.at(-1).content.find((b) => b.type === 'image');
    check('Palm sends the handwriting to Claude as a PNG', !!img && img.source.media_type === 'image/png' && img.source.data.length > 1000);
    if (img) fs.writeFileSync(dataDir + '/handwriting-sent.png', Buffer.from(img.source.data, 'base64'));
    check('Ink dissolves into the orb after sending', (await win.evaluate(() => window.jarvisTest.fx.strokes.length)) === 0);
    const milk = await until(() => [...document.querySelectorAll('.card')].find((c) => c.textContent.includes('buy milk'))?.textContent, 5000, 'milk card');
    check('Handwritten note card appears', /✍/.test(milk) && /#shopping/.test(milk));

    // ---- 3. reminder fires on time ----
    const alert = await until(() => !document.getElementById('alert').hidden && document.getElementById('alert-text').textContent, 30_000, 'reminder alert');
    check('Reminder alert fires at its time', /Ask what you can do/.test(alert));
    await frames(30, () => inject(800, 400, 'two'));
    check('Two fingers dismiss the alert', await win.evaluate(() => document.getElementById('alert').hidden));
    await frames(8, () => inject(800, 400, 'rest'));

    // ---- 4. pinch a card, fling it right -> archived ----
    if (shot) {
      // background image only for the screenshot: the real HUD is transparent over your desktop
      await win.evaluate(() => { document.body.style.background = 'radial-gradient(circle at 30% 40%, #1b2a3a, #05070b 70%)'; });
      await frames(12, (i) => inject(560 + i * 4, 330 + i * 3, 'point'));
      await frames(14, (i) => inject(608 + i * 6, 366 - i * 4, 'point'));
      await win.screenshot({ path: shot });
      await win.evaluate(() => { document.body.style.background = ''; });
      await frames(30, () => inject(700, 400, 'two'));
      await frames(8, () => inject(700, 400, 'rest'));
    }
    const box = await win.evaluate(() => {
      const c = [...document.querySelectorAll('.card')].find((e) => e.textContent.includes('buy milk'));
      const r = c.getBoundingClientRect();
      return { x: r.left + 80, y: r.top + 30 };
    });
    await frames(8, () => inject(box.x, box.y, 'rest'));
    await frames(8, () => inject(box.x, box.y, 'pinch'));
    const grabbed = await win.evaluate(() => !!document.querySelector('.card.grabbed'));
    check('Pinch grabs the card under the cursor', grabbed);
    await frames(8, (i) => inject(box.x - 200 + i * 2, box.y + 40, 'pinch')); // drag left...
    await frames(6, (i) => inject(box.x - 190 + i * 120, box.y + 40, 'pinch')); // ...then flick right
    await frames(10, () => inject(box.x + 600, box.y + 40, 'rest'));
    await win.waitForTimeout(800);
    const notes = await win.evaluate(() => window.jarvis.notes.list());
    check('Flinging the card right archives the note', !notes.some((n) => n.text === 'buy milk'), notes.map((n) => n.text).join(' | '));

    // ---- 5. two fingers clear ink ----
    await frames(15, (i) => inject(500 + i * 8, 500, 'point'));
    await frames(8, () => inject(640, 500, 'rest'));
    await frames(30, () => inject(640, 500, 'two'));
    check('Two fingers clear the ink', (await win.evaluate(() => window.jarvisTest.fx.strokes.length)) === 0);

    // ---- 6. storage on disk ----
    const md = fs.readFileSync(dataDir + '/notes.md', 'utf8');
    check('Notes saved to notes.md', /Ask what you can do for your country/.test(md) && /#speech/.test(md), md.split('\n')[2]);

    check('No page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
  } catch (e) {
    check('Test ran to completion', false, e.message);
  }
  await app.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
