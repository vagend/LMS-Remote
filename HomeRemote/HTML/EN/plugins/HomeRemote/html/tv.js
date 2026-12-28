/* Home Music on the TV: now playing for one room (or the group it's in), big enough to read across the room.
 * Same approach as the Recipe Box TV page: plain http (works in BrowseHere on TCL Google TV), type that grows with the
 * screen, a clock when nothing is playing, asks the TV to stay awake, reloads itself after an update.
 * Display only: no buttons (TV browsers like BrowseHere turn the arrow keys into an on-screen pointer).
 * The phone remote controls it: Rooms > TV screens sets which room each TV shows and Cover / Lyrics / Lyrics only.
 * Each TV adds itself to the house-wide list (LMS pref plugin.homeremote:tvs) the first time it opens, as TV 1, TV 2...
 * Which room: the phone's choice; if none, ?room=<full room name> in the address; else whichever room is playing.
 */
(function () {
  'use strict';
  var POLL_MS = 1000, FLASH_MS = 8000;
  var TVS_PREF = 'plugin.homeremote:tvs';  // [{ id, name, room: player id or '', mode: 'cover'|'big'|'lyrics'|'only', flash }]
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function mmss(t) { t = Math.max(0, Math.round(Number(t) || 0)); return Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2); }
  function local(k, v) { try { if (v === undefined) { return localStorage.getItem(k); } localStorage.setItem(k, v); } catch (e) { return null; } return null; }
  var VERSION = (function () { var s = document.querySelector('script[src*="tv.js"]'), m = s && /[?&]v=([^&]+)/.exec(s.src); return m ? m[1] : ''; })();

  function rpc(player, cmd) {
    return fetch('/jsonrpc.js', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 1, method: 'slim.request', params: [player || '', cmd] }) })
      .then(function (r) { if (!r.ok) { throw new Error('Server said ' + r.status); } return r.json(); })
      .then(function (j) { return (j && j.result) || {}; });
  }

  var MODES = [{ id: 'cover', label: 'Cover' }, { id: 'big', label: 'Big cover' }, { id: 'lyrics', label: 'Lyrics' }, { id: 'only', label: 'Lyrics only' }];
  var st = { players: [], room: null, master: null, status: null, pos: 0, at: 0, key: '', lyr: null, lyrIdx: -2, mode: local('tv.mode') || 'lyrics', fails: 0, me: null, flashSeen: null, registering: false };
  // this TV's own id, kept in the TV browser so it stays the same TV after a reload
  var MY_ID = local('tv.id') || (function () { var id = 'tv-' + Math.random().toString(36).slice(2, 10); local('tv.id', id); return id; })();

  document.body.innerHTML =
    '<div class="bg" id="bg"></div><div class="shade"></div>' +
    '<div class="idle" id="idle"><div class="clock" id="clock"></div><div class="iname">Home Music</div><div class="how" id="idleHow"></div></div>' +
    '<main class="np" id="np" hidden>' +
    '  <div class="left"><div class="art" id="art"></div>' +
    '    <div class="meta"><div class="title" id="title"></div><div class="artist" id="artist"></div><div class="album" id="album"></div><div class="srcrow" id="src"></div></div>' +
    '    <div class="prog"><div class="bar"><i id="barFill"></i></div><div class="times"><span id="pos"></span><span id="dur"></span></div></div></div>' +
    '  <div class="lyr" id="lyr"><div class="lyr-in" id="lyrIn"></div></div>' +
    '  <div class="mini" id="mini"><span id="miniSrc"></span> <b id="miniTitle"></b> <span id="miniArtist"></span></div>' +
    '</main>' +
    '<div class="photos" id="photos" hidden><div class="ph" id="phA"><div class="pbg"></div><img alt=""></div><div class="ph" id="phB"><div class="pbg"></div><img alt=""></div><div class="pclock" id="pclock"></div></div>' +
    '<div class="where" id="where"></div>' +
    '<div class="flash" id="flash" hidden></div>' +
    '<div class="status" id="status"></div>';

  // ---- Which room this TV follows ----------------------------------------------------------------------
  function urlRoom() { var m = /[?&]room=([^&]+)/.exec(location.search); return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null; }
  function roomId() {
    var want = (st.me && st.me.room) || urlRoom();
    var p = st.players.filter(function (x) { return x.id === want || x.name.toLowerCase() === String(want || '').toLowerCase(); })[0];
    return p ? p.id : null;
  }
  function nameOf(id) { var p = st.players.filter(function (x) { return x.id === id; })[0]; return p ? p.name : ''; }

  // ---- This TV's settings, set from the phone ----------------------------------------------------------------
  function readTvs() {
    return rpc('', ['pref', TVS_PREF, '?']).then(function (r) { var v = null; try { v = JSON.parse(r._p2 || 'null'); } catch (e) { v = null; } return Array.isArray(v) ? v : []; });
  }
  // first time on this TV: add it to the list as the next free "TV n" (read again just before writing, to keep others' changes)
  function register() {
    if (st.registering) { return; }
    st.registering = true;
    readTvs().then(function (list) {
      if (list.some(function (t) { return t && t.id === MY_ID; })) { return; }
      var n = 1, names = list.map(function (t) { return String(t && t.name).toLowerCase(); });
      while (names.indexOf('tv ' + n) >= 0) { n++; }
      // carry over what was picked with the old TV buttons (2.6 and earlier)
      var mode = local('tv.mode'), room = local('tv.room') || '';
      list.push({ id: MY_ID, name: 'TV ' + n, room: room, mode: MODES.some(function (m) { return m.id === mode; }) ? mode : 'lyrics' });
      return rpc('', ['pref', TVS_PREF, JSON.stringify(list)]);
    }).catch(function () { }).then(function () { st.registering = false; });
  }
  function applyMe(list) {
    var me = list.filter(function (t) { return t && t.id === MY_ID; })[0] || null;
    if (!me) { register(); }
    var oldMode = st.mode, oldRoom = st.me ? st.me.room : undefined;
    st.me = me;
    if (me && MODES.some(function (m) { return m.id === me.mode; })) { st.mode = me.mode; }
    if (me && oldRoom !== undefined && me.room !== oldRoom) { st.key = ''; }
    if (st.mode !== oldMode) { st.lyrIdx = -2; }
    // Identify from the phone: show this TV's name big for a few seconds (only when the value changes, so no clock is shared)
    var f = me ? me.flash || null : null;
    if (st.flashSeen !== null && f && f !== st.flashSeen) {
      $('flash').innerHTML = esc(me.name) + '<small>This TV</small>'; $('flash').hidden = false;
      clearTimeout(st.flashTimer); st.flashTimer = setTimeout(function () { $('flash').hidden = true; }, FLASH_MS);
    }
    st.flashSeen = f || '';
  }

  // ---- Polling LMS ----------------------------------------------------------------------------------------
  function poll() {
    readTvs().then(applyMe, function () { }).then(function () { return rpc('', ['serverstatus', 0, 99]); }).then(function (ss) {
      st.players = (ss.players_loop || []).filter(function (p) { return Number(p.connected) === 1; }).map(function (p) { return { id: p.playerid, name: p.name }; })
        .sort(function (a, b) { return a.name.localeCompare(b.name); });
      st.room = roomId();
      if (!st.room) {
        // no room chosen yet: follow whichever room is playing
        return Promise.all(st.players.map(function (p) { return rpc(p.id, ['status', '-', 1, 'tags:aluKc']).then(function (r) { return { id: p.id, r: r }; }); })).then(function (all) {
          var playing = all.filter(function (x) { return x.r.mode === 'play'; })[0];
          return playing ? playing : null;
        });
      }
      return rpc(st.room, ['status', '-', 1, 'tags:aluKc']).then(function (r) { return { id: st.room, r: r }; });
    }).then(function (x) {
      st.fails = 0; $('status').textContent = '';
      st.status = x ? x.r : null; st.master = x ? (x.r.sync_master || x.id) : null; st.shown = x ? x.id : null;
      if (st.status) { st.pos = Number(st.status.time || 0); st.at = Date.now(); }
      draw();
    }).catch(function () {
      if (++st.fails >= 3) { $('status').textContent = 'Can\'t reach the music server (stora). Still trying…'; }
    });
    // Home Music was updated: load the new page
    fetch('version.txt?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (v) { v = String(v).trim(); if (v && VERSION && v !== VERSION) { location.reload(); } }).catch(function () { });
  }

  // ---- Drawing ----------------------------------------------------------------------------------------------
  function song() { var s = st.status; return s && s.playlist_loop && s.playlist_loop[0]; }
  function hasMusic() { var s = st.status; return !!(s && (s.mode === 'play' || s.mode === 'pause') && song()); }
  // the song's own picture first (see coverFor in remote.js): LMS's "current cover" can lag behind a song change
  function cover(size) {
    var s = song() || {};
    if (s.artwork_url) { var u = String(s.artwork_url); return /^https?:/.test(u) ? u : (u.charAt(0) === '/' ? u : '/' + u); }
    if (s.coverid && !/^-/.test(String(s.coverid))) { return '/music/' + encodeURIComponent(s.coverid) + '/cover_' + size + 'x' + size + '.jpg'; }
    return '/music/current/cover_' + size + 'x' + size + '.jpg?player=' + encodeURIComponent(st.shown) + '&t=' + encodeURIComponent((s.title || '') + '|' + (s.url || s.id || ''));
  }
  function roomLabel() {
    var s = st.status || {}, set = [st.master].concat(String(s.sync_slaves || '').split(',').filter(Boolean)).filter(Boolean);
    var names = (s.sync_master ? set : [st.shown]).map(nameOf).filter(Boolean);
    return names.length > 3 ? names.slice(0, 2).join(' + ') + ' + ' + (names.length - 2) + ' more' : names.join(' + ');
  }
  // ---- Photos when nothing is playing (set per TV on the phone). The LMS Monitor on the PC shares a folder
  // on port 9010: /photos/list gives the photo ids, /photos/img?id= a copy sized for a TV.
  var PHOTO_PORT = 9010;
  var ph = { ids: [], order: [], i: 0, at: 0, listAt: 0, ok: false, err: '', loading: false, front: 'phA' };
  function photosWanted() { return !!(st.me && st.me.idle === 'photos'); }
  function photoBase() { return 'http://' + location.hostname + ':' + PHOTO_PORT + '/photos/'; }
  function shuffled(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
  function loadPhotoList() {
    if (ph.loading) { return; }
    ph.loading = true;
    fetch(photoBase() + 'list?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      var ids = j.ids || [], same = ids.length === ph.ids.length && ids.every(function (x, k) { return x === ph.ids[k]; });
      ph.ids = ids; ph.ok = ids.length > 0;
      if (!same) { ph.order = shuffled(ids); ph.i = 0; }
      ph.err = ph.ok ? '' : (j.folder ? 'No photos found in the photo folder.' : 'No photo folder chosen yet: on the PC, LMS Monitor menu, TV photos folder.');
    }).catch(function () {
      ph.ok = false; ph.err = 'Photos aren\'t available: the LMS Monitor on the PC isn\'t sharing a photo folder.';
    }).then(function () { ph.loading = false; ph.listAt = Date.now(); draw(); });
  }
  function showingPhotos() { return !$('photos').hidden; }
  function nextPhoto() {
    if (!ph.order.length) { return; }
    if (ph.i >= ph.order.length) { ph.order = shuffled(ph.ids); ph.i = 0; }
    var id = ph.order[ph.i++], back = ph.front === 'phA' ? 'phB' : 'phA', img = new Image();
    ph.at = Date.now();
    img.onload = function () {
      // landscape photos fill the screen (zoomed in, edges trimmed); portrait and square ones are shown whole
      // on a blurred copy of themselves
      var slot = $(back), wide = img.naturalWidth / Math.max(1, img.naturalHeight) >= 1.2;
      slot.querySelector('img').src = img.src;
      slot.querySelector('.pbg').style.backgroundImage = wide ? '' : 'url(\'' + img.src + '\')';
      slot.classList.toggle('fill', wide);
      slot.classList.add('on'); $(ph.front).classList.remove('on'); ph.front = back;
    };
    img.onerror = function () { ph.at = 0; };   // skip a photo that can't be read
    img.src = photoBase() + 'img?id=' + encodeURIComponent(id);
  }
  function photoTick() {
    var me = st.me || {};
    $('pclock').hidden = me.clock === false;
    $('pclock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (!showingPhotos()) { return; }
    var secs = Number(me.secs) || 20;
    if (!ph.at || Date.now() - ph.at >= secs * 1000) { nextPhoto(); }
  }

  function draw() {
    var on = hasMusic();
    // check again every 10 minutes, or every minute while there are no photos to show
    if (photosWanted() && (!ph.listAt || Date.now() - ph.listAt > (ph.ok ? 600000 : 60000))) { loadPhotoList(); }
    var photos = !on && photosWanted() && ph.ok, wasPhotos = showingPhotos();
    $('photos').hidden = !photos;
    if (photos && !wasPhotos) { ph.at = 0; photoTick(); }
    $('idle').hidden = on || photos; $('np').hidden = !on;
    MODES.forEach(function (m) { document.body.classList.toggle('mode-' + m.id, m.id === st.mode); });
    document.body.classList.toggle('idle-on', !on);
    var s = st.status || {};
    var me = st.me ? esc(st.me.name) : 'This TV';
    $('where').innerHTML = on ? me + ' · ' + esc(roomLabel()) : '';
    var chosen = roomId();
    $('idleHow').innerHTML = (chosen ? 'Nothing playing in <b>' + esc(nameOf(chosen)) + '</b>.' : 'Nothing playing. Music started in any room shows up here.') +
      '<br>This is <b>' + me + '</b>. Choose its room and lyrics on the phone remote: Rooms &gt; TV screens.' +
      (photosWanted() && ph.err ? '<br><span class="pnote">' + esc(ph.err) + '</span>' : '');
    if (!on) { $('bg').style.backgroundImage = ''; return; }
    var t = song(), key = [t.title, t.artist, t.album].join('|');
    $('title').textContent = t.title || s.current_title || ''; $('artist').textContent = t.artist || ''; $('album').textContent = t.album || '';
    $('miniTitle').textContent = t.title || ''; $('miniArtist').textContent = t.artist || '';
    // where the music comes from: Spotify songs' addresses start with spotify:
    var u = String(t.url || ''), tag = !u ? '' : (/^spotify:/i.test(u) ? '<span class="src sp">Spotify</span>' : '<span class="src mm">My Music</span>');
    $('src').innerHTML = tag; $('miniSrc').innerHTML = tag;
    if (key !== st.key) {
      st.key = key;
      $('art').style.backgroundImage = 'url(\'' + cover(800) + '\')';
      $('bg').style.backgroundImage = 'url(\'' + cover(600) + '\')';
      loadLyrics(key);
    }
    drawProgress();
  }
  function nowTime() { var s = st.status || {}; return st.pos + (s.mode === 'play' ? Math.min(1.5, (Date.now() - st.at) / 1000) : 0); }
  function drawProgress() {
    var s = st.status || {}, dur = Number(s.duration || 0), t = nowTime();
    $('barFill').style.width = dur > 0 ? Math.min(100, t / dur * 100) + '%' : '0';
    $('pos').textContent = mmss(t); $('dur').textContent = dur > 0 ? '-' + mmss(dur - t) : '';
    highlight(false);
  }

  // ---- Lyrics ------------------------------------------------------------------------------------------------
  function loadLyrics(key) {
    st.lyr = null; st.lyrIdx = -2;
    $('lyrIn').innerHTML = '<p class="msg">Looking for lyrics…</p>';
    if (!window.HRLyrics || !st.master) { return; }
    rpc(st.master, ['status', '-', 1, 'tags:aldw']).then(function (r) {
      var s0 = (r.playlist_loop && r.playlist_loop[0]) || {};
      return window.HRLyrics.get({ title: s0.title, artist: s0.artist, album: s0.album, duration: Number(r.duration || 0), lyrics: s0.lyrics });
    }).then(function (d) {
      if (key !== st.key) { return; }
      st.lyr = d;
      if (!d) { $('lyrIn').innerHTML = '<p class="msg">No lyrics found for this song.</p>'; return; }
      if (d.lines) { $('lyrIn').innerHTML = d.lines.map(function (l, i) { return '<p class="line" data-li="' + i + '">' + (esc(l.text) || '♪') + '</p>'; }).join(''); }
      else { $('lyrIn').innerHTML = '<div class="plain">' + d.plain.split(/\n/).map(function (l) { return '<p>' + (esc(l) || '&nbsp;') + '</p>'; }).join('') + '</div>'; }
      highlight(true);
    }).catch(function () { if (key === st.key) { $('lyrIn').innerHTML = '<p class="msg">No lyrics found for this song.</p>'; } });
  }
  function highlight(jump) {
    var d = st.lyr, box = $('lyr'); if (!d) { return; }
    if (!d.lines) {
      // untimed lyrics: scroll slowly through them over the length of the song
      var s = st.status || {}, dur = Number(s.duration || 0);
      if (dur > 0) { box.scrollTop = Math.max(0, (box.scrollHeight - box.clientHeight) * Math.min(1, Math.max(0, (nowTime() - 15) / Math.max(30, dur - 40)))); }
      return;
    }
    var i = window.HRLyrics.lineAt(d.lines, nowTime());
    if (i === st.lyrIdx && !jump) { return; }
    var old = box.querySelector('.line.now'); if (old) { old.classList.remove('now'); }
    st.lyrIdx = i;
    var el = box.querySelector('[data-li="' + Math.max(0, i) + '"]');
    if (i >= 0 && el) { el.classList.add('now'); }
    if (el) { box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2, behavior: jump ? 'auto' : 'smooth' }); }
  }

  // ---- Clock, timers, staying awake ------------------------------------------------------------------------
  function tick() { $('clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function awake() { try { if (navigator.wakeLock && document.visibilityState === 'visible') { navigator.wakeLock.request('screen').catch(function () { }); } } catch (e) { } }
  tick(); setInterval(tick, 10000);
  setInterval(photoTick, 1000);
  poll(); setInterval(poll, POLL_MS);
  setInterval(function () { if (hasMusic()) { drawProgress(); } }, 250);
  awake(); document.addEventListener('visibilitychange', awake);

  // Full screen: browsers only allow it after a button press, so the first press of OK (or a click) on this page
  // asks for it (Silk on Fire TV has no full-screen setting of its own). After the page reloads itself, press OK again.
  function goFull() {
    var d = document, el = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) { return; }
    try {
      var r = el.requestFullscreen ? el.requestFullscreen() : (el.webkitRequestFullscreen ? el.webkitRequestFullscreen() : null);
      if (r && r.catch) { r.catch(function () { }); }
    } catch (e) { }
  }
  document.addEventListener('click', goFull);
  document.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.keyCode === 13 || e.keyCode === 23) { goFull(); } });
})();
