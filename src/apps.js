// Open and close desktop apps, limited to the ones listed in apps.json.
// Nothing outside that list can ever be launched, whatever Claude or the speech recognizer says.
const fs = require('fs');
const { spawn, execFile } = require('child_process');

const OS = { darwin: 'mac', win32: 'windows' }[process.platform] || 'linux';

class Apps {
  constructor(file) {
    this.file = file;
  }

  // { alias: config-for-this-OS }
  load() {
    const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    const apps = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!k.startsWith('_') && v && v[OS]) apps[k.toLowerCase()] = v[OS];
    }
    return apps;
  }

  names() {
    try {
      return Object.keys(this.load()).sort();
    } catch {
      return [];
    }
  }

  find(name) {
    const apps = this.load();
    const want = String(name).toLowerCase().trim().replace(/[.!?]+$/, '');
    if (apps[want]) return [want, apps[want]];
    // forgive small misreads ("spotfy" -> spotify)
    let best = null;
    for (const alias of Object.keys(apps)) {
      const score = similarity(want, alias);
      if (score >= 0.6 && (!best || score > best[1])) best = [alias, score];
    }
    if (best) return [best[0], apps[best[0]]];
    throw new Error(`"${name}" is not in apps.json. Known apps: ${Object.keys(apps).join(', ')}`);
  }

  async open(name) {
    const [alias, cfg] = this.find(name);
    let cmd, args;
    if (OS === 'mac') [cmd, args] = ['open', ['-a', cfg]];
    // Windows: `start "" <target>` handles exe names and URL schemes like spotify:. Verbatim args keep
    // Node from re-quoting the empty title.
    else if (OS === 'windows') [cmd, args] = ['cmd', ['/c', 'start', '""', cfg.open]];
    else [cmd, ...args] = splitArgs(cfg.open);
    await new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: OS === 'windows' });
      child.once('error', (e) => reject(new Error(`Couldn't start ${alias}: ${e.message}`)));
      child.once('spawn', resolve);
      child.unref();
    });
    return `Opened ${alias}`;
  }

  async close(name) {
    const [alias, cfg] = this.find(name);
    let cmd, args;
    if (OS === 'mac') [cmd, args] = ['osascript', ['-e', `quit app "${cfg.replace(/"/g, '')}"`]];
    else if (OS === 'windows') [cmd, args] = ['taskkill', ['/IM', cfg.process]];
    else [cmd, args] = ['pkill', ['-f', cfg.process]];
    await new Promise((resolve, reject) =>
      execFile(cmd, args, (err) => (err ? reject(new Error(`${alias} doesn't seem to be running`)) : resolve())),
    );
    return `Closed ${alias}`;
  }
}

function splitArgs(s) {
  return (String(s).match(/"[^"]*"|\S+/g) || []).map((a) => a.replace(/^"|"$/g, ''));
}

// Ratcliff/Obershelp-style ratio, like Python's difflib, good enough for app names
function similarity(a, b) {
  if (!a.length && !b.length) return 1;
  const match = (a, b) => {
    if (!a.length || !b.length) return 0;
    let best = [0, 0, 0];
    for (let i = 0; i < a.length; i++)
      for (let j = 0; j < b.length; j++) {
        let k = 0;
        while (a[i + k] && a[i + k] === b[j + k]) k++;
        if (k > best[2]) best = [i, j, k];
      }
    const [i, j, k] = best;
    if (!k) return 0;
    return k + match(a.slice(0, i), b.slice(0, j)) + match(a.slice(i + k), b.slice(j + k));
  };
  return (2 * match(a, b)) / (a.length + b.length);
}

module.exports = { Apps, OS, similarity };
