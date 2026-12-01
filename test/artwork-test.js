// Discord 用の画像検索 (artwork.js) の確認。通信はせず、偽の検索結果を使う。曲名などはすべて架空
const assert = require('assert');
const { ArtworkFinder, pickResult, searchTerms, artworkUrl, titlesMatch, artistsMatch } = require('../artwork');

let count = 0;
const equal = (actual, expected, name) => { assert.deepStrictEqual(actual, expected, name); count += 1; };

const result = (trackName, artistName, collectionName = 'Album', file = 'a') => ({
  trackName, artistName, collectionName,
  artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/Music/${file}.jpg/100x100bb.jpg`,
});

// 照合
equal(titlesMatch('Song (feat. Someone)', 'song'), true, 'brackets and case');
equal(titlesMatch('Song - Remastered', 'Song'), true, 'suffix');
equal(titlesMatch('Song', 'Other'), false, 'different title');
equal(titlesMatch('夜の海', '夜の海 [Instrumental]'), true, 'japanese');
equal(artistsMatch('Luna, Sora', 'Sora'), true, 'one of several');
equal(artistsMatch('Luna', 'Harbor'), false, 'different artist');
equal(pickResult([result('Song', 'Someone Else')], 'Song', 'Luna'), null, 'artist must match');
equal(pickResult([result('Song', 'Luna', 'Best', 'b'), result('Song', 'Luna', 'Neon', 'n')], 'Song', 'Luna', 'Neon').collectionName,
  'Neon', 'same album first');
equal(searchTerms('Song (Remix)', 'Luna & Sora'), ['Luna Song'], 'search term');

// URL
equal(artworkUrl(result('S', 'A')), 'https://is1-ssl.mzstatic.com/image/thumb/Music/a.jpg/600x600bb.jpg', 'large image');
equal(artworkUrl({ artworkUrl100: 'https://example.com/100x100bb.jpg' }), '', 'other host refused');
equal(artworkUrl({ artworkUrl100: `https://is1-ssl.mzstatic.com/${'a'.repeat(300)}` }), '', 'too long for Discord');

// 調べる係
const idle = () => new Promise((resolve) => setTimeout(resolve, 10));
function finder(replies, extra = {}) {
  const asked = [];
  let found = 0;
  const f = new ArtworkFinder({
    interval: 0,
    onFound: () => { found += 1; },
    fetcher: async (url) => {
      asked.push(new URL(url));
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'number') return { ok: false, status: reply };
      return { ok: true, json: async () => ({ results: reply || [] }) };
    },
    ...extra,
  });
  return { f, asked, found: () => found };
}

(async () => {
  const song = { title: 'Song', artist: 'Luna', album: 'Neon' };
  const a = finder([[result('Song', 'Luna', 'Neon')]]);
  equal(a.f.find(song), '', 'first call returns nothing yet');
  equal(a.f.find(song), '', 'asking again while searching');
  await idle();
  equal(a.f.find(song), 'https://is1-ssl.mzstatic.com/image/thumb/Music/a.jpg/600x600bb.jpg', 'found');
  equal([a.asked.length, a.found()], [1, 1], 'asked once');
  equal([a.asked[0].host, a.asked[0].searchParams.get('term'), a.asked[0].searchParams.get('country')],
    ['itunes.apple.com', 'Luna Song', 'JP'], 'query');

  const b = finder([[]]);
  b.f.find(song);
  await idle();
  equal([b.f.find(song), b.asked.length, b.found()], ['', 1, 0], 'not found is remembered');

  let clock = 0;
  const c = finder([500, [result('Song', 'Luna')]], { now: () => clock });
  c.f.find(song);
  await idle();
  c.f.find(song);
  await idle();
  equal(c.asked.length, 1, 'no retry right after a failure');
  clock += 61_000;
  c.f.find(song);
  await idle();
  equal([c.asked.length, c.f.find(song) !== ''], [2, true], 'retry later');

  const d = finder([new Error('offline')]);
  d.f.find(song);
  await idle();
  equal(d.f.find(song), '', 'network error is not thrown');

  equal([finder([]).f.find({ title: 'Song', artist: '' }), finder([]).f.find({ title: '', artist: 'A' })], ['', ''],
    'needs title and artist');

  // 調べているあいだに曲が何度も変わっても、最後の曲だけを調べる
  const e = finder([[], []]);
  for (const title of ['One', 'Two', 'Three']) e.f.find({ title, artist: 'Luna' });
  await idle();
  equal(e.asked.map((u) => u.searchParams.get('term')), ['Luna One', 'Luna Three'], 'skips songs passed over');

  console.log(`artwork: ${count} 項目すべて成功`);
})().catch((error) => { console.error(error); process.exit(1); });
