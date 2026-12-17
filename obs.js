// OBS の「ブラウザ」ソースに埋め込むための、この PC だけで開く小さな Web ページ。
// 127.0.0.1 だけで待ち受け、URL に入れた合言葉 (トークン) が合わないものには何も返さない。
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const newToken = () => crypto.randomBytes(16).toString('hex');
const validToken = (t) => typeof t === 'string' && /^[0-9a-f]{32}$/.test(t);

function sameToken(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ウィジェットの画面 (widget.html / widget.js) をそのまま使い、受け取り口だけ差し替える
const SHIM = `(() => {
  const params = new URLSearchParams(location.search);
  const scale = Math.min(5, Math.max(0.25, Number(params.get('scale')) || 1));
  document.documentElement.style.zoom = String(scale);
  const listeners = { state: [], config: [] };
  window.np = {
    onState: (cb) => listeners.state.push(cb),
    onConfig: (cb) => listeners.config.push(cb),
  };
  const tint = params.get('tint');
  const fire = (kind, value) => listeners[kind].forEach((cb) => cb(value));
  const source = new EventSource('events');
  source.addEventListener('state', (e) => {
    const state = JSON.parse(e.data);
    document.body.style.visibility = state ? 'visible' : 'hidden';
    if (state) fire('state', state);
  });
  source.addEventListener('config', (e) => {
    const config = JSON.parse(e.data);
    fire('config', tint !== null && tint !== '' ? { tint: Math.min(1, Math.max(0, Number(tint) || 0)) } : config);
  });
})();
`;

class ObsServer {
  // getView: いまの表示内容 (なければ null)、getTint: 背景の濃さ (0〜1)
  constructor({ dir, getView, getTint, log = () => {} }) {
    this.dir = dir;
    this.getView = getView;
    this.getTint = getTint;
    this.log = log;
    this.server = null;
    this.token = '';
    this.port = 0;
    this.clients = new Set();
    this.heartbeat = null;
  }

  get running() { return !!this.server; }

  start(port, token) {
    this.stop();
    this.token = token;
    this.port = port;
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handle(req, res));
      server.once('error', (e) => { this.log('obs server error', e.message); reject(e); });
      server.listen(port, '127.0.0.1', () => {
        this.server = server;
        this.heartbeat = setInterval(() => { for (const c of this.clients) c.write(': keep-alive\n\n'); }, 15_000);
        this.log(`obs on 127.0.0.1:${port}`);
        resolve();
      });
    });
  }

  stop() {
    clearInterval(this.heartbeat);
    this.heartbeat = null;
    for (const c of this.clients) c.end();
    this.clients.clear();
    if (this.server) { this.server.close(); this.server.closeAllConnections?.(); }
    this.server = null;
  }

  // 画面に出す内容が変わったときに呼ぶ
  publish() {
    if (!this.clients.size) return;
    this.send('config', { tint: this.getTint() });
    this.send('state', this.getView());
  }

  send(event, data, only) {
    const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of only ? [only] : this.clients) c.write(text);
  }

  handle(req, res) {
    const fail = (code) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(); };
    // 他のサイトのページから読まれないよう、Host も確かめる (DNS rebinding 対策)
    const host = String(req.headers.host || '');
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return fail(403);
    if (req.method !== 'GET') return fail(405);
    const url = new URL(req.url, 'http://127.0.0.1');
    const m = /^\/obs\/([^/]+)\/([^/]*)$/.exec(url.pathname);
    if (!m || !sameToken(m[1], this.token)) return fail(404);
    const base = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    switch (m[2]) {
      case '': {
        let html;
        try { html = fs.readFileSync(path.join(this.dir, 'widget.html'), 'utf8'); } catch { return fail(500); }
        html = html
          .replace("default-src 'none';", "default-src 'none'; connect-src 'self';")
          .replace('<script src="widget.js"></script>', '<script src="shim.js"></script>\n  <script src="widget.js"></script>')
          // OBS の背景は透明のまま。ドラッグ用の指定は要らない
          .replace('-webkit-app-region: drag;', '');
        res.writeHead(200, { ...base, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      case 'shim.js':
        res.writeHead(200, { ...base, 'Content-Type': 'text/javascript; charset=utf-8' });
        return res.end(SHIM);
      case 'widget.js':
        try { res.writeHead(200, { ...base, 'Content-Type': 'text/javascript; charset=utf-8' }); return res.end(fs.readFileSync(path.join(this.dir, 'widget.js'))); } catch { return fail(500); }
      case 'events':
        res.writeHead(200, { ...base, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
        this.clients.add(res);
        res.on('close', () => this.clients.delete(res));
        this.send('config', { tint: this.getTint() }, res);
        this.send('state', this.getView(), res);
        return undefined;
      default:
        return fail(404);
    }
  }
}

module.exports = { ObsServer, newToken, validToken };
