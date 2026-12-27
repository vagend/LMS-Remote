/* Home Music remote for Lyrion Music Server (version 2.10.0).
 * Talks to LMS's JSON-RPC interface on the same server (/jsonrpc.js). Every command below was checked
 * against the LMS / Spotty source: serverstatus, status, play, pause, stop, time, playlist index|shuffle|repeat,
 * mixer volume|muting, sync, artists, albums, titles, genres, search params, playlistcontrol, playlists,
 * favorites items|playlist, spotty items|playlist, dontstopthemusicsetting, playerpref, pref.
 *
 * Saved on the LMS server (shared by every phone): saved room sets, hidden rooms, hidden genres, the keep-the-music-going choice.
 * Saved on each phone: color scheme, Play to rooms and Single/Multi mode, recent searches, the artists list choice.
 */
(function () {
  'use strict';

  // If something goes wrong, say so on the screen (instead of a page that just stops), so it can be read out and fixed.
  function showFatal(msg) {
    try {
      var b = document.getElementById('fatal');
      if (!b) { b = document.createElement('div'); b.id = 'fatal'; b.className = 'fatal'; document.body.appendChild(b); }
      b.innerHTML = '<b>Something went wrong in the remote.</b> Tell Claude this message:<pre></pre><small>Version ' + String(VERSION || '') + '</small>';
      b.querySelector('pre').textContent = msg;
    } catch (e) { /* nothing more we can do */ }
  }
  window.addEventListener('error', function (e) {
    var where = String(e.filename || '').split('/').pop().split('?')[0];
    showFatal(String(e.message || e.error) + (where ? ' (' + where + ' line ' + e.lineno + ')' : ''));
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason; showFatal(String((r && (r.stack || r.message)) || r));
  });

  var POLL_MS = 2500;
  var UPNEXT = 10;
  var BIG = 10000;
  var GROUPS_PREF = 'plugin.homeremote:groups'; // version 2.1 only: read once to carry saved groups over
  var SETS_PREF = 'plugin.homeremote:roomsets';
  var HIDDEN_ROOMS_PREF = 'plugin.homeremote:hiddenrooms';
  var SP_HIDDEN_PREF = 'plugin.homeremote:spotifyhidden';
  var SETS_RELOAD_MS = 15000;
  var KEEP_PREF = 'plugin.homeremote:keepgoing';
  var HIDDEN_GENRES_PREF = 'plugin.homeremote:hiddengenres';
  var KEEP_CHECK_MS = 30000;
  var TVS_PREF = 'plugin.homeremote:tvs';
  // House setting: tapping a lyric line jumps the song to that line. Off unless switched on in House settings.
  var LYRTAP_PREF = 'plugin.homeremote:lyrtap';
  // Recently played: the LMS Monitor on the PC notes every song that plays in any room (newest first).
  var HISTORY_PREF = 'plugin.homeremote:history';
  function loadHistory() {
    return rpc('', ['pref', HISTORY_PREF, '?']).then(function (r) {
      var list = []; try { list = JSON.parse(r._p2 || '[]'); } catch (e) { list = []; }
      state.history = Array.isArray(list) ? list.filter(function (h) { return h && h.url; }) : [];
      return state.history;
    }).catch(function () { state.history = state.history || []; return state.history; });
  }
  function isSpUrl(u) { return /^spotify:/i.test(u || ''); }
  function agoText(t) {
    var m = Math.round((Date.now() / 1000 - Number(t || 0)) / 60);
    if (m < 2) { return 'just now'; } if (m < 60) { return m + ' min ago'; }
    var h = Math.round(m / 60); if (h < 24) { return h + (h === 1 ? ' hour ago' : ' hours ago'); }
    var d = Math.round(h / 24); return d === 1 ? 'yesterday' : d + ' days ago';
  }
  function histCover(h, size) { return !histCoverOk(h) ? '' : coverFor({ artwork_url: h.art, coverid: h.coverid, url: h.url }, '', size, h.title); }
  function histCoverOk(h) { return !!(h.art || (h.coverid && !/^-/.test(String(h.coverid)))); }
  // Play one remembered song, or all of them from that song on.
  // An entry is a song, or an album / playlist (h.play = the LMS command that loads it again).
  function histIsSp(h) { return h.src ? h.src === 'spotify' : isSpUrl(h.url); }
  function histKind(h) { return h.kind === 'album' ? 'Album' : h.kind === 'playlist' ? 'Playlist' : h.kind === 'artist' ? 'Artist' : ''; }
  function histCmd(h, add) {
    var c = h.play && h.play.length ? h.play.slice() : ['playlist', 'play', h.url, h.title || ''];
    if (add) { if (c[0] === 'playlist') { c[1] = 'add'; } else if (c[0] === 'playlistcontrol') { c[1] = 'cmd:add'; } }
    return c;
  }
  function playHistory(list, i, all) {
    var h = list[i]; if (!h) { return; }
    var cmds = [['playlist', 'shuffle', 0], histCmd(h, false)];
    if (all) { list.slice(i + 1).forEach(function (x) { cmds.push(histCmd(x, true)); }); }
    return playTo(cmds, 'Playing ' + (all && list.length - i > 1 ? 'recently played' : (h.title || 'that')));
  }
  function histSub(h) {
    var where = agoText(h.t) + ((h.rooms || []).length ? ' in ' + h.rooms.join(', ') : '');
    return [histKind(h), h.artist, where].filter(Boolean).join(' · ');
  }
  // Spotify: when an album or playlist is started from its page, note its Spotify address for the LMS Monitor,
  // which then lists the album or playlist under Recently played instead of each song. LMS only gives the
  // address in its menu format, so the page is looked up in its parent list.
  var NOWCTX_PREF = 'plugin.homeremote:nowctx';
  function spNoteContext() {
    var path = state.spotifyPath.slice(), last = path[path.length - 1];
    if (!last || last.id === '__recent' || last.raw === 'search') { return; }
    var parent = path[path.length - 2], pid = spotifyPlayer(), rooms = state.target ? state.target.rooms.slice() : [];
    if (!pid || !rooms.length) { return; }
    rpc(pid, ['spotty', 'items', 0, 500, 'menu:1'].concat(parent ? ['item_id:' + parent.id] : [])).then(function (r) {
      var it = (r.item_loop || []).filter(function (x) { return String(x.text || '').split('\n')[0] === last.raw; })[0];
      var pp = it && it.presetParams, uri = pp && pp.favorites_url;
      var kind = /^spotify:album:/.test(uri || '') ? 'album' : /^spotify:(user:[^:]+:)?playlist:/.test(uri || '') ? 'playlist' : /^spotify:artist:/.test(uri || '') ? 'artist' : '';
      if (!kind) { return; }
      var lines = String(it.text || '').split('\n');
      var ctx = { kind: kind, uri: uri, title: last.name, artist: kind === 'album' ? (lines[1] || '') : '', art: pp.icon ? imgUrl(pp.icon) : (it.icon ? imgUrl(it.icon) : ''), src: 'spotify' };
      // wait for LMS to finish loading the queue, then note how many songs it holds
      return new Promise(function (ok) { setTimeout(ok, 3000); }).then(function () { return rpc(rooms[0], ['status', '-', 1]); }).then(function (st) {
        ctx.tracks = Number(st.playlist_tracks) || 0; ctx.t = Math.floor(Date.now() / 1000);
        return rpc('', ['pref', NOWCTX_PREF, '?']).then(function (pr) {
          var all = {}; try { all = JSON.parse(pr._p2 || '{}') || {}; } catch (e) { all = {}; }
          rooms.forEach(function (id) { all[id] = ctx; });
          return rpc('', ['pref', NOWCTX_PREF, JSON.stringify(all)]);
        });
      });
    }).catch(function () { /* optional */ });
  }
  function renderRecent(spotify) {
    var my = spSeq;
    $('spotifyBody').innerHTML = '<p class="empty">Loading…</p>';
    loadHistory().then(function (all) {
      if (my !== spSeq) { return; }
      var list = all.filter(histIsSp);
      state.histShown = list;
      var html = '<div class="ptitle">Recently played</div>';
      if (!list.length) {
        $('spotifyBody').innerHTML = html + '<p class="empty">Nothing yet. Songs show up here once they have played in any room. The LMS Monitor on the PC keeps this list, so it has to be running (version 2026.12.25 or newer).</p>';
        return;
      }
      html += '<p class="psub">Newest first, from every room. Albums and playlists show as one entry.</p>';
      html += '<div class="btn-row"><button class="btn primary" type="button" data-rpall="0">▶ Play all</button></div>';
      html += '<ul class="list">' + list.map(function (h, i) {
        return row('data-rplay="' + i + '"', esc(h.title || h.url), esc(histSub(h)), thumbImg(histCover(h, 100)));
      }).join('') + '</ul>';
      $('spotifyBody').innerHTML = html;
      spRestore(state.spotifyPath[state.spotifyPath.length - 1]);
    });
  }
  var lyrTap = false;
  function loadLyrTap() {
    return rpc('', ['pref', LYRTAP_PREF, '?']).then(function (r) { lyrTap = String(r._p2) === '1'; }).catch(function () { /* optional */ })
      .then(function () { $('fLyrScroll').classList.toggle('tapjump', lyrTap); });
  }
  var SPOTIFY_HIDE = /podcast|episode|audiobook|\bshows?\b|transfer playback|^account$|^users?$|^profiles?$/i;
  var SPOTIFY_RENAME = { 'Albums': 'Your albums', 'Artists': 'Artists you follow', 'Playlists': 'Your playlists',
    'Songs': 'Liked songs', 'Home': 'Spotify home (made for you)', 'Top Tracks': 'Top tracks chart' };

  var state = {
    players: [], allPlayers: [], hidden: [], status: {}, muted: {},
    sets: null, target: null, setsAt: 0,
    tab: 'rooms', mstack: [], cache: {}, randomPicks: null,
    spotifyPath: [], spRoot: {}, expanded: {},
    keep: { value: null, label: '', lastCheck: 0 },
    full: { open: false, queue: [], total: 0, cur: 0, pos: 0, dur: 0, at: 0, dragging: false }
  };

  var $ = function (id) { return document.getElementById(id); };
  // the version this page was loaded with (index.html adds ?v=...), so helper files load fresh after an update
  var VERSION = (function () { var c = document.currentScript, m = c && /[?&]v=([^&]+)/.exec(c.src); return m ? m[1] : String(Date.now()); })();
  function loadScript(name) { var sc = document.createElement('script'); sc.src = name + '?v=' + encodeURIComponent(VERSION); document.body.appendChild(sc); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function local(key, value) {
    try { if (value === undefined) { return localStorage.getItem(key); } localStorage.setItem(key, value); } catch (e) { return null; }
    return null;
  }
  function mmss(t) { t = Math.max(0, Math.round(Number(t) || 0)); return Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2); }
  function isSpotify(u) { return /^spotify:/i.test(String(u || '')); }
  function imgUrl(u) { if (!u) { return ''; } if (/^https?:/.test(u)) { return u; } return u.charAt(0) === '/' ? u : '/' + u; }
  function cover(trackId, size) { return trackId ? '/music/' + trackId + '/cover_' + size + 'x' + size + '.jpg' : ''; }
  // The song's own picture: Spotify and other online songs carry an artwork address, songs on stora a cover id.
  // Only if neither is known, LMS's "current cover" for the room (that one can lag behind when the song changes,
  // and the browser then kept the old picture: Michael Buble's cover stayed up for the Chipmunks).
  function coverFor(song, pid, size, title) {
    song = song || {};
    if (song.artwork_url) { return imgUrl(song.artwork_url); }
    if (song.coverid && !/^-/.test(String(song.coverid))) { return '/music/' + encodeURIComponent(song.coverid) + '/cover_' + size + 'x' + size + '.jpg'; }
    return currentCover(pid, size, (title || '') + '|' + (song.url || song.id || ''));
  }
  function currentCover(pid, size, title) { return '/music/current/cover_' + size + 'x' + size + '.jpg?player=' + encodeURIComponent(pid) + '&t=' + encodeURIComponent(title || ''); }

  // ---- LMS JSON-RPC --------------------------------------------------------------------------
  function rpc(player, cmd) {
    return fetch('/jsonrpc.js', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 1, method: 'slim.request', params: [player || '', cmd] })
    }).then(function (r) { if (!r.ok) { throw new Error('Server said ' + r.status); } return r.json(); })
      .then(function (j) { return (j && j.result) || {}; });
  }
  function seq(jobs) { return jobs.reduce(function (p, job) { return p.then(job); }, Promise.resolve()); }
  function fail(e) { toast('Could not reach the music server: ' + e.message, true); }
  // The background check (every few seconds) often misses once when the phone wakes up or Wi-Fi blinks.
  // Stay quiet unless it keeps failing for about 10 seconds, then say so once and again when it's back.
  var bgFails = 0, bgWarned = false;
  function bgOk() { bgFails = 0; if (bgWarned) { bgWarned = false; toast('Connected to the music server again'); } }
  function bgFail(e) {
    bgFails++;
    if (bgFails >= 4 && !bgWarned) { bgWarned = true; toast('Lost the music server (' + e.message + '). Still trying…', true); }
  }

  var toastTimer;
  function toast(msg, isError) {
    var t = $('toast'); t.textContent = msg; t.className = 'toast' + (isError ? ' error' : ''); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, isError ? 5000 : 2400);
  }

  // ---- Icons (drawn, so they look the same on every phone) ------------------------------------
  var ICONS = {
    play: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6c0 .8.9 1.3 1.6.9l10.4-6.8c.6-.4.6-1.3 0-1.7L9.6 4.3C8.9 3.9 8 4.4 8 5.2z"/></svg>',
    pause: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4.5" width="4.2" height="15" rx="1.2"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.2"/></svg>',
    next: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.3v11.4c0 .8.9 1.2 1.5.8l8.3-5.7c.6-.4.6-1.2 0-1.6L5.5 5.5C4.9 5.1 4 5.5 4 6.3z"/><rect x="16.5" y="5" width="3" height="14" rx="1.2"/></svg>',
    prev: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6.3v11.4c0 .8-.9 1.2-1.5.8l-8.3-5.7c-.6-.4-.6-1.2 0-1.6l8.3-5.7c.6-.4 1.5 0 1.5.8z"/><rect x="4.5" y="5" width="3" height="14" rx="1.2"/></svg>',
    shuffle: '<svg class="ico stroke" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h3.5c2 0 3.2 1 4.3 2.6l2.4 4.8c1.1 1.6 2.3 2.6 4.3 2.6H21"/><path d="M3 17h3.5c1.4 0 2.4-.5 3.2-1.4M14.3 8.4c.8-.9 1.8-1.4 3.2-1.4H21"/><path d="M18.5 4.5 21 7l-2.5 2.5M18.5 14.5 21 17l-2.5 2.5"/></svg>',
    repeat: '<svg class="ico stroke" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20"/><path d="M17 3l3 3-3 3"/><path d="M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4"/><path d="M7 21l-3-3 3-3"/></svg>',
    down: '<svg class="ico stroke" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
    volLow: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3l4.3-3.6c.6-.5 1.7-.1 1.7.8v10.6c0 .9-1.1 1.3-1.7.8L7 14.5H4c-.6 0-1-.4-1-1v-3c0-.6.4-1 1-1z"/></svg>',
    muted: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9.5h3l4.3-3.6c.6-.5 1.7-.1 1.7.8v10.6c0 .9-1.1 1.3-1.7.8L6 14.5H3c-.6 0-1-.4-1-1v-3c0-.6.4-1 1-1z"/><path d="M16 9.5l5 5M21 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    power: '<svg class="ico stroke" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5v8"/><path d="M6.6 6.6a7.5 7.5 0 1 0 10.8 0"/></svg>',
    volHigh: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9.5h3l4.3-3.6c.6-.5 1.7-.1 1.7.8v10.6c0 .9-1.1 1.3-1.7.8L6 14.5H3c-.6 0-1-.4-1-1v-3c0-.6.4-1 1-1z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
  };
  function fillIcons() { Array.prototype.forEach.call(document.querySelectorAll('i[data-ico]'), function (el) { el.outerHTML = ICONS[el.getAttribute('data-ico')]; }); }
  function setPlayIcon(btn, on) { btn.innerHTML = on ? ICONS.pause : ICONS.play; btn.setAttribute('aria-label', on ? 'Pause' : 'Play'); }

  // ---- Color schemes (kept on this phone) -----------------------------------------------------
  var SCHEMES = [
    { id: 'auto', name: 'Auto', note: 'Follows the phone: Midnight when dark, Daylight when light', sw: ['#121418', '#4f9cf9', '#f4f6f9', '#2563eb'] },
    { id: 'midnight', name: 'Midnight', sw: ['#121418', '#1c1f26', '#4f9cf9', '#3ecf8e'] },
    { id: 'graphite', name: 'Graphite', sw: ['#141414', '#1e1e1e', '#f0a742', '#9ccf5a'] },
    { id: 'ocean', name: 'Ocean', sw: ['#0b1a1f', '#11252c', '#3fd0d4', '#7be0a6'] },
    { id: 'ember', name: 'Ember', sw: ['#1a1210', '#251a17', '#ff7a45', '#ffd166'] },
    { id: 'daylight', name: 'Daylight', sw: ['#f4f6f9', '#ffffff', '#2563eb', '#12935c'] }
  ];
  function getScheme() { return local('hr.scheme') || 'auto'; }
  function applyScheme(id) {
    if (id === 'midnight') { document.documentElement.removeAttribute('data-scheme'); } else { document.documentElement.setAttribute('data-scheme', id); }
    local('hr.scheme', id);
  }
  function openColors() {
    var cur = getScheme(), html = '<p>Colors are saved on this phone only. Other phones keep their own.</p>';
    SCHEMES.forEach(function (sc) {
      html += '<button class="scheme" type="button" data-pickscheme="' + sc.id + '"><span class="sw">' + sc.sw.map(function (c) { return '<i style="background:' + c + '"></i>'; }).join('') +
        '</span><span class="name">' + sc.name + (sc.note ? '<small>' + sc.note + '</small>' : '') + '</span><span class="tick">' + (sc.id === cur ? '✓' : '') + '</span></button>';
    });
    openSheet('Colors', html);
  }

  // ---- Rooms, sync sets, hidden rooms and saved room sets --------------------------------------
  // state.players holds only the rooms shown in the remote (hidden rooms left out); state.allPlayers holds every connected one.
  function player(id) { return state.players.filter(function (p) { return p.id === id; })[0]; }
  function nameOf(id) { var p = player(id) || state.allPlayers.filter(function (q) { return q.id === id; })[0]; return p ? p.name : 'Unplugged room'; }
  function connected(id) { return !!player(id); }
  // All rooms currently playing in sync with this one (including itself), master first.
  function syncSet(id) {
    var st = state.status[id] || {};
    if (!st.sync_master) { return [id]; }
    var set = [st.sync_master].concat(String(st.sync_slaves || '').split(',').filter(Boolean));
    return set.filter(function (x, i) { return set.indexOf(x) === i && connected(x); });
  }
  function sameMembers(a, b) { return a.length === b.length && a.every(function (x) { return b.indexOf(x) >= 0; }); }
  function songOf(id) { var st = state.status[id] || {}; var s = (st.playlist_loop && st.playlist_loop[0]) || {}; return s.title || st.current_title || ''; }
  function hasMusic(id) { var st = state.status[id] || {}; return (st.mode === 'play' || st.mode === 'pause') && !!songOf(id); }
  function listNames(ids) {
    var n = ids.map(nameOf);
    return n.length <= 3 ? n.join(' + ') : n.slice(0, 2).join(' + ') + ' + ' + (n.length - 2) + ' more';
  }

  // Saved room sets (house-wide): [{ name, rooms: [player ids] }]. Version 2.1 kept four "groups"; those move over once.
  function parsePref(r) { var v = null; try { v = JSON.parse((r && r._p2) || 'null'); } catch (e) { v = null; } return v; }
  function loadSets() {
    return rpc('', ['pref', SETS_PREF, '?']).then(function (r) {
      var v = parsePref(r);
      if (Array.isArray(v)) { state.sets = v; return; }
      return rpc('', ['pref', GROUPS_PREF, '?']).then(function (g) {
        var old = parsePref(g) || [];
        // "Whole house" was 2.1's built-in first group; Play to now has an All rooms button instead
        state.sets = old.filter(function (x) { return x && x.rooms && x.rooms.length > 1 && x.name !== 'Whole house'; }).map(function (x) { return { name: x.name, rooms: x.rooms }; });
        return saveSets();
      });
    }).catch(function () { if (!state.sets) { state.sets = []; } });
  }
  function saveSets() { return rpc('', ['pref', SETS_PREF, JSON.stringify(state.sets)]).catch(fail); }
  function setFor(rooms) {
    for (var i = 0; i < state.sets.length; i++) {
      var m = (state.sets[i].rooms || []).filter(connected);
      if (m.length > 1 && sameMembers(m, rooms)) { return state.sets[i]; }
    }
    return null;
  }
  function loadHidden() {
    return rpc('', ['pref', HIDDEN_ROOMS_PREF, '?']).then(function (r) { var v = parsePref(r); state.hidden = Array.isArray(v) ? v : []; })
      .catch(function () { /* keep what we had */ });
  }

  // ---- Play to: the rooms this phone is playing to ----------------------------------------------
  // state.target = { rooms: [ids], follow: bool, title: last song seen }.
  // follow: the target is "the music I'm listening to": if other rooms join or leave that music, the target follows it.
  // When you pick rooms in Play to without bringing music, follow is off until you play something there.
  function setTarget(rooms, follow) {
    state.target = { rooms: rooms.slice(), follow: !!follow, title: state.target ? state.target.title : '' };
    local('hr.target2', JSON.stringify(state.target));
  }
  function loadTarget() {
    var t = null; try { t = JSON.parse(local('hr.target2') || 'null'); } catch (e) { t = null; }
    if (t && Array.isArray(t.rooms)) { state.target = t; return; }
    var old = local('hr.target'); // version 2.1: "p:<id>" for one room, "g<n>" for a group
    state.target = { rooms: old && old.indexOf('p:') === 0 ? [old.slice(2)] : [], follow: true, title: '' };
  }
  function targetInfo() {
    var rooms = ((state.target && state.target.rooms) || []).filter(connected);
    var set = rooms.length ? syncSet(rooms[0]) : [];
    var together = rooms.length > 0 && sameMembers(set, rooms);
    var master = together ? set[0] : rooms[0];
    var saved = rooms.length > 1 ? setFor(rooms) : null;
    // grouped: these rooms are an LMS group with songs queued, even if LMS says "stop" for a moment (while it starts
    // or restarts a song); changing the rooms then still adds or removes rooms from that group.
    var grouped = together && set.length > 1 && Number((state.status[master] || {}).playlist_tracks) > 0;
    return { rooms: rooms, master: master, together: together, grouped: grouped, live: together && hasMusic(master), name: rooms.length ? (saved ? saved.name : listNames(rooms)) : 'No room picked' };
  }
  // Keep a following target in step with what the other phone did: rooms that joined our music are added,
  // rooms that were taken away to play something else are dropped.
  function reconcileTarget() {
    var t = state.target;
    if (!t) { return; }
    var rooms = t.rooms.filter(connected);
    if (!rooms.length) {
      var playingRoom = state.players.filter(function (p) { return hasMusic(p.id) && (state.status[p.id] || {}).mode === 'play'; })[0] || state.players[0];
      if (playingRoom) { setTarget(hasMusic(playingRoom.id) ? syncSet(playingRoom.id) : [playingRoom.id], true); }
      return;
    }
    if (!t.follow) { return; }
    var best = null;
    rooms.forEach(function (id) {
      var set = syncSet(id), m = set[0];
      if (!hasMusic(m)) { return; }
      var score = (t.title && songOf(m) === t.title ? 100 : 0) + set.filter(function (x) { return rooms.indexOf(x) >= 0; }).length;
      if (!best || score > best.score) { best = { set: set, score: score }; }
    });
    if (best && !sameMembers(best.set, t.rooms)) { setTarget(best.set, true); }
  }

  // ---- Playing music in the Play to rooms ------------------------------------------------------------
  // Rooms in `rooms` that are playing other music along with rooms outside `rooms`, so we can ask first.
  function clashesFor(rooms, except) {
    var out = [], seen = {};
    rooms.forEach(function (id) {
      if (except && except.indexOf(id) >= 0) { return; }
      var set = syncSet(id), others = set.filter(function (x) { return rooms.indexOf(x) < 0; });
      if ((state.status[set[0]] || {}).mode !== 'play' || seen[id]) { return; }
      seen[id] = true;
      out.push({ room: nameOf(id), song: songOf(set[0]), with: others.length ? listNames(others) : '' });
    });
    return out;
  }
  function confirmClashes(clashes, title) {
    if (!clashes.length) { return Promise.resolve(true); }
    return new Promise(function (resolve) {
      var html = '<div class="warnbox">' + clashes.map(function (c) {
        return '<b>' + esc(c.room) + '</b> is playing ' + (c.song ? '“' + esc(c.song) + '”' : 'other music') + (c.with ? ' with ' + esc(c.with) : '') + '.';
      }).join('<br>') + '</div><p>' + (clashes.length === 1 ? 'It switches' : 'They switch') + ' to your music. Any other rooms keep playing what they were playing.</p>' +
        '<div class="actions"><button class="btn go" type="button" id="mvGo">Switch</button><button class="btn" type="button" id="mvNo">Cancel</button></div>';
      openSheet(title || 'Take over these rooms?', html);
      $('mvGo').onclick = function () { closeSheet(); resolve(true); };
      $('mvNo').onclick = function () { closeSheet(); resolve(false); };
    });
  }
  // Link the rooms so they play as one; returns the room to send music to.
  // In LMS, a room that leaves a sync group stops on its own and the rest keep playing (StreamingController::unsync).
  // Rooms that were turned off are switched back on when you play to them. The "was playing" note is
  // cleared first so LMS doesn't resume the old song there before the new music starts.
  function isOff(id) { return String((state.status[id] || {}).power) === '0'; }
  function powerOn(rooms) {
    var jobs = [];
    rooms.filter(isOff).forEach(function (x) {
      jobs.push(function () { return rpc(x, ['playerpref', 'playingAtPowerOff', '0']); });
      jobs.push(function () { return rpc(x, ['power', '1']); });
    });
    return seq(jobs);
  }
  function prepare(rooms) {
    var set0 = syncSet(rooms[0]);
    if (sameMembers(set0, rooms)) { return powerOn(rooms).then(function () { return set0[0]; }); }
    var jobs = [], leaving = {}, master = rooms[0];
    rooms.forEach(function (x) {
      var set = syncSet(x);
      if (set.some(function (y) { return rooms.indexOf(y) < 0; })) { leaving[x] = true; jobs.push(function () { return rpc(x, ['sync', '-']); }); }
    });
    var masterSet = leaving[master] ? [master] : syncSet(master);
    rooms.forEach(function (x) {
      if (x === master || (!leaving[x] && masterSet.indexOf(x) >= 0)) { return; }
      jobs.push(function () { return rpc(master, ['sync', x]); });
    });
    return seq(jobs).then(function () { return powerOn(rooms); }).then(function () { return master; });
  }
  // cmds: list of LMS commands to send to the room(s), in order.
  function playTo(cmds, label) {
    var info = targetInfo();
    if (!info.rooms.length) { openChooser(); return Promise.resolve(); }
    return confirmClashes(clashesFor(info.rooms, info.live ? syncSet(info.master) : null)).then(function (ok) {
      if (!ok) { return; }
      return prepare(info.rooms).then(function (master) {
        return seq(cmds.map(function (c) { return function () { return rpc(master, c); }; }));
      }).then(function () {
        setTarget(info.rooms, true);
        toast((label || 'Playing') + ' in ' + info.name);
        setTimeout(refresh, 500);
      });
    }).catch(fail);
  }
  // Move the music playing in `from` (a sync set) to `rooms`: new rooms join it first (so the song carries on),
  // then rooms that aren't wanted any more leave it and stop.
  function moveMusic(from, rooms) {
    var master = from[0];
    var add = rooms.filter(function (x) { return from.indexOf(x) < 0; });
    var drop = from.filter(function (x) { return rooms.indexOf(x) < 0; });
    return confirmClashes(clashesFor(add), 'Move your music here?').then(function (ok) {
      if (!ok) { return false; }
      var jobs = [];
      add.forEach(function (x) { if (syncSet(x).length > 1) { jobs.push(function () { return rpc(x, ['sync', '-']); }); } });
      add.forEach(function (x) { jobs.push(function () { return rpc(master, ['sync', x]); }); });
      drop.forEach(function (x) { jobs.push(function () { return rpc(x, ['sync', '-']); }); jobs.push(function () { return rpc(x, ['stop']); }); });
      return seq(jobs).then(function () { return powerOn(add); }).then(function () { return true; });
    });
  }

  // ---- Rooms tab -------------------------------------------------------------------------------
  function inTarget(id) { return !!state.target && state.target.rooms.indexOf(id) >= 0; }
  function renderRooms() {
    if (isDragging()) { return; }
    var playing = 0, html = '';
    // Now Playing: one card per room or group with music in it (playing or paused); tap it for its full player.
    var seen = {}, np = '';
    state.players.forEach(function (p) {
      var set = syncSet(p.id), m = set[0];
      if (seen[m] || !hasMusic(m)) { return; }
      seen[m] = true;
      var st = state.status[m] || {}, song = (st.playlist_loop && st.playlist_loop[0]) || {}, title = song.title || st.current_title || '', on = st.mode === 'play';
      np += '<section class="rm npc"><div class="rm-head"><div class="rm-art" style="background-image:url(\'' + esc(coverFor(song, m, 100, title)) + '\')"></div>' +
        '<button class="rm-main" type="button" data-npgroup="' + esc(m) + '"><div class="rm-name">' + esc(listNames(set)) + '</div>' +
        '<div class="rm-song">' + srcTag(song) + ' <b>' + esc(title) + '</b>' + (song.artist ? ' · ' + esc(song.artist) : '') + (on ? '' : ' (paused)') + '</div></button>' +
        '<button class="icon-btn' + (on ? ' on' : '') + '" type="button" data-rpp="' + esc(m) + '" aria-label="' + (on ? 'Pause ' : 'Play ') + esc(listNames(set)) + '">' + (on ? ICONS.pause : ICONS.play) + '</button></div></section>';
    });
    if (np) { html += '<div class="rm-sec">Now Playing</div>' + np + '<div class="rm-sec">All rooms</div>'; }
    state.players.forEach(function (p) {
      var st = state.status[p.id] || {}, song = (st.playlist_loop && st.playlist_loop[0]) || {};
      var title = song.title || st.current_title || '', on = st.mode === 'play', set = syncSet(p.id);
      var vol = shownVol(p.id), muted = !!state.muted[p.id], isTarget = inTarget(p.id), off = String(st.power) === '0';
      var tag = set.length > 1 ? 'with ' + listNames(set.filter(function (x) { return x !== p.id; })) : '';
      if (on) { playing++; }
      html += '<section class="rm' + (isTarget ? ' target' : '') + (off ? ' off' : '') + '" aria-label="' + esc(p.name) + '"><div class="rm-head">';
      html += '<div class="rm-art" style="' + (title ? 'background-image:url(\'' + esc(coverFor(song, p.id, 100, title)) + '\')' : '') + '"></div>';
      html += '<button class="rm-main" type="button" data-pickroom="' + esc(p.id) + '"><div class="rm-name">' + esc(p.name) +
        (tag ? '<span class="tag">' + esc(tag) + '</span>' : '') + (isTarget ? '<span class="tag pt">Play to</span>' : '') + '</div>';
      html += '<div class="rm-song">' + (off ? 'Off' : title ? srcTag(song) + ' <b>' + esc(title) + '</b>' + (song.artist ? ' · ' + esc(song.artist) : '') + (st.mode === 'pause' ? ' (paused)' : '') : 'Nothing playing') + '</div></button>';
      html += '<button class="icon-btn' + (on ? ' on' : '') + '" type="button" data-rpp="' + esc(p.id) + '"' + (title ? '' : ' disabled') + ' aria-label="' + (on ? 'Pause ' : 'Play ') + esc(p.name) + '">' + (on ? ICONS.pause : ICONS.play) + '</button>';
      html += '<button class="icon-btn pow' + (off ? ' isoff' : '') + (powArmed === p.id ? ' armed' : '') + '" type="button" data-rpow="' + esc(p.id) + '" aria-label="' +
        (off ? 'Turn on ' : 'Turn off ') + esc(p.name) + '">' + (powArmed === p.id ? '<span>Off?</span>' : ICONS.power) + '</button></div>';
      html += '<div class="vol"><button class="icon-btn' + (muted ? ' muted' : '') + '" type="button" data-mute="' + esc(p.id) + '" aria-pressed="' + muted + '" aria-label="' + (muted ? 'Unmute ' : 'Mute ') + esc(p.name) + '">' + (muted ? ICONS.muted : ICONS.volLow) + '</button>';
      html += '<input type="range" min="0" max="100" value="' + vol + '" id="rv-' + esc(p.id) + '" data-vol="' + esc(p.id) + '" aria-label="' + esc(p.name) + ' volume"' + (muted ? ' disabled' : '') + '><output>' + (muted ? 0 : vol) + '</output></div></section>';
    });
    $('roomList').innerHTML = html;
    $('roomsEmpty').hidden = state.players.length > 0;
    $('houseSum').innerHTML = playing ? '<b>' + playing + ' of ' + state.players.length + '</b> rooms playing' : 'Nothing playing';
    $('stopAll').disabled = !playing;
  }

  var stopArmed = null;
  // Turn a room off: first tap arms the button ("Off?"), second tap within 3 s turns it off.
  // Off = stopped, taken out of any group, and switched off in LMS, so the player lets go of its
  // sound output straight away (the Living Room Pi then hands the Yamaha back to the TV).
  var powArmed = null, powTimer = null;
  function onPower(id) {
    var st = state.status[id] || {};
    if (String(st.power) === '0') {
      rpc(id, ['power', '1']).then(function () { toast(nameOf(id) + ' is on'); setTimeout(refresh, 400); }).catch(fail);
      return;
    }
    if (powArmed !== id) {
      powArmed = id; clearTimeout(powTimer);
      powTimer = setTimeout(function () { powArmed = null; renderRooms(); }, 3000);
      renderRooms(); return;
    }
    clearTimeout(powTimer); powArmed = null;
    var set = syncSet(id);
    var first = set.length > 1 ? rpc(id, ['sync', '-']) : Promise.resolve();
    first.then(function () { return rpc(id, ['power', '0']); })
      .then(function () { toast(nameOf(id) + ' is off'); setTimeout(refresh, 400); }).catch(fail);
    renderRooms();
  }
  function onStopAll() {
    var b = $('stopAll');
    if (!stopArmed) {
      b.classList.add('armed'); b.textContent = 'Tap again to stop all';
      stopArmed = setTimeout(function () { stopArmed = null; b.classList.remove('armed'); b.textContent = 'Stop everything'; }, 3000);
      return;
    }
    clearTimeout(stopArmed); stopArmed = null; b.classList.remove('armed'); b.textContent = 'Stop everything';
    Promise.all(state.players.map(function (p) { return rpc(p.id, ['stop']); }))
      .then(function () { toast('Stopped in every room'); setTimeout(refresh, 400); }).catch(fail);
  }
  // Tapping a room on Rooms switches you to that room and what it's playing.
  function onRoomsClick(e) {
    var b = e.target.closest('button'); if (!b) { return; }
    var d = b.dataset;
    if (d.pickroom) {
      var set = syncSet(d.pickroom);
      if (hasMusic(set[0])) { setTarget(set, true); render(); openFull(); } else { setTarget([d.pickroom], false); showTab('music'); }
      return;
    }
    if (d.rpow) { onPower(d.rpow); return; }
    if (d.npgroup) { setTarget(syncSet(d.npgroup), true); render(); openFull(); return; }
    if (d.rpp) { var st = state.status[d.rpp] || {}; (String(st.power) === '0' ? rpc(d.rpp, ['power', '1']) : Promise.resolve()).then(function () { return rpc(d.rpp, st.mode === 'play' ? ['pause', '1'] : ['pause', '0']); }).then(function () { setTimeout(refresh, 300); }).catch(fail); return; }
    if (d.mute) { var m = !state.muted[d.mute]; state.muted[d.mute] = m; renderRooms(); rpc(d.mute, ['mixer', 'muting', m ? 1 : 0]).then(function () { toast((m ? 'Muted ' : 'Unmuted ') + nameOf(d.mute)); }).catch(fail); }
  }

  // ---- Volume: smooth while dragging -----------------------------------------------------------------
  // While a finger is on a slider the screen isn't redrawn (that made sliders jump back), changes are sent
  // a few times a second, and the value you set is shown until the server has caught up.
  var VOL_SEND_MS = 150, VOL_HOLD_MS = 3000;
  var slider = { el: null, until: 0 }, pendingVol = {};
  function isDragging() {
    var a = document.activeElement;
    return !!slider.el || Date.now() < slider.until || (a && a.type === 'range');
  }
  function serverVol(id) { return Math.max(0, Math.round(Math.abs(Number((state.status[id] || {})['mixer volume'] || 0)))); }
  function shownVol(id) { var p = pendingVol[id]; return p && Date.now() < p.until ? p.v : serverVol(id); }
  function sendVol(id, v) {
    v = Math.max(0, Math.min(100, Math.round(v)));
    pendingVol[id] = { v: v, until: Date.now() + VOL_HOLD_MS };
    return rpc(id, ['mixer', 'volume', String(v)]).catch(fail);
  }
  // One slider for several rooms moves each of them by the same amount from where they were when you touched it.
  function volRooms(el) {
    if (el.dataset.vol) { return [el.dataset.vol]; }
    if (el.id === 'fVol') { return targetInfo().rooms; }
    return [];
  }
  function volStart(el) {
    if (slider.el === el) { return; }
    slider.el = el; slider.base = {}; slider.start = Number(el.value); slider.last = 0; slider.timer = null;
    volRooms(el).forEach(function (id) { slider.base[id] = shownVol(id); });
  }
  function volApply(el) {
    var rooms = volRooms(el);
    if (el.dataset.vol) { rooms.forEach(function (id) { sendVol(id, Number(el.value)); }); return; }
    var delta = Number(el.value) - slider.start;
    rooms.forEach(function (id) { sendVol(id, (slider.base[id] !== undefined ? slider.base[id] : shownVol(id)) + delta); });
  }
  // A touch that doesn't move is not a volume change: tapping a slider (or brushing it while handling the phone)
  // leaves the volume where it was. Only a drag of more than a few pixels changes it.
  var TAP_SLOP_PX = 8;
  var gesture = { el: null, start: 0, x0: 0, y0: 0, moved: false, active: false, endedAt: 0 };
  function isTap(t) {
    return gesture.el === t && !gesture.moved && (gesture.active || Date.now() - gesture.endedAt < 700);
  }
  function undoTap(t) {
    t.value = gesture.start;
    if (t.nextElementSibling && t.nextElementSibling.tagName === 'OUTPUT') { t.nextElementSibling.textContent = t.value; }
  }
  function onVolInput(e) {
    var t = e.target; if (t.type !== 'range' || !(t.dataset.vol || t.id === 'fVol')) { return; }
    if (isTap(t)) { undoTap(t); return; }
    volStart(t);
    if (t.nextElementSibling && t.nextElementSibling.tagName === 'OUTPUT') { t.nextElementSibling.textContent = t.value; }
    var now = Date.now();
    if (now - slider.last >= VOL_SEND_MS) { slider.last = now; volApply(t); }
    else { clearTimeout(slider.timer); slider.timer = setTimeout(function () { slider.last = Date.now(); volApply(t); }, VOL_SEND_MS); }
  }
  function onVolEnd(e) {
    var t = e.target; if (t.type !== 'range' || !(t.dataset.vol || t.id === 'fVol')) { return; }
    if (isTap(t)) { undoTap(t); clearTimeout(slider.timer); slider.el = null; slider.until = Date.now() + 800; t.blur(); return; }
    volStart(t); clearTimeout(slider.timer); volApply(t);
    slider.el = null; slider.until = Date.now() + 800;
    t.blur();
    setTimeout(refresh, 400);
  }
  function onPointerDown(e) {
    var t = e.target; if (!(t && t.type === 'range' && (t.dataset.vol || t.id === 'fVol'))) { return; }
    gesture = { el: t, start: Number(t.value), x0: e.clientX, y0: e.clientY, moved: false, active: true, endedAt: 0 };
    volStart(t);
  }
  function onPointerMove(e) {
    if (!gesture.active || gesture.moved) { return; }
    if (Math.abs(e.clientX - gesture.x0) > TAP_SLOP_PX || Math.abs(e.clientY - gesture.y0) > TAP_SLOP_PX) { gesture.moved = true; }
  }
  function onPointerUp() {
    if (gesture.active) { gesture.active = false; gesture.endedAt = Date.now(); if (!gesture.moved && gesture.el) { undoTap(gesture.el); } }
    if (slider.el) { slider.until = Date.now() + 800; slider.el = null; }
  }

  // ---- Play to chooser ---------------------------------------------------------------------------
  // Single: tap one room. Multi: tick rooms (or tap a saved set), then Done.
  // If music is playing where you are now, it moves to the rooms you pick (Move what's playing).
  var chooser = null;
  function getMode() { return local('hr.ptmode') === 'multi' ? 'multi' : 'single'; }
  function openChooser() {
    var info = targetInfo();
    var carry = info.live || info.grouped;
    chooser = { picked: info.rooms.slice(), move: carry, from: carry ? syncSet(info.master) : null, song: carry ? songOf(info.master) : '', editing: false, naming: false };
    renderChooser();
    loadSets().then(function () { if (chooser && !$('sheet').hidden) { renderChooser(); } });
  }
  function renderChooser() {
    if (!chooser) { return; }
    var multi = getMode() === 'multi', c = chooser, html = '';
    html += '<div class="pt-top"><button class="modebtn" type="button" data-ptmode="1" aria-label="' + (multi ? 'Multi: pick several rooms. Tap for Single' : 'Single: pick one room. Tap for Multi') + '">' +
      '<b>' + (multi ? 'Multi' : 'Single') + '</b><small>' + (multi ? 'Pick several rooms' : 'Pick one room') + ' · tap to switch</small></button></div>';
    if (c.from) {
      html += '<label class="check movecheck"><input type="checkbox" id="ptMove"' + (c.move ? ' checked' : '') + '> <span>Move what\'s playing<small>“' + esc(c.song) + '” in ' + esc(listNames(c.from)) + '</small></span></label>';
    }
    if (multi) {
      html += '<div class="section">Saved rooms</div><div class="sets">';
      state.sets.forEach(function (s, i) {
        var m = (s.rooms || []).filter(connected), on = m.length > 0 && sameMembers(m, c.picked);
        html += '<button class="setchip' + (on ? ' on' : '') + (c.editing ? ' editing' : '') + '" type="button" data-' + (c.editing ? 'delset' : 'set') + '="' + i + '"' + (m.length ? '' : (c.editing ? '' : ' disabled')) + '>' +
          esc(s.name) + '<small>' + (m.length ? m.length + ' rooms' : 'not connected') + '</small>' + (c.editing ? '<span class="x" aria-label="Delete">✕</span>' : '') + '</button>';
      });
      html += '<button class="setchip" type="button" data-allrooms="1">All rooms<small>' + state.players.length + ' rooms</small></button></div>';
      if (c.naming) {
        html += '<form class="savebox" id="ptSaveForm"><input type="text" id="ptSaveName" maxlength="24" placeholder="Name, e.g. Downstairs" aria-label="Name for these rooms" enterkeyhint="done"><button class="btn primary" type="submit">Save</button></form>';
      } else {
        html += '<div class="setlinks">' + (c.picked.length > 1 && !setFor(c.picked) ? '<button class="link" type="button" data-saveset="1">Save these rooms…</button>' : '') +
          (state.sets.length ? '<button class="link" type="button" data-editsets="1">' + (c.editing ? 'Done editing' : 'Edit saved') + '</button>' : '') + '</div>';
      }
    }
    html += '<div class="section">Rooms</div>';
    state.players.forEach(function (p) {
      var set = syncSet(p.id), music = hasMusic(set[0]), on = (state.status[set[0]] || {}).mode === 'play', picked = c.picked.indexOf(p.id) >= 0;
      var sub = music ? (on ? 'Playing ' : 'Paused: ') + '“' + songOf(set[0]) + '”' + (set.length > 1 ? ' with ' + listNames(set.filter(function (x) { return x !== p.id; })) : '') : 'Nothing playing';
      html += '<button class="pick' + (multi ? ' multi' : '') + (picked ? ' picked' : '') + '" type="button" data-room="' + esc(p.id) + '" aria-pressed="' + picked + '"><span class="dot' + (on ? ' on' : '') + '"></span><span class="label"><div>' + esc(p.name) + '</div><div class="sub">' + esc(sub) + '</div></span>' +
        '<span class="tick">' + (multi ? '<span class="box">' + (picked ? '✓' : '') + '</span>' : (picked ? '✓' : '')) + '</span></button>';
    });
    if (!state.players.length) { html += '<p class="empty">No rooms are connected.</p>'; }
    if (multi) {
      html += '<div class="pt-foot"><button class="btn primary" type="button" data-ptdone="1"' + (c.picked.length ? '' : ' disabled') + '>' +
        (c.picked.length ? 'Done · ' + c.picked.length + (c.picked.length === 1 ? ' room' : ' rooms') : 'Pick rooms') + '</button></div>';
    }
    var keepScroll = $('sheet').hidden ? 0 : $('sheet').querySelector('.panel').scrollTop;
    openSheet('Play to', html);
    $('sheet').querySelector('.panel').scrollTop = keepScroll;
    var form = $('ptSaveForm');
    if (form) { $('ptSaveName').focus(); }
  }
  function onChooserClick(e) {
    if (!chooser) { return false; }
    var b = e.target.closest('button, input'); if (!b) { return false; }
    var d = b.dataset, c = chooser;
    if (b.id === 'ptMove') { c.move = b.checked; return true; }
    if (d.ptmode) { local('hr.ptmode', getMode() === 'multi' ? 'single' : 'multi'); c.editing = false; c.naming = false; renderChooser(); return true; }
    if (d.room) {
      if (getMode() === 'single') { applyChoice([d.room]); return true; }
      var i = c.picked.indexOf(d.room);
      if (i >= 0) { c.picked.splice(i, 1); } else { c.picked.push(d.room); }
      c.naming = false; renderChooser(); return true;
    }
    if (d.set !== undefined) { c.picked = (state.sets[Number(d.set)].rooms || []).filter(connected); renderChooser(); return true; }
    if (d.allrooms) { c.picked = state.players.map(function (p) { return p.id; }); renderChooser(); return true; }
    if (d.editsets) { c.editing = !c.editing; renderChooser(); return true; }
    if (d.delset !== undefined) {
      var s = state.sets[Number(d.delset)];
      state.sets.splice(Number(d.delset), 1); saveSets(); toast('Removed ' + s.name);
      if (!state.sets.length) { c.editing = false; }
      renderChooser(); return true;
    }
    if (d.saveset) { c.naming = true; renderChooser(); return true; }
    if (d.ptdone) { if (c.picked.length) { applyChoice(c.picked); } return true; }
    return false;
  }
  function onChooserSubmit(e) {
    if (!chooser || e.target.id !== 'ptSaveForm') { return; }
    e.preventDefault();
    var name = $('ptSaveName').value.trim(); if (!name) { return; }
    var rooms = chooser.picked.slice();
    state.sets = state.sets.filter(function (s) { return s.name.toLowerCase() !== name.toLowerCase(); });
    state.sets.push({ name: name, rooms: rooms });
    chooser.naming = false;
    saveSets().then(function () { toast('Saved ' + name + ': ' + listNames(rooms)); });
    renderChooser();
  }
  function applyChoice(rooms) {
    var c = chooser; chooser = null; closeSheet();
    if (c && c.move && c.from && !sameMembers(c.from, rooms)) {
      return moveMusic(c.from, rooms).then(function (ok) {
        if (!ok) { return; }
        setTarget(rooms, true); render();
        toast('Moved to ' + (setFor(rooms) ? setFor(rooms).name : listNames(rooms)));
        setTimeout(refresh, 600);
      }).catch(fail);
    }
    setTarget(rooms, !!(c && c.move && c.from)); render();
  }
  function renderPlayTo() {
    var info = targetInfo();
    $('ptWhere').textContent = info.name;
    $('ptRooms').textContent = !info.rooms.length ? 'Tap to pick rooms' : (info.rooms.length === 1 ? 'Single room' : listNames(info.rooms));
  }

  // ---- Rooms shown (hide players you never use, such as TVs) ------------------------------------------
  function openRoomsShown() {
    var html = '<p>Untick rooms to hide them from the remote on every phone. Hidden rooms still work; they just aren\'t listed. To get rid of a speaker for good, switch it off in the LMS plugin that adds it (for example UPnP/DLNA Bridge).</p>';
    state.allPlayers.forEach(function (p) {
      html += '<label class="check"><input type="checkbox" value="' + esc(p.id) + '" id="rs-' + esc(p.id) + '"' + (state.hidden.indexOf(p.id) < 0 ? ' checked' : '') + '> ' + esc(p.name) + '</label>';
    });
    html += '<div class="actions"><button class="btn primary" type="button" id="rsDone">Save</button></div>';
    openSheet('Rooms shown', html);
    $('rsDone').onclick = function () {
      var shownNow = {};
      Array.prototype.forEach.call($('sheetBody').querySelectorAll('input[type=checkbox]'), function (c) { shownNow[c.value] = c.checked; });
      // keep rooms hidden earlier that aren't connected right now
      state.hidden = state.hidden.filter(function (id) { return shownNow[id] === undefined; })
        .concat(Object.keys(shownNow).filter(function (id) { return !shownNow[id]; }));
      closeSheet();
      rpc('', ['pref', HIDDEN_ROOMS_PREF, JSON.stringify(state.hidden)]).then(function () {
        toast(state.hidden.length ? state.hidden.length + (state.hidden.length === 1 ? ' room hidden' : ' rooms hidden') : 'All rooms shown');
        refresh();
      }).catch(fail);
    };
  }

  // ---- Now-playing bar and full player -------------------------------------------------------------
  // The Play to rooms' status for the now-playing bar and full player. Also while LMS reports "stop" with songs
  // still queued (it does that while starting, buffering or restarting a song), so the buttons stay usable.
  function npStatus() {
    var info = targetInfo(), st = info.master ? state.status[info.master] : null;
    if (!info.rooms.length || !st) { return { info: info, st: null }; }
    if (info.live || (info.together && Number(st.playlist_tracks) > 0 && st.playlist_loop && st.playlist_loop.length)) { return { info: info, st: st }; }
    return { info: info, st: null };
  }
  // Where the music comes from: LMS gives each song's address; Spotify songs start with spotify:
  function sourceOf(song) { var u = String((song && song.url) || ''); return !u ? '' : (/^spotify:/i.test(u) ? 'spotify' : 'mine'); }
  function srcTag(song) {
    var k = sourceOf(song);
    return k === 'spotify' ? '<span class="src sp">Spotify</span>' : (k === 'mine' ? '<span class="src mm">My Music</span>' : '');
  }
  function renderNp() {
    var n = npStatus(), st = n.st, song = st && st.playlist_loop && st.playlist_loop[0];
    var has = !!(song && (song.title || st.current_title));
    var title = has ? (song.title || st.current_title) : '';
    if (has && state.target) { state.target.title = title; }
    $('npWhere').innerHTML = esc((has ? 'Playing in ' : 'Play to ') + n.info.name) + (has ? ' ' + srcTag(song) : '');
    $('npWhere').className = 'where' + (has && st.mode === 'play' ? '' : ' off');
    $('npSong').textContent = has ? title + (song.artist ? ' · ' + song.artist : '') : 'Nothing playing here. Pick some music.';
    $('npArt').style.backgroundImage = has ? 'url(\'' + coverFor(song, n.info.master, 100, title) + '\')' : '';
    setPlayIcon($('npPlay'), has && st.mode === 'play');
    $('npPlay').disabled = !has; $('npNext').disabled = !has;
  }
  function openFull() { if (!npStatus().st) { return; } state.full.open = true; $('full').hidden = false; loadQueue(); renderFull(); }
  function closeFull() { state.full.open = false; $('full').hidden = true; }
  function loadQueue() {
    var n = npStatus(); if (!n.st) { return; }
    rpc(n.info.master, ['status', '-', UPNEXT + 1, 'tags:al']).then(function (r) {
      var base = Number(r.playlist_cur_index || 0);
      state.full.total = Number(r.playlist_tracks || 0); state.full.cur = base;
      state.full.queue = (r.playlist_loop || []).slice(1).map(function (s, k) { return { title: s.title, artist: s.artist, index: base + k + 1 }; });
      renderFull();
    }).catch(function () { /* queue is optional */ });
  }
  function renderFull() {
    if (!state.full.open) { return; }
    var n = npStatus(), st = n.st;
    if (!st) { closeFull(); return; }
    var song = (st.playlist_loop && st.playlist_loop[0]) || {}, title = song.title || st.current_title || '';
    $('fPlace').textContent = n.info.name;
    $('fArt').style.backgroundImage = title ? 'url(\'' + coverFor(song, n.info.master, 600, title) + '\')' : '';
    $('fSong').textContent = title || 'Nothing playing';
    $('fArtist').innerHTML = esc([song.artist, song.album].filter(Boolean).join(' — ')) + ' ' + srcTag(song);
    var dur = Number(st.duration || 0), pos = state.full.pos;
    $('fProg').max = dur > 0 ? Math.round(dur) : 100; $('fProg').disabled = !(dur > 0);
    if (!state.full.dragging) { $('fProg').value = Math.min(Math.round(pos), dur || 0); }
    $('fPos').textContent = mmss(pos); $('fDur').textContent = dur > 0 ? '-' + mmss(dur - pos) : '';
    setPlayIcon($('fPlay'), st.mode === 'play');
    var sh = Number(st['playlist shuffle'] || 0), rp = Number(st['playlist repeat'] || 0);
    $('fShuffle').classList.toggle('on', sh > 0); $('fShuffle').setAttribute('aria-pressed', sh > 0);
    $('fShuffle').setAttribute('aria-label', sh === 2 ? 'Shuffle albums' : (sh === 1 ? 'Shuffle songs' : 'Shuffle off'));
    var alb = $('fShuffle').querySelector('.one'); if (sh === 2 && !alb) { $('fShuffle').insertAdjacentHTML('beforeend', '<span class="one">A</span>'); } if (sh !== 2 && alb) { alb.remove(); }
    $('fRepeat').classList.toggle('on', rp > 0); $('fRepeat').setAttribute('aria-pressed', rp > 0);
    $('fRepeat').setAttribute('aria-label', rp === 1 ? 'Repeat this song' : (rp === 2 ? 'Repeat all' : 'Repeat off'));
    var one = $('fRepeat').querySelector('.one'); if (rp === 1 && !one) { $('fRepeat').insertAdjacentHTML('beforeend', '<span class="one">1</span>'); } if (rp !== 1 && one) { one.remove(); }
    // speaker icon left of the volume: shows muted when every room here is muted
    var allMuted = n.info.rooms.length > 0 && n.info.rooms.every(function (id) { return !!state.muted[id]; });
    if ($('fMute').dataset.muted !== String(allMuted)) {
      $('fMute').dataset.muted = String(allMuted);
      $('fMute').innerHTML = allMuted ? ICONS.muted : ICONS.volLow;
      $('fMute').classList.toggle('muted', allMuted);
      $('fMute').setAttribute('aria-pressed', allMuted); $('fMute').setAttribute('aria-label', allMuted ? 'Unmute' : 'Mute');
      $('fVol').disabled = allMuted;
    }
    if (slider.el !== $('fVol') && !isDragging()) {
      var vols = n.info.rooms.map(shownVol);
      $('fVol').value = Math.round(vols.reduce(function (a, b) { return a + b; }, 0) / (vols.length || 1));
    }
    $('fRooms').innerHTML = n.info.rooms.map(function (id) { return '<span>' + esc(nameOf(id)) + '</span>'; }).join('');
    updateLyrics();
    $('fNextList').innerHTML = state.full.queue.length ? '<li class="h">Up next</li>' + state.full.queue.map(function (q) {
      return '<li><button class="row" type="button" data-jump="' + q.index + '"><span class="num">' + (q.index + 1) + '</span><span class="label"><div>' + esc(q.title) + '</div><div class="sub">' + esc(q.artist || '') + '</div></span></button></li>';
    }).join('') + '<li><button class="link wholeq" type="button" data-openqueue="1">Whole queue · ' + state.full.total + (state.full.total === 1 ? ' song' : ' songs') + ' &rsaquo;</button></li>' : (state.full.total ? '<li><button class="link wholeq" type="button" data-openqueue="1">Queue · ' + state.full.total + (state.full.total === 1 ? ' song' : ' songs') + ' &rsaquo;</button></li>' : '');
  }
  function syncPos() {
    var n = npStatus(); if (!n.st) { return; }
    state.full.pos = Number(n.st.time || 0); state.full.at = Date.now();
  }
  function tickPos() {
    var n = npStatus(); if (!state.full.open || !n.st || n.st.mode !== 'play' || state.full.dragging) { return; }
    state.full.pos = Math.min(Number(n.st.duration || 1e9), state.full.pos + 1); state.full.at = Date.now();
    renderFull();
  }

  // ---- Lyrics in the full player (lyrics.js: from the music file, else LRCLIB) ------------------------------
  // Timed lyrics highlight the line being sung and keep it in the middle; tap a line to jump there.
  var lyr = { on: local('hr.lyrics') === '1', key: '', data: null, idx: -2, master: null };
  function nowTime() {
    var n = npStatus(), t = state.full.pos;
    if (n.st && n.st.mode === 'play' && !state.full.dragging) { t += Math.min(1.5, (Date.now() - (state.full.at || Date.now())) / 1000); }
    return t;
  }
  function updateLyrics() {
    if (!state.full.open) { return; }
    $('fLyrBtn').classList.toggle('on', lyr.on); $('fLyrBtn').setAttribute('aria-pressed', lyr.on);
    $('fArt').hidden = lyr.on; $('fLyrics').hidden = !lyr.on; $('fLyrSrc').hidden = !lyr.on;
    if (!lyr.on) { return; }
    var n = npStatus(), st = n.st; if (!st) { return; }
    var song = (st.playlist_loop && st.playlist_loop[0]) || {}, title = song.title || st.current_title || '';
    var key = [title, song.artist, song.album].join('|');
    $('fLyrBg').style.backgroundImage = title ? 'url(\'' + coverFor(song, n.info.master, 600, title) + '\')' : '';
    if (key === lyr.key) { highlightLyrics(false); return; }
    lyr.key = key; lyr.data = null; lyr.idx = -2; lyr.master = n.info.master;
    $('fLyrScroll').innerHTML = '<p class="lyr-msg">Looking for lyrics…</p>'; $('fLyrSrc').textContent = '';
    if (!window.HRLyrics) { lyr.key = ''; return; }
    rpc(n.info.master, ['status', '-', 1, 'tags:aldwKc']).then(function (r) {
      var s0 = (r.playlist_loop && r.playlist_loop[0]) || {};
      return window.HRLyrics.get({ title: s0.title || title, artist: s0.artist || song.artist, album: s0.album || song.album, duration: Number(r.duration || s0.duration || 0), lyrics: s0.lyrics });
    }).then(function (d) {
      if (lyr.key !== key) { return; }
      lyr.data = d; renderLyrics();
    }).catch(function () { if (lyr.key === key) { lyr.data = null; renderLyrics(); } });
  }
  function renderLyrics() {
    var d = lyr.data;
    if (!d) { $('fLyrScroll').innerHTML = '<p class="lyr-msg">No lyrics found for this song.</p>'; $('fLyrSrc').textContent = ''; return; }
    if (d.lines) {
      $('fLyrScroll').innerHTML = '<div class="lyr-pad"></div>' + d.lines.map(function (l, i) { return '<p class="lyr-line" data-li="' + i + '">' + (esc(l.text) || '♪') + '</p>'; }).join('') + '<div class="lyr-pad"></div>';
    } else {
      $('fLyrScroll').innerHTML = '<div class="lyr-plain">' + d.plain.split(/\n/).map(function (l) { return '<p>' + (esc(l) || '&nbsp;') + '</p>'; }).join('') + '</div>';
      $('fLyrScroll').scrollTop = 0;
    }
    $('fLyrSrc').textContent = 'Lyrics from ' + d.source + (d.lines && lyrTap ? ' · tap a line to jump there' : '');
    lyr.idx = -2; highlightLyrics(true);
  }
  function highlightLyrics(jump) {
    var d = lyr.data; if (!d || !d.lines || !lyr.on || !state.full.open) { return; }
    var i = window.HRLyrics.lineAt(d.lines, nowTime());
    if (i === lyr.idx && !jump) { return; }
    var box = $('fLyrScroll'), old = box.querySelector('.lyr-line.now'); if (old) { old.classList.remove('now'); }
    lyr.idx = i;
    var el = i >= 0 ? box.querySelector('[data-li="' + i + '"]') : box.querySelector('[data-li="0"]');
    if (i >= 0 && el) { el.classList.add('now'); }
    if (el) { box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2, behavior: jump ? 'auto' : 'smooth' }); }
  }
  function onLyricsClick(e) {
    if (!lyrTap) { return; }
    var p = e.target.closest('[data-li]'); if (!p || !lyr.data || !lyr.data.lines) { return; }
    var t = lyr.data.lines[Number(p.dataset.li)].t;
    state.full.pos = t; state.full.at = Date.now(); lyr.idx = -2;
    cmdTarget(['time', Math.max(0, t - 0.2)]);
  }
  // Sends to the Play to rooms' master even while LMS is between states (starting, buffering or restarting a
  // song reports "stop"): the buttons used to do nothing until the music was actually playing.
  function playPauseTarget() {
    var n = npStatus(), st = n.st || (n.info.master && state.status[n.info.master]);
    if (st) { cmdTarget(st.mode === 'play' ? ['pause', '1'] : (st.mode === 'pause' ? ['pause', '0'] : ['play'])); }
  }
  function cmdTarget(cmd, after) {
    var n = npStatus(), m = n.info.master, st = m && state.status[m];
    if (!m || !(n.st || (st && Number(st.playlist_tracks) > 0))) { return; }
    rpc(m, cmd).then(function () { if (after) { after(); } setTimeout(function () { refresh().then(function () { syncPos(); loadQueue(); }); }, 350); }).catch(fail);
  }

  // ---- Add songs to one of your playlists (saved on stora) -----------------------------------------------------
  function openAddToPlaylist(urls, what) {
    if (!urls.length) { toast('Nothing to add.', true); return; }
    openSheet('Add to playlist', '<p class="empty">Loading…</p>');
    rpc('', ['playlists', 0, BIG, 'tags:u']).then(function (r) {
      var lists = (r.playlists_loop || []).filter(function (p) { return !isSpotify(p.url); }).sort(function (a, b) { return String(a.playlist).localeCompare(String(b.playlist)); });
      var html = '<p>Add ' + esc(what) + (urls.length > 1 ? ' (' + urls.length + ' songs)' : '') + ' to the end of:</p>' +
        '<form class="savebox" id="newPlForm"><input type="text" id="newPlName" maxlength="60" placeholder="New playlist name" aria-label="New playlist name"><button class="btn primary" type="submit">Create</button></form>' +
        lists.map(function (p) { return '<button class="pick" type="button" data-addpl="' + esc(p.id) + '" data-name="' + esc(p.playlist) + '"><span class="label"><div>' + esc(p.playlist) + '</div></span></button>'; }).join('');
      $('sheetBody').innerHTML = html;
      var addTo = function (id, name) {
        closeSheet();
        seq(urls.map(function (u) { return function () { return rpc('', ['playlists', 'edit', 'cmd:add', 'playlist_id:' + id, 'url:' + u]); }; }))
          .then(function () { toast('Added to ' + name); homeLoaded = false; state.cache = {}; }).catch(fail);
      };
      Array.prototype.forEach.call($('sheetBody').querySelectorAll('[data-addpl]'), function (btn) { btn.onclick = function () { addTo(btn.dataset.addpl, btn.dataset.name); }; });
      $('newPlForm').onsubmit = function (e) {
        e.preventDefault();
        var name = $('newPlName').value.trim(); if (!name) { return; }
        rpc('', ['playlists', 'new', 'name:' + name]).then(function (res) { if (!res.playlist_id) { throw new Error('LMS did not create it'); } addTo(res.playlist_id, name); }).catch(fail);
      };
    }).catch(function (e) { $('sheetBody').innerHTML = '<p class="empty">Could not load playlists: ' + esc(e.message) + '</p>'; });
  }
  function addCurrentToPlaylist() {
    var n = npStatus(); if (!n.st) { return; }
    rpc(n.info.master, ['status', '-', 1, 'tags:u']).then(function (r) {
      var s0 = (r.playlist_loop && r.playlist_loop[0]) || {};
      openAddToPlaylist(s0.url ? [s0.url] : [], '“' + (s0.title || 'this song') + '”');
    }).catch(fail);
  }
  // Drag ≡ in an edited playlist: same feel as the queue; letting go saves the move on stora.
  var pdrag = null;
  function plDragStart(e) {
    var h = e.target.closest('[data-pldrag],[data-spdrag]'); if (!h) { return; }
    e.preventDefault();
    var li = h.closest('li'), box = li.parentNode, rows = Array.prototype.slice.call(box.children);
    try { h.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
    pdrag = { li: li, box: box, rows: rows, from: rows.indexOf(li), to: rows.indexOf(li), y0: e.clientY, h: li.offsetHeight };
    li.classList.add('dragging');
  }
  function plDragMove(e) {
    var d = pdrag; if (!d) { return; }
    e.preventDefault();
    var dy = e.clientY - d.y0;
    d.to = Math.max(0, Math.min(d.rows.length - 1, d.from + Math.round(dy / d.h)));
    d.li.style.transform = 'translateY(' + dy + 'px)';
    d.rows.forEach(function (r, i) {
      if (r === d.li) { return; }
      var shift = (d.to > d.from && i > d.from && i <= d.to) ? -d.h : ((d.to < d.from && i < d.from && i >= d.to) ? d.h : 0);
      r.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
    });
    if (e.clientY > window.innerHeight - 140) { window.scrollBy(0, 12); } else if (e.clientY < 90) { window.scrollBy(0, -12); }
  }
  function plDragEnd() {
    var d = pdrag; if (!d) { return; }
    pdrag = null;
    d.rows.forEach(function (r) { r.style.transform = ''; });
    d.li.classList.remove('dragging');
    if (d.to === d.from) { return; }
    var moved = d.rows.splice(d.from, 1)[0]; d.rows.splice(d.to, 0, moved);
    d.rows.forEach(function (r) { d.box.appendChild(r); });
    if (d.box.id !== 'plEdit') { return; }  // the Spotify list is saved when Done is pressed
    var top = state.mstack[state.mstack.length - 1];
    rpc('', ['playlists', 'edit', 'cmd:move', 'playlist_id:' + top.id, 'index:' + d.from, 'toindex:' + d.to]).then(function () { renderMusic(); }).catch(fail);
  }

  // ---- Queue screen: every song, tap to jump, ✕ to remove, drag ≡ to move, clear, save as playlist ----
  var queue = { open: false, items: [], cur: 0, total: 0, at: 0, drag: null, first: false };
  function openQueue() { if (!npStatus().st) { return; } queue.open = true; queue.first = true; $('queue').hidden = false; $('qList').innerHTML = '<li><p class="empty">Loading…</p></li>'; loadWholeQueue(); }
  function closeQueue() { queue.open = false; $('queue').hidden = true; loadQueue(); }
  function loadWholeQueue() {
    var n = npStatus(); if (!n.st) { closeQueue(); return Promise.resolve(); }
    queue.at = Date.now();
    return rpc(n.info.master, ['status', 0, 2000, 'tags:al']).then(function (r) {
      if (queue.drag) { return; }
      queue.cur = Number(r.playlist_cur_index || 0);
      queue.total = Number(r.playlist_tracks || 0);
      queue.items = (r.playlist_loop || []).map(function (s, k) { return { title: s.title, artist: s.artist, album: s.album, index: s['playlist index'] !== undefined ? Number(s['playlist index']) : k }; });
      renderQueue();
    }).catch(fail);
  }
  function renderQueue() {
    if (!queue.open || queue.drag) { return; }
    var info = npStatus().info;
    $('qPlace').textContent = info.name;
    $('qSum').textContent = queue.total ? queue.total + (queue.total === 1 ? ' song' : ' songs') + ' · tap a song to play it, drag ≡ to move it' : 'The queue is empty.';
    $('qList').innerHTML = queue.items.map(function (q, i) {
      var cur = q.index === queue.cur;
      return '<li class="qrow' + (cur ? ' current' : '') + '" data-qi="' + i + '">' +
        '<span class="qhandle" data-qdrag="' + i + '" aria-hidden="true">≡</span>' +
        '<button class="row qmain' + (cur ? ' playing' : '') + '" type="button" data-qjump="' + q.index + '"><span class="num">' + (cur ? '▶' : q.index + 1) + '</span><span class="label"><div>' + esc(q.title) + '</div><div class="sub">' + esc([q.artist, q.album].filter(Boolean).join(' — ')) + '</div></span></button>' +
        '<button class="qdel" type="button" data-qdel="' + q.index + '" aria-label="Remove ' + esc(q.title) + '">✕</button></li>';
    }).join('');
    $('qSaveBtn').disabled = !queue.total; $('qClearBtn').disabled = !queue.total;
    if (queue.first) {
      queue.first = false;
      var c = $('qList').querySelector('.current'); if (c) { c.scrollIntoView({ block: 'center' }); }
    }
  }
  function qCmd(cmd, msg) {
    var n = npStatus(); if (!n.st) { return; }
    return rpc(n.info.master, cmd).then(function () { if (msg) { toast(msg); } return loadWholeQueue(); }).then(function () { setTimeout(refresh, 300); }).catch(fail);
  }
  function onQueueClick(e) {
    var b = e.target.closest('button'); if (!b) { return; }
    if (b.dataset.qjump !== undefined) { return qCmd(['playlist', 'index', Number(b.dataset.qjump)]); }
    if (b.dataset.qdel !== undefined) {
      var i = Number(b.dataset.qdel), li = b.closest('li'); if (li) { li.style.opacity = '.3'; }
      return qCmd(['playlist', 'delete', i]);
    }
  }
  var clearArmed = null;
  function clearQueue() {
    var b = $('qClearBtn');
    if (!clearArmed) { b.textContent = 'Tap again to clear'; b.classList.add('armed'); clearArmed = setTimeout(function () { clearArmed = null; b.textContent = 'Clear queue'; b.classList.remove('armed'); }, 3000); return; }
    clearTimeout(clearArmed); clearArmed = null; b.textContent = 'Clear queue'; b.classList.remove('armed');
    var n = npStatus(); if (!n.st) { return; }
    rpc(n.info.master, ['playlist', 'clear']).then(function () { toast('Queue cleared'); closeQueue(); closeFull(); setTimeout(refresh, 300); }).catch(fail);
  }
  function saveQueue() {
    var n = npStatus(); if (!n.st) { return; }
    var name = window.prompt('Save the queue as a playlist. Name:');
    name = String(name || '').trim(); if (!name) { return; }
    rpc(n.info.master, ['playlist', 'save', name]).then(function () {
      toast('Saved as playlist “' + name + '” (in My Music)');
      homeLoaded = false; state.cache = {};
    }).catch(fail);
  }
  // Drag ≡: the row follows your finger, the others make room; letting go moves the song in LMS.
  function qDragStart(e) {
    var h = e.target.closest('[data-qdrag]'); if (!h) { return; }
    e.preventDefault();
    var li = h.closest('li'), rows = Array.prototype.slice.call($('qList').children);
    try { h.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
    queue.drag = { li: li, rows: rows, from: rows.indexOf(li), to: rows.indexOf(li), y0: e.clientY, h: li.offsetHeight, handle: h };
    li.classList.add('dragging');
  }
  function qDragMove(e) {
    var d = queue.drag; if (!d) { return; }
    e.preventDefault();
    var dy = e.clientY - d.y0;
    d.to = Math.max(0, Math.min(d.rows.length - 1, d.from + Math.round(dy / d.h)));
    d.li.style.transform = 'translateY(' + dy + 'px)';
    d.rows.forEach(function (r, i) {
      if (r === d.li) { return; }
      var shift = (d.to > d.from && i > d.from && i <= d.to) ? -d.h : ((d.to < d.from && i < d.from && i >= d.to) ? d.h : 0);
      r.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
    });
    // scroll the screen when dragging near the top or bottom edge
    var vh = window.innerHeight;
    if (e.clientY > vh - 60) { $('queue').scrollTop += 12; } else if (e.clientY < 90) { $('queue').scrollTop -= 12; }
  }
  function qDragEnd() {
    var d = queue.drag; if (!d) { return; }
    queue.drag = null;
    d.rows.forEach(function (r) { r.style.transform = ''; });
    d.li.classList.remove('dragging');
    if (d.to === d.from) { return; }
    var from = queue.items[d.from].index, to = queue.items[d.to].index;
    var moved = queue.items.splice(d.from, 1)[0]; queue.items.splice(d.to, 0, moved);
    queue.items.forEach(function (q, k) { q.index = queue.items[0].index + k; });
    renderQueue();
    qCmd(['playlist', 'move', from, to]);
  }

  // ---- My Music ------------------------------------------------------------------------------------
  // Spotty can import Spotify albums/playlists into the LMS library; they're filtered out here.
  function cached(key, loader) {
    if (state.cache[key]) { return Promise.resolve(state.cache[key]); }
    return loader().then(function (v) { state.cache[key] = v; return v; });
  }
  function allAlbums() {
    return cached('albums', function () {
      return rpc('', ['albums', 0, BIG, 'tags:lajsEy', 'sort:album']).then(function (r) {
        return (r.albums_loop || []).filter(function (a) { return !isSpotify(a.extid); });
      });
    });
  }
  // Bands only: LMS roles 1 (ARTIST) and 5 (ALBUMARTIST). Leaves out track artists (guests on one song), composers,
  // conductors and bands credited per track. "Show everyone" asks LMS for its normal list.
  function bandsOnly() { return local('hr.allartists') !== '1'; }
  // Artists with music on stora: the artists of every album that isn't from Spotify. Spotty adds the artists you
  // follow on Spotify to LMS's library, and they'd show here with nothing behind them. If LMS doesn't return
  // artist ids, nothing is filtered (better a few extra names than an empty list).
  function localArtistIds() {
    return cached('localArtists', function () {
      return rpc('', ['albums', 0, BIG, 'tags:ESS']).then(function (r) {
        var ids = {}, n = 0;
        (r.albums_loop || []).forEach(function (a) {
          if (isSpotify(a.extid)) { return; }
          String(a.artist_ids || a.artist_id || '').split(',').forEach(function (id) { if (id && !ids[id]) { ids[id] = true; n++; } });
        });
        return n ? ids : null;
      }).catch(function () { return null; });
    });
  }
  function onStora(list, ids) { return ids ? list.filter(function (a) { return ids[String(a.id)]; }) : list; }
  function allArtists() {
    var all = !bandsOnly();
    return cached(all ? 'artistsAll' : 'artists', function () {
      return Promise.all([rpc('', ['artists', 0, BIG, 'tags:s'].concat(all ? [] : ['role_id:1,5'])), localArtistIds()])
        .then(function (r) { return onStora(r[0].artists_loop || [], r[1]); });
    });
  }
  function recentList() { try { return JSON.parse(local('hr.recent') || '[]'); } catch (e) { return []; } }
  function addRecent(t) {
    t = String(t || '').trim(); if (t.length < 2) { return; }
    var r = recentList().filter(function (x) { return x.toLowerCase() !== t.toLowerCase(); }); r.unshift(t);
    local('hr.recent', JSON.stringify(r.slice(0, 8)));
  }
  function hl(text, q) {
    text = String(text || ''); if (!q) { return esc(text); }
    var i = text.toLowerCase().indexOf(q.toLowerCase());
    return i < 0 ? esc(text) : esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length));
  }
  function albCard(a, cls) {
    var src = cover(a.artwork_track_id, 300);
    return '<button class="' + (cls || 'alb') + '" type="button" data-album="' + esc(a.id) + '" data-name="' + esc(a.album) + '">' +
      (src ? '<img class="c" loading="lazy" alt="" src="' + esc(src) + '" onerror="this.outerHTML=\'<span class=&quot;c&quot;></span>\'">' : '<span class="c"></span>') +
      '<div class="t">' + esc(a.album) + '</div><div class="a">' + esc(a.artist || '') + (a.year ? ' · ' + esc(a.year) : '') + '</div></button>';
  }
  function row(attrs, title, sub, thumb, go, cls) {
    return '<li><button type="button" class="row' + (cls ? ' ' + cls : '') + '" ' + attrs + '>' + (thumb !== undefined ? thumb : '') +
      '<span class="label"><div>' + title + '</div>' + (sub ? '<div class="sub">' + sub + '</div>' : '') + '</span>' + (go ? '<span class="go">&rsaquo;</span>' : '') + '</button></li>';
  }
  function thumbImg(src) { return src ? '<img class="thumb" loading="lazy" alt="" src="' + esc(src) + '" onerror="this.outerHTML=\'<span class=&quot;thumb&quot;></span>\'">' : '<span class="thumb"></span>'; }
  // Spotify pictures: every picture Spotify gives is shown as it is (artists round, as in the Spotify app).
  // Only an entry with no picture at all gets a coloured square
  // in turn from a set of colours, so rows next to each other differ.
  var SP_COLORS = [['#1db954', '#0b3d20'], ['#ec4899', '#7c3aed'], ['#f97316', '#facc15'], ['#6366f1', '#0f172a'], ['#14b8a6', '#0f766e'], ['#22d3ee', '#1d4ed8'], ['#a3e635', '#15803d'], ['#f472b6', '#9f1239']];
  function spGeneric(src) { return !src || /\/html\/images\//i.test(src); }
  // A folder with no picture of its own (or only Spotty's grey icon) shows the first real cover found inside it.
  var spPics = {};
  function spFolderThumb(it, name, idx) {
    var src = it && it.image ? imgUrl(it.image) : '';
    if (!spGeneric(src)) { return spThumb(it, name, false, idx); }
    var c = SP_COLORS[(idx >= 0 ? idx : 0) % SP_COLORS.length], pic = spPics[it.id];
    return '<span class="thumb" data-spfill="' + esc(it.id) + '" style="' + (pic ? 'background-image:url(\'' + esc(pic) + '\')' : 'background:linear-gradient(135deg,' + c[0] + ',' + c[1] + ')') + '"></span>';
  }
  function spFillPics(pid, my) {
    var els = Array.prototype.slice.call($('spotifyBody').querySelectorAll('[data-spfill]')).filter(function (el) { return !spPics[el.dataset.spfill]; }).slice(0, 12);
    els.reduce(function (p, el) {
      return p.then(function () {
        if (my !== spSeq) { return; }
        return rpc(pid, ['spotty', 'items', 0, 10, 'item_id:' + el.dataset.spfill]).then(function (r) {
          var hit = (r.loop_loop || []).filter(function (x) { return x.image && !spGeneric(imgUrl(x.image)); })[0];
          if (!hit) { return; }
          spPics[el.dataset.spfill] = imgUrl(hit.image);
          el.style.background = ''; el.style.backgroundImage = 'url(\'' + imgUrl(hit.image).replace(/'/g, '%27') + '\')';
        }).catch(function () { });
      });
    }, Promise.resolve());
  }
  var spTint = 0;  // counts generic squares on the screen being drawn, so neighbours never share a colour
  function spThumb(it, name, round, idx) {
    var src = it && it.image ? imgUrl(it.image) : '';
    if (!spGeneric(src)) { return '<img class="thumb' + (round ? ' round' : '') + '" loading="lazy" alt="" src="' + esc(src) + '" onerror="this.outerHTML=\'<span class=&quot;thumb&quot;></span>\'">'; }
    var c = SP_COLORS[(idx >= 0 ? idx : spTint++) % SP_COLORS.length];  // idx: the entry's place in Spotify's own list, so moving it keeps its colour
    return '<span class="thumb' + (round ? ' round' : '') + '" style="background:linear-gradient(135deg,' + c[0] + ',' + c[1] + ')"></span>';
  }
  // Spotify's menu entries (Home, Your playlists, Genres...): a white line icon on a coloured tile, picked from the
  // entry's name, in place of Spotty's own icons.
  var SP_GLYPHS = [
    [/home|made for you/i, '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>'],
    [/playlist/i, '<path d="M4 6h11M4 11h11M4 16h7"/><circle cx="17.5" cy="17.5" r="2.5"/><path d="M20 17.5V8l-3 1"/>'],
    [/genre|mood|categor/i, '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><circle cx="16.5" cy="16.5" r="3.5"/>'],
    [/new|release/i, '<path d="M12 3l2.2 5.3L20 9l-4.4 3.8L17 18.5 12 15.6 7 18.5l1.4-5.7L4 9l5.8-.7z"/>'],
    [/artist/i, '<circle cx="12" cy="8" r="4"/><path d="M4.5 20c1-4 4-6 7.5-6s6.5 2 7.5 6"/>'],
    [/album/i, '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.5"/>'],
    [/song|track|liked/i, '<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>'],
    [/recent|history|played/i, '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>'],
    [/search/i, '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'],
    [/radio|station/i, '<circle cx="12" cy="12" r="2"/><path d="M8 8a5.5 5.5 0 0 0 0 8M16 8a5.5 5.5 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/>'],
    [/library|your/i, '<path d="M5 4v16M10 4v16M15 5l4 15"/>'],
    [/./, '<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>']
  ];
  function spMenuIcon(name, idx) {
    var g = SP_GLYPHS.filter(function (x) { return x[0].test(name || ''); })[0][1], c = SP_COLORS[(idx >= 0 ? idx : 0) % SP_COLORS.length];
    return '<span class="thumb spicon" style="background:linear-gradient(135deg,' + c[0] + ',' + c[1] + ')"><svg viewBox="0 0 24 24" aria-hidden="true">' + g + '</svg></span>';
  }
  // Spotty puts its search box inside a "Search" folder (with your past searches). Find the box itself.
  function findSearchIn(pid, folderId) {
    return rpc(pid, ['spotty', 'items', 0, 100, 'item_id:' + folderId]).then(function (r) {
      var s = (r.loop_loop || []).filter(function (it) { return it.type === 'search'; })[0];
      return s ? (state.spSearchId = s.id) : null;
    });
  }
  function spArtistList(last) { return !!last && /artist/i.test(last.raw || '') && !/radio/i.test(last.raw || ''); }
  function letterOf(s) { var k = String(s || '#').charAt(0).toUpperCase(); return /[A-Z]/.test(k) ? k : '#'; }
  function setLetters(letters) {
    var bar = $('letters');
    if (!letters) { if (bar) { bar.remove(); } hideBubble(); return; }
    if (!bar) {
      bar = document.createElement('nav'); bar.id = 'letters'; bar.className = 'letters'; bar.setAttribute('aria-label', 'Jump to letter');
      document.body.appendChild(bar);
      bar.addEventListener('pointerdown', scrubStart);
      bar.addEventListener('pointermove', scrubMove);
      bar.addEventListener('pointerup', scrubEnd);
      bar.addEventListener('pointercancel', scrubCancel);
      bar.addEventListener('click', function (e) { e.preventDefault(); });
    }
    bar.innerHTML = letters.map(function (L) { return '<button type="button" data-letter="' + L + '" tabindex="-1">' + L + '</button>'; }).join('');
  }
  // Touch the bar and drag: a bubble shows the letter under your finger; lifting your finger jumps there.
  var scrub = null;
  function letterAt(y) {
    var bar = $('letters'), btns = bar.querySelectorAll('button'), r = bar.getBoundingClientRect();
    if (!btns.length) { return null; }
    var i = Math.floor((y - r.top) / (r.height / btns.length));
    return btns[Math.max(0, Math.min(btns.length - 1, i))].dataset.letter;
  }
  function showBubble(L, y) {
    var b = $('letterBubble');
    if (!b) { b = document.createElement('div'); b.id = 'letterBubble'; b.className = 'letter-bubble'; b.setAttribute('aria-hidden', 'true'); document.body.appendChild(b); }
    b.textContent = L; b.style.top = Math.round(y) + 'px'; b.hidden = false;
  }
  function hideBubble() { var b = $('letterBubble'); if (b) { b.hidden = true; } }
  function jumpTo(L) {
    var t = document.querySelector('[data-anchor="' + L + '"]');
    if (t) { window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 70); }
  }
  function scrubStart(e) {
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
    scrub = { letter: letterAt(e.clientY) };
    showBubble(scrub.letter, e.clientY);
  }
  function scrubMove(e) {
    if (!scrub) { return; }
    e.preventDefault();
    scrub.letter = letterAt(e.clientY);
    showBubble(scrub.letter, e.clientY);
  }
  function scrubEnd(e) { if (!scrub) { return; } e.preventDefault(); var L = scrub.letter; scrub = null; hideBubble(); if (L) { jumpTo(L); } }
  function scrubCancel() { scrub = null; hideBubble(); }

  function renderMusic() {
    var top = state.mstack[state.mstack.length - 1];
    $('mHome').hidden = !!top; $('mPage').hidden = !top;
    if (!top) { setLetters(null); return renderHome(); }
    renderPage(top);
  }
  // Back keeps your place: when you open something from a list, the list remembers where you were and which item
  // you tapped; Back puts that item in the middle of the screen again.
  var SPOT_ATTRS = ['data-artist', 'data-album', 'data-plopen', 'data-genre', 'data-decade', 'data-open', 'data-sp'];
  function spotOf(btn) {
    var spot = { y: window.scrollY, sel: null };
    if (btn) {
      SPOT_ATTRS.some(function (a) {
        var v = btn.getAttribute(a); if (v === null) { return false; }
        spot.sel = '[' + a + '="' + String(v).replace(/(["\\])/g, '\\$1') + '"]'; return true;
      });
    }
    return spot;
  }
  function restoreSpot(spot, container) {
    if (!spot) { window.scrollTo(0, 0); return; }
    var el = spot.sel && container.querySelector(spot.sel);
    if (el && el.offsetParent !== null) {
      var r = el.getBoundingClientRect();
      window.scrollTo(0, Math.max(0, window.scrollY + r.top - window.innerHeight / 2 + r.height / 2));
    } else { window.scrollTo(0, spot.y); }
  }
  var homeSpot = null;
  function mpush(page, btn) {
    var top = state.mstack[state.mstack.length - 1], spot = spotOf(btn);
    if (top) { top.spot = spot; } else { homeSpot = spot; }
    state.mstack.push(page); renderMusic(); window.scrollTo(0, 0);
  }
  function mback() {
    state.mstack.pop();
    var top = state.mstack[state.mstack.length - 1];
    if (top) { top.restore = true; renderMusic(); } else { renderMusic(); restoreSpot(homeSpot, $('mHome')); }
  }

  var searchTimer, searchSeq = 0, homeLoaded = false;
  function renderHome() {
    var q = $('q').value.trim(), rec = recentList();
    $('qClear').hidden = !q;
    // Earlier searches are only suggested while typing (ones that contain what you've typed); ✕ forgets one for good.
    var ql = q.toLowerCase(), sug = q ? rec.filter(function (t) { var tl = t.toLowerCase(); return tl !== ql && tl.indexOf(ql) >= 0; }).slice(0, 4) : [];
    $('mRecent').innerHTML = sug.map(function (t) {
      return '<div class="sugg"><button type="button" class="sugg-t" data-recent="' + esc(t) + '"><span class="sugg-i" aria-hidden="true">↺</span>' + esc(t) + '</button>' +
        '<button class="rx" type="button" data-recentdel="' + esc(t) + '" aria-label="Forget ' + esc(t) + '">&times;</button></div>';
    }).join('');
    $('mStart').hidden = q.length >= 2;
    if (q.length < 2) { $('mResults').innerHTML = q.length === 1 ? '<p class="empty">Keep typing…</p>' : ''; }
    if (!homeLoaded) { homeLoaded = true; loadShelves(); }
  }
  function loadRecentShelf() {
    loadHistory().then(function (all) {
      var list = all.filter(function (h) { return !histIsSp(h); }).slice(0, 20);
      state.histMine = list;
      $('shRecentWrap').hidden = !list.length;
      $('shRecent').innerHTML = list.map(function (h, i) {
        var src = histCover(h, 300);
        return '<button class="alb" type="button" data-rmine="' + i + '">' + (src ? '<img class="c" loading="lazy" alt="" src="' + esc(src) + '" onerror="this.outerHTML=\'<span class=&quot;c&quot;></span>\'">' : '<span class="c"></span>') +
          '<div class="t">' + esc(h.title || '') + '</div><div class="a">' + esc([histKind(h), h.artist, agoText(h.t)].filter(Boolean).join(' · ')) + '</div></button>';
      }).join('');
    });
  }
  function loadShelves() {
    loadRecentShelf();
    rpc('', ['albums', 0, 12, 'tags:lajE', 'sort:playcount']).then(function (r) {
      var list = (r.albums_loop || []).filter(function (a) { return !isSpotify(a.extid); });
      $('shMost').innerHTML = list.length ? list.map(function (a) { return albCard(a); }).join('') : '<p class="hint">Albums you play most will show here. LMS starts counting when you start playing.</p>';
    }).catch(function () { $('shMost').innerHTML = ''; });
    loadRandom();
    Promise.all([rpc('', ['playlists', 0, 500, 'tags:u']), rpc('', ['favorites', 'items', 0, 200])]).then(function (r) {
      var lists = (r[0].playlists_loop || []).filter(function (p) { return !isSpotify(p.url); });
      var favs = (r[1].loop_loop || []).filter(function (f) { return f.isaudio; });
      var html = '<ul class="list">';
      lists.slice(0, 6).forEach(function (p) { html += row('data-plopen="' + esc(p.id) + '" data-name="' + esc(p.playlist) + '"', esc(p.playlist), 'Playlist', undefined, true); });
      if (lists.length > 6) { html += row('data-open="playlists"', '<b>All playlists</b>', lists.length + ' playlists · search and A to Z', undefined, true); }
      favs.forEach(function (f) { html += row('data-fav="' + esc(f.id) + '" data-name="' + esc(f.name) + '"', esc(f.name), 'Favorite · tap to play', thumbImg(f.image ? imgUrl(f.image) : '')); });
      html += '</ul>';
      $('shLists').innerHTML = (lists.length || favs.length) ? html : '<p class="hint">No playlists of your own yet. Your iTunes playlists will show up here once they are brought over. Spotify playlists are on the Spotify tab.</p>';
    }).catch(function () { $('shLists').innerHTML = ''; });
  }
  function loadRandom() {
    rpc('', ['albums', 0, 12, 'tags:lajE', 'sort:random']).then(function (r) {
      $('shRandom').innerHTML = (r.albums_loop || []).filter(function (a) { return !isSpotify(a.extid); }).map(function (a) { return albCard(a); }).join('');
    }).catch(function () { $('shRandom').innerHTML = ''; });
  }
  function runSearch() {
    var q = $('q').value.trim(), my = ++searchSeq;
    renderHome();
    if (q.length < 2) { return; }
    $('mResults').innerHTML = '<p class="empty">Searching…</p>';
    Promise.all([
      rpc('', ['artists', 0, 40, 'search:' + q]),
      rpc('', ['albums', 0, 8, 'search:' + q, 'tags:lajE']),
      rpc('', ['titles', 0, 30, 'search:' + q, 'tags:alu', 'sort:title']),
      localArtistIds()
    ]).then(function (r) {
      if (my !== searchSeq) { return; }
      var ar = onStora(r[0].artists_loop || [], r[3]).slice(0, 8);
      var al = (r[1].albums_loop || []).filter(function (a) { return !isSpotify(a.extid); });
      var so = (r[2].titles_loop || []).filter(function (t) { return !isSpotify(t.url); });
      state.searchSongs = so.map(function (t) { return t.id; });
      var html = '';
      if (ar.length) { html += '<div class="res-h"><span>Artists</span></div><ul class="list">' + ar.map(function (a) { return row('data-artist="' + esc(a.id) + '" data-name="' + esc(a.artist) + '"', hl(a.artist, q), '', '<span class="thumb round">' + esc(letterOf(a.artist)) + '</span>', true); }).join('') + '</ul>'; }
      if (al.length) { html += '<div class="res-h"><span>Albums</span></div><ul class="list">' + al.map(function (a) { return row('data-album="' + esc(a.id) + '" data-name="' + esc(a.album) + '"', hl(a.album, q), esc(a.artist || ''), thumbImg(cover(a.artwork_track_id, 100)), true); }).join('') + '</ul>'; }
      if (so.length) { html += '<div class="res-h"><span>Songs</span><span>tap to play</span></div><ul class="list">' + so.map(function (t, i) { return row('data-searchsong="' + i + '"', hl(t.title, q), esc([t.artist, t.album].filter(Boolean).join(' — '))); }).join('') + '</ul>'; }
      if (!html) { html = '<p class="empty">Nothing in your music matches “' + esc(q) + '”. Spelling has to be close: “Metalica” won’t find Metallica.</p>'; }
      html += '<div class="res-h"><span>On Spotify</span></div><ul class="list">' + row('data-spsearch="' + esc(q) + '"', 'Search Spotify for “' + esc(q) + '”', 'Music you don’t own', '<span class="thumb round" style="background:#1db954;color:#06200f">Sp</span>', true) + '</ul>';
      $('mResults').innerHTML = html;
    }).catch(function (e) { if (my === searchSeq) { $('mResults').innerHTML = '<p class="empty">Could not search: ' + esc(e.message) + '</p>'; } });
  }

  function renderPage(top) {
    var el = $('mPage'), back = '<button class="back" type="button" data-back="1">&lsaquo; Back</button>';
    el.innerHTML = back + '<p class="empty">Loading…</p>';
    setLetters(null);
    var done = function (html, letters) {
      if (state.mstack[state.mstack.length - 1] !== top) { return; }
      el.innerHTML = back + html; setLetters(letters || null);
      if (top.restore) { top.restore = false; restoreSpot(top.spot, el); }
    };
    var failed = function (e) { done('<p class="empty">Could not load: ' + esc(e.message) + '</p>'); };

    if (top.type === 'artists') {
      return allArtists().then(function (list) {
        var html = '<div class="ptitle">Artists</div><p class="psub">' + list.length + (bandsOnly() ? ' bands and artists (album artists). ' : ' names, including guests and composers. ') +
          '<button class="link" type="button" data-artistsall="1">' + (bandsOnly() ? 'Show everyone' : 'Bands only') + '</button></p><ul class="list">', last = null, letters = [];
        list.forEach(function (a) {
          var L = letterOf(a.textkey || a.artist);
          if (L !== last) { html += '<li class="letterhead" data-anchor="' + L + '">' + L + '</li>'; letters.push(L); last = L; }
          html += row('data-artist="' + esc(a.id) + '" data-name="' + esc(a.artist) + '"', esc(a.artist), '', undefined, true);
        });
        done(html + '</ul>', letters);
      }).catch(failed);
    }
    if (top.type === 'albums') {
      return allAlbums().then(function (list) {
        var html = '<div class="ptitle">Albums</div><p class="psub">' + list.length + ' albums</p>', last = null, letters = [], grid = '';
        list.forEach(function (a) {
          var L = letterOf(a.textkey || a.album);
          if (L !== last) { if (grid) { html += '<div class="grid">' + grid + '</div>'; grid = ''; } html += '<div class="letterhead" data-anchor="' + L + '">' + L + '</div>'; letters.push(L); last = L; }
          grid += albCard(a, 'gridalb');
        });
        if (grid) { html += '<div class="grid">' + grid + '</div>'; }
        done(html, letters);
      }).catch(failed);
    }
    if (top.type === 'genres') {
      return Promise.all([rpc('', ['genres', 0, 500]), rpc('', ['pref', HIDDEN_GENRES_PREF, '?'])]).then(function (r) {
        var g = r[0].genres_loop || [], hidden = [];
        try { hidden = JSON.parse(r[1]._p2 || '[]') || []; } catch (e) { hidden = []; }
        top.hidden = hidden;
        var head = '<div class="ptitle">Genres &amp; moods</div>';
        if (top.editing) {
          done(head + '<p class="psub">Untick genres to hide them. This applies on every phone.</p><div class="btn-row"><button class="btn primary" type="button" data-genresave="1">Done</button></div>' +
            g.map(function (x) { return '<label class="check"><input type="checkbox" value="' + esc(x.genre) + '" id="gh-' + esc(x.id) + '"' + (hidden.indexOf(x.genre) < 0 ? ' checked' : '') + '> ' + esc(x.genre) + '</label>'; }).join(''));
          return;
        }
        var shown = g.filter(function (x) { return hidden.indexOf(x.genre) < 0; });
        done(head + '<p class="psub">From the genre tags in your music. ' + (hidden.length ? hidden.length + ' hidden. ' : '') + '<button class="link" type="button" data-genreedit="1">Edit list</button></p><ul class="list">' +
          shown.map(function (x) { return row('data-genre="' + esc(x.id) + '" data-name="' + esc(x.genre) + '"', esc(x.genre), '', undefined, true); }).join('') + '</ul>');
      }).catch(failed);
    }
    if (top.type === 'genre') {
      return rpc('', ['albums', 0, 500, 'genre_id:' + top.id, 'tags:lajEy', 'sort:artistalbum']).then(function (r) {
        var list = (r.albums_loop || []).filter(function (a) { return !isSpotify(a.extid); });
        top.albumIds = list.map(function (a) { return a.id; });
        done('<div class="ptitle">' + esc(top.name) + '</div><p class="psub">' + list.length + ' albums</p><div class="btn-row"><button class="btn primary" type="button" data-mix="genre">▶ Play a mix</button></div><div class="grid">' + list.map(function (a) { return albCard(a, 'gridalb'); }).join('') + '</div>');
      }).catch(failed);
    }
    if (top.type === 'decades') {
      return allAlbums().then(function (list) {
        var d = {};
        list.forEach(function (a) { var y = Number(a.year); if (y > 1000) { var k = Math.floor(y / 10) * 10; d[k] = (d[k] || 0) + 1; } });
        var keys = Object.keys(d).sort();
        done('<div class="ptitle">Decades</div><p class="psub">By release year in your music.</p><ul class="list">' +
          keys.map(function (k) { return row('data-decade="' + k + '"', k + 's', d[k] + (d[k] === 1 ? ' album' : ' albums'), undefined, true); }).join('') + '</ul>' +
          (keys.length ? '' : '<p class="empty">Your albums have no years in their tags.</p>'));
      }).catch(failed);
    }
    if (top.type === 'decade') {
      return allAlbums().then(function (list) {
        var sel = list.filter(function (a) { var y = Number(a.year); return y >= top.from && y < top.from + 10; });
        top.albumIds = sel.map(function (a) { return a.id; });
        done('<div class="ptitle">' + top.from + 's</div><p class="psub">' + sel.length + ' albums</p><div class="btn-row"><button class="btn primary" type="button" data-mix="decade">▶ Play a mix</button></div><div class="grid">' + sel.map(function (a) { return albCard(a, 'gridalb'); }).join('') + '</div>');
      }).catch(failed);
    }
    if (top.type === 'artist') {
      return Promise.all([
        rpc('', ['albums', 0, 500, 'artist_id:' + top.id, 'tags:lajEy', 'sort:yearalbum']),
        rpc('', ['titles', 0, 2000, 'artist_id:' + top.id, 'tags:alud', 'sort:albumtrack'])
      ]).then(function (r) {
        var albums = (r[0].albums_loop || []).filter(function (a) { return !isSpotify(a.extid); });
        var songs = (r[1].titles_loop || []).filter(function (t) { return !isSpotify(t.url); });
        top.ids = songs.map(function (t) { return t.id; });
        var html = '<div class="ptitle">' + esc(top.name) + '</div><p class="psub">' + albums.length + (albums.length === 1 ? ' album' : ' albums') + ' · ' + songs.length + ' songs' + withTime(songs) + '</p>';
        html += '<div class="btn-row"><button class="btn primary" type="button" data-songs="0">▶ Play all</button><button class="btn" type="button" data-songsshuffle="1">Shuffle</button></div>';
        html += '<div class="res-h"><span>Albums</span></div><div class="grid">' + albums.map(function (a) { return albCard(a, 'gridalb'); }).join('') + '</div>';
        html += '<div class="res-h"><span>All songs</span><span>tap to play</span></div><ul class="list">' + songs.map(function (t, i) { return row('data-songs="' + i + '"', esc(t.title), esc(t.album || '')); }).join('') + '</ul>';
        done(html);
      }).catch(failed);
    }
    if (top.type === 'playlists') {
      return rpc('', ['playlists', 0, BIG, 'tags:u']).then(function (r) {
        var list = (r.playlists_loop || []).filter(function (p) { return !isSpotify(p.url); })
          .sort(function (a, b) { return String(a.playlist).localeCompare(String(b.playlist)); });
        var html = '<div class="ptitle">Playlists</div><p class="psub">' + list.length + ' playlists</p>' + filterBox('plList', 'Find a playlist') + '<ul class="list" id="plList">', last = null, letters = [];
        list.forEach(function (p) {
          var L = letterOf(p.playlist);
          if (L !== last) { html += '<li class="letterhead" data-anchor="' + L + '">' + L + '</li>'; letters.push(L); last = L; }
          html += row('data-plopen="' + esc(p.id) + '" data-name="' + esc(p.playlist) + '"', esc(p.playlist), '', undefined, true);
        });
        done(html + '</ul>', letters.length > 3 ? letters : null);
      }).catch(failed);
    }
    if (top.type === 'playlist') {
      return rpc('', ['playlists', 'tracks', 0, BIG, 'playlist_id:' + top.id, 'tags:alud']).then(function (r) {
        var t = r.playlisttracks_loop || [];
        top.tracks = t;
        if (top.editing) {
          var eh = '<div class="ptitle">' + esc(top.name) + '</div><p class="psub">Editing: drag ≡ to move a song, ✕ to remove it. Changes are saved on stora right away.</p>';
          eh += '<div class="btn-row"><button class="btn primary" type="button" data-pledit="0">Done</button><button class="btn" type="button" data-plrename="1">Rename</button><button class="btn stop" type="button" data-pldelete="1">Delete playlist</button></div>';
          eh += '<ul class="list dlist" id="plEdit">' + t.map(function (s, i) {
            return '<li class="qrow" data-di="' + i + '"><span class="qhandle" data-pldrag="' + i + '" aria-hidden="true">≡</span><span class="row qmain"><span class="num">' + (i + 1) + '</span><span class="label"><div>' + esc(s.title) + '</div><div class="sub">' + esc([s.artist, s.album].filter(Boolean).join(' — ')) + '</div></span></span>' +
              '<button class="qdel" type="button" data-plremove="' + i + '" aria-label="Remove ' + esc(s.title) + '">✕</button></li>';
          }).join('') + '</ul>';
          return done(eh);
        }
        var html = '<div class="ptitle">' + esc(top.name) + '</div><p class="psub">' + t.length + (t.length === 1 ? ' song' : ' songs') + withTime(t) + ' · <button class="link" type="button" data-pledit="1">Edit playlist</button></p>';
        html += '<div class="btn-row"><button class="btn primary" type="button" data-plplay="1">▶ Play</button><button class="btn" type="button" data-plshuffle="1">Shuffle</button></div>';
        html += '<div class="btn-row"><button class="btn" type="button" data-plnext="1">Play next</button><button class="btn" type="button" data-pladd="1">Add to queue</button></div>';
        if (t.length >= 10) { html += filterBox('plSongs', 'Find a song in this playlist'); }
        html += '<ul class="list" id="plSongs">' + t.map(function (s, i) { return row('data-pltrack="' + i + '"', esc(s.title), esc([s.artist, s.album].filter(Boolean).join(' — ')), '<span class="num">' + (i + 1) + '</span>'); }).join('') + '</ul>';
        done(html);
      }).catch(failed);
    }
    if (top.type === 'album') {
      return rpc('', ['titles', 0, 500, 'album_id:' + top.id, 'tags:alJd', 'sort:tracknum']).then(function (r) {
        var t = r.titles_loop || [], first = t[0] || {};
        var html = '<div class="album-head"><div class="cover" style="' + (first.artwork_track_id ? 'background-image:url(\'' + esc(cover(first.artwork_track_id, 300)) + '\')' : '') + '"></div><div><div class="t">' + esc(top.name) + '</div><div class="s">' + esc(first.artist || '') + '</div><div class="s">' + t.length + (t.length === 1 ? ' song' : ' songs') + withTime(t) + '</div></div></div>';
        html += '<div class="btn-row"><button class="btn primary" type="button" data-albumplay="0">▶ Play album</button></div>';
        html += '<div class="btn-row"><button class="btn" type="button" data-albumnext="1">Play next</button><button class="btn" type="button" data-albumadd="1">Add to queue</button></div>';
        html += '<div class="btn-row"><button class="btn" type="button" data-albumtopl="1">Add to playlist…</button></div><ul class="list">';
        t.forEach(function (s, i) { html += row('data-albumplay="' + i + '"', esc(s.title), esc(s.artist || ''), '<span class="num">' + (i + 1) + '</span>'); });
        done(html + '</ul>');
      }).catch(failed);
    }
  }

  // How long it plays: "45 min", "1 hr 12 min" (songs without a known length are left out).
  function totalTime(secs) {
    var m = Math.round((Number(secs) || 0) / 60); if (m < 1) { return ''; }
    return m < 60 ? m + ' min' : Math.floor(m / 60) + ' hr' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  }
  function sumDur(list) { return list.reduce(function (a, t) { return a + (Number(t.duration) || 0); }, 0); }
  function withTime(list) { var t = totalTime(sumDur(list)); return t ? ' · ' + t : ''; }
  function playSongIds(ids, index, shuffle, label) {
    if (!ids || !ids.length) { return; }
    playTo([['playlistcontrol', 'cmd:load', 'track_id:' + ids.join(','), 'play_index:' + index], ['playlist', 'shuffle', shuffle ? 1 : 0]], label || 'Playing');
  }
  function onMusicClick(e) {
    var b = e.target.closest('button'); if (!b) { return; }
    var d = b.dataset, q = $('q').value.trim(), top = state.mstack[state.mstack.length - 1];
    if (d.open) { return mpush({ type: d.open }, b); }
    if (d.rmine !== undefined) { return playHistory(state.histMine || [], Number(d.rmine), false); }
    if (d.artistsall) { local('hr.allartists', bandsOnly() ? '1' : '0'); renderMusic(); window.scrollTo(0, 0); return; }
    if (d.back) { return mback(); }
    if (d.recent) { $('q').value = d.recent; return runSearch(); }
    if (d.recentdel) { local('hr.recent', JSON.stringify(recentList().filter(function (x) { return x !== d.recentdel; }))); $('q').focus(); return renderHome(); }
    if (d.album) { if (q.length >= 2) { addRecent(q); } return mpush({ type: 'album', id: d.album, name: d.name }, b); }
    if (d.artist) { if (q.length >= 2) { addRecent(q); } return mpush({ type: 'artist', id: d.artist, name: d.name }, b); }
    if (d.genre) { return mpush({ type: 'genre', id: d.genre, name: d.name }, b); }
    if (d.genreedit) { top.editing = true; return renderMusic(); }
    if (d.genresave) {
      var hide = Array.prototype.filter.call($('mPage').querySelectorAll('input[type=checkbox]'), function (c) { return !c.checked; }).map(function (c) { return c.value; });
      return rpc('', ['pref', HIDDEN_GENRES_PREF, JSON.stringify(hide)]).then(function () {
        top.editing = false; renderMusic(); toast(hide.length ? hide.length + (hide.length === 1 ? ' genre hidden' : ' genres hidden') : 'All genres shown');
      }).catch(fail);
    }
    if (d.decade) { return mpush({ type: 'decade', from: Number(d.decade) }, b); }
    if (d.searchsong !== undefined) { addRecent(q); return playSongIds(state.searchSongs, Number(d.searchsong), false); }
    if (d.songs !== undefined) { return playSongIds(top.ids, Number(d.songs), false); }
    if (d.songsshuffle) { return playSongIds(top.ids, 0, true, 'Shuffling'); }
    if (d.albumplay !== undefined) { return playTo([['playlistcontrol', 'cmd:load', 'album_id:' + top.id, 'play_index:' + d.albumplay], ['playlist', 'shuffle', 0]]); }
    if (d.albumadd) { return playTo([['playlistcontrol', 'cmd:add', 'album_id:' + top.id]], 'Added to the queue'); }
    if (d.albumnext) { return playTo([['playlistcontrol', 'cmd:insert', 'album_id:' + top.id]], 'Plays next'); }
    if (d.plopen) { if (q.length >= 2) { addRecent(q); } return mpush({ type: 'playlist', id: d.plopen, name: d.name }, b); }
    if (d.plplay) { return playTo([['playlistcontrol', 'cmd:load', 'playlist_id:' + top.id], ['playlist', 'shuffle', 0]], 'Playing ' + top.name); }
    if (d.plshuffle) { return playTo([['playlistcontrol', 'cmd:load', 'playlist_id:' + top.id], ['playlist', 'shuffle', 1]], 'Shuffling ' + top.name); }
    if (d.pltrack !== undefined) { return playTo([['playlist', 'shuffle', 0], ['playlistcontrol', 'cmd:load', 'playlist_id:' + top.id, 'play_index:' + d.pltrack]], 'Playing ' + top.name); }
    if (d.plnext) { return playTo([['playlistcontrol', 'cmd:insert', 'playlist_id:' + top.id]], 'Plays next'); }
    if (d.pladd) { return playTo([['playlistcontrol', 'cmd:add', 'playlist_id:' + top.id]], 'Added to the queue'); }
    if (d.pledit !== undefined) { top.editing = d.pledit === '1'; if (!top.editing) { homeLoaded = false; } return renderMusic(); }
    if (d.plremove !== undefined) {
      var li = b.closest('li'); if (li) { li.style.opacity = '.3'; }
      return rpc('', ['playlists', 'edit', 'cmd:delete', 'playlist_id:' + top.id, 'index:' + d.plremove]).then(function () { renderMusic(); }).catch(fail);
    }
    if (d.plrename) {
      var nn = String(window.prompt('New name for “' + top.name + '”:', top.name) || '').trim();
      if (!nn || nn === top.name) { return; }
      return rpc('', ['playlists', 'rename', 'playlist_id:' + top.id, 'newname:' + nn]).then(function () { top.name = nn; homeLoaded = false; state.cache = {}; toast('Renamed to ' + nn); renderMusic(); }).catch(fail);
    }
    if (d.pldelete) {
      if (!window.confirm('Delete the playlist “' + top.name + '”? The songs stay in your music.')) { return; }
      return rpc('', ['playlists', 'delete', 'playlist_id:' + top.id]).then(function () { toast('Deleted ' + top.name); homeLoaded = false; state.cache = {}; mback(); }).catch(fail);
    }
    if (d.albumtopl) {
      return rpc('', ['titles', 0, 500, 'album_id:' + top.id, 'tags:u', 'sort:tracknum']).then(function (r) {
        openAddToPlaylist((r.titles_loop || []).map(function (x) { return x.url; }).filter(Boolean), top.name);
      }).catch(fail);
    }
    if (d.mix) {
      if (top.type === 'genre') { return playTo([['playlistcontrol', 'cmd:load', 'genre_id:' + top.id], ['playlist', 'shuffle', 1]], 'Playing a ' + top.name + ' mix'); }
      var ids = (top.albumIds || []).slice().sort(function () { return Math.random() - 0.5; }).slice(0, 40);
      return playTo([['playlistcontrol', 'cmd:load', 'album_id:' + ids.join(',')], ['playlist', 'shuffle', 1]], 'Playing a ' + top.from + 's mix');
    }
    if (d.playlist) { return playTo([['playlistcontrol', 'cmd:load', 'playlist_id:' + d.playlist]], 'Playing ' + d.name); }
    if (d.fav) { return playTo([['favorites', 'playlist', 'play', 'item_id:' + d.fav]], 'Playing ' + d.name); }
    if (d.spsearch) { addRecent(d.spsearch); state.tab = 'spotify'; render(); window.scrollTo(0, 0); return spotifySearch(d.spsearch); }
  }

  // ---- Spotify (through the Spotty plugin), music only ------------------------------------------------
  // state.spotifyPath: [{ id, name (shown), raw (Spotty's name), search, songs (true = a playlist/album song list) }]
  var spSeq = 0;
  function currentSearch() { var last = state.spotifyPath[state.spotifyPath.length - 1]; return last && last.search ? last.search : null; }
  function spotifyPlayer() { var info = targetInfo(); return info.master || (state.players[0] && state.players[0].id); }
  function spName(it) { return it.name || it.title || ''; }
  // A song: playable with no type (Spotty also gives songs hasitems:1, a small menu, so hasitems can't tell them apart).
  // A song list (playlist, album, Artist Radio): playable with type 'playlist'.
  function spIsSong(it) { return !!it.isaudio && (!it.type || it.type === 'audio') && !/^spotify:/.test(spName(it)); }
  function spIsList(it) { return !!it.isaudio && !!it.hasitems && !spIsSong(it); }
  // "1. Title by Artist from Album" -> title and "Artist · Album" (cut at the last " from ", then the last " by " before it)
  function spSongParts(it) {
    var n = spName(it), f = n.lastIndexOf(' from '), head = f > 0 ? n.slice(0, f) : n, b = head.lastIndexOf(' by ');
    if (b <= 0) { return { title: n, sub: it.line2 || it.subtitle || '' }; }
    return { title: head.slice(0, b), sub: head.slice(b + 4) + (f > 0 ? ' · ' + n.slice(f + 6) : '') };
  }
  // Hidden entries (house-wide): { main: [names], genres: [names] }
  function loadSpHidden() {
    return rpc('', ['pref', SP_HIDDEN_PREF, '?']).then(function (r) { var v = parsePref(r); state.spHidden = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; })
      .catch(function () { state.spHidden = state.spHidden || {}; });
  }
  // The order chosen in Edit list, kept with the hidden entries (key "order:<screen>"); new entries go last.
  function spSort(key, list) {
    var order = (key && state.spHidden && state.spHidden['order:' + key]) || [];
    if (!order.length) { return list; }
    return list.map(function (it, i) { var k = order.indexOf(spName(it)); return { it: it, k: k < 0 ? 1000 + i : k }; })
      .sort(function (a, b) { return a.k - b.k; }).map(function (x) { return x.it; });
  }
  function spScreenKey(last) {
    if (!last) { return 'main'; }
    if (!last.search && !last.songs && /genre|mood|categor/i.test(last.raw || last.name)) { return 'genres'; }
    return null;
  }
  // Lists of playlists or albums get a search box and the A to Z bar.
  // Your own lists (playlists, albums, followed artists) are sorted A to Z. Search results are not: Spotify's own
  // order puts the best match first (Megadeth before AC/DC when you search "megadeth").
  function spUnderSearch() { return state.spotifyPath.some(function (c) { return c.raw === 'search'; }); }
  function spIsCollection(last) { return !!last && !last.songs && !spUnderSearch() && /playlist|^albums$|^artists$/i.test(last.raw || ''); }
  function showSpotify(itemId, search) {
    var extra = [], my = ++spSeq, last = state.spotifyPath[state.spotifyPath.length - 1];
    if (itemId) { extra.push('item_id:' + itemId); }
    if (search) { extra.push('search:' + search); }
    renderCrumbs(); state.spLetters = null; setLetters(null);
    var pid = spotifyPlayer();
    if (!pid) { $('spotifyBody').innerHTML = '<p class="empty">No rooms are connected.</p>'; return; }
    if (itemId === '__recent') { return renderRecent(true); }
    $('spotifyBody').innerHTML = '<p class="empty">Loading…</p>';
    if (!itemId) { loadHistory(); }
    Promise.all([rpc(pid, ['spotty', 'items', 0, 500, 'want_url:1'].concat(extra)), state.spHidden ? null : loadSpHidden()]).then(function (res) {
      if (my !== spSeq) { return; }
      var r = res[0];
      var all = (r.loop_loop || []).filter(function (it) { return !SPOTIFY_HIDE.test(spName(it)); });
      if (!all.length) { $('spotifyBody').innerHTML = '<p class="empty">' + esc(r.title || 'Nothing here. If Spotify is not signed in, check the Spotty settings in LMS.') + '</p>'; return; }
      if (!itemId && !all.some(function (it) { return it.type === 'search'; })) {
        var sf = all.filter(function (it) { return /^search/i.test(spName(it)) && it.hasitems; })[0];
        if (sf) {
          all = all.filter(function (it) { return it !== sf; });
          if (state.spSearchId) { all.unshift({ id: state.spSearchId, type: 'search', name: 'Search' }); }
          else {
            findSearchIn(pid, sf.id).then(function (sid) {
              if (!sid || my !== spSeq || $('spotifyBody').querySelector('[data-spsearchform]')) { return; }
              var f = document.createElement('form'); f.className = 'sbox'; f.setAttribute('data-spsearchform', sid);
              f.innerHTML = '<input type="search" placeholder="Search Spotify: artists, albums, songs" enterkeyhint="search" autocomplete="off" aria-label="Search Spotify">';
              $('spotifyBody').insertBefore(f, $('spotifyBody').firstChild);
            }).catch(function () { });
          }
        }
      }
      state.spItems = all;
      var nSongs = all.filter(spIsSong).length;
      if (last && (last.songs || (nSongs >= 2 && nSongs * 2 >= all.length))) { return renderSpSongs(last, all); }
      var key = spScreenKey(last), hidden = key ? (state.spHidden[key] || []) : [];
      if (key && state.spEditing === key) { return renderSpEdit(key, all, hidden); }
      var items = spSort(key, all.filter(function (it) { return hidden.indexOf(spName(it)) < 0; }));
      var html = '';
      items.filter(function (it) { return it.type === 'search'; }).forEach(function (it) {
        if (!itemId) { state.spSearchId = it.id; }
        html += '<form class="sbox" data-spsearchform="' + esc(it.id) + '"><input type="search" placeholder="Search Spotify: artists, albums, songs" enterkeyhint="search" autocomplete="off" aria-label="Search Spotify"></form>';
      });
      if (key) {
        html += '<p class="psub">' + (hidden.length ? hidden.length + ' hidden. ' : '') + '<button class="link" type="button" data-spedit="' + key + '">Edit list</button></p>';
      }
      var rows = items.filter(function (it) { return it.type !== 'search'; }), collection = spIsCollection(last) && rows.length > 12, letters = null;
      if (collection) {
        rows = rows.slice().sort(function (a, b) { return spName(a).localeCompare(spName(b)); });
        html += filterBox('spList', /album/i.test(last.raw) ? 'Find an album' : (/artist/i.test(last.raw) ? 'Find an artist' : 'Find a playlist'));
        letters = [];
      } else if (rows.length > 12) {
        html += filterBox('spList', 'Find in this list');
      }
      html += '<ul class="list" id="spList">';
      if (!itemId) {
        var rp = (state.history || []).filter(histIsSp)[0];
        html += row('data-sp="__recent" data-name="Recently played" data-raw="recent" data-opens="1" data-songlist="0" data-audio="0"', 'Recently played',
          rp ? esc('Last: ' + (rp.title || '') + (rp.artist ? ' · ' + rp.artist : '')) : 'Songs played in any room',
          rp && histCoverOk(rp) ? thumbImg(histCover(rp, 100)) : '<span class="thumb" style="background:linear-gradient(135deg,#1db954,#0b3d20);display:flex;align-items:center;justify-content:center;color:#fff;font-size:20px">↺</span>', true);
      }
      var lastL = null; spTint = 0;
      rows.forEach(function (it) {
        var name = spName(it);
        if (!itemId && SPOTIFY_RENAME[name]) { name = SPOTIFY_RENAME[name]; }
        if (letters) { var L = letterOf(name); if (L !== lastL) { html += '<li class="letterhead" data-anchor="' + L + '">' + L + '</li>'; letters.push(L); lastL = L; } }
        if (it.type === 'text' || it.type === 'textarea') { html += '<li><p class="hint">' + esc(name) + '</p></li>'; return; }
        var action = /^(follow artist|add album to library)/i.test(name);
        var song = spIsSong(it), songsList = spIsList(it), opens = (it.hasitems && !it.isaudio) || action;
        var parts = song ? spSongParts(it) : null;
        html += row('data-sp="' + esc(it.id) + '" data-name="' + esc(name) + '" data-raw="' + esc(spName(it)) + '" data-opens="' + (opens ? 1 : 0) + '" data-songlist="' + (songsList ? 1 : 0) + '" data-audio="' + (song ? 1 : 0) + '"',
          esc(parts ? parts.title : name), parts ? esc(parts.sub) : '', action ? '' : (opens && !song ? (spArtistList(last) ? spThumb(it, name, true, all.indexOf(it)) : spFolderThumb(it, name, all.indexOf(it))) : spThumb(it, name, !song && spArtistList(last), all.indexOf(it))), (opens || songsList) && !action, action ? 'action' : '');
      });
      $('spotifyBody').innerHTML = html + '</ul>';
      state.spLetters = letters && letters.length > 3 ? letters : null;
      setLetters(state.spLetters);
      spRestore(last);
      spFillPics(pid, my);
    }).catch(function (e) { if (my === spSeq) { $('spotifyBody').innerHTML = '<p class="empty">Could not load Spotify: ' + esc(e.message) + '</p>'; } });
  }
  // A playlist or album: Play, Shuffle, and the songs (tap one to play the list from there).
  function renderSpSongs(last, all) {
    var songs = all.filter(spIsSong);
    var other = all.filter(function (it) { return !spIsSong(it) && it.type !== 'search' && it.type !== 'text' && it.type !== 'textarea'; });
    state.spSongs = songs; spTint = 0;
    // Search results: Artists, Albums, Playlists... first, then the songs, so you don't scroll past every song.
    var isSearch = last.raw === 'search';
    function otherList() {
      return '<ul class="list">' + other.map(function (it) {
        var name = spName(it), action = /^(follow artist|add album to library)/i.test(name);
        return row('data-sp="' + esc(it.id) + '" data-name="' + esc(name) + '" data-raw="' + esc(name) + '" data-opens="1" data-songlist="0" data-audio="0"', esc(name), '', action ? '' : spFolderThumb(it, name, all.indexOf(it)), !action, action ? 'action' : '');
      }).join('') + '</ul>';
    }
    var html = '<div class="ptitle">' + esc(last.name) + '</div>';
    if (isSearch && other.length) { html += otherList() + '<div class="res-h"><span>Songs</span></div>'; }
    html += '<p class="psub">' + songs.length + (songs.length === 1 ? ' song' : ' songs') + '<span id="spTime"></span></p>';
    html += '<div class="btn-row"><button class="btn primary" type="button" data-spplay="1"' + (songs.length ? '' : ' disabled') + '>▶ Play</button><button class="btn" type="button" data-spshuffle="1"' + (songs.length ? '' : ' disabled') + '>Shuffle</button></div>';
    html += '<div class="btn-row"><button class="btn" type="button" data-spnext="1">Play next</button><button class="btn" type="button" data-spadd="1">Add to queue</button></div>';
    if (songs.length >= 10) { html += filterBox('spSongList', 'Find a song'); }
    html += '<ul class="list" id="spSongList">' + songs.map(function (it, i) {
      var p = spSongParts(it);
      return row('data-sptrack="' + i + '"', esc(p.title), esc(p.sub), spThumb(it, p.title, false));
    }).join('') + '</ul>';
    if (other.length && !isSearch) { html += otherList(); }
    $('spotifyBody').innerHTML = html;
    spRestore(last);
    spFillPics(spotifyPlayer(), spSeq);
    spTotalTime(songs, spSeq);
  }
  // Spotify songs' lengths come from LMS (songinfo on each song's spotify: address), a few at a time; the total is
  // shown once most of them are known (about, if some are missing).
  function spTotalTime(songs, my) {
    var urls = songs.map(function (it) { return it.url; }).filter(function (u) { return u && !/^https?:/.test(u); }).slice(0, 200);
    if (!urls.length) { return; }
    var secs = 0, known = 0, i = 0;
    function show() {
      if (my !== spSeq || !$('spTime')) { return; }
      var t = known >= Math.ceil(urls.length * 0.8) ? totalTime(secs * urls.length / known) : '';
      $('spTime').textContent = t ? ' · ' + (known < urls.length || urls.length < songs.length ? 'about ' : '') + t : '';
    }
    function next() {
      if (my !== spSeq || i >= urls.length) { return Promise.resolve(); }
      var u = urls[i++];
      return rpc('', ['songinfo', 0, 20, 'url:' + u, 'tags:d']).then(function (r) {
        var d = (r.songinfo_loop || []).reduce(function (a, x) { return a || Number(x.duration) || 0; }, 0);
        if (d > 0) { secs += d; known++; }
      }).catch(function () { }).then(next);
    }
    Promise.all([next(), next(), next(), next()]).then(show);
  }
  function spRestore(last) {
    var h = last || state.spRoot;
    if (h.restore) { h.restore = false; restoreSpot(h.spot, $('spotifyBody')); } else { window.scrollTo(0, 0); }
  }
  function renderSpEdit(key, all, hidden) {
    var rows = spSort(key, all.filter(function (it) { return it.type !== 'search' && it.type !== 'text' && it.type !== 'textarea'; }));
    var html = '<p class="psub">Drag ≡ to change the order. Untick entries to hide them. This applies on every phone.</p><div class="btn-row"><button class="btn primary" type="button" data-spsave="' + key + '">Done</button></div>';
    spTint = 0;
    html += '<ul class="list dlist" id="spEdit">' + rows.map(function (it, i) {
      var name = spName(it), shown = (key === 'main' && SPOTIFY_RENAME[name]) || name;
      return '<li class="qrow"><label class="check qmain"><input type="checkbox" value="' + esc(name) + '" id="sph-' + i + '"' + (hidden.indexOf(name) < 0 ? ' checked' : '') + '> ' +
        spFolderThumb(it, name, all.indexOf(it)) + ' <span>' + esc(shown) + '</span></label><span class="qhandle" data-spdrag="' + i + '" aria-label="Drag to move">≡</span></li>';
    }).join('') + '</ul>';
    $('spotifyBody').innerHTML = html;
  }
  // Search Spotify from the My Music search box: find Spotty's search entry first.
  function spotifySearch(term) {
    var pid = spotifyPlayer(), my = ++spSeq;
    state.spotifyPath = [{ id: null, name: '“' + term + '”', raw: 'search', search: term }];
    renderCrumbs(); state.spLetters = null; setLetters(null);
    if (!pid) { $('spotifyBody').innerHTML = '<p class="empty">No rooms are connected.</p>'; return; }
    $('spotifyBody').innerHTML = '<p class="empty">Searching Spotify for “' + esc(term) + '”…</p>';
    var found = state.spSearchId ? Promise.resolve(state.spSearchId) : rpc(pid, ['spotty', 'items', 0, 500]).then(function (r) {
      var list = r.loop_loop || [], s = list.filter(function (it) { return it.type === 'search'; })[0];
      if (s) { return (state.spSearchId = s.id); }
      var sf = list.filter(function (it) { return /^search/i.test(spName(it)) && it.hasitems; })[0];
      return sf ? findSearchIn(pid, sf.id) : null;
    });
    found.then(function (id) {
      if (my !== spSeq) { return; }
      if (!id) { $('spotifyBody').innerHTML = '<p class="empty">Couldn’t find Spotify’s search. Use the search box on the Spotify screen.</p>'; return; }
      state.spotifyPath[0].id = id;
      showSpotify(id, term);
    }).catch(function (e) { if (my === spSeq) { $('spotifyBody').innerHTML = '<p class="empty">Could not search Spotify: ' + esc(e.message) + '</p>'; } });
  }
  function renderCrumbs() {
    var html = '<button type="button" data-crumb="-1">Spotify</button>';
    state.spotifyPath.forEach(function (c, i) { html += '<button type="button" data-crumb="' + i + '">' + esc(c.name) + '</button>'; });
    $('spotifyBar').innerHTML = html;
  }
  function spCmd(itemId, extra) {
    var cmd = ['spotty', 'playlist', 'play', 'item_id:' + itemId], search = currentSearch();
    if (search) { cmd.push('search:' + search); }
    return cmd.concat(extra || []);
  }
  function onSpotifyClick(e) {
    var b = e.target.closest('button'); if (!b) { return; }
    var d = b.dataset, search = currentSearch(), last = state.spotifyPath[state.spotifyPath.length - 1];
    if (d.spedit) { state.spEditing = d.spedit; return showSpotify(last ? last.id : null, last ? last.search : null); }
    if (d.spsave) {
      var hide = Array.prototype.filter.call($('spotifyBody').querySelectorAll('input[type=checkbox]'), function (c) { return !c.checked; }).map(function (c) { return c.value; });
      state.spHidden[d.spsave] = hide; state.spEditing = null;
      state.spHidden['order:' + d.spsave] = Array.prototype.map.call($('spotifyBody').querySelectorAll('#spEdit input[type=checkbox]'), function (c) { return c.value; });
      return rpc('', ['pref', SP_HIDDEN_PREF, JSON.stringify(state.spHidden)]).then(function () {
        toast('Saved' + (hide.length ? ': ' + hide.length + (hide.length === 1 ? ' entry hidden' : ' entries hidden') : ''));
        showSpotify(last ? last.id : null, last ? last.search : null);
      }).catch(fail);
    }
    if (d.rplay !== undefined) { return playHistory(state.histShown || [], Number(d.rplay), false); }
    if (d.rpall !== undefined) { return playHistory(state.histShown || [], 0, true); }
    if (d.spplay) { return playTo([spCmd(last.id), ['playlist', 'shuffle', 0]], 'Playing ' + last.name).then(spNoteContext); }
    if (d.spnext) { var c1 = spCmd(last.id); c1[2] = 'insert'; return playTo([c1], 'Plays next'); }
    if (d.spadd) { var c2 = spCmd(last.id); c2[2] = 'add'; return playTo([c2], 'Added to the queue'); }
    // shuffle on before loading, so the first song is random too (after loading, LMS keeps the first song first)
    if (d.spshuffle) { return playTo([['playlist', 'shuffle', 1], spCmd(last.id)], 'Shuffling ' + last.name).then(spNoteContext); }
    // a song: LMS plays the whole list starting at this song (touch-to-play); shuffle off first so the order is the list's
    if (d.sptrack !== undefined) {
      var t = state.spSongs[Number(d.sptrack)];
      return playTo([['playlist', 'shuffle', 0], spCmd(t.id, ['touchToPlay:1'])], 'Playing ' + spSongParts(t).title).then(spNoteContext);
    }
    if (!d.sp) { return; }
    if (d.opens === '1' || d.songlist === '1') {
      (last || state.spRoot).spot = spotOf(b);
      // The ids under a search already carry the search words (LMS puts them in the id); sending the search again
      // made LMS run it afresh and open the wrong lists (followed artists, another band's albums).
      state.spotifyPath.push({ id: d.sp, name: d.name, raw: d.raw, search: null, songs: d.songlist === '1' });
      window.scrollTo(0, 0);
      return showSpotify(d.sp, null);
    }
    if (d.audio === '1') { playTo([spCmd(d.sp)], 'Playing ' + spSongParts({ name: d.raw }).title); }
  }
  function onCrumbClick(e) {
    var b = e.target.closest('button[data-crumb]'); if (!b) { return; }
    state.spEditing = null;
    state.spotifyPath = state.spotifyPath.slice(0, Number(b.dataset.crumb) + 1);
    var last = state.spotifyPath[state.spotifyPath.length - 1];
    (last || state.spRoot).restore = true;
    showSpotify(last ? last.id : null, last ? last.search : null);
  }
  function onSpotifySubmit(e) {
    var f = e.target.closest('form[data-spsearchform]'); if (!f) { return; }
    e.preventDefault();
    var term = f.querySelector('input').value.trim(); if (!term) { return; }
    f.querySelector('input').blur();
    state.spotifyPath = [{ id: f.dataset.spsearchform, name: '“' + term + '”', raw: 'search', search: term }];
    showSpotify(f.dataset.spsearchform, term);
  }

  // ---- Find-as-you-type box for long lists (playlists, songs in a playlist) ---------------------------------
  function filterBox(listId, placeholder) {
    return '<div class="sbox lfilter"><input type="search" data-filterfor="' + listId + '" placeholder="' + esc(placeholder) + '" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="' + esc(placeholder) + '"></div>';
  }
  function onFilterInput(e) {
    var inp = e.target; if (!inp.dataset || !inp.dataset.filterfor) { return; }
    var list = $(inp.dataset.filterfor); if (!list) { return; }
    var q = inp.value.trim().toLowerCase(), shown = 0;
    Array.prototype.forEach.call(list.children, function (li) {
      if (li.classList.contains('letterhead')) { li.hidden = !!q; return; }
      var hit = !q || li.textContent.toLowerCase().indexOf(q) >= 0;
      li.hidden = !hit; if (hit) { shown++; }
    });
    var bar = $('letters'); if (bar) { bar.hidden = !!q; }
    var none = list.parentNode.querySelector('.nomatch');
    if (q && !shown) { if (!none) { list.insertAdjacentHTML('afterend', '<p class="empty nomatch">Nothing matches.</p>'); } }
    else if (none) { none.remove(); }
  }

  // ---- House setting: keep the music going ----------------------------------------------------------
  function keepOptions() {
    var any = state.players[0] && state.players[0].id;
    if (!any) { return Promise.resolve([]); }
    return rpc(any, ['dontstopthemusicsetting']).then(function (r) {
      return (r.item_loop || []).map(function (it) { var cmd = it.actions && it.actions['do'] && it.actions['do'].cmd; return { value: cmd ? String(cmd[2]) : '0', label: it.text }; });
    });
  }
  function loadKeep() {
    return rpc('', ['pref', KEEP_PREF, '?']).then(function (r) {
      var v = r._p2; state.keep.value = (v === undefined || v === null || v === '') ? null : String(v);
      if (state.keep.value === null) { return; }
      return keepOptions().then(function (opts) { var o = opts.filter(function (x) { return x.value === state.keep.value; })[0]; state.keep.label = o ? o.label : ''; });
    }).catch(function () { /* optional */ }).then(renderKeepNote);
  }
  function renderKeepNote() {
    $('keepNote').textContent = state.keep.value === null ? '' : (state.keep.value === '0' ? 'Keep the music going: off' : 'Keep the music going: ' + (state.keep.label || 'on'));
  }
  function enforceKeep(force) {
    if (state.keep.value === null) { return Promise.resolve(); }
    if (!force && Date.now() - state.keep.lastCheck < KEEP_CHECK_MS) { return Promise.resolve(); }
    state.keep.lastCheck = Date.now();
    var want = state.keep.value;
    return Promise.all(state.players.map(function (p) {
      return rpc(p.id, ['playerpref', 'plugin.dontstopthemusic:provider', '?']).then(function (r) {
        var have = (r._p2 === undefined || r._p2 === null || r._p2 === '') ? '0' : String(r._p2);
        if (have !== want) { return rpc(p.id, ['playerpref', 'plugin.dontstopthemusic:provider', want]); }
      });
    })).catch(function () { /* try again next time */ });
  }
  function openSettings() {
    openSheet('House settings', '<p class="empty">Loading…</p>');
    keepOptions().then(function (opts) {
      var html = '<div class="section">Keep the music going</div><p>When the music in a room runs out, keep playing similar music. Applies to every room, including rooms added later.</p>';
      if (!opts.length) { html += '<p class="empty">No rooms are connected, so the choices can\'t be loaded.</p>'; }
      opts.forEach(function (o) { html += '<label class="radio"><input type="radio" name="keep" value="' + esc(o.value) + '"' + (o.value === state.keep.value ? ' checked' : '') + '> ' + esc(o.value === '0' ? 'Off' : o.label) + '</label>'; });
      html += '<div class="actions"><button class="btn primary" type="button" id="keepSave">Save</button></div>';
      html += '<div class="section">Lyrics</div><label class="radio"><input type="checkbox" id="lyrTapBox"' + (lyrTap ? ' checked' : '') +
        '> Tap a line of the lyrics to jump the song there</label><p class="empty">Off: tapping the lyrics does nothing. Applies to both phones.</p>';
      $('sheetBody').innerHTML = html;
      $('lyrTapBox').onchange = function () {
        var on = this.checked;
        rpc('', ['pref', LYRTAP_PREF, on ? '1' : '0']).then(function () {
          lyrTap = on; $('fLyrScroll').classList.toggle('tapjump', on);
          toast(on ? 'Tapping the lyrics now jumps the song' : 'Tapping the lyrics does nothing now');
        }).catch(fail);
      };
      $('keepSave').onclick = function () {
        var sel = $('sheetBody').querySelector('input[name=keep]:checked');
        if (!sel) { closeSheet(); return; }
        var o = opts.filter(function (x) { return x.value === sel.value; })[0];
        state.keep.value = sel.value; state.keep.label = o ? o.label : '';
        closeSheet();
        rpc('', ['pref', KEEP_PREF, sel.value]).then(function () { return enforceKeep(true); })
          .then(function () { renderKeepNote(); toast(sel.value === '0' ? 'Keep the music going is off in every room' : 'Every room will keep the music going'); }).catch(fail);
      };
    }).catch(function (e) { $('sheetBody').innerHTML = '<p class="empty">Could not load: ' + esc(e.message) + '</p>'; });
  }

  // ---- TV screens: each TV (tv.html) shows one room; the phone picks the room and what it shows ---------------
  // House-wide list in LMS pref plugin.homeremote:tvs: [{ id, name, room: player id or '', mode, flash }].
  // A TV adds itself the first time it opens; every change here re-reads the list first so nothing else is lost.
  // When nothing plays: the clock, or photos from the folder the LMS Monitor on the PC shares.
  function tvIdleFields(t) {
    var idle = t.idle === 'photos' ? 'photos' : 'clock', secs = Number(t.secs) || 20, clock = t.clock !== false;
    function opt(v, label, cur) { return '<option value="' + v + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + label + '</option>'; }
    var html = '<label class="field">When nothing plays<select data-tvset="idle">' + opt('clock', 'Clock', idle) + opt('photos', 'Photo slideshow', idle) + '</select></label>';
    if (idle === 'photos') {
      html += '<label class="field">Each photo<select data-tvset="secs">' + opt(10, '10 seconds', secs) + opt(20, '20 seconds', secs) + opt(60, '1 minute', secs) + '</select></label>' +
        '<label class="field">Time on the photos<select data-tvset="clock">' + opt('1', 'Show', clock ? '1' : '0') + opt('0', 'Hide', clock ? '1' : '0') + '</select></label>';
    }
    return html;
  }
  var TV_MODES = [{ id: 'cover', label: 'Cover' }, { id: 'lyrics', label: 'Lyrics' }, { id: 'only', label: 'Lyrics only' }];
  var tvRemoveArmed = null;
  function readTvs() { return rpc('', ['pref', TVS_PREF, '?']).then(function (r) { var v = parsePref(r); return Array.isArray(v) ? v.filter(function (t) { return t && t.id; }) : []; }); }
  // one change at a time: each reads the list after the previous one is written, so quick taps don't undo each other
  var tvQueue = Promise.resolve();
  function changeTv(id, fn) {
    var job = tvQueue.then(function () {
      return readTvs().then(function (list) {
        var out = [];
        list.forEach(function (t) { var n = t.id === id ? fn(t) : t; if (n) { out.push(n); } });
        return rpc('', ['pref', TVS_PREF, JSON.stringify(out)]).then(function () { return out; });
      });
    });
    tvQueue = job.catch(function () { });
    return job;
  }
  function openTvs() {
    openSheet('TV screens', '<p class="empty">Loading…</p>');
    readTvs().then(renderTvs).catch(function (e) { $('sheetBody').innerHTML = '<p class="empty">Could not load: ' + esc(e.message) + '</p>'; });
  }
  function renderTvs(list) {
    if ($('sheet').hidden || $('sheetTitle').textContent !== 'TV screens') { return; }
    var html = '<p>Each TV shows the music in one room. Pick the room and what it shows here; the TV changes within a second.</p>';
    if (!list.length) {
      html += '<p class="empty">No TV screens yet. On a TV, open the TV screen address (Share, at the bottom of Rooms) and it shows up here as TV 1.</p>';
    }
    list.forEach(function (t) {
      var rooms = state.allPlayers.slice();
      if (t.room && !rooms.some(function (p) { return p.id === t.room; })) { rooms.push({ id: t.room, name: nameOf(t.room) + ' (off right now)' }); }
      html += '<div class="tvrow" data-tv="' + esc(t.id) + '">' +
        '<input class="tvname" type="text" maxlength="24" value="' + esc(t.name || 'TV') + '" aria-label="TV name" enterkeyhint="done">' +
        '<label class="field">Shows<select data-tvroom="1"><option value="">Any room that\'s playing</option>' +
        rooms.map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === t.room ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('') +
        '</select></label>' +
        '<div class="seg">' + TV_MODES.map(function (m) {
          var mode = t.mode || 'lyrics', on = mode === m.id || (m.id === 'cover' && mode === 'big');
          var label = m.id === 'cover' && mode === 'big' ? 'Big cover' : m.label;
          return '<button type="button" class="btn' + (on ? ' on' : '') + '" data-tvmode="' + m.id + '">' + label + '</button>';
        }).join('') + '</div>' +
        tvIdleFields(t) +
        '<div class="actions"><button class="btn" type="button" data-tvflash="1">Identify</button><button class="btn" type="button" data-tvremove="1">' + (tvRemoveArmed === t.id ? 'Tap again to remove' : 'Remove') + '</button></div>' +
        '</div>';
    });
    if (list.length) { html += '<p class="hint">Tap Cover again to switch between the cover and the big cover. Identify shows the name big on that TV for a few seconds. Remove is for a TV you no longer use; a TV that is still on adds itself back.</p>'; }
    $('sheetBody').innerHTML = html;
    Array.prototype.forEach.call($('sheetBody').querySelectorAll('.tvrow'), function (row) {
      var id = row.dataset.tv;
      var save = function (fn, msg) { changeTv(id, fn).then(function (l) { if (msg) { toast(msg); } renderTvs(l); }).catch(fail); };
      row.querySelector('.tvname').onchange = function () {
        var v = this.value.trim().slice(0, 24); if (!v) { return; }
        save(function (t) { t.name = v; return t; }, 'Renamed to ' + v);
      };
      row.querySelector('select').onchange = function () {
        var v = this.value, label = this.options[this.selectedIndex].textContent;
        save(function (t) { t.room = v; return t; }, row.querySelector('.tvname').value + ' shows ' + (v ? label : 'any room that\'s playing'));
      };
      Array.prototype.forEach.call(row.querySelectorAll('[data-tvmode]'), function (b) {
        // Cover again on a TV showing Cover switches to the big cover, and back
        b.onclick = function () {
          var m = b.dataset.tvmode;
          save(function (t) { var cur = t.mode || 'lyrics'; t.mode = m === 'cover' ? (cur === 'cover' ? 'big' : 'cover') : m; return t; });
        };
      });
      Array.prototype.forEach.call(row.querySelectorAll('[data-tvset]'), function (sel) {
        sel.onchange = function () {
          var k = sel.dataset.tvset, v = sel.value;
          save(function (t) { t[k] = k === 'secs' ? Number(v) : k === 'clock' ? v === '1' : v; return t; });
        };
      });
      row.querySelector('[data-tvflash]').onclick = function () {
        save(function (t) { t.flash = String(Date.now()); return t; }, 'Look for ' + row.querySelector('.tvname').value + ' on the TVs');
      };
      row.querySelector('[data-tvremove]').onclick = function () {
        if (tvRemoveArmed !== id) {
          tvRemoveArmed = id; this.textContent = 'Tap again to remove';
          setTimeout(function () { if (tvRemoveArmed === id) { tvRemoveArmed = null; readTvs().then(renderTvs).catch(function () { }); } }, 3000);
          return;
        }
        tvRemoveArmed = null; save(function () { return null; }, 'Removed');
      };
    });
  }

  // ---- Share the addresses (with QR codes to scan from another phone) -------------------------------------------
  function openShare() {
    openSheet('Share', '<p class="empty">Loading…</p>');
    var qr = window.qrcode ? Promise.resolve() : new Promise(function (res) { var sc = document.createElement('script'); sc.src = 'qrcode.js?v=' + encodeURIComponent(VERSION); sc.onload = res; sc.onerror = res; document.body.appendChild(sc); setTimeout(res, 4000); });
    Promise.all([rpc('', ['serverstatus', 0, 0]).catch(function () { return {}; }), qr]).then(function (r) {
      var ss = r[0] || {}, ip = ss.ip && ss.ip !== '127.0.0.1' ? ss.ip : location.hostname, port = ss.httpport || location.port || '9000';
      var base = 'http://' + ip + ':' + port;
      var links = [{ name: 'Phone remote', url: base + '/plugins/HomeRemote/html/index.html', note: 'Open in Safari, then Share > Add to Home Screen.' },
        { name: 'TV screen', url: base + '/plugins/HomeRemote/html/tv.html', note: 'Open in BrowseHere on the TV and bookmark it. Then pick its room here: Rooms > TV screens.' }];
      var html = '';
      links.forEach(function (l, i) {
        var svg = '';
        try { if (window.qrcode) { var q = window.qrcode(0, 'M'); q.addData(l.url); q.make(); svg = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } } catch (e) { svg = ''; }
        html += '<div class="sharerow"><div class="section">' + esc(l.name) + '</div><div class="shareurl">' + esc(l.url) + '</div>' +
          (svg ? '<div class="qr" aria-label="QR code for ' + esc(l.name) + '">' + svg + '</div>' : '') +
          '<p>' + esc(l.note) + '</p><div class="actions"><button class="btn primary" type="button" data-share="' + i + '">' + (navigator.share ? 'Share…' : 'Copy') + '</button>' +
          (navigator.share ? '<button class="btn" type="button" data-copy="' + i + '">Copy</button>' : '') + '</div></div>';
      });
      html += '<p class="vernote">Home Music remote ' + esc(VERSION) + '</p>';
      $('sheetBody').innerHTML = html;
      Array.prototype.forEach.call($('sheetBody').querySelectorAll('[data-share],[data-copy]'), function (b) {
        b.onclick = function () {
          var l = links[Number(b.dataset.share !== undefined ? b.dataset.share : b.dataset.copy)];
          if (b.dataset.share !== undefined && navigator.share) { navigator.share({ title: 'Home Music: ' + l.name, url: l.url }).catch(function () { }); return; }
          copyText(l.url).then(function () { toast('Copied ' + l.url); }, function () { toast('Couldn\'t copy. Press and hold the address to copy it.', true); });
        };
      });
    });
  }
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) { return navigator.clipboard.writeText(t); }
    return new Promise(function (ok, no) {
      var ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
      try { if (document.execCommand('copy')) { ok(); } else { no(); } } catch (e) { no(); } ta.remove();
    });
  }

  // ---- Sheet ------------------------------------------------------------------------------------------
  function openSheet(title, html) { $('sheetTitle').textContent = title; $('sheetBody').innerHTML = html; $('sheet').hidden = false; }
  function closeSheet() { $('sheet').hidden = true; $('sheetBody').innerHTML = ''; chooser = null; }
  function onSheetClick(e) {
    var sc = e.target.closest('button[data-pickscheme]');
    if (sc) { applyScheme(sc.dataset.pickscheme); openColors(); return; }
    onChooserClick(e);
  }

  // ---- Tabs, refresh, start ------------------------------------------------------------------------------
  function showTab(name) {
    if (name === 'music' && state.tab === 'music') { state.mstack = []; $('q').value = ''; searchSeq++; $('mResults').innerHTML = ''; } // tap again: fresh start page
    state.tab = name; render(); window.scrollTo(0, 0);
    if (name === 'music' && homeLoaded) { loadRecentShelf(); }
    if (name === 'spotify') { if (!$('spotifyBody').innerHTML) { state.spotifyPath = []; showSpotify(null); } else { setLetters(state.spLetters || null); } }
  }
  function render() {
    var music = state.tab === 'music' || state.tab === 'spotify';
    $('view-rooms').hidden = state.tab !== 'rooms';
    $('view-music').hidden = !music;
    $('musicArea').hidden = state.tab !== 'music';
    $('spotifyArea').hidden = state.tab !== 'spotify';
    $('title').textContent = { rooms: 'Rooms', music: 'My Music', spotify: 'Spotify' }[state.tab];
    Array.prototype.forEach.call(document.querySelectorAll('.tabs [data-tab]'), function (b) { b.classList.toggle('active', b.dataset.tab === state.tab); });
    if (state.tab !== 'music' && state.tab !== 'spotify') { setLetters(null); }
    renderPlayTo();
    if (state.tab === 'rooms') { renderRooms(); }
    if (state.tab === 'music') { renderMusic(); }
    renderNp();
    renderFull();
  }
  // Light refresh for the poll: don't rebuild music lists, just the live parts.
  // ---- Lock screen controls (this phone only, switched on in the full player) --------------------------------
  // iPhones only show music controls on the lock screen for a page that is itself playing sound, so the remote
  // plays a silent loop and tells the phone what the house is playing (title, artist, cover). The lock screen's
  // play/pause, next and previous then control the Play to rooms. The phone's volume buttons still only change
  // the phone's own (silent) volume. Turning it on pauses other sound on this phone, such as a podcast.
  var lock = { on: false, audio: null, key: '' };
  function silentWav() {
    var n = 8000, b = new Uint8Array(44 + n), dv = new DataView(b.buffer), w = function (o, t) { for (var i = 0; i < t.length; i++) { b[o + i] = t.charCodeAt(i); } };
    w(0, 'RIFF'); dv.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); w(36, 'data'); dv.setUint32(40, n, true);
    for (var i = 44; i < b.length; i++) { b[i] = 128; }
    var s = ''; for (var j = 0; j < b.length; j++) { s += String.fromCharCode(b[j]); }
    return 'data:audio/wav;base64,' + btoa(s);
  }
  function lockAction(cmd) { return function () { cmdTarget(cmd); }; }
  function lockStart(quiet) {
    if (!('mediaSession' in navigator)) { toast('This phone doesn\'t support lock screen controls for web pages.', true); return; }
    if (!lock.audio) {
      lock.audio = new Audio(silentWav()); lock.audio.loop = true; lock.audio.setAttribute('playsinline', '');
      // the silence is only for the phone; no AirPlay for it
      lock.audio.setAttribute('x-webkit-airplay', 'deny'); try { lock.audio.disableRemotePlayback = true; } catch (e) { }
    }
    lock.audio.play().then(function () {
      lock.on = true; local('hr.lockctl', '1');
      var ms = navigator.mediaSession;
      try {
        ms.setActionHandler('play', function () { if (lock.audio) { lock.audio.play().catch(function () { }); } cmdTarget(['pause', '0']); });
        ms.setActionHandler('pause', function () { if (lock.audio) { lock.audio.pause(); } cmdTarget(['pause', '1']); });
        ms.setActionHandler('nexttrack', lockAction(['playlist', 'index', '+1']));
        ms.setActionHandler('previoustrack', lockAction(['playlist', 'index', '-1']));
        // no skip-15-seconds or seek buttons: they would act on the silence, not on the rooms
        ['seekbackward', 'seekforward', 'seekto'].forEach(function (a) { try { ms.setActionHandler(a, null); } catch (e) { } });
      } catch (e) { /* older phones: only some buttons */ }
      lock.key = ''; lockUpdate(); renderLockBtn();
      if (!quiet) { toast('Lock screen controls on for this phone'); }
    }).catch(function () { if (!quiet) { toast('The phone didn\'t allow it. Tap the button again.', true); } });
  }
  function lockStop() {
    lock.on = false; local('hr.lockctl', '0');
    if (lock.audio) { lock.audio.pause(); }
    try { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = 'none'; } catch (e) { }
    renderLockBtn();
  }
  function lockUpdate() {
    if (!lock.on || !('mediaSession' in navigator)) { return; }
    var n = npStatus(), st = n.st, song = (st && st.playlist_loop && st.playlist_loop[0]) || {};
    var title = song.title || (st && st.current_title) || 'Nothing playing', playing = !!st && st.mode === 'play';
    var key = [title, song.artist, song.album, n.info.name].join('|');
    if (key !== lock.key && window.MediaMetadata) {
      lock.key = key;
      var art = st ? location.origin + currentCover(n.info.master, 300, title) : '';
      navigator.mediaSession.metadata = new MediaMetadata({ title: title, artist: [song.artist, n.info.name].filter(Boolean).join(' · '), album: song.album || '', artwork: art ? [{ src: art, sizes: '300x300', type: 'image/jpeg' }] : [] });
    }
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    // the song's own length and position, so the lock screen's time bar runs by itself between updates
    var dur = Number(st && st.duration || 0), pos = Number(st && st.time || 0);
    try { if (dur > 0 && navigator.mediaSession.setPositionState) { navigator.mediaSession.setPositionState({ duration: dur, position: Math.min(pos, dur), playbackRate: 1 }); } } catch (e) { }
    if (lock.audio) { if (playing && lock.audio.paused) { lock.audio.play().catch(function () { }); } else if (!playing && !lock.audio.paused) { lock.audio.pause(); } }
  }
  function renderLockBtn() { var b = $('fLock'); if (b) { b.textContent = lock.on ? '🔒 Lock screen controls: on' : '🔒 Lock screen controls: off'; b.setAttribute('aria-pressed', lock.on); } }

  function renderLive() {
    renderPlayTo();
    if (state.tab === 'rooms') { renderRooms(); }
    renderNp();
    lockUpdate();
    if (state.full.open) { syncPos(); renderFull(); }
    if (queue.open && !queue.drag && Date.now() - queue.at > 5000) { loadWholeQueue(); }
  }

  function refresh() {
    return rpc('', ['serverstatus', 0, 99]).then(function (ss) {
      state.allPlayers = (ss.players_loop || []).filter(function (p) { return Number(p.connected) === 1; })
        .map(function (p) { return { id: p.playerid, name: p.name }; })
        .sort(function (a, b) { return a.name.localeCompare(b.name); });
      state.players = state.allPlayers.filter(function (p) { return state.hidden.indexOf(p.id) < 0; });
      // saved sets and hidden rooms can be changed on the other phone: pick them up every so often
      var extra = Date.now() - state.setsAt > SETS_RELOAD_MS ? (state.setsAt = Date.now(), [loadSets(), loadHidden()]) : [];
      return Promise.all(extra.concat(state.players.map(function (p) {
        return Promise.all([rpc(p.id, ['status', '-', 1, 'tags:aluKc']), rpc(p.id, ['mixer', 'muting', '?'])]).then(function (r) {
          state.status[p.id] = r[0]; state.muted[p.id] = Number(r[1]._muting || 0) === 1;
        });
      })));
    }).then(function () {
      if (!state.sets) { return; }
      reconcileTarget();
      renderLive();
      enforceKeep(false);
    }).then(bgOk, bgFail);
  }

  function start() {
    applyScheme(getScheme());
    fillIcons();
    loadTarget();
    loadLyrTap();

    $('roomList').addEventListener('click', onRoomsClick);
    document.addEventListener('input', onVolInput);
    document.addEventListener('change', onVolEnd);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('pointercancel', onPointerUp, true);
    $('roomsShownBtn').addEventListener('click', openRoomsShown);
    $('sheetBody').addEventListener('submit', onChooserSubmit);
    $('fPlaceBtn').addEventListener('click', openChooser);
    $('stopAll').addEventListener('click', onStopAll);
    $('playtoBtn').addEventListener('click', openChooser);
    $('mHome').addEventListener('click', onMusicClick);
    $('mPage').addEventListener('click', onMusicClick);
    $('mPage').addEventListener('pointerdown', plDragStart);
    $('mPage').addEventListener('pointermove', plDragMove);
    $('mPage').addEventListener('pointerup', plDragEnd);
    $('mPage').addEventListener('pointercancel', plDragEnd);
    $('spotifyBody').addEventListener('pointerdown', plDragStart);
    $('spotifyBody').addEventListener('pointermove', plDragMove);
    $('spotifyBody').addEventListener('pointerup', plDragEnd);
    $('spotifyBody').addEventListener('pointercancel', plDragEnd);
    $('fAddPl').addEventListener('click', addCurrentToPlaylist);
    // Lock screen controls were removed in 2.9.4 (a web app can't own the lock screen tile properly); forget the old choice.
    local('hr.lockctl', '0');
    $('q').addEventListener('input', function () { clearTimeout(searchTimer); renderHome(); searchTimer = setTimeout(runSearch, 300); });
    $('q').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addRecent(this.value); this.blur(); clearTimeout(searchTimer); runSearch(); } });
    $('qClear').addEventListener('click', function () { $('q').value = ''; searchSeq++; renderHome(); $('q').focus(); });
    $('shuffleShelf').addEventListener('click', loadRandom);
    $('spotifyBody').addEventListener('click', onSpotifyClick);
    $('spotifyBody').addEventListener('submit', onSpotifySubmit);
    $('spotifyBar').addEventListener('click', onCrumbClick);
    document.addEventListener('input', onFilterInput);
    $('colorsBtn').addEventListener('click', openColors);
    $('settingsBtn').addEventListener('click', openSettings);
    $('shareBtn').addEventListener('click', openShare);
    $('tvBtn').addEventListener('click', openTvs);
    $('verNote').textContent = 'Home Music remote ' + VERSION;
    $('sheetBody').addEventListener('click', onSheetClick);
    $('sheetClose').addEventListener('click', closeSheet);
    $('sheet').addEventListener('click', function (e) { if (e.target === $('sheet')) { closeSheet(); } });
    Array.prototype.forEach.call(document.querySelectorAll('.tabs [data-tab]'), function (b) { b.addEventListener('click', function () { showTab(b.dataset.tab); }); });

    // now-playing bar and full player
    $('npInfo').addEventListener('click', function () { if (npStatus().st) { openFull(); } else { openChooser(); } });
    $('npArt').addEventListener('click', openFull);
    $('npPlay').addEventListener('click', playPauseTarget);
    $('npNext').addEventListener('click', function () { cmdTarget(['playlist', 'index', '+1']); });
    $('fullClose').addEventListener('click', closeFull);
    // Mute shortcut: the speaker icon left of the full player's volume mutes every room playing here; tap again to unmute.
    $('fMute').addEventListener('click', function () {
      var rooms = npStatus().info.rooms; if (!rooms.length) { return; }
      var mute = !rooms.every(function (id) { return !!state.muted[id]; });
      rooms.forEach(function (id) { state.muted[id] = mute; });
      renderFull();
      Promise.all(rooms.map(function (id) { return rpc(id, ['mixer', 'muting', mute ? 1 : 0]); })).then(function () { setTimeout(refresh, 300); }).catch(fail);
    });
    $('fPlay').addEventListener('click', playPauseTarget);
    $('fNext').addEventListener('click', function () { cmdTarget(['playlist', 'index', '+1']); });
    $('fPrev').addEventListener('click', function () { cmdTarget(state.full.pos > 3 ? ['time', 0] : ['playlist', 'index', '-1']); });
    // Shuffle: off -> songs -> whole albums in random order -> off
    $('fShuffle').addEventListener('click', function () {
      var n = npStatus(); if (!n.st) { return; }
      var next = (Number(n.st['playlist shuffle'] || 0) + 1) % 3;
      cmdTarget(['playlist', 'shuffle', next], function () { toast(['Shuffle: off', 'Shuffle: songs', 'Shuffle: albums (whole albums in random order)'][next]); });
    });
    $('fRepeat').addEventListener('click', function () {
      var n = npStatus(); if (!n.st) { return; }
      var next = (Number(n.st['playlist repeat'] || 0) + 1) % 3;
      cmdTarget(['playlist', 'repeat', next], function () { toast(['Repeat: off', 'Repeat: this song', 'Repeat: whole queue'][next]); });
    });
    $('fProg').addEventListener('input', function () { state.full.dragging = true; state.full.pos = Number(this.value); $('fPos').textContent = mmss(this.value); });
    $('fProg').addEventListener('change', function () { var v = Number(this.value); state.full.dragging = false; state.full.pos = v; cmdTarget(['time', v]); this.blur(); });
    $('fNextList').addEventListener('click', function (e) {
      if (e.target.closest('[data-openqueue]')) { return openQueue(); }
      var b = e.target.closest('[data-jump]'); if (b) { cmdTarget(['playlist', 'index', Number(b.dataset.jump)]); }
    });
    $('qClose').addEventListener('click', closeQueue);
    $('qList').addEventListener('click', onQueueClick);
    $('qList').addEventListener('pointerdown', qDragStart);
    $('qList').addEventListener('pointermove', qDragMove);
    $('qList').addEventListener('pointerup', qDragEnd);
    $('qList').addEventListener('pointercancel', qDragEnd);
    $('qSaveBtn').addEventListener('click', saveQueue);
    $('qClearBtn').addEventListener('click', clearQueue);

    state.setsAt = Date.now();
    Promise.all([loadHidden(), loadSets()]).then(function () { return refresh(); }).then(function () {
      render();
      return loadKeep();
    }).then(function () { return enforceKeep(true); });

    // Hidden (locked phone, another app): keep checking only while lock screen controls are on, so the lock screen
    // shows the current song; otherwise rest, to save battery.
    setInterval(function () { if (!document.hidden || lock.on) { refresh(); } }, POLL_MS);
    setInterval(tickPos, 1000);
    setInterval(function () { highlightLyrics(false); }, 250);
    $('fLyrBtn').addEventListener('click', function () { lyr.on = !lyr.on; local('hr.lyrics', lyr.on ? '1' : '0'); lyr.key = ''; renderFull(); });
    $('fLyrScroll').addEventListener('click', onLyricsClick);
    loadScript('lyrics.js');
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { refresh(); } });
  }

  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', start); } else { start(); }
})();
