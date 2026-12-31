// Notes and reminders, kept in one JSON file in the app's data folder,
// with a readable notes.md mirror next to it.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

class Store extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = dir;
    this.file = path.join(dir, 'jarvis-data.json');
    this.mdFile = path.join(dir, 'notes.md');
    this.data = { nextId: 1, notes: [] };
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') {
        // keep a copy of an unreadable file instead of overwriting it
        fs.copyFileSync(this.file, this.file + '.broken-' + Date.now());
      }
    }
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file); // atomic replace, so a crash can't leave half a file
    fs.writeFileSync(this.mdFile, this.toMarkdown());
    this.emit('changed');
  }

  toMarkdown() {
    const lines = ['# Jarvis notes', ''];
    for (const n of [...this.data.notes].reverse()) {
      if (n.archived) continue;
      const tags = n.tags.length ? ' ' + n.tags.map((t) => '#' + t).join(' ') : '';
      const due = n.remindAt ? ` ⏰ ${new Date(n.remindAt).toLocaleString()}${n.reminded ? ' (done)' : ''}` : '';
      lines.push(`- **${new Date(n.created).toLocaleString()}** — ${n.text}${tags}${due}`);
    }
    return lines.join('\n') + '\n';
  }

  list({ includeArchived = false } = {}) {
    return this.data.notes.filter((n) => includeArchived || !n.archived);
  }

  get(id) {
    return this.data.notes.find((n) => n.id === id);
  }

  add({ text, tags = [], remindAt = null, source = 'voice' }) {
    const note = {
      id: 'n' + this.data.nextId++,
      text: String(text).trim(),
      tags: cleanTags(tags),
      created: new Date().toISOString(),
      source,
      remindAt: remindAt ? checkDate(remindAt) : null,
      reminded: false,
      archived: false,
    };
    this.data.notes.push(note);
    this.save();
    return note;
  }

  update(id, changes) {
    const n = this.get(id);
    if (!n) throw new Error(`No note with id ${id}`);
    if (changes.text !== undefined) n.text = String(changes.text).trim();
    if (changes.tags !== undefined) n.tags = cleanTags(changes.tags);
    if (changes.remindAt !== undefined) {
      n.remindAt = changes.remindAt ? checkDate(changes.remindAt) : null;
      n.reminded = false;
    }
    if (changes.archived !== undefined) n.archived = !!changes.archived;
    this.save();
    return n;
  }

  remove(id) {
    const i = this.data.notes.findIndex((n) => n.id === id);
    if (i < 0) throw new Error(`No note with id ${id}`);
    const [n] = this.data.notes.splice(i, 1);
    this.save();
    return n;
  }

  // Simple search: every query word must appear in the text or tags; newest first.
  find({ query = '', tag = '', limit = 20, includeArchived = true } = {}) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return this.list({ includeArchived })
      .filter((n) => !tag || n.tags.includes(tag.toLowerCase().replace(/^#/, '')))
      .filter((n) => {
        const hay = (n.text + ' ' + n.tags.join(' ')).toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .slice(-limit)
      .reverse();
  }

  // Reminders whose time has come and that haven't fired yet.
  takeDue(now = Date.now()) {
    const due = this.data.notes.filter((n) => n.remindAt && !n.reminded && Date.parse(n.remindAt) <= now);
    if (due.length) {
      for (const n of due) n.reminded = true;
      this.save();
    }
    return due;
  }
}

function cleanTags(tags) {
  return [...new Set((tags || []).map((t) => String(t).toLowerCase().replace(/^#/, '').trim()).filter(Boolean))].slice(0, 8);
}

function checkDate(s) {
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error(`Not a valid date/time: ${s}`);
  return new Date(t).toISOString();
}

module.exports = { Store };
