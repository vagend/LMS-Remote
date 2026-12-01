/* Home Music on the TV: now playing for one room (or the group it's in), big enough to read across the room.
 * Same approach as the Recipe Box TV page: plain http (works in BrowseHere on TCL Google TV), type that grows with the
 * screen, a clock when nothing is playing, asks the TV to stay awake, reloads itself after an update.
 * TV remote: Left/Right move between buttons, OK presses. The buttons hide after a few seconds; any key shows them.
 * Which room: the Room button (remembered on this TV), or add ?room=Kitchen to the address.
 */
(function () {
  'use strict';
  var POLL_MS = 1000, HIDE_MS = 8000;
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

  var MODES = [{ id: 'cover', label: 'Cover' }, { id: 'lyrics', label: 'Lyrics' }, { id: 'only', label: 'Lyrics only' }];
  var st = { players: [], room: null, master: null, status: null, pos: 0, at: 0, key: '', lyr: null, lyrIdx: -2, mode: local('tv.mode') || 'lyrics', fails: 0, hideTimer: null, picking: false };

  document.body.innerHTML =
    '<div class="bg" id="bg"></div><div class="shade"></div>' +
    '<div class="idle" id="idle"><div class="clock" id="clock"></div><div class="iname">Home Music</div><div class="how" id="idleHow"></div></div>' +
    '<main class="np" id="np" hidden>' +
    '  <div class="left"><div class="art" id="art"></div>' +
    '    <div class="meta"><div class="title" id="title"></div><div class="artist" id="artist"></div><div class="album" id="album"></div></div>' +
    '    <div class="prog"><div class="bar"><i id="barFill"></i></div><div class="times"><span id="pos"></span><span id="dur"></span></div></div></div>' +
    '  <div class="lyr" id="lyr"><div class="lyr-in" id="lyrIn"></div></div>' +
    '  <div class="mini" id="mini"><b id="miniTitle"></b> <span id="miniArtist"></span></div>' +
    '</main>' +
    '<nav class="controls" id="controls">' +
    '  <span class="where" id="where"></span>' +
    '  <button type="button" id="bPrev" aria-label="Previous song">⏮</button>' +
    '  <button type="button" id="bPlay" class="big" aria-label="Play or pause">⏯</button>' +
    '  <button type="button" id="bNext" aria-label="Next song">⏭</button>' +
    '  <button type="button" id="bVolDn" aria-label="Volume down">−</button><span class="vol" id="vol"></span><button type="button" id="bVolUp" aria-label="Volume up">+</button>' +
    '  <button type="button" id="bMode" class="txt"></button>' +
    '  <button type="button" id="bRoom" class="txt">Room</button>' +
    '</nav>' +
    '<div class="picker" id="picker" hidden><div class="pk-in"><h2>Show which room on this TV?</h2><div id="pkList"></div></div></div>' +
    '<div class="status" id="status"></div>';

  // ---- Which room this TV follows ----------------------------------------------------------------------
  function urlRoom() { var m = /[?&]room=([^&]+)/.exec(location.search); return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null; }
  function roomId() {
    var want = urlRoom() || local('tv.room');
    var p = st.players.filter(function (x) { return x.id === want || x.name.toLowerCase() === String(want || '').toLowerCase(); })[0];
    return p ? p.id : null;
  }
  function nameOf(id) { var p = st.players.filter(function (x) { return x.id === id; })[0]; return p ? p.name : ''; }

  // ---- Polling LMS ----------------------------------------------------------------------------------------
  function poll() {
    rpc('', ['serverstatus', 0, 99]).then(function (ss) {
      st.players = (ss.players_loop || []).filter(function (p) { return Number(p.connected) === 1; }).map(function (p) { return { id: p.playerid, name: p.name }; })
        .sort(function (a, b) { return a.name.localeCompare(b.name); });
      st.room = roomId();
      if (!st.room) {
        // no room chosen yet: follow whichever room is playing
        return Promise.all(st.players.map(function (p) { return rpc(p.id, ['status', '-', 1, 'tags:al']).then(function (r) { return { id: p.id, r: r }; }); })).then(function (all) {
          var playing = all.filter(function (x) { return x.r.mode === 'play'; })[0];
          return playing ? playing : null;
        });
      }
      return rpc(st.room, ['status', '-', 1, 'tags:al']).then(function (r) { return { id: st.room, r: r }; });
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
  function cover(size) { var s = song() || {}; return '/music/current/cover_' + size + 'x' + size + '.jpg?player=' + encodeURIComponent(st.shown) + '&t=' + encodeURIComponent(s.title || ''); }
  function roomLabel() {
    var s = st.status || {}, set = [st.master].concat(String(s.sync_slaves || '').split(',').filter(Boolean)).filter(Boolean);
    var names = (s.sync_master ? set : [st.shown]).map(nameOf).filter(Boolean);
    return names.length > 3 ? names.slice(0, 2).join(' + ') + ' + ' + (names.length - 2) + ' more' : names.join(' + ');
  }
  function draw() {
    var on = hasMusic();
    $('idle').hidden = on; $('np').hidden = !on;
    MODES.forEach(function (m) { document.body.classList.toggle('mode-' + m.id, m.id === st.mode); });
    document.body.classList.toggle('idle-on', !on);
    $('bMode').textContent = (MODES.filter(function (m) { return m.id === st.mode; })[0] || MODES[0]).label;
    $('where').textContent = st.shown ? (on ? 'Playing in ' : 'Showing ') + roomLabel() : '';
    var chosen = roomId();
    $('idleHow').innerHTML = chosen ? 'Nothing playing in <b>' + esc(nameOf(chosen)) + '</b>. Start music from the phone remote and it shows up here.'
      : 'Nothing playing. Music started in any room shows up here.<br>Press OK on the TV remote and choose <b>Room</b> to always show one room.';
    var s = st.status || {}, vol = Math.abs(Number(s['mixer volume'] || 0));
    $('vol').textContent = Math.round(vol);
    $('bPlay').textContent = s.mode === 'play' ? '⏸' : '▶';
    if (!on) { $('bg').style.backgroundImage = ''; return; }
    var t = song(), key = [t.title, t.artist, t.album].join('|');
    $('title').textContent = t.title || s.current_title || ''; $('artist').textContent = t.artist || ''; $('album').textContent = t.album || '';
    $('miniTitle').textContent = t.title || ''; $('miniArtist').textContent = t.artist || '';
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

  // ---- Controls (TV remote: arrows + OK) --------------------------------------------------------------------
  function master() { return st.master; }
  function send(cmd) { if (!master()) { return; } rpc(master(), cmd).then(function () { setTimeout(poll, 300); }); }
  function showControls() {
    document.body.classList.add('controls-on');
    clearTimeout(st.hideTimer);
    st.hideTimer = setTimeout(function () { if (!st.picking) { document.body.classList.remove('controls-on'); } }, HIDE_MS);
  }
  function buttons() { return Array.prototype.slice.call(document.querySelectorAll(st.picking ? '#pkList button' : '#controls button')); }
  function onKey(e) {
    var wasHidden = !document.body.classList.contains('controls-on') && !st.picking;
    showControls();
    var list = buttons(), i = list.indexOf(document.activeElement);
    if (wasHidden) { if (i < 0 && list.length) { (list[1] || list[0]).focus(); } e.preventDefault(); return; }
    var k = e.key;
    if (k === 'MediaPlayPause') { $('bPlay').click(); e.preventDefault(); return; }
    if (k === 'MediaTrackNext') { $('bNext').click(); e.preventDefault(); return; }
    if (k === 'MediaTrackPrevious') { $('bPrev').click(); e.preventDefault(); return; }
    if (k === 'Escape' || k === 'Backspace' || k === 'GoBack') { if (st.picking) { closePicker(); e.preventDefault(); } return; }
    var next = st.picking ? { ArrowDown: 1, ArrowUp: -1 } : { ArrowRight: 1, ArrowLeft: -1 };
    if (next[k] !== undefined) {
      e.preventDefault();
      if (i < 0) { (list[0] || {}).focus && list[0].focus(); return; }
      var j = Math.max(0, Math.min(list.length - 1, i + next[k])); list[j].focus();
    }
  }
  function volStep(d) { var v = Math.abs(Number((st.status || {})['mixer volume'] || 0)); send(['mixer', 'volume', String(Math.max(0, Math.min(100, Math.round(v + d))))]); }
  $('bPrev').onclick = function () { send(nowTime() > 3 ? ['time', 0] : ['playlist', 'index', '-1']); };
  $('bNext').onclick = function () { send(['playlist', 'index', '+1']); };
  $('bPlay').onclick = function () { var s = st.status || {}; send(s.mode === 'play' ? ['pause', '1'] : (s.mode === 'pause' ? ['pause', '0'] : ['play'])); };
  $('bVolDn').onclick = function () { volStep(-5); };
  $('bVolUp').onclick = function () { volStep(5); };
  $('bMode').onclick = function () {
    var i = MODES.map(function (m) { return m.id; }).indexOf(st.mode);
    st.mode = MODES[(i + 1) % MODES.length].id; local('tv.mode', st.mode); draw(); highlight(true);
  };
  $('bRoom').onclick = openPicker;
  function openPicker() {
    st.picking = true; $('picker').hidden = false;
    var cur = roomId();
    $('pkList').innerHTML = '<button type="button" data-room="">Any room that\'s playing' + (cur ? '' : ' ✓') + '</button>' +
      st.players.map(function (p) { return '<button type="button" data-room="' + esc(p.id) + '">' + esc(p.name) + (p.id === cur ? ' ✓' : '') + '</button>'; }).join('');
    var b = $('pkList').querySelector('button'); if (b) { b.focus(); }
  }
  function closePicker() { st.picking = false; $('picker').hidden = true; $('bRoom').focus(); showControls(); }
  $('pkList').onclick = function (e) {
    var b = e.target.closest('button[data-room]'); if (!b) { return; }
    local('tv.room', b.dataset.room); st.key = ''; closePicker(); poll();
  };
  document.addEventListener('keydown', onKey);
  document.addEventListener('pointermove', showControls);
  document.addEventListener('click', showControls);

  // ---- Clock, timers, staying awake ------------------------------------------------------------------------
  function tick() { $('clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function awake() { try { if (navigator.wakeLock && document.visibilityState === 'visible') { navigator.wakeLock.request('screen').catch(function () { }); } } catch (e) { } }
  tick(); setInterval(tick, 10000);
  poll(); setInterval(poll, POLL_MS);
  setInterval(function () { if (hasMusic()) { drawProgress(); } }, 250);
  awake(); document.addEventListener('visibilitychange', awake);
  showControls();
})();
