// Floating note cards. Grab one with a pinch (or the mouse) and drag it anywhere;
// fling it off to the right to archive it.
const POS_KEY = 'jarvis.cardpos.v1';
const MAX_CARDS = 6;
const CARD_W = 300;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function when(iso) {
  const d = new Date(iso), now = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  return `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`;
}

export class Cards {
  constructor(root, { onArchive, setMouseCapture }) {
    this.root = root;
    this.onArchive = onArchive;
    this.setMouseCapture = setMouseCapture;
    this.els = new Map(); // id -> element
    this.grabbed = null;
    try { this.pos = JSON.parse(localStorage.getItem(POS_KEY)) || {}; } catch { this.pos = {}; }
    // mouse: hovering a card lets the mouse interact with it; elsewhere clicks pass through
    root.addEventListener('pointerover', (e) => e.target.closest('.card') && setMouseCapture(true));
    root.addEventListener('pointerout', (e) => {
      if (e.target.closest('.card') && !e.relatedTarget?.closest?.('.card') && !this.grabbed) setMouseCapture(false);
    });
    root.addEventListener('pointerdown', (e) => {
      const card = e.target.closest('.card');
      if (!card) return;
      if (e.target.closest('.x')) return this.archive(card.dataset.id, 'click');
      card.setPointerCapture(e.pointerId);
      this.grab(e.clientX, e.clientY, card);
    });
    root.addEventListener('pointermove', (e) => this.grabbed?.byMouse && this.drag(e.clientX, e.clientY));
    root.addEventListener('pointerup', () => {
      if (this.grabbed?.byMouse) { this.release(); this.setMouseCapture(false); }
    });
    setInterval(() => this.refreshTimes(), 30_000);
  }

  savePos() {
    try { localStorage.setItem(POS_KEY, JSON.stringify(this.pos)); } catch {}
  }

  // Newest notes, with upcoming reminders kept on screen first.
  render(notes, freshIds = []) {
    const now = Date.now();
    const upcoming = notes.filter((n) => n.remindAt && !n.reminded && Date.parse(n.remindAt) > now - 60_000);
    const rest = notes.filter((n) => !upcoming.includes(n));
    const shown = [...upcoming, ...rest.slice(-MAX_CARDS).reverse()].slice(0, MAX_CARDS);
    const keep = new Set(shown.map((n) => n.id));
    for (const [id, el] of this.els) if (!keep.has(id)) { el.remove(); this.els.delete(id); }

    let slot = 0;
    for (const n of shown) {
      let el = this.els.get(n.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'card';
        el.dataset.id = n.id;
        this.root.appendChild(el);
        this.els.set(n.id, el);
      }
      el.classList.toggle('reminder', !!n.remindAt);
      el.classList.toggle('done', !!n.reminded);
      el.innerHTML = `
        <div class="card-head"><span class="card-kind">${n.remindAt ? '⏰ ' + esc(when(n.remindAt)) : n.source === 'handwriting' ? '✍ NOTE' : '◉ NOTE'}</span>
          <span class="card-time" data-created="${esc(n.created)}">${esc(ago(n.created))}</span><span class="x" title="Archive">×</span></div>
        <div class="card-text">${esc(n.text)}</div>
        ${n.tags.length ? `<div class="card-tags">${n.tags.map((t) => `<span>#${esc(t)}</span>`).join('')}</div>` : ''}
        <i class="bracket tl"></i><i class="bracket br"></i>`;
      // default spot: a column down the right edge
      const p = this.pos[n.id] || [innerWidth - CARD_W - 28, 96 + slot * 128];
      slot++;
      if (!this.grabbed || this.grabbed.el !== el) this.place(el, p[0], p[1]);
      if (freshIds.includes(n.id)) {
        el.classList.remove('fresh');
        void el.offsetWidth; // restart the animation
        el.classList.add('fresh');
      }
    }
  }

  refreshTimes() {
    for (const t of this.root.querySelectorAll('.card-time')) t.textContent = ago(t.dataset.created);
  }

  place(el, x, y) {
    x = Math.max(-CARD_W + 60, Math.min(innerWidth - 60, x));
    y = Math.max(0, Math.min(innerHeight - 60, y));
    el.style.transform = `translate(${x}px, ${y}px)`;
    el._x = x;
    el._y = y;
  }

  cardAt(x, y) {
    const hit = document.elementsFromPoint(x, y).find((e) => e.closest?.('.card'));
    return hit ? hit.closest('.card') : null;
  }

  hover(x, y) {
    const el = x == null ? null : this.cardAt(x, y);
    for (const c of this.els.values()) c.classList.toggle('hover', c === el);
  }

  // Start dragging the card under (x, y). Returns true if there was one.
  grab(x, y, el = this.cardAt(x, y)) {
    if (!el) return false;
    this.grabbed = { el, dx: x - el._x, dy: y - el._y, byMouse: !!arguments[2], track: [[x, y, performance.now()]] };
    el.classList.add('grabbed');
    this.root.appendChild(el); // bring to front
    return true;
  }

  drag(x, y) {
    const g = this.grabbed;
    if (!g) return;
    this.place(g.el, x - g.dx, y - g.dy);
    g.track.push([x, y, performance.now()]);
    if (g.track.length > 6) g.track.shift();
  }

  release() {
    const g = this.grabbed;
    if (!g) return;
    this.grabbed = null;
    g.el.classList.remove('grabbed');
    const [a, b] = [g.track[0], g.track[g.track.length - 1]];
    const vx = b && a && b[2] > a[2] ? ((b[0] - a[0]) / (b[2] - a[2])) * 1000 : 0;
    // a fast flick to the right, or a drop past the right edge, archives the note
    if (vx > 1400 || g.el._x > innerWidth - 120) return this.archive(g.el.dataset.id, 'fling');
    this.pos[g.el.dataset.id] = [g.el._x, g.el._y];
    this.savePos();
  }

  archive(id, how) {
    const el = this.els.get(id);
    if (el) {
      el.classList.add(how === 'fling' ? 'flung' : 'fading');
      el.style.setProperty('--fx', `${el._x}px`);
      el.style.setProperty('--fy', `${el._y}px`);
    }
    delete this.pos[id];
    this.savePos();
    setTimeout(() => this.onArchive(id), 380);
  }
}
