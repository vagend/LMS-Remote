# Home Music remote

A phone remote for Lyrion Music Server (LMS), installed as an LMS add-on.

- **Rooms:** every room at a glance: what's playing, pause, mute and volume per room, and Stop everything.
- **Groups:** four saved groups (stored on the LMS server, shared by every phone). Each holds one room or all of them.
- **Play to:** pick a group or a single room; whatever music you choose plays there. Rooms link up in sync automatically,
  and the remote asks before moving a room out of other music.
- **My Music:** search as you type (artists, albums, songs), recent searches, Artists and Albums A to Z with a letter bar (drag on it: a bubble shows the letter, release to jump),
  Genres & moods (hide genres you don't want, house-wide) and Decades with "Play a mix", Most played, Something different, playlists and favorites.
- **Spotify:** music only (no podcasts), through the Spotty plugin; search Spotify from the My Music search box.
- **Now playing:** a bar above the tabs; tap it for the full player (cover, seek, shuffle, repeat, volume, up next).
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
(`plugin.homeremote:groups`, `plugin.homeremote:keepgoing`). No addresses, accounts or passwords are stored in this repository.
