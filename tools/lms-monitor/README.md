# LMS Monitor (for stora)

A tray icon (bottom right, by the clock) that shows whether Lyrion Music Server is running.

| Dot | Means |
| --- | --- |
| Green | LMS is running and answering. Hover to see how many rooms are connected. |
| Amber | LMS is on but not answering yet. Normal for about a minute after a restart or reboot. After 3 minutes you get a "not answering" pop-up; click it to restart. |
| Red | LMS is stopped. You get a pop-up; click it to start LMS. |

Click the dot for the menu:

- **Open Lyrion**: the LMS web page (settings, Material Skin).
- **Open phone remote**.
- **Updates (Manage Plugins)...**: opens the LMS page where plugin updates (such as the phone remote) are applied. When LMS says updates are waiting, this item turns bold, the tooltip says "updates", and a pop-up appears once; click the pop-up to go straight there. Tick the updates, click **Apply**, then restart LMS when it asks.
- **Restart LMS / Start LMS / Stop LMS**: Windows asks "Do you want to allow this app to make changes?" Click **Yes**. If LMS is stuck, Restart waits 45 seconds and then ends it before starting it again.
- **Recent problems...**: the last 60 error and warning lines from `server.log`, with **Copy all** (to paste to Claude) and **Open full log**.
- **Open log folder**.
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
