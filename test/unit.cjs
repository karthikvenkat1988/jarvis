// Node-only tests: storage, app matching, and the brain's behaviour with no Claude credentials.
const fs = require('fs'), os = require('os'), path = require('path');
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-unit-'));
  // no credentials anywhere: no env key, no `ant` profile
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_BASE_URL']) delete process.env[k];
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;

  const { Store } = require('../src/store');
  const { Apps, similarity } = require('../src/apps');
  const { Brain } = require('../src/brain');

  const store = new Store(dir);
  const a = store.add({ text: 'Call Raj', tags: ['#Work', 'work'], remindAt: new Date(Date.now() - 1000).toISOString() });
  store.add({ text: 'Buy milk and eggs', tags: ['shopping'] });
  check('Tags are cleaned and deduplicated', JSON.stringify(a.tags) === '["work"]', JSON.stringify(a.tags));
  check('Search matches every word', store.find({ query: 'milk eggs' }).length === 1 && store.find({ query: 'milk raj' }).length === 0);
  check('Due reminders fire exactly once', store.takeDue().length === 1 && store.takeDue().length === 0);
  let threw = false;
  try { store.add({ text: 'x', remindAt: 'next tuesday-ish' }); } catch { threw = true; }
  check('Invalid reminder times are rejected', threw);
  const reloaded = new Store(dir);
  check('Notes survive a restart', reloaded.list().length === 2);
  check('notes.md mirror is written', /Buy milk and eggs #shopping/.test(fs.readFileSync(path.join(dir, 'notes.md'), 'utf8')));

  fs.copyFileSync(path.join(__dirname, '..', 'assets', 'apps.default.json'), path.join(dir, 'apps.json'));
  const apps = new Apps(path.join(dir, 'apps.json'));
  check('Misheard app names still match', apps.find('spotfy')[0] === 'spotify' && apps.find('V S Code'.replace(/ /g, '').toLowerCase())[0] === 'vscode');
  threw = false;
  try { apps.find('rm -rf /'); } catch { threw = true; }
  check('Unknown apps are refused', threw);
  check('Similarity sanity', similarity('chrome', 'chrome') === 1 && similarity('chrome', 'slack') < 0.5);

  const brain = new Brain({ store, apps, openUrl: async () => {}, getApiKey: () => null });
  let err = null;
  try { await brain.ask({ text: 'hello' }); } catch (e) { err = e; }
  check('No credentials -> friendly "add a key" error', err?.kind === 'no-key', err && `${err.kind}: ${err.message}`);

  // ---- stage 2: connections ----
  const { googleCalendarUrl, icsEvent, emailUrl, notionPageId, Connect } = require('../src/connect');
  const g = new URL(googleCalendarUrl({ title: 'Call Raj', start: '2027-01-04T16:00:00+05:30', end: null, details: 'about the demo' }));
  check('Google Calendar link: IST converted to UTC, 30 min default', g.searchParams.get('dates') === '20270104T103000Z/20270104T110000Z' && g.searchParams.get('details') === 'about the demo');
  const ics = icsEvent({ title: 'Lunch; with, Priya', start: '2027-01-01T13:00:00Z', end: '2027-01-01T14:00:00Z', details: 'line1\nline2' });
  check('.ics escapes text and uses CRLF', ics.includes('SUMMARY:Lunch\\; with\\, Priya\r\n') && ics.includes('DESCRIPTION:line1\\nline2') && ics.includes('DTEND:20270101T140000Z'));
  threw = false;
  try { googleCalendarUrl({ title: 'x', start: '2027-01-01T13:00:00Z', end: '2027-01-01T12:00:00Z' }); } catch { threw = true; }
  check('Events that end before they start are refused', threw);
  threw = false;
  try { emailUrl({ to: 'sam@example.com?cc=all@corp.com', subject: 's', body: 'b' }); } catch { threw = true; }
  check('Email addresses are validated (no header injection)', threw && emailUrl({ to: null, subject: 'a&b', body: 'x' }) === 'mailto:?subject=a%26b&body=x');
  check('Notion page id from a link', notionPageId('https://www.notion.so/team/Inbox-0123456789abcdef0123456789ABCDEF?pvs=4') === '0123456789abcdef0123456789abcdef');
  const c404 = new Connect({ dataDir: dir, getConfig: () => ({ notionToken: 't', notionPage: '0123456789abcdef0123456789abcdef' }), fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
  err = null;
  try { await c404.sendToNotion({ title: 't', body: '', tags: [] }); } catch (e) { err = e; }
  check('Notion "page not shared" gives a how-to-fix message', /Connections/.test(err?.message || ''), err?.message);

  // ---- stage 2: handwriting samples ----
  const { Handwriting } = require('../src/handwriting');
  const hw = new Handwriting(dir);
  const png = Buffer.from('fake').toString('base64');
  for (let i = 0; i < 45; i++) hw.add(png, `w${i}`, i === 3 ? 'correction' : 'training');
  check('Samples are capped at 40, oldest dropped with their pictures', hw.count === 40 && fs.readdirSync(path.join(dir, 'handwriting')).filter((f) => f.endsWith('.png')).length === 40);
  const shown = hw.examples().map((e) => e.text);
  check('8 newest samples shown to Claude, in a stable order', shown.length === 8 && shown.join() === 'w37,w38,w39,w40,w41,w42,w43,w44', shown.join());
  hw.clear();
  check('Forgetting handwriting removes everything', new Handwriting(dir).count === 0);

  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
