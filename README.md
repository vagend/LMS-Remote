# Home Music remote

A phone remote for Lyrion Music Server (LMS), installed as an LMS add-on.

- **Rooms:** every room at a glance: what's playing, pause, mute and volume per room, and Stop everything.
- **Play to:** pick rooms, not groups. **Single** plays to one room (it leaves any group it was in; the rest keep playing);
  **Multi** lets you tick several, or tap a saved set (Downstairs, ...) or All rooms, then Done. Saved sets live on the LMS server,
  so both phones see the same ones. If music is playing where you are, **Move what's playing** takes it to the rooms you pick.
  Tapping a room on **Rooms** switches you to that room and whatever it's playing. The remote asks before taking a room away from other music.
- **Rooms shown:** hide players you never use (TVs and other UPnP/DLNA devices), house-wide.
- **My Music:** search as you type (artists, albums, songs), recent searches, Artists (bands only, or everyone) and Albums A to Z with a letter bar (drag on it: a bubble shows the letter, release to jump),
  Genres & moods (hide genres you don't want, house-wide) and Decades with "Play a mix", Most played, Something different, playlists and favorites.
- **Playlists:** tap one to open its songs: Play, Shuffle, Play next, Add to queue, or tap a song to play the playlist from there.
  Long lists get a find-as-you-type box; All playlists has the A to Z bar. Same for Spotify playlists and albums.
- **Spotify:** music only (no podcasts), through the Spotty plugin; search Spotify from the My Music search box.
  **Edit list** on the main Spotify screen and on Genres & Moods hides entries, house-wide.
- **Now playing:** a bar above the tabs; tap it for the full player (cover, seek, shuffle, repeat, volume, the next 10 songs).
- **Queue:** Whole queue in the full player: every song; tap to jump, ✕ to remove, drag ≡ to move, Clear, Save as playlist.
- **Colors:** six schemes including Auto (follows the phone's light/dark setting), saved on each phone.
- **Settings > Keep the music going:** one house-wide choice applied to every room.

## Install (once)

1. In LMS, open **Settings > Manage Plugins**.
2. At the bottom, under **Additional Repositories**, add this address and click **Apply**:
   `https://raw.githubusercontent.com/vagend/LMS-Remote/main/repo.xml`
3. Tick **HomeRemote**, click **Apply**, and restart LMS when asked.
4. On your phone, open `http://<LMS address>:9000/plugins/HomeRemote/html/index.html`,
   then in Safari tap **Share > Add to Home Screen**.

## Updating

LMS tells browsers to keep files in `html/` folders for a week, so `index.html` is only a small loader:
it fetches `version.txt` with a fresh query string and then loads `app.html`, `remote.css` and `remote.js`
with that version. When releasing, bump `version.txt` and `HomeRemote/install.xml`, rebuild the zip, and update
`version`, `url` and `sha` (SHA-1 of the zip) in `repo.xml`.

## How it works

The add-on is only a web page (`HomeRemote/HTML/EN/plugins/HomeRemote/html/`). LMS serves it, and the page talks to
LMS through its JSON-RPC interface (`/jsonrpc.js`). Settings shared by the house are stored as LMS server prefs
(`plugin.homeremote:roomsets`, `plugin.homeremote:hiddenrooms`, `plugin.homeremote:hiddengenres`, `plugin.homeremote:spotifyhidden`, `plugin.homeremote:keepgoing`). No addresses, accounts or passwords are stored in this repository.

## Tools

- `tools/lms-monitor/`: tray icon for stora showing whether LMS is running (green, amber, red), with Restart, Start, Stop and recent problems from `server.log`. See its README.
- `tools/itunes-playlists-to-lms.ps1`: converts iTunes playlists to LMS `.m3u` playlists.
