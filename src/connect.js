// Sending things out of Jarvis: calendar events, email drafts, Notion pages.
// Calendar and email need no accounts: Jarvis opens a filled-in event or draft and you confirm it there,
// so nothing is ever added or sent without you seeing it. Notion uses an integration token you create.
const fs = require('fs');
const path = require('path');

const NOTION_VERSION = '2022-06-28';

// 2026-03-04T16:00:00+05:30 -> 20260304T103000Z (UTC, the form Google Calendar and .ics both accept)
function utcStamp(iso) {
  const d = new Date(iso);
  if (isNaN(d)) throw new Error(`Not a valid time: ${iso}`);
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function eventTimes(start, end) {
  const s = new Date(start);
  if (isNaN(s)) throw new Error(`Not a valid start time: ${start}`);
  const e = end ? new Date(end) : new Date(s.getTime() + 30 * 60_000); // 30 minutes unless told otherwise
  if (isNaN(e) || e <= s) throw new Error('The event must end after it starts');
  return [s.toISOString(), e.toISOString()];
}

function googleCalendarUrl({ title, start, end, details }) {
  const [s, e] = eventTimes(start, end);
  const q = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${utcStamp(s)}/${utcStamp(e)}` });
  if (details) q.set('details', details);
  return `https://calendar.google.com/calendar/render?${q}`;
}

const icsEscape = (s) => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
function icsEvent({ title, start, end, details }) {
  const [s, e] = eventTimes(start, end);
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Jarvis//EN', 'BEGIN:VEVENT',
    `UID:${Date.now()}-${Math.random().toString(36).slice(2)}@jarvis`,
    `DTSTAMP:${utcStamp(new Date().toISOString())}`,
    `DTSTART:${utcStamp(s)}`, `DTEND:${utcStamp(e)}`,
    `SUMMARY:${icsEscape(title)}`,
    ...(details ? [`DESCRIPTION:${icsEscape(details)}`] : []),
    'END:VEVENT', 'END:VCALENDAR',
  ];
  return lines.join('\r\n') + '\r\n';
}

function emailUrl({ to, subject, body }, provider) {
  if (to && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)) throw new Error(`"${to}" doesn't look like an email address`);
  if (provider === 'gmail') {
    const q = new URLSearchParams({ view: 'cm', fs: '1', su: subject, body });
    if (to) q.set('to', to);
    return `https://mail.google.com/mail/?${q}`;
  }
  return `mailto:${to ? encodeURIComponent(to) : ''}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

// Accepts a Notion page link or a bare id; returns the 32-hex-digit id.
function notionPageId(input) {
  const m = String(input || '').replace(/-/g, '').match(/([0-9a-f]{32})(?:[?#].*)?$/i);
  if (!m) throw new Error('Paste the link of a Notion page in Settings');
  return m[1].toLowerCase();
}

class Connect {
  // getConfig() -> { calendar: 'google'|'app', email: 'default'|'gmail', notionToken, notionPage }
  constructor({ dataDir, getConfig, openExternal, openPath, fetchImpl }) {
    this.dir = path.join(dataDir, 'calendar');
    this.getConfig = getConfig;
    this.openExternal = openExternal;
    this.openPath = openPath;
    this.fetch = fetchImpl || globalThis.fetch;
  }

  get notionReady() {
    const c = this.getConfig();
    return !!(c.notionToken && c.notionPage);
  }

  async addToCalendar(event) {
    const c = this.getConfig();
    if (c.calendar === 'app') {
      fs.mkdirSync(this.dir, { recursive: true });
      const file = path.join(this.dir, `${event.title.replace(/[^\w ]+/g, '').trim().slice(0, 40) || 'event'}-${Date.now()}.ics`);
      fs.writeFileSync(file, icsEvent(event));
      const err = await this.openPath(file); // your calendar app opens it and asks to add it
      if (err) throw new Error(`Couldn't open the calendar app: ${err}`);
      return 'Opened in your calendar app for you to confirm';
    }
    await this.openExternal(googleCalendarUrl(event));
    return 'Opened in Google Calendar for you to save';
  }

  async draftEmail(mail) {
    const c = this.getConfig();
    await this.openExternal(emailUrl(mail, c.email));
    return c.email === 'gmail' ? 'Draft opened in Gmail; nothing sent yet' : 'Draft opened in your mail app; nothing sent yet';
  }

  async sendToNotion({ title, body, tags }) {
    const c = this.getConfig();
    if (!this.notionReady) throw new Error('Notion is not connected. Add a token and page in Settings');
    const text = (s) => [{ type: 'text', text: { content: s.slice(0, 2000) } }];
    const children = [];
    for (const para of String(body || '').split(/\n{2,}/).filter(Boolean)) children.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: text(para) } });
    if (tags?.length) children.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: text(tags.map((t) => '#' + t).join(' ')) } });
    const base = process.env.JARVIS_NOTION_BASE_URL || 'https://api.notion.com';
    const res = await this.fetch(`${base}/v1/pages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.notionToken}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parent: { page_id: notionPageId(c.notionPage) },
        properties: { title: { title: text(title) } },
        children,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) throw new Error('Notion rejected the token. Check it in Settings');
      if (res.status === 404) throw new Error('Notion can\'t see that page. In Notion, open the page, then ••• → Connections → add your Jarvis integration');
      throw new Error(`Notion error ${res.status}: ${data.message || ''}`.trim());
    }
    return { url: data.url, id: data.id };
  }
}

module.exports = { Connect, googleCalendarUrl, icsEvent, emailUrl, notionPageId, utcStamp };
