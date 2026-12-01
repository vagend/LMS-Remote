/* Lyrics for the Home Music remote and TV screen.
 * 1. Lyrics stored in the music file (LMS returns them with the "w" tag).
 * 2. LRCLIB (lrclib.net): free, no account; often has timed lyrics so the current line can follow the song.
 *    The phone or TV asks LRCLIB directly with the song's title, artist, album and length.
 * Result: { lines: [{ t: seconds, text }] or null, plain: 'text', source: 'your music file' | 'LRCLIB' } or null.
 */
window.HRLyrics = (function () {
  'use strict';
  var cache = {};
  var LRC_LINE = /^\s*((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+)(.*)$/;

  function parseLrc(text) {
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var m = LRC_LINE.exec(line); if (!m) { return; }
      var words = m[2].trim();
      m[1].replace(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g, function (x, mm, ss, frac) {
        var f = frac ? Number('0.' + frac) : 0;
        out.push({ t: Number(mm) * 60 + Number(ss) + f, text: words });
        return x;
      });
    });
    out.sort(function (a, b) { return a.t - b.t; });
    return out.length > 2 ? out : null;
  }
  function plainFrom(lines) { return lines.map(function (l) { return l.text; }).join('\n'); }
  // "Song (Remastered 2011)" / "Song - 2009 Remaster" / "Song (feat. X)" -> "Song"
  function cleanTitle(t) {
    return String(t || '').replace(/\s*[\(\[][^\)\]]*(remaster|live|version|edit|mono|stereo|feat\.?|ft\.|with )[^\)\]]*[\)\]]/ig, '')
      .replace(/\s+-\s+.*(remaster|live|version|edit|mono|stereo).*$/i, '').trim();
  }
  function cleanArtist(a) { return String(a || '').split(/\s*(?:,|;|&| feat\.? | ft\. | featuring )\s*/i)[0].trim(); }

  function fromTag(text) {
    if (!text || !String(text).trim()) { return null; }
    var lines = parseLrc(text);
    return { lines: lines, plain: lines ? plainFrom(lines) : String(text).trim(), source: 'your music file' };
  }
  function fromLrclib(r) {
    if (!r || r.instrumental) { return r && r.instrumental ? { lines: null, plain: '(Instrumental)', source: 'LRCLIB' } : null; }
    var lines = parseLrc(r.syncedLyrics);
    var plain = lines ? plainFrom(lines) : String(r.plainLyrics || '').trim();
    return plain ? { lines: lines, plain: plain, source: 'LRCLIB' } : null;
  }
  function getJson(url) {
    return fetch(url).then(function (r) { if (r.status === 404) { return null; } if (!r.ok) { throw new Error('LRCLIB said ' + r.status); } return r.json(); });
  }
  function lrclib(song) {
    var title = cleanTitle(song.title), artist = cleanArtist(song.artist);
    if (!title || !artist) { return Promise.resolve(null); }
    var q = 'track_name=' + encodeURIComponent(title) + '&artist_name=' + encodeURIComponent(artist);
    var exact = q + (song.album ? '&album_name=' + encodeURIComponent(song.album) : '') + (song.duration ? '&duration=' + Math.round(song.duration) : '');
    return getJson('https://lrclib.net/api/get?' + exact).then(function (r) {
      var got = fromLrclib(r);
      if (got) { return got; }
      // no exact match: search, prefer timed lyrics close to the song's length
      return getJson('https://lrclib.net/api/search?' + q).then(function (list) {
        list = (list || []).filter(function (x) { return x.syncedLyrics || x.plainLyrics; });
        var d = Number(song.duration || 0);
        list.sort(function (a, b) {
          var sa = (a.syncedLyrics ? 0 : 100) + (d ? Math.abs((a.duration || 0) - d) : 0);
          var sb = (b.syncedLyrics ? 0 : 100) + (d ? Math.abs((b.duration || 0) - d) : 0);
          return sa - sb;
        });
        if (list[0] && d && Math.abs((list[0].duration || d) - d) > 15 && !list[0].syncedLyrics) { return fromLrclib(list[0]); }
        return fromLrclib(list[0]);
      });
    });
  }
  // song: { title, artist, album, duration, lyrics (from the file, may be empty) }
  function get(song) {
    var key = [song.title, song.artist, song.album].join('|').toLowerCase();
    if (cache[key]) { return cache[key]; }
    var tag = fromTag(song.lyrics);
    var p = (tag && tag.lines) ? Promise.resolve(tag)
      : lrclib(song).then(function (r) { return (r && r.lines) || !tag ? r : tag; }, function () { return tag; });
    cache[key] = p.then(function (r) { if (!r) { delete cache[key]; } return r; }, function () { delete cache[key]; return null; });
    return cache[key];
  }
  // index of the line being sung at time t (seconds), or -1 before the first line
  function lineAt(lines, t) {
    var lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) { var mid = (lo + hi) >> 1; if (lines[mid].t <= t + 0.25) { ans = mid; lo = mid + 1; } else { hi = mid - 1; } }
    return ans;
  }
  return { get: get, lineAt: lineAt, parseLrc: parseLrc };
})();
