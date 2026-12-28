# LMS Monitor (for stora)

A tray icon (bottom right, by the clock) that shows whether Lyrion Music Server is running.

| Dot | Means |
| --- | --- |
| Green | LMS is running and answering. Hover to see how many rooms are connected. |
| Amber | LMS is on but not answering yet. Normal for about a minute after a restart or reboot. After 3 minutes you get a "not answering" pop-up; click it to restart. |
| Red | LMS is stopped. You get a pop-up; click it to start LMS. |
| Grey | You stopped LMS with the monitor. No pop-up; choose **Start LMS** when you want it back. |

Pop-ups (and Windows' notification sound) only come for things you didn't do yourself: LMS stopped or crashed, LMS not answering, LMS running again after that, and updates waiting. When you choose Start, Stop or Restart, only the dot changes. To keep the pop-ups but silence them: **Settings → System → Notifications & actions → Windows PowerShell →** turn off **Play a sound when a notification arrives**.

Click the dot for the menu:

- **Open Lyrion**: the LMS web page (settings, Material Skin).
- **Open phone remote**.
- **Share addresses (QR codes)...**: opens the remote's share page: the phone remote and TV addresses with a QR code each (scan with a phone's camera) and Copy buttons. Remote 2.6.4 or later; on older versions a small Copy window opens instead.
- **Scan music library**: **Look for new and changed music** (after adding or changing files), **Playlists only** (after adding .m3u playlists), or **Clear and rescan everything (slow)** (asks first). Greyed out while LMS is stopped or already scanning; the status line shows *scanning music* until it finishes.
- **TV photos folder...**: pick a folder of photos (folders inside it are included) for the TV screens' slideshow when nothing is playing. The first time, Windows asks for permission once so the TVs can reach port 9010 (home network only). The monitor shares the photos as TV-sized copies (kept in `C:\ProgramData\LMS-Monitor\photo-cache`); `photos.log` there says what it found. Each TV's slideshow is switched on from the phone remote: TV screens, When nothing plays: Photo slideshow, with seconds per photo and the time on or off. JPG, PNG, BMP and GIF photos are shown (not iPhone HEIC).
- **Update this monitor...**: downloads the latest monitor from GitHub. If there's a newer one, it asks, keeps the old one as `LMS-Monitor.ps1.bak`, installs the new one and restarts the monitor. If you're up to date it says so. It only updates the monitor, never LMS or plugins.
- **Updates (Manage Plugins)...**: opens LMS's settings on the **Manage Plugins** tab, where plugin updates are applied (the phone remote is listed as **Home Music Remote**). When LMS says updates are waiting, this item turns bold, the tooltip says "updates", and a pop-up appears once; click the pop-up to go straight there. Tick the updates, click **Apply**, then restart LMS when it asks.
- **Restart LMS / Start LMS / Stop LMS**: Windows asks "Do you want to allow this app to make changes?" Click **Yes**.
  - **Stop LMS** stays stopped: the dot turns grey ("stopped (by you)") until you choose **Start LMS** or stora restarts. (On stora, Windows treats every LMS stop as a crash and would restart it a minute later; the monitor switches Windows' crash restart off just for the stop and puts it back as it was straight after, so real crashes are still covered.)
  - Stop and Restart give LMS up to 2 minutes to stop by itself before ending it.
  - What happened is written to `C:\ProgramData\LMS-Monitor\last-action.log`.
  - Stopping LMS from Windows' Services window instead still brings it back a minute later, so use the monitor.
- **Recent problems...**: the last 60 error and warning lines from `server.log`, with **Copy all** (to paste to Claude) and **Open full log**.
- **Open LMS log folder**.
- **Restart automatically if LMS crashes**: turns on Windows' own restart-on-crash setting for the LMS service (1 minute after a crash). Asks for permission once.
- **Start this monitor when Windows starts**: adds or removes a shortcut in your Startup folder.

## Set up (once, on stora)

1. Download these two files into one folder, for example `C:\LMS-Monitor`:
   - `https://raw.githubusercontent.com/vagend/LMS-Remote/main/tools/lms-monitor/LMS-Monitor.ps1`
   - `https://raw.githubusercontent.com/vagend/LMS-Remote/main/tools/lms-monitor/LMS-Monitor.vbs`

   In the browser, right-click the page and choose **Save as**. Check the names don't end in `.txt`.
2. Double-click **LMS-Monitor.vbs**. A dot appears by the clock (it may be hidden under the **^** arrow; drag it onto the taskbar to keep it visible).
3. Click the dot and tick **Start this monitor when Windows starts**.
4. Optional: tick **Restart automatically if LMS crashes**.

If nothing appears, run this in PowerShell to see the error:
`powershell -NoProfile -ExecutionPolicy Bypass -File C:\LMS-Monitor\LMS-Monitor.ps1`

## Logs

**Monitor logs** in the menu opens the monitor's own logs in Notepad: **TV photos log**, **Recently played log**, **Restart / start / stop log**, or **Open the folder** (`C:\ProgramData\LMS-Monitor`, a hidden folder you won't find by browsing). **Open LMS log folder** shows LMS's own `server.log`.
