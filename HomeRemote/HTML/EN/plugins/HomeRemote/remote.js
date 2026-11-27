/* Home Music remote for Lyrion Music Server.
 * Talks to LMS's JSON-RPC interface on the same server (/jsonrpc.js).
 * Commands used (checked against the LMS source): serverstatus, status, pause, play,
 * playlist index, mixer volume, sync, search, albums, titles, playlistcontrol,
 * playlists, favorites items/playlist, spotty items/playlist.
 */
(function () {
  'use strict';

  var POLL_MS = 2500;
  var state = {
    players: [],        // [{id, name}]
    status: {},         // id -> status result
    current: null,      // player id used for Music / Spotify
    view: 'rooms',
    spotifyPath: []     // [{id, name}] breadcrumb of Spotify items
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

  // ---- Rooms ------------------------------------------------------------
  function groups() {
    // One entry per sync group; ungrouped rooms are a group of one.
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
      var art = title ? '/music/current/cover_150x150.jpg?player=' + encodeURIComponent(g.master) + '&t=' + encodeURIComponent(title) : '';

      html += '<div class="card' + (selected ? ' selected' : '') + '" data-master="' + esc(g.master) + '">';
      html += '<div class="card-head" data-select="' + esc(g.master) + '">';
      html += '<div class="art" style="' + (art ? 'background-image:url(\'' + esc(art) + '\')' : '') + '"></div>';
      html += '<div class="card-text"><div class="room-name">' + esc(names) + '</div>';
      html += '<div class="now">' + (title ? '<b>' + esc(title) + '</b>' + (artist ? ' &middot; ' + esc(artist) : '') : 'Nothing playing') + '</div>';
      html += '<div class="now">' + (playing ? 'Playing' : (st.mode === 'pause' ? 'Paused' : 'Stopped')) + '</div></div></div>';

      html += '<div class="controls">';
      html += '<button class="btn" data-cmd="prev" data-id="' + esc(g.master) + '" aria-label="Previous">&#x23EE;</button>';
      html += '<button class="btn primary" data-cmd="toggle" data-id="' + esc(g.master) + '" aria-label="' + (playing ? 'Pause' : 'Play') + '">' + (playing ? '&#x23F8;' : '&#x25B6;') + '</button>';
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
      html += '</div>';
    });

    $('rooms').innerHTML = html;
    $('roomsEmpty').hidden = state.players.length > 0;
    $('roomChipName').textContent = state.current ? nameOf(state.current) : '-';
  }

  function onRoomsClick(e) {
    var sel = e.target.closest('[data-select]');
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
    if (sel) { setCurrent(sel.getAttribute('data-select')); }
  }

  function onRoomsInput(e) {
    var id = e.target.getAttribute('data-vol');
    if (!id) { return; }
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

  // Group sheet: tick the rooms that should play together with this one.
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
        if (c.checked && !was) { jobs.push(rpc(masterId, ['sync', c.value])); }      // add room to this group
        if (!c.checked && was) { jobs.push(rpc(c.value, ['sync', '-'])); }          // take room out
      });
      closeSheet();
      Promise.all(jobs).then(function () { setTimeout(refresh, 500); })
        .catch(function (e) { toast('Could not change rooms: ' + e.message, true); });
    };
  }

  // ---- Sheet ------------------------------------------------------------
  function openSheet(title, html) {
    $('sheetTitle').textContent = title;
    $('sheetBody').innerHTML = html;
    $('sheet').hidden = false;
  }
  function closeSheet() { $('sheet').hidden = true; $('sheetBody').innerHTML = ''; }

  // ---- My Music ---------------------------------------------------------
  function needRoom() {
    if (state.current) { return true; }
    toast('Pick a room first: tap a room on the Rooms tab.', true);
    return false;
  }

  function row(attrs, title, sub, thumb, go) {
    return '<li><button type="button" class="row" ' + attrs + '>' +
      (thumb !== undefined ? '<span class="thumb" style="' + (thumb ? 'background-image:url(\'' + esc(thumb) + '\')' : '') + '"></span>' : '') +
      '<span class="label"><div>' + esc(title) + '</div>' + (sub ? '<div class="sub">' + esc(sub) + '</div>' : '') + '</span>' +
      (go ? '<span class="go">&rsaquo;</span>' : '') + '</button></li>';
  }

  function showMusicHome() {
    $('musicBody').innerHTML = '<p class="empty">Loading&hellip;</p>';
    Promise.all([
      rpc('', ['favorites', 'items', 0, 100]),
      rpc('', ['playlists', 0, 200])
    ]).then(function (r) {
      var favs = r[0].loop_loop || [];
      var lists = r[1].playlists_loop || [];
      var html = '';
      if (favs.length) {
        html += '<div class="section-title">Favorites</div><ul class="list">';
        favs.forEach(function (f) {
          html += row('data-fav="' + esc(f.id) + '" data-name="' + esc(f.name) + '" data-items="' + (f.hasitems && !f.isaudio ? 1 : 0) + '"', f.name, '', f.image ? imgUrl(f.image) : '', f.hasitems && !f.isaudio);
        });
        html += '</ul>';
      }
      html += '<div class="section-title">Playlists</div>';
      if (lists.length) {
        html += '<ul class="list">';
        lists.forEach(function (p) { html += row('data-playlist="' + esc(p.id) + '" data-name="' + esc(p.playlist) + '"', p.playlist, '', undefined, false); });
        html += '</ul>';
      } else {
        html += '<p class="empty">No playlists yet.</p>';
      }
      $('musicBody').innerHTML = html;
    }).catch(function (e) { $('musicBody').innerHTML = '<p class="empty">Could not load: ' + esc(e.message) + '</p>'; });
  }

  function searchMusic(term) {
    $('musicBody').innerHTML = '<p class="empty">Searching&hellip;</p>';
    rpc('', ['search', 0, 25, 'term:' + term]).then(function (r) {
      var html = '';
      var artists = r.contributors_loop || [], albums = r.albums_loop || [], tracks = r.tracks_loop || [];
      if (artists.length) {
        html += '<div class="section-title">Artists</div><ul class="list">';
        artists.forEach(function (a) { html += row('data-artist="' + esc(a.contributor_id) + '" data-name="' + esc(a.contributor) + '"', a.contributor, '', undefined, true); });
        html += '</ul>';
      }
      if (albums.length) {
        html += '<div class="section-title">Albums</div><ul class="list">';
        albums.forEach(function (a) { html += row('data-album="' + esc(a.album_id) + '" data-name="' + esc(a.album) + '"', a.album, '', undefined, true); });
        html += '</ul>';
      }
      if (tracks.length) {
        html += '<div class="section-title">Songs</div><ul class="list">';
        tracks.forEach(function (t) { html += row('data-track="' + esc(t.track_id) + '" data-name="' + esc(t.track) + '"', t.track, '', undefined, false); });
        html += '</ul>';
      }
      $('musicBody').innerHTML = html || '<p class="empty">Nothing found for &ldquo;' + esc(term) + '&rdquo;.</p>';
    }).catch(function (e) { $('musicBody').innerHTML = '<p class="empty">Could not search: ' + esc(e.message) + '</p>'; });
  }

  function showArtist(id, name) {
    $('musicBody').innerHTML = '<p class="empty">Loading&hellip;</p>';
    rpc('', ['albums', 0, 200, 'artist_id:' + id, 'tags:ljy', 'sort:yearalbum']).then(function (r) {
      var html = '<div class="crumbs"><button type="button" data-back="1">&lsaquo; Back</button></div>';
      html += '<div class="actions"><button class="btn primary" type="button" data-playartist="' + esc(id) + '" data-name="' + esc(name) + '">Play all by ' + esc(name) + '</button></div>';
      html += '<div class="section-title">Albums</div><ul class="list">';
      (r.albums_loop || []).forEach(function (a) {
        var thumb = a.artwork_track_id ? '/music/' + a.artwork_track_id + '/cover_100x100.jpg' : '';
        html += row('data-album="' + esc(a.id) + '" data-name="' + esc(a.album) + '"', a.album, a.year ? String(a.year) : '', thumb, true);
      });
      html += '</ul>';
      $('musicBody').innerHTML = html;
    }).catch(function (e) { $('musicBody').innerHTML = '<p class="empty">Could not load: ' + esc(e.message) + '</p>'; });
  }

  function showAlbum(id, name) {
    rpc('', ['titles', 0, 200, 'album_id:' + id, 'tags:ta', 'sort:tracknum']).then(function (r) {
      var html = '<div class="actions">' +
        '<button class="btn primary" type="button" data-albumcmd="load" data-id="' + esc(id) + '">Play</button>' +
        '<button class="btn" type="button" data-albumcmd="add" data-id="' + esc(id) + '">Add to queue</button></div>';
      html += '<ul class="list">';
      (r.titles_loop || []).forEach(function (t, i) {
        html += row('data-albumtrack="' + i + '" data-id="' + esc(id) + '"', t.title, t.artist || '', undefined, false);
      });
      html += '</ul>';
      openSheet(name, html);
    }).catch(function (e) { toast('Could not load album: ' + e.message, true); });
  }

  function playIn(cmd, label) {
    if (!needRoom()) { return; }
    act(state.current, cmd, label + ' in ' + nameOf(state.current));
  }

  function onMusicClick(e) {
    var b = e.target.closest('button');
    if (!b) { return; }
    var d = b.dataset;
    if (d.back) { var q = $('musicQuery').value.trim(); if (q) { searchMusic(q); } else { showMusicHome(); } return; }
    if (d.artist) { showArtist(d.artist, d.name); return; }
    if (d.album) { showAlbum(d.album, d.name); return; }
    if (d.playartist) { playIn(['playlistcontrol', 'cmd:load', 'artist_id:' + d.playartist], 'Playing ' + d.name); return; }
    if (d.track) { playIn(['playlistcontrol', 'cmd:load', 'track_id:' + d.track], 'Playing ' + d.name); return; }
    if (d.playlist) { playIn(['playlistcontrol', 'cmd:load', 'playlist_id:' + d.playlist], 'Playing ' + d.name); return; }
    if (d.fav) {
      if (d.items === '1') { toast('Open this folder in the Spotify or LMS menus.'); return; }
      playIn(['favorites', 'playlist', 'play', 'item_id:' + d.fav], 'Playing ' + d.name);
    }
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

  // ---- Spotify (through the Spotty plugin) ------------------------------
  function spotifyCmd(extra) {
    var cmd = ['spotty', 'items', 0, 200];
    return cmd.concat(extra || []);
  }

  function showSpotify(itemId, search) {
    var extra = [];
    if (itemId) { extra.push('item_id:' + itemId); }
    if (search) { extra.push('search:' + search); }
    var player = state.current || '';
    $('spotifyBody').innerHTML = '<p class="empty">Loading&hellip;</p>';
    renderCrumbs();
    rpc(player, spotifyCmd(extra)).then(function (r) {
      var items = r.loop_loop || [];
      if (!items.length) {
        $('spotifyBody').innerHTML = '<p class="empty">' + esc(r.title || 'Nothing here. If Spotify is not signed in, check the Spotty settings in LMS.') + '</p>';
        return;
      }
      var html = '<ul class="list">';
      items.forEach(function (it) {
        var name = it.name || it.title || '';
        if (it.type === 'search') {
          html += '<li><form class="search" data-spsearch="' + esc(it.id) + '"><input type="search" placeholder="' + esc(name) + '" enterkeyhint="search"></form></li>';
          return;
        }
        var opens = it.hasitems && !it.isaudio;
        html += row('data-sp="' + esc(it.id) + '" data-name="' + esc(name) + '" data-opens="' + (opens ? 1 : 0) + '" data-audio="' + (it.isaudio ? 1 : 0) + '"',
          name, it.isaudio ? 'Tap to play' : '', it.image ? imgUrl(it.image) : '', opens);
        if (it.isaudio && it.hasitems) {
          // playable folder (album/playlist): also allow opening it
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
    if (d.sp) {
      // Items found through a Spotify search keep needing that search term.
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
  }

  function currentSearch() {
    var last = state.spotifyPath[state.spotifyPath.length - 1];
    return last && last.search ? last.search : null;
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
    state.spotifyPath.push({ id: f.dataset.spsearch, name: '“' + term + '”', search: term });
    showSpotify(f.dataset.spsearch, term);
  }

  // ---- Tabs / refresh / start ---------------------------------------------
  function showView(name) {
    state.view = name;
    Array.prototype.forEach.call(document.querySelectorAll('.view'), function (v) { v.classList.toggle('active', v.id === 'view-' + name); });
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) { b.classList.toggle('active', b.dataset.view === name); });
    if (name === 'music' && !$('musicBody').innerHTML) { showMusicHome(); }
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
    }).catch(function (e) { toast('Could not reach the music server: ' + e.message, true); });
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('rooms').addEventListener('click', onRoomsClick);
    $('rooms').addEventListener('input', onRoomsInput);
    $('rooms').addEventListener('change', onRoomsChange);
    $('musicBody').addEventListener('click', onMusicClick);
    $('sheetBody').addEventListener('click', onSheetClick);
    $('spotifyBody').addEventListener('click', onSpotifyClick);
    $('spotifyBody').addEventListener('submit', onSpotifySubmit);
    $('spotifyBar').addEventListener('click', onCrumbClick);
    $('sheetClose').addEventListener('click', closeSheet);
    $('sheet').addEventListener('click', function (e) { if (e.target === $('sheet')) { closeSheet(); } });
    $('roomChip').addEventListener('click', function () { showView('rooms'); toast('Tap a room to choose where music plays.'); });
    $('musicSearch').addEventListener('submit', function (e) {
      e.preventDefault();
      var q = $('musicQuery').value.trim();
      $('musicQuery').blur();
      if (q) { searchMusic(q); } else { showMusicHome(); }
    });
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) {
      b.addEventListener('click', function () { showView(b.dataset.view); });
    });

    refresh();
    setInterval(function () { if (!document.hidden) { refresh(); } }, POLL_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { refresh(); } });
  });
})();
