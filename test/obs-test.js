// OBS 用の埋め込みページ (obs.js) の確認: 合言葉・Host の確認と、状態の配信
const assert = require('assert');
const http = require('http');
const path = require('path');
const { ObsServer, newToken, validToken } = require('../obs');

const get = (port, p, headers = {}) => new Promise((resolve, reject) => {
  const req = http.get({ host: '127.0.0.1', port, path: p, headers }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
  });
  req.on('error', reject);
});

(async () => {
  const token = newToken();
  assert(validToken(token));
  assert(!validToken('abc') && !validToken(null) && !validToken('G'.repeat(32)));
  let view = { title: '曲', artist: 'A', playing: true };
  const obs = new ObsServer({ dir: path.join(__dirname, '..'), getView: () => view, getTint: () => 0.45 });
  const port = 38000 + Math.floor(Math.random() * 1000);
  await obs.start(port, token);
  try {
    assert.strictEqual((await get(port, `/obs/${token}/`)).status, 200);
    const page = await get(port, `/obs/${token}/`);
    assert(page.body.includes('shim.js') && page.body.includes("connect-src 'self'"), 'shim と CSP が入る');
    assert(!page.body.includes('-webkit-app-region'), 'ドラッグ指定は外す');
    assert.strictEqual((await get(port, `/obs/${token}/shim.js`)).status, 200);
    assert.strictEqual((await get(port, `/obs/${token}/widget.js`)).status, 200);
    assert.strictEqual((await get(port, `/obs/${'0'.repeat(32)}/`)).status, 404, '合言葉が違う');
    assert.strictEqual((await get(port, '/')).status, 404);
    assert.strictEqual((await get(port, `/obs/${token}/../../main.js`)).status, 404);
    assert.strictEqual((await get(port, `/obs/${token}/main.js`)).status, 404, '決まったファイル以外は返さない');
    assert.strictEqual((await get(port, `/obs/${token}/`, { Host: 'evil.example' })).status, 403, '別の Host は断る');

    // 配信: つないだ直後に今の状態、変わったら続きが届く
    const chunks = [];
    await new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: `/obs/${token}/events` }, (res) => {
        assert.strictEqual(res.statusCode, 200);
        res.setEncoding('utf8');
        res.on('data', (d) => {
          chunks.push(d);
          const all = chunks.join('');
          if (all.includes('event: state') && !all.includes('"playing":false')) {
            view = { title: '次の曲', artist: 'B', playing: false };
            obs.publish();
          }
          if (all.includes('"playing":false')) { req.destroy(); resolve(); }
        });
      });
      req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
      setTimeout(() => reject(new Error('timeout')), 5000);
    });
    const text = chunks.join('');
    assert(text.includes('"tint":0.45') && text.includes('"title":"曲"') && text.includes('"title":"次の曲"'));
    console.log('obs-test: ok');
  } finally {
    obs.stop();
  }
})().catch((e) => { console.error(e); process.exit(1); });
