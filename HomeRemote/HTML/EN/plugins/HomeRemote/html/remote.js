/* Home Music remote for Lyrion Music Server (version 1.2.1).
 * Talks to LMS's JSON-RPC interface on the same server (/jsonrpc.js).
 * Commands used (checked against the LMS and Spotty source): serverstatus, status, pause, play,
 * playlist index, playlist shuffle, mixer volume, sync, artists, albums, titles, playlistcontrol,
 * playlists, favorites items/playlist, spotty items/playlist,
 * dontstopthemusicsetting, playerpref plugin.dontstopthemusic:provider, pref plugin.homeremote:keepgoing.
 */
(function () {
  'use strict';

  var POLL_MS = 2500;
  var KEEP_CHECK_MS = 30000;              // how often rooms are checked against the house setting
  var HOUSE_PREF = 'plugin.homeremote:keepgoing'; // stored on the LMS server, shared by every phone
  var BIG = 10000; // fetch whole lists (artists, albums) in one go; LMS handles this fine for ~20k-track libraries

  // Spotify menu entries we hide: you only want music.
  var SPOTIFY_HIDE = /podcast|episode|audiobook|\bshows?\b|transfer playback|^account$/i;
  // Friendlier names for Spotty's top-level entries.
  var SPOTIFY_RENAME = {
    'Albums': 'Your albums', 'Artists': 'Artists you follow', 'Playlists': 'Your playlists',
    'Songs': 'Liked songs', 'Home': 'Spotify home (made for you)', 'Top Tracks': 'Top tracks chart'
  };

  var state = {
    players: [], status: {}, current: null,
    compact: false, expanded: {},
    view: 'rooms',
    musicMode: 'artists', musicStack: [], cache: {},
    spotifyPath: [],
    keep: { value: null, label: '', lastCheck: 0 }   // house-wide "keep the music going" setting
  };

  var $ = function (id) { return document.getElementById(id); };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function store(key, value) {
    try { if (value === undefined) { return localStorage.getItem(key); } localStorage.setItem(key, value); } catch (e) { return null; }
    return null;
  }

  // ---- LMS JSON-RPC ----------------------------------------------------
  function rpc(player, cmd) {
    return fetch('/jsonrpc.js', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 1, method: 'slim.request', params: [player || '', cmd] })
    }).then(function (r) {
      if (!r.ok) { throw new Error('Server said ' + r.status); }
      return r.json();
    }).then(function (j) { return (j && j.result) || {}; });
  }
  function act(player, cmd, okMsg) {
    return rpc(player, cmd).then(function (res) {
      if (okMsg) { toast(okMsg); }
      setTimeout(refresh, 400);
      return res;
    }).catch(function (e) { toast('Could not reach the music server: ' + e.message, true); });
  }

  var toastTimer;
  function toast(msg, isError) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isError ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isError ? 5000 : 2200);
  }

  function nameOf(id) {
    for (var i = 0; i < state.players.length; i++) { if (state.players[i].id === id) { return state.players[i].name; } }
    return id;
  }
  function imgUrl(u) {
    if (!u) { return ''; }
    if (/^https?:/.test(u)) { return u; }
    return u.charAt(0) === '/' ? u : '/' + u;
  }
  function cover(trackId, size) { return trackId ? '/music/' + trackId + '/cover_' + size + 'x' + size + '.jpg' : ''; }
  function isSpotify(u) { return /^spotify:/i.test(String(u || '')); }

  // ---- Rooms ------------------------------------------------------------
  function groups() {
    var seen = {}, out = [];
    state.players.forEach(function (p) {
      if (seen[p.id]) { return; }
      var st = state.status[p.id] || {};
      var master = st.sync_master || p.id;
      var members = [master];
      if (st.sync_slaves) { members = members.concat(String(st.sync_slaves).split(',')); }
      members = members.filter(function (id, i) { return members.indexOf(id) === i && state.status[id]; });
      if (members.indexOf(p.id) < 0) { members.push(p.id); }
      members.forEach(function (id) { seen[id] = true; });
      out.push({ master: members[0], members: members });
    });
    return out;
  }

  function renderRooms() {
    var active = document.activeElement;
    if (active && active.type === 'range') { return; } // don't fight a slider being dragged

    var html = '';
    groups().forEach(function (g) {
      var st = state.status[g.master] || {};
      var song = (st.playlist_loop && st.playlist_loop[0]) || {};
      var playing = st.mode === 'play';
      var title = song.title || st.current_title || '';
      var artist = song.artist || '';
      var names = g.members.map(nameOf).join(' + ');
      var selected = g.members.indexOf(state.current) >= 0;
      var full = !state.compact || state.expanded[g.master];
      var art = title ? '/music/current/cover_150x150.jpg?player=' + encodeURIComponent(g.master) + '&t=' + encodeURIComponent(title) : '';
      var playBtn = '<button class="btn primary' + (full ? '' : ' mini-play') + '" data-cmd="toggle" data-id="' + esc(g.master) + '" aria-label="' + (playing ? 'Pause' : 'Play') + '">' + (playing ? '&#x23F8;' : '&#x25B6;') + '</button>';

      html += '<div class="card' + (selected ? ' selected' : '') + (full ? '' : ' compact') + '" data-master="' + esc(g.master) + '">';
      html += '<div class="card-head">';
      html += '<div class="art" data-select="' + esc(g.master) + '" style="' + (art ? 'background-image:url(\'' + esc(art) + '\')' : '') + '"></div>';
      html += '<div class="card-text" data-select="' + esc(g.master) + '"><div class="room-name">' + esc(names) + '</div>';
      html += '<div class="now">' + (title ? '<b>' + esc(title) + '</b>' + (artist ? ' &middot; ' + esc(artist) : '') : 'Nothing playing') + '</div>';
      html += '<div class="now state">' + (playing ? 'Playing' : (st.mode === 'pause' ? 'Paused' : 'Stopped')) + '</div></div>';
      if (!full) {
        html += playBtn + '<button class="expand" data-expand="' + esc(g.master) + '" aria-label="Show controls">&#x25BE;</button>';
      } else if (state.compact) {
        html += '<button class="expand" data-expand="' + esc(g.master) + '" aria-label="Hide controls">&#x25B4;</button>';
      }
      html += '</div>';

      if (full) {
        html += '<div class="controls">';
        html += '<button class="btn" data-cmd="prev" data-id="' + esc(g.master) + '" aria-label="Previous">&#x23EE;</button>';
        html += playBtn;
        html += '<button class="btn" data-cmd="next" data-id="' + esc(g.master) + '" aria-label="Next">&#x23ED;</button>';
        html += '<button class="btn small" data-cmd="group" data-id="' + esc(g.master) + '">Group</button>';
        html += '</div>';
        g.members.forEach(function (id) {
          var s = state.status[id] || {};
          var v = Math.max(0, Math.round(Math.abs(Number(s['mixer volume'] || 0))));
          html += '<div class="vol"><label for="vol-' + esc(id) + '">' + esc(nameOf(id)) + '</label>';
          html += '<input id="vol-' + esc(id) + '" type="range" min="0" max="100" step="1" value="' + v + '" data-vol="' + esc(id) + '">';
          html += '<output>' + v + '</output></div>';
        });
      }
      html += '</div>';
    });

    $('rooms').innerHTML = html;
    $('roomsEmpty').hidden = state.players.length > 0;
    $('roomChipName').textContent = state.current ? nameOf(state.current) : '-';
  }

  function onRoomsClick(e) {
    var btn = e.target.closest('[data-cmd]');
    if (btn) {
      var id = btn.getAttribute('data-id');
      var cmd = btn.getAttribute('data-cmd');
      var st = state.status[id] || {};
      if (cmd === 'toggle') { act(id, st.mode === 'play' ? ['pause', '1'] : (st.mode === 'pause' ? ['pause', '0'] : ['play'])); }
      if (cmd === 'next') { act(id, ['playlist', 'index', '+1']); }
      if (cmd === 'prev') { act(id, ['playlist', 'index', '-1']); }
      if (cmd === 'group') { openGroupSheet(id); }
      return;
    }
    var ex = e.target.closest('[data-expand]');
    if (ex) {
      var m = ex.getAttribute('data-expand');
      state.expanded[m] = !state.expanded[m];
      renderRooms();
      return;
    }
    var sel = e.target.closest('[data-select]');
    if (sel) { setCurrent(sel.getAttribute('data-select')); }
  }
  function onRoomsInput(e) {
    if (!e.target.getAttribute('data-vol')) { return; }
    e.target.nextElementSibling.textContent = e.target.value;
  }
  function onRoomsChange(e) {
    var id = e.target.getAttribute('data-vol');
    if (!id) { return; }
    act(id, ['mixer', 'volume', String(e.target.value)]);
    e.target.blur();
  }
  function setCurrent(id) {
    state.current = id;
    store('hr.room', id);
    renderRooms();
    toast('Music and Spotify will play in ' + nameOf(id));
  }
  function setCompact(on) {
    state.compact = on;
    state.expanded = {};
    store('hr.compact', on ? '1' : '0');
    $('compactBtn').setAttribute('aria-pressed', on ? 'true' : 'false');
    renderRooms();
  }

  function openGroupSheet(masterId) {
    var g = groups().filter(function (x) { return x.master === masterId; })[0] || { members: [masterId] };
    var html = '<p class="now">Tick the rooms that should play the same music as <b>' + esc(nameOf(masterId)) + '</b>, in sync.</p>';
    state.players.forEach(function (p) {
      if (p.id === masterId) { return; }
      var on = g.members.indexOf(p.id) >= 0;
      html += '<label class="check"><input type="checkbox" value="' + esc(p.id) + '"' + (on ? ' checked' : '') + '> ' + esc(p.name) + '</label>';
    });
    html += '<div class="actions"><button class="btn" type="button" id="grpAll">All rooms</button>';
    html += '<button class="btn primary" type="button" id="grpApply">Done</button></div>';
    openSheet('Play together', html);

    $('grpAll').onclick = function () {
      Array.prototype.forEach.call($('sheetBody').querySelectorAll('input[type=checkbox]'), function (c) { c.checked = true; });
    };
    $('grpApply').onclick = function () {
      var jobs = [];
      Array.prototype.forEach.call($('sheetBody').querySelectorAll('input[type=checkbox]'), function (c) {
        var was = g.members.indexOf(c.value) >= 0;
        if (c.checked && !was) { jobs.push(rpc(masterId, ['sync', c.value])); }
        if (!c.checked && was) { jobs.push(rpc(c.value, ['sync', '-'])); }
      });
      closeSheet();
      Promise.all(jobs).then(function () { setTimeout(refresh, 500); })
        .catch(function (e) { toast('Could not change rooms: ' + e.message, true); });
    };
  }

  // ---- House setting: keep the music going ---------------------------------
  // LMS's "Don't Stop The Music" is a per-room setting. The remote keeps one house-wide choice
  // on the server and applies it to every room, including rooms added later.

  function keepOptions() {
    var any = state.current || (state.players[0] && state.players[0].id);
    if (!any) { return Promise.resolve([]); }
    return rpc(any, ['dontstopthemusicsetting']).then(function (r) {
      return (r.item_loop || []).map(function (it) {
        var cmd = it.actions && it.actions['do'] && it.actions['do'].cmd;
        return { value: cmd ? String(cmd[2]) : '0', label: it.text };
      });
    });
  }

  function loadKeepSetting() {
    return rpc('', ['pref', HOUSE_PREF, '?']).then(function (r) {
      var v = r._p2;
      state.keep.value = (v === undefined || v === null || v === '') ? null : String(v);
      if (state.keep.value === null) { renderKeepNote(); return; }
      return keepOptions().then(function (opts) {
        var o = opts.filter(function (x) { return x.value === state.keep.value; })[0];
        state.keep.label = o ? o.label : '';
        renderKeepNote();
      });
    }).catch(function () { /* setting is optional */ });
  }

  function renderKeepNote() {
    var el = $('keepGoingNote');
    if (state.keep.value === null) { el.textContent = ''; return; }
    el.textContent = state.keep.value === '0' ? 'Keep the music going: off' : 'Keep the music going: ' + (state.keep.label || 'on');
  }

  // Make every connected room match the house setting.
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
    })).catch(function (e) { toast('Could not update rooms: ' + e.message, true); });
  }

  function openSettings() {
    openSheet('House settings', '<p class="empty">Loading&hellip;</p>');
    keepOptions().then(function (opts) {
      var current = state.keep.value;
      var html = '<div class="section-title">Keep the music going</div>';
      html += '<p class="hint">When the music in a room runs out, keep playing similar music. Applies to every room, including rooms added later.</p>';
      if (!opts.length) {
        html += '<p class="empty">No rooms are connected, so the choices can\'t be loaded.</p>';
      }
      opts.forEach(function (o) {
        html += '<label class="radio"><input type="radio" name="keep" value="' + esc(o.value) + '"' + (o.value === current ? ' checked' : '') + '> ' + esc(o.value === '0' ? 'Off' : o.label) + '</label>';
      });
      html += '<div class="actions"><button class="btn primary" type="button" id="keepSave">Save</button></div>';
      $('sheetBody').innerHTML = html;
      $('keepSave').onclick = function () {
        var sel = $('sheetBody').querySelector('input[name=keep]:checked');
        if (!sel) { closeSheet(); return; }
        var o = opts.filter(function (x) { return x.value === sel.value; })[0];
        state.keep.value = sel.value;
        state.keep.label = o ? o.label : '';
        closeSheet();
        rpc('', ['pref', HOUSE_PREF, sel.value])
          .then(function () { return enforceKeep(true); })
          .then(function () { renderKeepNote(); toast(sel.value === '0' ? 'Keep the music going is off in every room' : 'Every room will keep the music going'); })
          .catch(function (e) { toast('Could not save: ' + e.message, true); });
      };
    }).catch(function (e) { $('sheetBody').innerHTML = '<p class="empty">Could not load: ' + esc(e.message) + '</p>'; });
  }

  // ---- Sheet ------------------------------------------------------------
  function openSheet(title, html) {
    $('sheetTitle').textContent = title;
    $('sheetBody').innerHTML = html;
    $('sheet').hidden = false;
  }
  function closeSheet() { $('sheet').hidden = true; $('sheetBody').innerHTML = ''; }

  // ---- Shared list helpers ------------------------------------------------
  function needRoom() {
    if (state.current) { return true; }
    toast('Pick a room first: tap a room on the Rooms tab.', true);
    return false;
  }
  function playIn(cmd, label) {
    if (!needRoom()) { return; }
    act(state.current, cmd, label + ' in ' + nameOf(state.current));
  }
  function row(attrs, title, sub, thumb, go, extraClass, num) {
    return '<li><button type="button" class="row' + (extraClass ? ' ' + extraClass : '') + '" ' + attrs + '>' +
      (num !== undefined ? '<span class="num">' + esc(num) + '</span>' : '') +
      (thumb !== undefined ? (thumb ? '<img class="thumb" loading="lazy" alt="" src="' + esc(thumb) + '">' : '<span class="thumb"></span>') : '') +
      '<span class="label"><div>' + esc(title) + '</div>' + (sub ? '<div class="sub">' + esc(sub) + '</div>' : '') + '</span>' +
      (go ? '<span class="go">&rsaquo;</span>' : '') + '</button></li>';
  }
  function loading(el) { el.innerHTML = '<p class="empty">Loading&hellip;</p>'; }
  function failed(el, e) { el.innerHTML = '<p class="empty">Could not load: ' + esc(e.message) + '</p>'; }

  // ---- My Music (your own MP3s only) -------------------------------------
  // Spotty can import Spotify albums/playlists into the LMS library; they are filtered out here
  // (artists: LMS leaves online-only artists out by default; albums: extid; playlists/songs: url).

  function setLetters(items, keyField) {
    var bar = $('letters');
    if (!items) { bar.hidden = true; $('view-music').classList.remove('has-letters'); return; }
    var seen = {}, html = '';
    items.forEach(function (it) {
      var k = (it[keyField] || '#').toUpperCase();
      if (!/[A-Z]/.test(k)) { k = '#'; }
      if (!seen[k]) { seen[k] = true; html += '<button type="button" data-letter="' + esc(k) + '">' + esc(k) + '</button>'; }
    });
    bar.innerHTML = html;
    bar.hidden = false;
    $('view-music').classList.add('has-letters');
  }
  function letterOf(it, keyField) {
    var k = (it[keyField] || '#').toUpperCase();
    return /[A-Z]/.test(k) ? k : '#';
  }

  function musicPush(page) { state.musicStack.push(page); renderMusic(); }
  function musicBack() { state.musicStack.pop(); renderMusic(); }

  function backBar(title) {
    return '<div class="crumbs"><button type="button" data-back="1">&lsaquo; Back</button></div>' +
      (title ? '<div class="page-title">' + esc(title) + '</div>' : '');
  }

  function renderMusic() {
    var page = state.musicStack[state.musicStack.length - 1];
    $('musicModes').hidden = !!page;
    setLetters(null);
    window.scrollTo(0, 0);
    if (!page) { return showMode(state.musicMode); }
    if (page.type === 'artist') { return showArtist(page); }
    if (page.type === 'songs') { return showSongs(page); }
    if (page.type === 'search') { return showSearch(page); }
  }

  function showMode(mode) {
    state.musicMode = mode;
    Array.prototype.forEach.call($('musicModes').querySelectorAll('button'), function (b) { b.classList.toggle('active', b.dataset.mode === mode); });
    if (mode === 'artists') { return listArtists(); }
    if (mode === 'albums') { return listAlbums(); }
    return listPlaylists();
  }

  function cached(key, loader) {
    if (state.cache[key]) { return Promise.resolve(state.cache[key]); }
    return loader().then(function (v) { state.cache[key] = v; return v; });
  }

  function listArtists() {
    var el = $('musicBody'); loading(el);
    cached('artists', function () {
      return rpc('', ['artists', 0, BIG, 'tags:s']).then(function (r) { return r.artists_loop || []; });
    }).then(function (artists) {
      if (state.musicStack.length || state.musicMode !== 'artists') { return; }
      var html = '<ul class="list">', last = null;
      artists.forEach(function (a) {
        var L = letterOf(a, 'textkey');
        html += row('data-artist="' + esc(a.id) + '" data-name="' + esc(a.artist) + '"' + (L !== last ? ' data-anchor="' + esc(L) + '"' : ''), a.artist, '', undefined, true);
        last = L;
      });
      el.innerHTML = html + '</ul>' + (artists.length ? '' : '<p class="empty">No artists found.</p>');
      setLetters(artists, 'textkey');
    }).catch(function (e) { failed(el, e); });
  }

  function listAlbums() {
    var el = $('musicBody'); loading(el);
    cached('albums', function () {
      return rpc('', ['albums', 0, BIG, 'tags:lajsE', 'sort:album']).then(function (r) {
        return (r.albums_loop || []).filter(function (a) { return !isSpotify(a.extid); });
      });
    }).then(function (albums) {
      if (state.musicStack.length || state.musicMode !== 'albums') { return; }
      var html = '<ul class="list">', last = null;
      albums.forEach(function (a) {
        var L = letterOf(a, 'textkey');
        html += row('data-album="' + esc(a.id) + '" data-name="' + esc(a.album) + '"' + (L !== last ? ' data-anchor="' + esc(L) + '"' : ''), a.album, a.artist || '', cover(a.artwork_track_id, 100), true);
        last = L;
      });
      el.innerHTML = html + '</ul>' + (albums.length ? '' : '<p class="empty">No albums found.</p>');
      setLetters(albums, 'textkey');
    }).catch(function (e) { failed(el, e); });
  }

  function listPlaylists() {
    var el = $('musicBody'); loading(el);
    Promise.all([rpc('', ['playlists', 0, 500, 'tags:u']), rpc('', ['favorites', 'items', 0, 200])]).then(function (r) {
      if (state.musicStack.length || state.musicMode !== 'playlists') { return; }
      var lists = (r[0].playlists_loop || []).filter(function (p) { return !isSpotify(p.url); });
      var favs = (r[1].loop_loop || []).filter(function (f) { return f.isaudio; });
      var html = '<div class="section-title">Your playlists</div>';
      if (lists.length) {
        html += '<ul class="list">';
        lists.forEach(function (p) { html += row('data-playlist="' + esc(p.id) + '" data-name="' + esc(p.playlist) + '"', p.playlist, 'Tap to play', undefined, false); });
        html += '</ul>';
      } else {
        html += '<p class="empty">No playlists of your own yet. Your iTunes playlists will show up here once they are brought over. Spotify playlists are on the Spotify tab.</p>';
      }
      if (favs.length) {
        html += '<div class="section-title">Favorites</div><ul class="list">';
        favs.forEach(function (f) { html += row('data-fav="' + esc(f.id) + '" data-name="' + esc(f.name) + '"', f.name, 'Tap to play', f.image ? imgUrl(f.image) : '', false); });
        html += '</ul>';
      }
      el.innerHTML = html;
    }).catch(function (e) { failed(el, e); });
  }

  function showArtist(page) {
    var el = $('musicBody'); loading(el);
    rpc('', ['albums', 0, 500, 'artist_id:' + page.id, 'tags:ljyE', 'sort:yearalbum']).then(function (r) {
      var albums = (r.albums_loop || []).filter(function (a) { return !isSpotify(a.extid); });
      var html = backBar(page.name);
      html += '<div class="btn-row"><button class="btn primary" type="button" data-playartist="' + esc(page.id) + '">Play all</button>' +
        '<button class="btn" type="button" data-shuffleartist="' + esc(page.id) + '">Shuffle</button></div>';
      html += '<ul class="list">' + row('data-artistsongs="' + esc(page.id) + '"', 'All songs by ' + page.name, 'Scroll through every song', undefined, true, 'action') + '</ul>';
      html += '<div class="section-title">Albums</div><ul class="list">';
      albums.forEach(function (a) {
        html += row('data-album="' + esc(a.id) + '" data-name="' + esc(a.album) + '"', a.album, a.year ? String(a.year) : '', cover(a.artwork_track_id, 100), true);
      });
      el.innerHTML = html + '</ul>';
    }).catch(function (e) { failed(el, e); });
  }

  // A scrollable song list; tapping a song plays the whole list from that song.
  function showSongs(page) {
    var el = $('musicBody'); loading(el);
    rpc('', ['titles', 0, 2000].concat(page.query, ['tags:alu'])).then(function (r) {
      var songs = (r.titles_loop || []).filter(function (t) { return !isSpotify(t.url); });
      page.ids = songs.map(function (t) { return t.id; });
      var html = backBar(page.title);
      if (songs.length) {
        html += '<div class="btn-row"><button class="btn primary" type="button" data-songsplay="0">Play all</button>' +
          '<button class="btn" type="button" data-songsshuffle="1">Shuffle</button></div>';
      }
      html += '<ul class="list">';
      songs.forEach(function (t, i) {
        html += row('data-songsplay="' + i + '"', t.title, [t.artist, t.album].filter(Boolean).join(' · '), undefined, false);
      });
      el.innerHTML = html + '</ul>' + (songs.length ? '' : '<p class="empty">No songs found.</p>');
    }).catch(function (e) { failed(el, e); });
  }

  function playSongList(index, shuffle) {
    var page = state.musicStack[state.musicStack.length - 1];
    if (!page || !page.ids || !page.ids.length || !needRoom()) { return; }
    var room = state.current;
    rpc(room, ['playlistcontrol', 'cmd:load', 'track_id:' + page.ids.join(','), 'play_index:' + index]).then(function () {
      if (shuffle) { return rpc(room, ['playlist', 'shuffle', 1]); }
      return rpc(room, ['playlist', 'shuffle', 0]);
    }).then(function () { toast('Playing in ' + nameOf(room)); setTimeout(refresh, 400); })
      .catch(function (e) { toast('Could not play: ' + e.message, true); });
  }

  function showSearch(page) {
    var el = $('musicBody'); loading(el);
    var term = page.term;
    Promise.all([
      rpc('', ['artists', 0, 30, 'search:' + term]),
      rpc('', ['albums', 0, 30, 'search:' + term, 'tags:lajE']),
      rpc('', ['titles', 0, 200, 'search:' + term, 'tags:alu', 'sort:title'])
    ]).then(function (r) {
      var artists = r[0].artists_loop || [];
      var albums = (r[1].albums_loop || []).filter(function (a) { return !isSpotify(a.extid); });
      var songs = (r[2].titles_loop || []).filter(function (t) { return !isSpotify(t.url); });
      page.ids = songs.map(function (t) { return t.id; });
      var html = backBar('Results for “' + term + '”');
      if (artists.length) {
        html += '<div class="section-title">Artists</div><ul class="list">';
        artists.forEach(function (a) { html += row('data-artist="' + esc(a.id) + '" data-name="' + esc(a.artist) + '"', a.artist, '', undefined, true); });
        html += '</ul>';
      }
      if (albums.length) {
        html += '<div class="section-title">Albums</div><ul class="list">';
        albums.forEach(function (a) { html += row('data-album="' + esc(a.id) + '" data-name="' + esc(a.album) + '"', a.album, a.artist || '', cover(a.artwork_track_id, 100), true); });
        html += '</ul>';
      }
      if (songs.length) {
        html += '<div class="section-title">Songs</div><ul class="list">';
        songs.forEach(function (t, i) { html += row('data-songsplay="' + i + '"', t.title, [t.artist, t.album].filter(Boolean).join(' · '), undefined, false); });
        html += '</ul>';
      }
      el.innerHTML = html + (artists.length || albums.length || songs.length ? '' : '<p class="empty">Nothing in your music matches “' + esc(term) + '”.</p>');
    }).catch(function (e) { failed(el, e); });
  }

  function showAlbum(id, name) {
    rpc('', ['titles', 0, 300, 'album_id:' + id, 'tags:ta', 'sort:tracknum']).then(function (r) {
      var html = '<div class="actions">' +
        '<button class="btn primary" type="button" data-albumcmd="load" data-id="' + esc(id) + '">Play</button>' +
        '<button class="btn" type="button" data-albumcmd="add" data-id="' + esc(id) + '">Add to queue</button></div>';
      html += '<ul class="list">';
      (r.titles_loop || []).forEach(function (t, i) {
        html += row('data-albumtrack="' + i + '" data-id="' + esc(id) + '"', t.title, t.artist || '', undefined, false, '', i + 1);
      });
      html += '</ul>';
      openSheet(name, html);
    }).catch(function (e) { toast('Could not load album: ' + e.message, true); });
  }

  function onMusicClick(e) {
    var b = e.target.closest('button');
    if (!b) { return; }
    var d = b.dataset;
    if (d.back) { return musicBack(); }
    if (d.artist) { return musicPush({ type: 'artist', id: d.artist, name: d.name }); }
    if (d.artistsongs) {
      var cur = state.musicStack[state.musicStack.length - 1];
      return musicPush({ type: 'songs', title: 'All songs by ' + (cur ? cur.name : ''), query: ['artist_id:' + d.artistsongs, 'sort:albumtrack'] });
    }
    if (d.album) { return showAlbum(d.album, d.name); }
    if (d.playartist) { return playIn(['playlistcontrol', 'cmd:load', 'artist_id:' + d.playartist], 'Playing'); }
    if (d.shuffleartist) {
      if (!needRoom()) { return; }
      var room = state.current;
      return rpc(room, ['playlistcontrol', 'cmd:load', 'artist_id:' + d.shuffleartist])
        .then(function () { return rpc(room, ['playlist', 'shuffle', 1]); })
        .then(function () { toast('Shuffling in ' + nameOf(room)); setTimeout(refresh, 400); })
        .catch(function (err) { toast('Could not play: ' + err.message, true); });
    }
    if (d.songsplay !== undefined) { return playSongList(Number(d.songsplay), false); }
    if (d.songsshuffle) { return playSongList(0, true); }
    if (d.playlist) { return playIn(['playlistcontrol', 'cmd:load', 'playlist_id:' + d.playlist], 'Playing ' + d.name); }
    if (d.fav) { return playIn(['favorites', 'playlist', 'play', 'item_id:' + d.fav], 'Playing ' + d.name); }
  }

  function onLettersClick(e) {
    var b = e.target.closest('button[data-letter]');
    if (!b) { return; }
    var target = $('musicBody').querySelector('[data-anchor="' + b.dataset.letter + '"]');
    if (target) { window.scrollTo(0, target.getBoundingClientRect().top + window.scrollY - 70); }
  }

  function onSheetClick(e) {
    var b = e.target.closest('button');
    if (!b) { return; }
    var d = b.dataset;
    if (d.albumcmd) {
      if (!needRoom()) { return; }
      act(state.current, ['playlistcontrol', 'cmd:' + d.albumcmd, 'album_id:' + d.id], (d.albumcmd === 'load' ? 'Playing' : 'Added') + ' in ' + nameOf(state.current));
      closeSheet();
      return;
    }
    if (d.albumtrack !== undefined) {
      if (!needRoom()) { return; }
      act(state.current, ['playlistcontrol', 'cmd:load', 'album_id:' + d.id, 'play_index:' + d.albumtrack], 'Playing in ' + nameOf(state.current));
      closeSheet();
    }
  }

  // ---- Spotify (through the Spotty plugin), music only ---------------------
  function currentSearch() {
    var last = state.spotifyPath[state.spotifyPath.length - 1];
    return last && last.search ? last.search : null;
  }

  function showSpotify(itemId, search) {
    var extra = [];
    if (itemId) { extra.push('item_id:' + itemId); }
    if (search) { extra.push('search:' + search); }
    $('spotifyBody').innerHTML = '<p class="empty">Loading&hellip;</p>';
    renderCrumbs();
    if (!state.current) { $('spotifyBody').innerHTML = '<p class="empty">Pick a room on the Rooms tab first.</p>'; return; }
    rpc(state.current, ['spotty', 'items', 0, 300].concat(extra)).then(function (r) {
      var items = (r.loop_loop || []).filter(function (it) { return !SPOTIFY_HIDE.test(it.name || it.title || ''); });
      var atTop = !itemId;
      if (!items.length) {
        $('spotifyBody').innerHTML = '<p class="empty">' + esc(r.title || 'Nothing here. If Spotify is not signed in, check the Spotty settings in LMS.') + '</p>';
        return;
      }
      var html = '';
      // Put search first and big at the top level
      items.filter(function (it) { return it.type === 'search'; }).forEach(function (it) {
        html += '<form class="search" data-spsearch="' + esc(it.id) + '"><input type="search" placeholder="Search Spotify: artists, albums, songs" enterkeyhint="search"></form>';
      });
      html += '<ul class="list">';
      items.forEach(function (it) {
        if (it.type === 'search') { return; }
        var name = it.name || it.title || '';
        if (atTop && SPOTIFY_RENAME[name]) { name = SPOTIFY_RENAME[name]; }
        var opens = it.hasitems && !it.isaudio;
        var actionLike = /^(follow artist|add album to library)/i.test(name);
        if (it.type === 'text' || it.type === 'textarea') {
          html += '<li><p class="now" style="padding:10px 4px">' + esc(name) + '</p></li>';
          return;
        }
        html += row('data-sp="' + esc(it.id) + '" data-name="' + esc(name) + '" data-opens="' + (opens || actionLike ? 1 : 0) + '" data-audio="' + (it.isaudio ? 1 : 0) + '"',
          name, it.isaudio ? 'Tap to play' : '', actionLike ? undefined : (it.image ? imgUrl(it.image) : ''), opens && !actionLike, actionLike ? 'action' : '');
        if (it.isaudio && it.hasitems) {
          html += '<li><button type="button" class="row" data-sp="' + esc(it.id) + '" data-name="' + esc(name) + '" data-opens="1"><span class="label"><div class="sub">Show songs in ' + esc(name) + '</div></span><span class="go">&rsaquo;</span></button></li>';
        }
      });
      html += '</ul>';
      $('spotifyBody').innerHTML = html;
    }).catch(function (e) { $('spotifyBody').innerHTML = '<p class="empty">Could not load Spotify: ' + esc(e.message) + '</p>'; });
  }

  function renderCrumbs() {
    var html = '<button type="button" data-crumb="-1">Spotify</button>';
    state.spotifyPath.forEach(function (c, i) { html += '<button type="button" data-crumb="' + i + '">' + esc(c.name) + '</button>'; });
    $('spotifyBar').innerHTML = html;
  }

  function onSpotifyClick(e) {
    var b = e.target.closest('button');
    if (!b) { return; }
    var d = b.dataset;
    if (!d.sp) { return; }
    var search = currentSearch();
    if (d.opens === '1') {
      state.spotifyPath.push({ id: d.sp, name: d.name, search: search });
      showSpotify(d.sp, search);
    } else if (d.audio === '1') {
      var cmd = ['spotty', 'playlist', 'play', 'item_id:' + d.sp];
      if (search) { cmd.push('search:' + search); }
      playIn(cmd, 'Playing ' + d.name);
    }
  }
  function onCrumbClick(e) {
    var b = e.target.closest('button[data-crumb]');
    if (!b) { return; }
    var i = Number(b.dataset.crumb);
    state.spotifyPath = state.spotifyPath.slice(0, i + 1);
    var last = state.spotifyPath[state.spotifyPath.length - 1];
    showSpotify(last ? last.id : null, last ? last.search : null);
  }
  function onSpotifySubmit(e) {
    var f = e.target.closest('form[data-spsearch]');
    if (!f) { return; }
    e.preventDefault();
    var term = f.querySelector('input').value.trim();
    if (!term) { return; }
    f.querySelector('input').blur();
    state.spotifyPath = [{ id: f.dataset.spsearch, name: '“' + term + '”', search: term }];
    showSpotify(f.dataset.spsearch, term);
  }

  // ---- Tabs / refresh / start ---------------------------------------------
  function showView(name) {
    state.view = name;
    Array.prototype.forEach.call(document.querySelectorAll('.view'), function (v) { v.classList.toggle('active', v.id === 'view-' + name); });
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) { b.classList.toggle('active', b.dataset.view === name); });
    $('letters').hidden = true;
    if (name === 'music') { renderMusic(); }
    if (name === 'spotify' && !$('spotifyBody').innerHTML) { state.spotifyPath = []; showSpotify(null); }
    window.scrollTo(0, 0);
  }

  function refresh() {
    return rpc('', ['serverstatus', 0, 99]).then(function (ss) {
      var players = (ss.players_loop || []).filter(function (p) { return Number(p.connected) === 1; })
        .map(function (p) { return { id: p.playerid, name: p.name }; })
        .sort(function (a, b) { return a.name.localeCompare(b.name); });
      state.players = players;
      return Promise.all(players.map(function (p) {
        return rpc(p.id, ['status', '-', 1, 'tags:al']).then(function (st) { state.status[p.id] = st; });
      }));
    }).then(function () {
      var ids = state.players.map(function (p) { return p.id; });
      if (!state.current || ids.indexOf(state.current) < 0) {
        var saved = store('hr.room');
        state.current = ids.indexOf(saved) >= 0 ? saved : (ids[0] || null);
      }
      renderRooms();
      enforceKeep(false);
    }).catch(function (e) { toast('Could not reach the music server: ' + e.message, true); });
  }

  function start() {
    state.compact = store('hr.compact') === '1';
    $('compactBtn').setAttribute('aria-pressed', state.compact ? 'true' : 'false');

    $('rooms').addEventListener('click', onRoomsClick);
    $('rooms').addEventListener('input', onRoomsInput);
    $('rooms').addEventListener('change', onRoomsChange);
    $('musicBody').addEventListener('click', onMusicClick);
    $('letters').addEventListener('click', onLettersClick);
    $('musicModes').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-mode]');
      if (b) { state.musicStack = []; showMode(b.dataset.mode); }
    });
    $('sheetBody').addEventListener('click', onSheetClick);
    $('spotifyBody').addEventListener('click', onSpotifyClick);
    $('spotifyBody').addEventListener('submit', onSpotifySubmit);
    $('spotifyBar').addEventListener('click', onCrumbClick);
    $('sheetClose').addEventListener('click', closeSheet);
    $('sheet').addEventListener('click', function (e) { if (e.target === $('sheet')) { closeSheet(); } });
    $('compactBtn').addEventListener('click', function () { setCompact(!state.compact); });
    $('roomChip').addEventListener('click', function () { showView('rooms'); toast('Tap a room to choose where music plays.'); });
    $('musicSearch').addEventListener('submit', function (e) {
      e.preventDefault();
      var q = $('musicQuery').value.trim();
      $('musicQuery').blur();
      if (!q) { state.musicStack = []; return renderMusic(); }
      state.musicStack = [{ type: 'search', term: q }];
      renderMusic();
    });
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) {
      b.addEventListener('click', function () { showView(b.dataset.view); });
    });

    $('settingsBtn').addEventListener('click', openSettings);

    // rooms first (the setting's labels come from a room), then the house setting
    refresh().then(loadKeepSetting).then(function () { return enforceKeep(true); });
    setInterval(function () { if (!document.hidden) { refresh(); } }, POLL_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { refresh(); } });
  }

  // remote.js is added by the loader after the page has loaded, so start right away if ready.
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', start); } else { start(); }
})();
