# Home Music remote

> Made for my house, shared as-is, no support.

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
  **Edit playlist**: drag ≡ to reorder, ✕ to remove, Rename, Delete. **Add to playlist…** on album pages and in the full player (or make a new playlist).
  Long lists get a find-as-you-type box; All playlists has the A to Z bar. Same for Spotify playlists and albums.
- **Spotify:** music only (no podcasts), through the Spotty plugin; search Spotify from the My Music search box.
  **Edit list** on the main Spotify screen and on Genres & Moods hides entries, house-wide.
- **Now playing:** a bar above the tabs; tap it for the full player (cover, seek, shuffle (songs or whole albums), repeat, volume, the next 10 songs).
- **Lyrics:** the Lyrics button in the full player. From the music file's lyrics tag, else LRCLIB (lrclib.net, free); timed lyrics highlight the line being sung (tap a line to jump there).
- **Back** returns to where you were in a long list, with the item you opened in the middle of the screen.
- **Queue:** Whole queue in the full player: every song; tap to jump, ✕ to remove, drag ≡ to move, Clear, Save as playlist.
- **Share:** at the bottom of Rooms: the phone remote and TV addresses with a QR code each (scan with another phone's camera), and Share… for Messages or AirDrop. The same page for a computer: `share.html`.
- **Colors:** six schemes including Auto (follows the phone's light/dark setting), saved on each phone.
- **Settings > Keep the music going:** one house-wide choice applied to every room.

## TV screen

A big now-playing screen for a TV: cover, song, progress, and lyrics floating over a blurred cover (or cover only, or lyrics only).

1. On the TCL Google TV, install **BrowseHere** from the Google Play Store (same as for the Recipe Box TV screen).
2. Open `http://<LMS address>:9000/plugins/HomeRemote/html/tv.html` and bookmark it. The first time, the TV adds itself to the remote as **TV 1** (then TV 2, and so on).
3. The TV has no buttons (BrowseHere turns the TV remote's arrows into a pointer). Control it from the phone remote: **Rooms > TV screens** sets each TV's name, which room it shows (or any room that's playing) and **Cover / Lyrics / Lyrics only**. **Identify** shows a TV's name big on that TV. Music itself is played and paused from the phone as usual. `?room=<full room name>` in the address still works when no room is picked on the phone.
4. If the TV's screensaver comes on, make its timeout longer in the TV's settings (Settings > System > Ambient mode or Screen saver).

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
with that version. When releasing, bump `version.txt` and `HomeRemote/install.xml`, rebuild the zip with Python's zipfile (as 2.1.1 and 2.5.2 were; not Info-ZIP `zip`), and update
`version`, `url` and `sha` (SHA-1 of the zip) in `repo.xml`.

## How it works

The add-on is only web pages (`HomeRemote/HTML/EN/plugins/HomeRemote/html/`). LMS serves them, and the page talks to
LMS through its JSON-RPC interface (`/jsonrpc.js`). Settings shared by the house are stored as LMS server prefs
(`plugin.homeremote:roomsets`, `plugin.homeremote:hiddenrooms`, `plugin.homeremote:hiddengenres`, `plugin.homeremote:spotifyhidden`, `plugin.homeremote:keepgoing`). No addresses, accounts or passwords are stored in this repository.

## Tools

- `tools/lms-monitor/`: tray icon for stora showing whether LMS is running (green, amber, red), with Restart, Start, Stop and recent problems from `server.log`. See its README.
- `tools/itunes-playlists-to-lms.ps1`: converts iTunes playlists to LMS `.m3u` playlists.
