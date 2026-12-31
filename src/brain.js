// Jarvis's brain: Claude reads what you said (or wrote in the air), decides what you want,
// and acts through a small set of tools: notes, reminders, apps, web.
const Anthropic = require('@anthropic-ai/sdk');
const { betaTool } = require('@anthropic-ai/sdk/helpers/beta/json-schema');

const DEFAULT_MODEL = 'claude-opus-5-6';
const HISTORY_TURNS = 6; // earlier exchanges kept for follow-ups like "move it to 5"

function systemPrompt(appNames, notion) {
  return `You are JARVIS, a voice-and-gesture assistant running on the user's laptop as a holographic overlay.

Input arrives in one of two forms:
- Speech transcribed by an on-device speech recognizer. Expect occasional mis-hearings; repair them from context.
- An image of handwriting the user traced in the air with a fingertip. Strokes are shaky and letters may overlap. Read it as well as you can.

Work out what the user wants and do it with your tools:
- Something to remember: save_note. Keep the user's meaning and wording, fix obvious recognition errors, and add one to three short lowercase tags.
- Anything with a time ("call Raj at 4", "remind me tomorrow morning to pay rent"): save_note with remind_at, an ISO 8601 timestamp with the UTC offset, computed from the local time given in the message. A bare hour means its next occurrence in the future, preferring waking hours.
- Changing or cancelling something from earlier: use the note ids listed in brackets after your earlier replies, or find_notes, then update_note or delete_note.
- Questions about their notes ("what did I note about the trip?", "what's on today?"): find_notes, then answer from the results.
- Opening or closing an app: open_app or close_app. The only apps you can control are: ${appNames.length ? appNames.join(', ') : '(none configured)'}. For any other app, say it isn't set up yet and that they can add it to apps.json.
- Looking something up or going to a website: open_url, using a search URL when they didn't name a site.
- Handwriting you can't read: don't save it. Say what you could make out and ask them to try again, perhaps bigger or letter by letter.
- Putting something in their calendar ("add lunch with Priya Friday at 1 to my calendar"): add_to_calendar. If they also want a reminder, save_note with remind_at as well.
- Writing an email ("email Sam that I'm running late"): draft_email with a short, natural draft in their voice. It only opens a draft; say so.
${notion ? '- Sending something to Notion ("put this in Notion", "send my shopping notes to Notion"): send_to_notion, using find_notes first when they mean existing notes.' : '- Notion: not connected. If asked, say they can connect it in Settings.'}
- They correct how you read their last handwriting ("no, it says milk"): learn_handwriting with the correct text, then fix the note with update_note.
- Small talk or a question you can answer directly: just answer, no tool.

Your reply is spoken aloud and shown as a caption. Write exactly what you would say: one or two short sentences, no markdown, no lists, no emoji. Be calm, precise and lightly witty, in the spirit of Tony Stark's JARVIS, without calling the user "sir". Confirm concretely what you did ("Reminder set for 4 PM: call Raj."). For handwriting, include what you read in quotes. Never claim an action a tool did not confirm; if a tool fails, say so plainly.`;
}

class Brain {
  constructor({ store, apps, openUrl, getApiKey, getModel, connect, handwriting }) {
    this.store = store;
    this.connect = connect;
    this.handwriting = handwriting;
    this.lastHandwriting = null; // the most recent air writing, so a correction can be learned from
    this.apps = apps;
    this.openUrl = openUrl;
    this.getApiKey = getApiKey;
    this.getModel = getModel || (() => DEFAULT_MODEL);
    this.history = []; // plain-text turns only: [{role, content}]
    this.tools = this.makeTools();
  }

  client() {
    const apiKey = this.getApiKey();
    // With no saved key, the SDK finds credentials itself: ANTHROPIC_API_KEY or an `ant auth login` profile.
    return apiKey ? new Anthropic({ apiKey }) : new Anthropic();
  }

