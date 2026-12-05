// melonDS で遊んでいるゲームを調べる。起動中かどうかは melonds.ps1、ゲームは melonDS の「最近使った ROM」の先頭から読む。
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const RESTART_MS = 5000;

// melonDS.toml の RecentROM の先頭
function recentRom(toml) {
  const m = /^\s*RecentROM\s*=\s*\[\s*("(?:[^"\\]|\\.)*"|'[^']*')/m.exec(toml);
  if (!m) return '';
  if (m[1][0] === "'") return m[1].slice(1, -1);
  try { return JSON.parse(m[1]); } catch { return ''; }
}

// ファイル名から、整理番号と (J) などの印を取る
function nameFromFile(file) {
  const base = String(file).split(/[\\/|]/).pop().replace(/\.(nds|srl|dsi|zip|7z|rar)$/i, '');
  const name = base.replace(/^\d{3,5}\s*-\s*/, '').replace(/\s*(\([^)]*\)|\[[^\]]*\])/g, '').trim();
  return name || base;
}

// ROM のバナーにある日本語の題名 (最後の行は会社名)。読めなければ ''
function bannerTitle(file) {
  let fd;
  try {
    if (!/\.(nds|srl|dsi)$/i.test(file)) return '';
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0x68);
    const offset = head.readUInt32LE(0);
    if (!offset) return '';
    const raw = Buffer.alloc(256);
    if (fs.readSync(fd, raw, 0, 256, offset + 0x240) !== 256) return '';
    const lines = raw.toString('utf16le').split('\0')[0].split('\n').map((s) => s.trim()).filter(Boolean);
    if (lines.length > 1) lines.pop();
    const title = lines.join(' ');
    return /[\u0000-\u001f\ufffd\uffff]/.test(title) ? '' : title;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// 実行中の melonDS の情報から、遊んでいるゲームを決める。ゲームを動かしていなければ null
function detect(info, readConfig) {
  if (!info || !info.running || !/^\[\d+\/\d+\]/.test(info.window || '')) return null;
  const rom = recentRom(readConfig(info.exe));
  if (!rom) return null;
  return { pid: info.id, rom };
}

function readConfig(exe) {
  const files = [exe && path.join(path.dirname(exe), 'melonDS.toml'), path.join(process.env.APPDATA || '', 'melonDS', 'melonDS.toml')];
  for (const file of files) {
    if (!file) continue;
    try { return fs.readFileSync(file, 'utf8'); } catch { /* 次を試す */ }
  }
  return '';
}

class MelonDsSource extends EventEmitter {
  constructor({ log = () => {} } = {}) {
    super();
    this.log = log;
    this.proc = null;
    this.restartTimer = null;
    this.buf = '';
    this.game = null; // { pid, rom, title, startedAt }
  }

  start() {
    if (process.platform !== 'win32' || this.proc) return;
    clearTimeout(this.restartTimer);
    this.buf = '';
    const script = path.join(__dirname, 'melonds.ps1').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    const proc = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      if (this.proc !== proc) return;
      const lines = (this.buf + d).split('\n');
      this.buf = lines.pop();
      for (const line of lines) {
        try { this.setInfo(JSON.parse(line)); } catch { /* 壊れた行は捨てる */ }
      }
    });
    proc.on('error', (e) => this.log('melonds spawn failed', e.message));
    proc.on('exit', () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.setInfo(null);
      this.restartTimer = setTimeout(() => this.start(), RESTART_MS);
    });
  }

  stop() {
    clearTimeout(this.restartTimer);
    const proc = this.proc;
    this.proc = null;
    if (proc) proc.kill();
    this.setInfo(null);
  }

  setInfo(info) {
    const found = detect(info, readConfig);
    const prev = this.game;
    if (!found) {
      if (prev) { this.game = null; this.emit('change'); }
      return;
    }
    if (prev && prev.pid === found.pid && prev.rom === found.rom) return;
    this.game = { ...found, title: bannerTitle(found.rom) || nameFromFile(found.rom), startedAt: Date.now() };
    this.emit('change');
  }

  // Discord に渡す形
  view() {
    const g = this.game;
    if (!g) return { state: 2 };
    return { kind: 'game', state: 0, title: g.title, pid: g.pid, startedAt: g.startedAt };
  }
}

module.exports = { MelonDsSource, recentRom, nameFromFile, bannerTitle, detect };
