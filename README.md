# Home Music remote

A simple phone remote for Lyrion Music Server (LMS), installed as an LMS add-on.

- **Rooms:** every room on one screen, with what's playing, play/pause, skip and volume.
- **Group:** tick rooms to play the same music in sync; untick to split them again.
- **My Music:** search artists, albums and songs; open an artist or album; play your LMS favorites and playlists.
- **Spotify:** browse and search Spotify through the Spotty plugin (needs Spotty signed in).
- **Settings → Keep the music going:** one house-wide choice (off, or a source such as Spotify recommendations or Random Mix) applied to every room, stored on the LMS server.

Music and Spotify play in the room highlighted in blue. Tap a room's name to choose it.

## Install (once)

1. In LMS, open **Settings → Manage Plugins** (Material: ☰ → Server settings → Plugins).
2. At the bottom, under **Additional Repositories**, add this address and click **Apply**:
   `https://raw.githubusercontent.com/vagend/LMS-Remote/main/repo.xml`
3. Find **HomeRemote** in the plugin list, tick it, click **Apply**, and restart LMS when asked.
4. On your phone, open `http://<LMS address>:9000/plugins/HomeRemote/html/index.html`,
   then in Safari tap **Share → Add to Home Screen**.

## Updating

LMS tells browsers to keep files in `html/` folders for a week, so `index.html` is only a small loader:
it fetches `version.txt` with a fresh query string and then loads `app.html`, `remote.css` and `remote.js`
with that version. When releasing, bump `version.txt` as well as `HomeRemote/install.xml`, rebuild the zip, and update `version`, `url` and `sha`
(SHA-1 of the zip) in `repo.xml`. LMS offers the update under Manage Plugins.

## How it works

The add-on is only a web page (`HomeRemote/HTML/EN/plugins/HomeRemote/`). LMS serves it from its own
web server, and the page talks to LMS through its standard JSON-RPC interface (`/jsonrpc.js`).
No addresses, accounts or passwords are stored in this repository.
