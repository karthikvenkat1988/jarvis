// Your handwriting samples: pictures of things you wrote in the air, each with what it really says.
// Jarvis shows Claude a few of them before every piece of air writing, so it learns how *you* write.
// Samples come from the training run (tray menu → Train my handwriting) and from your corrections
// ("no, it says milk").
const fs = require('fs');
const path = require('path');

const MAX_SAMPLES = 40;     // kept on disk
const SHOWN_SAMPLES = 8;    // sent with each piece of handwriting

// Words that together cover every letter of the alphabet, written in the training run.
const TRAINING_WORDS = ['jumpy', 'fox', 'quick', 'brown', 'lazy dog', 'vex', 'whiz', 'keg', 'call', 'milk', 'today', '4pm'];

class Handwriting {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'handwriting');
    this.file = path.join(this.dir, 'samples.json');
    fs.mkdirSync(this.dir, { recursive: true });
    try { this.samples = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.samples = []; }
  }

  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.samples, null, 2));
    fs.renameSync(this.file + '.tmp', this.file);
  }

  add(imageBase64, text, source) {
    text = String(text || '').trim();
    if (!text || !imageBase64) throw new Error('A sample needs a picture and its text');
    const seq = (this.samples.at(-1)?.seq || 0) + 1;
    const id = `h${Date.now()}-${seq}`;
    fs.writeFileSync(path.join(this.dir, `${id}.png`), Buffer.from(imageBase64, 'base64'));
    this.samples.push({ id, seq, text, source, created: new Date().toISOString() });
    while (this.samples.length > MAX_SAMPLES) {
      const old = this.samples.shift();
      fs.rmSync(path.join(this.dir, `${old.id}.png`), { force: true });
    }
    this.save();
    return id;
  }

  clear() {
    for (const s of this.samples) fs.rmSync(path.join(this.dir, `${s.id}.png`), { force: true });
    this.samples = [];
    this.save();
  }

  get count() {
    return this.samples.length;
  }

  // The examples shown to Claude: corrections first (they're the mistakes worth learning from), then the newest.
  examples() {
    const pick = [...this.samples].sort((a, b) => (b.source === 'correction') - (a.source === 'correction') || b.seq - a.seq).slice(0, SHOWN_SAMPLES);
    // stable order (oldest first), so the prompt cache isn't broken by reshuffling
    pick.sort((a, b) => a.seq - b.seq);
    return pick.flatMap((s) => {
      try { return [{ text: s.text, image: fs.readFileSync(path.join(this.dir, `${s.id}.png`)).toString('base64') }]; } catch { return []; }
    });
  }
}

module.exports = { Handwriting, TRAINING_WORDS };