  makeTools() {
    const store = this.store;
    const nullable = (type, description) => ({ type: [type, 'null'], description });
    const show = (n) => ({
      id: n.id, text: n.text, tags: n.tags, created: n.created,
      remind_at: n.remindAt, reminded: n.reminded, archived: n.archived,
    });
    const record = (ctx, action) => ctx.actions.push(action);
    return (ctx) => [...[
      betaTool({
        name: 'save_note',
        description: 'Save a new note, optionally with a reminder time. Returns the saved note with its id.',
        strict: true,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['text', 'tags', 'remind_at'],
          properties: {
            text: { type: 'string', description: 'The note, in clean words.' },
            tags: { type: 'array', items: { type: 'string' }, description: '1-3 short lowercase tags.' },
            remind_at: nullable('string', 'ISO 8601 time with UTC offset to remind the user, or null.'),
          },
        },
        run: async ({ text, tags, remind_at }) => {
          const n = store.add({ text, tags, remindAt: remind_at, source: ctx.source });
          record(ctx, { type: 'saved', id: n.id, text: n.text, remindAt: n.remindAt });
          return JSON.stringify(show(n));
        },
      }),
      betaTool({
        name: 'update_note',
        description: 'Change an existing note. Pass null for fields to leave unchanged; for remind_at pass "none" to remove the reminder.',
        strict: true,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'text', 'tags', 'remind_at'],
          properties: {
            id: { type: 'string' },
            text: nullable('string', 'New text, or null to keep.'),
            tags: { type: ['array', 'null'], items: { type: 'string' }, description: 'New tags, or null to keep.' },
            remind_at: nullable('string', 'New ISO 8601 time, "none" to remove the reminder, or null to keep.'),
          },
        },
        run: async ({ id, text, tags, remind_at }) => {
          const changes = {};
          if (text !== null) changes.text = text;
          if (tags !== null) changes.tags = tags;
          if (remind_at !== null) changes.remindAt = remind_at === 'none' ? null : remind_at;
          const n = store.update(id, changes);
          record(ctx, { type: 'updated', id: n.id, text: n.text, remindAt: n.remindAt });
          return JSON.stringify(show(n));
        },
      }),
      betaTool({
        name: 'delete_note',
        description: 'Delete a note permanently.',
        strict: true,
        inputSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
        run: async ({ id }) => {
          const n = store.remove(id);
          record(ctx, { type: 'deleted', id: n.id, text: n.text });
          return `Deleted ${n.id}`;
        },
      }),
      betaTool({
        name: 'find_notes',
        description: 'Search the user\'s notes. Every query word must appear in the note text or tags. An empty query returns the most recent notes. Newest first.',
        strict: true,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['query', 'tag', 'limit'],
          properties: {
            query: { type: 'string', description: 'Words to look for; "" for recent notes.' },
            tag: nullable('string', 'Only notes with this tag, or null.'),
            limit: { type: 'integer', description: 'How many to return, 1-50.' },
          },
        },
        run: async ({ query, tag, limit }) => {
          const found = store.find({ query, tag: tag || '', limit: Math.min(50, Math.max(1, limit)) });
          return JSON.stringify(found.map(show));
        },
      }),
      betaTool({
        name: 'open_app',
        description: 'Open one of the configured desktop apps.',
        strict: true,
        inputSchema: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
        run: async ({ name }) => {
          const msg = await this.apps.open(name);
          record(ctx, { type: 'app', text: msg });
          return msg;
        },
      }),
      betaTool({
        name: 'close_app',
        description: 'Close one of the configured desktop apps.',
        strict: true,
        inputSchema: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
        run: async ({ name }) => {
          const msg = await this.apps.close(name);
          record(ctx, { type: 'app', text: msg });
          return msg;
        },
      }),
      betaTool({
        name: 'open_url',
        description: 'Open a web page in the default browser, e.g. a search: https://www.google.com/search?q=...',
        strict: true,
        inputSchema: { type: 'object', additionalProperties: false, required: ['url'], properties: { url: { type: 'string' } } },
        run: async ({ url }) => {
          const u = new URL(url); // throws on garbage
          if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only http(s) links can be opened');
          await this.openUrl(u.href);
          record(ctx, { type: 'url', text: u.href });
          return `Opened ${u.href}`;
        },
      }),
      betaTool({
        name: 'add_to_calendar',
        description: 'Open a filled-in calendar event for the user to save (their calendar is set in Settings).',
        strict: true,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'start', 'end', 'details'],
          properties: {
            title: { type: 'string' },
            start: { type: 'string', description: 'ISO 8601 start time with UTC offset.' },
            end: nullable('string', 'ISO 8601 end time, or null for 30 minutes.'),
            details: nullable('string', 'Optional description.'),
          },
        },
        run: async (event) => {
          const msg = await this.connect.addToCalendar(event);
          record(ctx, { type: 'calendar', text: event.title });
          return msg;
        },
      }),
      betaTool({
        name: 'draft_email',
        description: 'Open an email draft in the user\'s mail app or Gmail. It is never sent automatically.',
        strict: true,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['to', 'subject', 'body'],
          properties: {
            to: nullable('string', 'Email address if the user said one, else null (they fill it in).'),
            subject: { type: 'string' },
            body: { type: 'string' },
          },
        },
        run: async (mail) => {
          const msg = await this.connect.draftEmail(mail);
          record(ctx, { type: 'email', text: mail.subject });
          return msg;
        },
      }),
    ], ...(this.connect?.notionReady ? [
      betaTool({
        name: 'send_to_notion',
        description: 'Create a page in the user\'s Notion, under the page they chose in Settings. Returns its link.',
        strict: true,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'body', 'tags'],
          properties: {
            title: { type: 'string' },
            body: { type: 'string', description: 'Page text; blank lines separate paragraphs.' },
            tags: { type: 'array', items: { type: 'string' } },
          },
        },
        run: async (page) => {
          const r = await this.connect.sendToNotion(page);
          record(ctx, { type: 'notion', text: page.title, url: r.url });
          return JSON.stringify(r);
        },
      }),
    ] : []), ...(this.lastHandwriting ? [
      betaTool({
        name: 'learn_handwriting',
        description: 'Save the user\'s most recent air writing as an example labelled with what it really says, so their handwriting is read better from now on.',
        strict: true,
        inputSchema: { type: 'object', additionalProperties: false, required: ['correct_text'], properties: { correct_text: { type: 'string' } } },
        run: async ({ correct_text }) => {
          this.handwriting.add(this.lastHandwriting, correct_text, 'correction');
          record(ctx, { type: 'learned', text: correct_text });
          return `Learned. ${this.handwriting.count} samples of their handwriting saved.`;
        },
      }),
    ] : [])];
  }

  // Samples of the user's own handwriting, shown before a new piece of air writing.
  examplesTurn() {
    const ex = this.handwriting?.examples() || [];
    if (!ex.length) return [];
    const content = [{ type: 'text', text: 'Samples of my air handwriting, so you know how I write. Each picture is followed by what it says.' }];
    for (const e of ex) {
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: e.image } });
      content.push({ type: 'text', text: `That says: "${e.text}"` });
    }
    content[content.length - 1].cache_control = { type: 'ephemeral' }; // same samples every time: cache them
    return [
      { role: 'user', content },
      { role: 'assistant', content: 'Got it. I\'ll read your writing with these in mind.' },
    ];
  }

  // input: { text } for speech, or { image: base64 PNG } for air handwriting
  async ask(input, { signal } = {}) {
    const source = input.image ? 'handwriting' : 'voice';
    if (input.image) this.lastHandwriting = input.image;
    const ctx = { actions: [], source };
    const now = new Date();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const offMin = -now.getTimezoneOffset();
    const off = `${offMin >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(offMin) / 60)).padStart(2, '0')}:${String(Math.abs(offMin) % 60).padStart(2, '0')}`;
    const when = `[Local time: ${now.toLocaleString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}, ${tz}, UTC${off}]`;

    const content = input.image
      ? [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: input.image } },
          { type: 'text', text: `${when}\nThe user traced this in the air. Read it and act on it.` },
        ]
      : [{ type: 'text', text: `${when}\n${input.text}` }];

    const params = {
      model: this.getModel(),
      max_tokens: 4096,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' }, // quick, spoken-length answers
      // If the model declines for a safety reason, the API retries on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      // A thread would skip fallbacks on this model, and these conversations are tiny anyway.
      thread: false,
      max_iterations: 6,
      system: [{ type: 'text', text: systemPrompt(this.apps.names(), this.connect?.notionReady), cache_control: { type: 'ephemeral' } }],
      tools: this.tools(ctx),
      messages: [...(input.image ? this.examplesTurn() : []), ...this.history, { role: 'user', content }],
    };

    let final;
    try {
      final = await this.client().beta.messages.toolRunner(params, { signal }).runUntilDone();
    } catch (e) {
      throw friendlyError(e);
    }

    let reply = final.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
    if (final.stop_reason === 'refusal') reply = "I can't help with that one.";
    if (!reply) reply = ctx.actions.length ? 'Done.' : "Sorry, I didn't get that.";

    // Remember this exchange as plain text (no thinking blocks), with the ids of anything touched.
    const ids = ctx.actions.filter((a) => a.id).map((a) => `${a.type} ${a.id}`);
    this.history.push(
      { role: 'user', content: input.image ? '[Handwriting traced in the air]' : input.text },
      { role: 'assistant', content: reply + (ids.length ? ` [${ids.join('; ')}]` : '') },
    );
    this.history = this.history.slice(-HISTORY_TURNS * 2);
    return { reply, actions: ctx.actions };
  }
}

class BrainError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
}

function friendlyError(e) {
  if (e instanceof Anthropic.APIUserAbortError) return new BrainError('Cancelled.', 'cancelled');
  if (e instanceof Anthropic.CredentialsError || e instanceof Anthropic.AuthenticationError)
    return new BrainError('I need a Claude API key. Open Settings from the tray icon to add one.', 'no-key');
  if (e instanceof Anthropic.PermissionDeniedError)
    return new BrainError("This API key isn't allowed to use that model. Pick another in Settings.", 'api');
  if (e instanceof Anthropic.RateLimitError) return new BrainError("I'm being rate limited. Give me a moment.", 'api');
  if (e instanceof Anthropic.APIConnectionError) return new BrainError("I can't reach Claude. Check your internet connection.", 'offline');
  if (e instanceof Anthropic.APIError) return new BrainError(`Claude returned an error (${e.status}). ${e.message}`.slice(0, 200), 'api');
  return new BrainError(String(e.message || e).slice(0, 200), 'other');
}

module.exports = { Brain, BrainError, DEFAULT_MODEL };
