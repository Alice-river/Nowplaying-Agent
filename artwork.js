// Discord に出すジャケット画像の URL を、iTunes Search API で調べる。
// Discord の画像は公開された URL しか使えず、デスクトップアプリ (Spotify など) の画像は PC の中にしか無いため。
// 調べると、曲名とアーティスト名が Apple へ送られる。曲の照合のしかたは、Nowplaying-Server の enrich.py と同じ。
const ENDPOINT = 'https://itunes.apple.com/search';
const INTERVAL_MS = 3500; // iTunes Search API は 1 分に 20 回ほどが目安
const RETRY_MS = 60_000; // 通信に失敗した曲を、次に調べるまでの時間
const TIMEOUT_MS = 8000;
const CACHE_LIMIT = 300;
const MAX_URL_LENGTH = 256; // Discord が受け取る画像の URL の長さ
const ARTWORK_RE = /^https:\/\/[a-z0-9-]+\.mzstatic\.com\/[^\s"'<>\\]+$/;

// ---- 曲の照合 ----
const BRACKETS_RE = /[([{【〈《].*?[)\]}】〉》]/g;
// 日本の動画の題名では、曲名がかぎかっこに入ることが多い
const QUOTED_RE = /[「『](.+?)[」』]/g;
const FEAT_RE = /\b(?:feat|ft|featuring)\b\.?.*$/i;
const CHANNEL_RE = /(?:\s*-\s*topic|vevo|official(?:\s+(?:channel|youtube channel))?|公式(?:チャンネル)?)\s*$/i;
const VIDEO_RE = /(?:official\s*)?(?:music\s*video|lyric\s*video|\bmv\b|\bpv\b)/gi;
const ARTIST_SPLIT_RE = /[,、&＆×/／・;；|]|\s+(?:x|and|with|vs\.?)\s+|\b(?:feat|ft|featuring)\b\.?|[()[\]（）【】]|cv[.:：]/i;

// 比べるための形。記号と空白を除いて、小文字にする
const squash = (text) => String(text || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function simpleTitle(title) {
  const normal = title.normalize('NFKC');
  const stripped = normal.replace(BRACKETS_RE, ' ').replace(VIDEO_RE, ' ').replace(FEAT_RE, '').trim();
  return stripped || normal.trim();
}

const simpleArtist = (artist) => artist.normalize('NFKC').replace(CHANNEL_RE, '').trim() || artist.trim();
const artistParts = (artist) => simpleArtist(artist).split(ARTIST_SPLIT_RE).map(squash).filter((p) => p.length >= 2);

function artistsMatch(a, b) {
  const right = artistParts(b);
  return artistParts(a).some((x) => right.some((y) => x === y
    || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x)))));
}

function titlesMatch(a, b) {
  const x = squash(simpleTitle(a));
  const y = squash(simpleTitle(b));
  if (!x || !y) return false;
  if (x === y) return true;
  // 「曲名 - Remastered」のような後ろの説明は除いて比べる
  const head = (t) => squash(simpleTitle(t).split(' - ')[0]);
  return head(a) !== '' && head(a) === head(b);
}

// 調べる [曲名, アーティスト] の組。動画サイトの「アーティスト - 曲名」にも対応する
function candidates(title, artist) {
  const pairs = [[title, artist]];
  for (const m of title.normalize('NFKC').matchAll(QUOTED_RE)) pairs.push([m[1], artist]);
  const plain = simpleTitle(title);
  for (const dash of [' - ', ' – ', ' — ', ' / ', '／']) {
    const at = plain.indexOf(dash);
    if (at < 0) continue;
    const left = plain.slice(0, at).trim();
    const right = plain.slice(at + dash.length).trim();
    if (artistsMatch(left, artist)) pairs.push([right, artist]);
    else if (artistsMatch(right, artist)) pairs.push([left, artist]);
  }
  return pairs;
}

// 検索結果から、曲名とアーティストの両方が合うものを選ぶ。同じアルバム、次に同じ曲名を優先する。無ければ null
function pickResult(results, title, artist, album = '') {
  let best = null;
  let bestScore = -1;
  for (const item of results) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.trackName || '');
    const who = String(item.artistName || '');
    for (const [wantTitle, wantArtist] of candidates(title, artist)) {
      if (!titlesMatch(wantTitle, name) || !artistsMatch(wantArtist, who)) continue;
      const sameAlbum = Boolean(album) && squash(item.collectionName) === squash(album);
      const score = (sameAlbum ? 2 : 0) + (squash(name) === squash(wantTitle) ? 1 : 0);
      if (score > bestScore) { best = item; bestScore = score; }
    }
  }
  return best;
}

function searchTerms(title, artist) {
  const terms = candidates(title, artist).reverse().map(([t, a]) => {
    const first = (simpleArtist(a).split(ARTIST_SPLIT_RE).find((p) => p && p.trim()) || '').trim();
    return `${first} ${simpleTitle(t)}`.trim();
  });
  return [...new Set(terms)];
}

function artworkUrl(item) {
  const url = String((item && item.artworkUrl100) || '').replace('100x100bb', '600x600bb');
  return url.length <= MAX_URL_LENGTH && ARTWORK_RE.test(url) ? url : '';
}

// ---- 調べる係 ----
class ArtworkFinder {
  constructor({ onFound = () => {}, log = () => {}, fetcher = globalThis.fetch, now = () => Date.now(),
    interval = INTERVAL_MS } = {}) {
    this.onFound = onFound;
    this.log = log;
    this.fetcher = fetcher;
    this.now = now;
    this.interval = interval;
    this.cache = new Map(); // 曲 -> { url, until }
    this.next = null; // 次に調べる曲。聴くのをやめた曲は調べないので、最後の 1 曲だけ持つ
    this.busy = null; // 調べている曲
    this.lastRequestAt = -Infinity;
  }

  // 分かっていれば URL を返す。まだなら '' を返して裏で調べ、見つかったら onFound を呼ぶ
  find({ title, artist, album }) {
    if (!title || !artist) return '';
    const key = JSON.stringify([title, artist, album || '']);
    const saved = this.cache.get(key);
    if (saved && (saved.url || saved.until > this.now())) return saved.url;
    if (this.busy !== key) this.next = { key, title, artist, album: album || '' };
    this.run();
    return '';
  }

  async run() {
    if (this.busy !== null) return;
    while (this.next) {
      const song = this.next;
      this.next = null;
      this.busy = song.key;
      let url = '';
      let until = Infinity; // 見つからなかった曲は、もう調べない
      try {
        url = await this.search(song);
      } catch (e) {
        until = this.now() + RETRY_MS;
        this.log('artwork lookup failed', e.message);
      }
      this.remember(song.key, { url, until });
      this.busy = null;
      if (url) this.onFound();
    }
  }

  async search({ title, artist, album }) {
    for (const term of searchTerms(title, artist)) {
      const wait = this.lastRequestAt + this.interval - this.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastRequestAt = this.now();
      const query = new URLSearchParams({
        term: term.slice(0, 200), country: 'JP', lang: 'ja_jp', media: 'music', entity: 'song', limit: '15',
      });
      const res = await this.fetcher(`${ENDPOINT}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const found = pickResult(Array.isArray(body && body.results) ? body.results : [], title, artist, album);
      if (found) return artworkUrl(found);
    }
    return '';
  }

  remember(key, value) {
    this.cache.delete(key);
    this.cache.set(key, value);
    if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value);
  }
}

module.exports = { ArtworkFinder, pickResult, candidates, searchTerms, artworkUrl, titlesMatch, artistsMatch };
