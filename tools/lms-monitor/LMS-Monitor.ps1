<#
  LMS Monitor: a tray icon on stora that shows whether Lyrion Music Server is running.
    Green  = running and answering (tooltip shows how many rooms are connected)
    Amber  = the service is on but the web page isn't answering (normal for a minute after a restart)
    Red    = stopped
  Pop-ups (with Windows' notification sound) only come for things you didn't do yourself: LMS stopped or
  crashed, LMS not answering, LMS running again after that, updates waiting. Your own Start, Stop and Restart
  only change the dot.
  Click the icon for: Open Lyrion, Open phone remote, Restart / Start / Stop LMS, Recent problems,
  Restart automatically if LMS crashes, Start this monitor when Windows starts.

  Start it with LMS-Monitor.vbs (no console window). Restart, Start, Stop and the crash setting
  need administrator rights, so Windows asks "Do you want to allow this app...?" each time: click Yes.
  Written for Windows PowerShell 5.1 (built into Windows 10).
#>
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

# One copy only
$script:mutex = New-Object System.Threading.Mutex($false, 'Local\LMSMonitorTray')
if (-not $script:mutex.WaitOne(0)) { exit }

$Port = 9000
$CheckEverySec = 10
$HungAfterSec = 180
$MonitorVersion = '2027.01.04'   # shown at the bottom of the menu; change with every monitor update
$WebUrl = "http://localhost:$Port/"
# Long addresses only: the remote has no server-side code (no /remote or /tv short addresses) since 2.6.2
$RemoteUrl = "http://localhost:$Port/plugins/HomeRemote/html/index.html"
# This PC's address on the home network, for the addresses phones and TVs use: the IPv4 address of the
# network connection that has a router (default gateway). Give the PC a reserved address in the router so it stays the same.
function Get-LanHost {
  try {
    $ip = Get-NetIPConfiguration -ErrorAction Stop | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } |
      ForEach-Object { $_.IPv4Address } | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' } | Select-Object -First 1
    if ($ip) { return [string]$ip.IPAddress }
  } catch { }
  try {
    $ip = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
      Where-Object { $_.AddressFamily -eq 'InterNetwork' -and $_.ToString() -notmatch '^(127\.|169\.254\.)' } | Select-Object -First 1
    if ($ip) { return $ip.ToString() }
  } catch { }
  return $env:COMPUTERNAME
}
$LanHost = Get-LanHost
$PhoneUrl = "http://${LanHost}:$Port/plugins/HomeRemote/html/index.html"
$TvUrl = "http://${LanHost}:$Port/plugins/HomeRemote/html/tv.html"
# the normal LMS settings screen, opened on its Manage Plugins tab (the bare plugins page has no folding sections)
$PluginsUrl = "http://localhost:$Port/Default/settings/index.html?activePage=SETUP_PLUGINS"
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Launcher = Join-Path $Here 'LMS-Monitor.vbs'
$MonitorUpdateUrl = 'https://raw.githubusercontent.com/vagend/LMS-Remote/main/tools/lms-monitor/LMS-Monitor.ps1'

# ---- Finding LMS ----------------------------------------------------------------------------------
function Find-LmsService {
  Get-Service -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq 'squeezesvc' -or $_.DisplayName -match 'Lyrion|Logitech Media Server|Squeezebox Server' } |
    Select-Object -First 1
}
function Find-LmsLog {
  $candidates = @(
    (Join-Path $env:ProgramData 'Lyrion\Logs\server.log'),
    (Join-Path $env:ProgramData 'Squeezebox\Logs\server.log'),
    (Join-Path $env:ProgramData 'Logitech Media Server\Logs\server.log')
  )
  foreach ($c in $candidates) { if (Test-Path -LiteralPath $c) { return $c } }
  return $null
}

# ---- The check runs in the background so the icon never freezes ------------------------------------
$CheckScript = {
  param($Port)
  $r = @{ Found = $false; Service = 'Missing'; Name = ''; Web = $false; Players = 0; Scanning = $false; Version = ''; NewPlugins = ''; NewVersion = '' }
  $svc = Get-Service -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq 'squeezesvc' -or $_.DisplayName -match 'Lyrion|Logitech Media Server|Squeezebox Server' } |
    Select-Object -First 1
  if ($svc) { $r.Found = $true; $r.Service = [string]$svc.Status; $r.Name = $svc.Name }
  try {
    $body = '{"id":1,"method":"slim.request","params":["",["serverstatus",0,99]]}'
    $res = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/jsonrpc.js" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 5 -UseBasicParsing
    if ($res -and $res.result) {
      $r.Web = $true
      $r.Players = [int]$res.result.'player count'
      $r.Scanning = [bool]$res.result.rescan
      $r.Version = [string]$res.result.version
      $r.NewPlugins = [string]$res.result.newplugins   # set by LMS when plugin updates are waiting
      $r.NewVersion = [string]$res.result.newversion   # set by LMS when a new LMS version is out
    }
  } catch { }
  if ($r.Web) {
    # Recently played: note every song that is playing in any room into LMS pref plugin.homeremote:history
    # (newest first, at most 60). The phone remote shows it. Any trouble here never affects the dot.
    $hlog = Join-Path $env:ProgramData 'LMS-Monitor\recently-played.log'
    function HNote($text) {
      try {
        $d = Split-Path $hlog; if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
        if ((Test-Path $hlog) -and (Get-Item $hlog).Length -gt 200000) { Remove-Item $hlog -Force }
        Add-Content -LiteralPath $hlog -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $text) -Encoding UTF8
      } catch { }
    }
    if (-not (Test-Path $hlog)) { HNote 'Recently played: recording is on' }
    try {
      function Rpc($params) {
        $body = ConvertTo-Json -InputObject @{ id = 1; method = 'slim.request'; params = $params } -Depth 6 -Compress
        $req = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/jsonrpc.js")
        $req.Method = 'POST'; $req.ContentType = 'application/json'; $req.Timeout = 5000
        $bytes = [Text.Encoding]::UTF8.GetBytes($body); $req.ContentLength = $bytes.Length
        $st = $req.GetRequestStream(); $st.Write($bytes, 0, $bytes.Length); $st.Close()
        $resp = $req.GetResponse()
        $sr = New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8)
        $text = $sr.ReadToEnd(); $sr.Close(); $resp.Close()
        return (ConvertFrom-Json $text).result
      }
      $now = [int][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
      $playing = @{}
      $pl = Rpc @('', @('players', '0', '99'))
      $ctxAll = $null
      foreach ($p in @($pl.players_loop)) {
        if (-not $p -or [int]$p.connected -ne 1 -or [int]$p.isplaying -ne 1) { continue }
        $plid = [string]$p.playerid
        $st = Rpc @($plid, @('status', '-', '1', 'tags:alKucde'))
        if ([string]$st.mode -ne 'play') { continue }
        $song = @($st.playlist_loop)[0]
        if (-not $song -or -not $song.url) { continue }
        $tracks = [int]$st.playlist_tracks
        # What was started: an album or playlist is noted as one entry, a single song as the song.
        # 1. an album or playlist the phone remote started (it notes it in pref plugin.homeremote:nowctx),
        #    still the same queue (same number of songs)
        if ($null -eq $ctxAll) {
          $ctxAll = @{}
          try { $c = Rpc @('', @('pref', 'plugin.homeremote:nowctx', '?')); if ($c -and $c._p2) { $o = ConvertFrom-Json ([string]$c._p2); foreach ($pp in $o.PSObject.Properties) { $ctxAll[$pp.Name] = $pp.Value } } } catch { }
        }
        $e = $null
        $cx = $ctxAll[$plid]
        if ($cx -and $cx.uri -and [int]$cx.tracks -eq $tracks -and ($now - [int]$cx.t) -lt 43200) {
          $e = @{ kind = [string]$cx.kind; url = [string]$cx.uri; title = [string]$cx.title; artist = [string]$cx.artist; art = [string]$cx.art; coverid = '';
                  src = [string]$cx.src; play = @('playlist', 'play', [string]$cx.uri, [string]$cx.title) }
        }
        # 2. a saved LMS playlist
        if (-not $e -and $st.playlist_id -and $st.playlist_name) {
          $e = @{ kind = 'playlist'; url = 'playlist:' + [string]$st.playlist_id; title = [string]$st.playlist_name; artist = ''; art = [string]$song.artwork_url; coverid = [string]$song.coverid;
                  src = 'mine'; play = @('playlistcontrol', 'cmd:load', ('playlist_id:' + [string]$st.playlist_id)) }
        }
        # 3. a whole album from the library: every song in the queue is from the same album
        if (-not $e -and $tracks -ge 2 -and $tracks -le 200 -and $song.album_id) {
          $q = Rpc @($plid, @('status', '0', '200', 'tags:e'))
          $ids = @(@($q.playlist_loop) | ForEach-Object { [string]$_.album_id } | Select-Object -Unique)
          if ($ids.Count -eq 1 -and $ids[0]) {
            $e = @{ kind = 'album'; url = 'album:' + $ids[0]; title = [string]$song.album; artist = [string]$song.artist; art = [string]$song.artwork_url; coverid = [string]$song.coverid;
                    src = 'mine'; play = @('playlistcontrol', 'cmd:load', ('album_id:' + $ids[0])) }
          }
        }
        # 4. otherwise the song itself
        if (-not $e) {
          $u = [string]$song.url
          $e = @{ kind = 'song'; url = $u; title = [string]$song.title; artist = [string]$song.artist; album = [string]$song.album; art = [string]$song.artwork_url; coverid = [string]$song.coverid;
                  duration = [double]$song.duration; src = $(if ($u -match '^spotify:') { 'spotify' } else { 'mine' }) }
        }
        $key = $e.url
        if (-not $playing.ContainsKey($key)) { $e.rooms = @(); $e.t = $now; $playing[$key] = $e }
        if ($playing[$key].rooms -notcontains [string]$p.name) { $playing[$key].rooms += [string]$p.name }
      }
      if ($playing.Count -gt 0) {
        $old = @()
        $cur = Rpc @('', @('pref', 'plugin.homeremote:history', '?'))
        # Windows PowerShell 5.1 hands back a JSON list as one item, and the 2026.12.25 monitor saved new songs
        # wrapped around the old list. Flatten whatever is there, so a list saved that way is repaired too.
        function Flat($x) { foreach ($i in $x) { if ($i -is [array]) { Flat $i } elseif ($i -and ($i.url -is [string]) -and $i.url) { $i } } }
        if ($cur -and $cur._p2) { try { $parsed = ConvertFrom-Json ([string]$cur._p2); $old = @(Flat $parsed | Sort-Object { [int]$_.t } -Descending) } catch { $old = @() } }
        $changed = $false
        $list = New-Object System.Collections.ArrayList
        foreach ($e in $old) { [void]$list.Add($e) }
        if ($cur -and $cur._p2 -and ([string]$cur._p2).StartsWith('[[')) { $changed = $true }   # save the repaired list
        foreach ($n in $playing.Values) {
          $hit = $null
          foreach ($e in $list) { if ([string]$e.url -eq $n.url) { $hit = $e; break } }
          if ($hit -and ($now - [int]$hit.t) -lt 1200) {
            # same song still playing (or just played): only add new rooms, keep its place
            $rooms = @($hit.rooms)
            foreach ($rm in $n.rooms) { if ($rooms -notcontains $rm) { $rooms += $rm; $changed = $true } }
            if ($changed) { $hit.rooms = $rooms }
          } else {
            if ($hit) { $list.Remove($hit) }
            $list.Insert(0, [pscustomobject]$n); $changed = $true
          }
        }
        if ($changed) {
          while ($list.Count -gt 60) { $list.RemoveAt($list.Count - 1) }
          $json = ConvertTo-Json -InputObject @($list) -Depth 4 -Compress
          [void](Rpc @('', @('pref', 'plugin.homeremote:history', $json)))
          $first = $list[0]
          HNote ('saved ' + $list.Count + ' entries; newest: ' + [string]$first.title + ' - ' + [string]$first.artist + ' in ' + (@($first.rooms) -join ', '))
        }
      }
    } catch { HNote ('problem: ' + $_.Exception.Message + ' (line ' + $_.InvocationInfo.ScriptLineNumber + ')') }
  }
  return $r
}
$script:job = $null
$script:lastStart = [datetime]::MinValue
$script:state = $null          # 'green' | 'amber' | 'red'
$script:amberSince = $null
$script:hungWarned = $false
$script:svcName = $null
$script:stoppedByUser = $false
$script:info = $null

# ---- Icon -----------------------------------------------------------------------------------------
function New-DotIcon([System.Drawing.Color]$fill) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)
  $brush = New-Object System.Drawing.SolidBrush $fill
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(160, 0, 0, 0)), 2
  $g.FillEllipse($brush, 3, 3, 26, 26)
  $g.DrawEllipse($pen, 3, 3, 26, 26)
  # a small music note so it's easy to spot among other tray icons
  $white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
  $g.FillEllipse($white, 10, 18, 8, 6)
  $g.FillRectangle($white, 16, 8, 2, 13)
  $g.FillRectangle($white, 16, 8, 6, 2)
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$Icons = @{
  green = New-DotIcon ([System.Drawing.Color]::FromArgb(47, 179, 107))
  amber = New-DotIcon ([System.Drawing.Color]::FromArgb(240, 160, 32))
  red   = New-DotIcon ([System.Drawing.Color]::FromArgb(214, 69, 69))
  grey  = New-DotIcon ([System.Drawing.Color]::FromArgb(128, 134, 145))
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $Icons.amber
$tray.Text = 'LMS Monitor: checking...'
$tray.Visible = $true

function Notify([string]$title, [string]$text, [string]$kind = 'Info', [string]$about = '') {
  $script:balloonKind = $about
  $tray.BalloonTipTitle = $title
  $tray.BalloonTipText = $text
  $tray.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::$kind
  $tray.ShowBalloonTip(8000)
}

# ---- TV photos: shares one folder (chosen in the menu) with the TV screens on port 9010, home network only ----
# /photos/list = the photo ids, /photos/img?id= = a copy sized for a TV (1920x1080 at most, turned the right way up),
# kept in C:\ProgramData\LMS-Monitor\photo-cache. What happens is written to photos.log in the same folder.
$PhotoPort = 9010
$PhotoDir = Join-Path $env:ProgramData 'LMS-Monitor'
$PhotoCfg = Join-Path $PhotoDir 'photos.json'
$PhotoUrl = "http://+:$PhotoPort/photos/"
$script:photo = $null
$script:photoShared = [hashtable]::Synchronized(@{})
$PhotoServerScript = {
  param($Port, $Dir, $Shared)
  $cfgPath = Join-Path $Dir 'photos.json'; $cache = Join-Path $Dir 'photo-cache'; $plog = Join-Path $Dir 'photos.log'
  function PNote($t) {
    try {
      if ((Test-Path $plog) -and (Get-Item $plog).Length -gt 200000) { Remove-Item $plog -Force }
      Add-Content -LiteralPath $plog -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $t) -Encoding UTF8
    } catch { }
  }
  PNote 'photo server: starting'
  trap { PNote ('photo server stopped by an error: ' + $_.Exception.Message + ' (line ' + $_.InvocationInfo.ScriptLineNumber + ')'); break }
  Add-Type -AssemblyName System.Drawing
  New-Item -ItemType Directory -Force -Path $cache | Out-Null
  $state = @{ folder = $null; at = [datetime]::MinValue; ids = @(); map = @{} }
  function Get-Folder { try { if (Test-Path $cfgPath) { return [string](Get-Content -Raw -LiteralPath $cfgPath | ConvertFrom-Json).folder } } catch { }; return '' }
  function Update-List {
    $f = Get-Folder
    if ($f -eq $state.folder -and ((Get-Date) - $state.at).TotalMinutes -lt 5) { return }
    $state.folder = $f; $state.at = Get-Date
    $ids = New-Object System.Collections.ArrayList; $map = @{}
    if ($f -and (Test-Path -LiteralPath $f)) {
      $sha = [System.Security.Cryptography.SHA1]::Create()
      $files = @(Get-ChildItem -LiteralPath $f -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -match '^\.(jpe?g|png|bmp|gif)$' -and -not ($_.Attributes -band [IO.FileAttributes]::Hidden) } | Sort-Object FullName)
      foreach ($file in $files) {
        $hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($file.FullName.ToLowerInvariant()))
        $h = -join ($hash[0..7] | ForEach-Object { $_.ToString('x2') })
        if (-not $map.ContainsKey($h)) { [void]$ids.Add($h); $map[$h] = $file.FullName }
      }
      PNote ('photo folder ' + $f + ': ' + $ids.Count + ' photos')
    } elseif ($f) { PNote ('photo folder not found: ' + $f) }
    $state.ids = @($ids); $state.map = $map
  }
  function New-TvCopy($src, $dst) {
    $img = [System.Drawing.Image]::FromFile($src)
    try {
      # phone photos say which way up they were taken (EXIF orientation, tag 274)
      if ($img.PropertyIdList -contains 274) {
        switch ([int]$img.GetPropertyItem(274).Value[0]) {
          3 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipNone) }
          6 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone) }
          8 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipNone) }
        }
      }
      $scale = [Math]::Min(1.0, [Math]::Min(1920.0 / $img.Width, 1080.0 / $img.Height))
      $w = [int][Math]::Max(1, [Math]::Round($img.Width * $scale)); $h = [int][Math]::Max(1, [Math]::Round($img.Height * $scale))
      $bmp = New-Object System.Drawing.Bitmap($w, $h)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.Clear([System.Drawing.Color]::Black); $g.DrawImage($img, 0, 0, $w, $h); $g.Dispose()
      $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
      $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
      $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]85)
      $tmp = $dst + '.tmp'; $bmp.Save($tmp, $enc, $ep); $bmp.Dispose()
      Move-Item -LiteralPath $tmp -Destination $dst -Force
    } finally { $img.Dispose() }
  }
  function Send($res, [byte[]]$bytes, [string]$type) { $res.ContentType = $type; $res.ContentLength64 = $bytes.Length; $res.OutputStream.Write($bytes, 0, $bytes.Length) }

  $l = New-Object System.Net.HttpListener
  $l.Prefixes.Add("http://+:$Port/photos/")
  try { $l.Start() } catch { PNote ('photo server could not start: ' + $_.Exception.Message); return }
  $Shared.L = $l
  PNote ('photo server started on port ' + $Port)
  while ($l.IsListening) {
    try { $c = $l.GetContext() } catch { break }
    $req = $c.Request; $res = $c.Response
    try {
      $res.AddHeader('Access-Control-Allow-Origin', '*')
      $ip = $req.RemoteEndPoint.Address
      if ($ip.IsIPv4MappedToIPv6) { $ip = $ip.MapToIPv4() }
      $inHome = [System.Net.IPAddress]::IsLoopback($ip) -or $ip.IsIPv6LinkLocal -or ($ip.ToString() -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)')
      $path = $req.Url.AbsolutePath
      if (-not $inHome) { $res.StatusCode = 403 }
      elseif ($path -eq '/photos/list') {
        Update-List
        $json = ConvertTo-Json -InputObject @{ folder = [bool]$state.folder; count = $state.ids.Count; ids = @($state.ids) } -Compress
        $res.AddHeader('Cache-Control', 'no-store')
        Send $res ([Text.Encoding]::UTF8.GetBytes($json)) 'application/json; charset=utf-8'
      } elseif ($path -eq '/photos/img') {
        Update-List
        $id = [string]$req.QueryString['id']; $src = $state.map[$id]
        if (-not $src -or -not (Test-Path -LiteralPath $src)) { $res.StatusCode = 404 }
        else {
          $fi = Get-Item -LiteralPath $src
          $dst = Join-Path $cache ($id + '-' + $fi.LastWriteTimeUtc.Ticks + '-' + $fi.Length + '.jpg')
          if (-not (Test-Path -LiteralPath $dst)) { New-TvCopy $src $dst }
          $res.AddHeader('Cache-Control', 'max-age=86400')
          Send $res ([IO.File]::ReadAllBytes($dst)) 'image/jpeg'
        }
      } else { $res.StatusCode = 404 }
    } catch {
      try { $res.StatusCode = 500 } catch { }
      PNote ('problem with ' + $req.Url.PathAndQuery + ': ' + $_.Exception.Message)
    } finally { try { $res.Close() } catch { } }
  }
}
function PhotoLog($t) {
  try {
    New-Item -ItemType Directory -Force -Path $PhotoDir | Out-Null
    Add-Content -LiteralPath (Join-Path $PhotoDir 'photos.log') -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $t) -Encoding UTF8
  } catch { }
}
# anything the photo server said before it stopped (errors it could not write itself)
function Get-PhotoServerErrors {
  try { if ($script:photo -and $script:photo.Handle.IsCompleted) { return (@($script:photo.PS.Streams.Error) | ForEach-Object { $_.ToString() + ' (line ' + $_.InvocationInfo.ScriptLineNumber + ')' }) -join ' | ' } } catch { }
  return ''
}
function Start-PhotoServer {
  if ($script:photo -and -not $script:photo.Handle.IsCompleted) { return }   # running: it reads the folder setting itself
  if ($script:photo) { $err = Get-PhotoServerErrors; if ($err) { PhotoLog ('photo server had stopped: ' + $err) }; try { $script:photo.PS.Dispose() } catch { } }
  New-Item -ItemType Directory -Force -Path $PhotoDir | Out-Null
  PhotoLog ('monitor ' + $MonitorVersion + ': starting the photo server')
  $ps = [PowerShell]::Create()
  [void]$ps.AddScript($PhotoServerScript).AddArgument($PhotoPort).AddArgument($PhotoDir).AddArgument($script:photoShared)
  $script:photo = @{ PS = $ps; Handle = $ps.BeginInvoke() }
}
function Stop-PhotoServer { try { if ($script:photoShared.L) { $script:photoShared.L.Stop(); $script:photoShared.L = $null } } catch { } }
function Test-PhotoAccess { $o = (& netsh http show urlacl url=$PhotoUrl 2>$null) | Out-String; return $o -match [regex]::Escape(":$PhotoPort/photos/") }
function Get-PhotoFolder { try { if (Test-Path $PhotoCfg) { return [string](Get-Content -Raw -LiteralPath $PhotoCfg | ConvertFrom-Json).folder } } catch { }; return '' }
# Choosing the folder never waits in the menu: Windows' permission step and the first count of the photos
# run in the background (Step-PhotoSetup, called by the timer every second), and a message says the result.
$script:photoSetup = $null
function Choose-PhotoFolder {
  if ($script:photoSetup) { [void][System.Windows.Forms.MessageBox]::Show('Still setting up the photo folder. A message will say when it is ready.', 'TV photos'); return }
  $d = New-Object System.Windows.Forms.FolderBrowserDialog
  $d.Description = 'Choose the folder of photos for the TV slideshows. Folders inside it are included.'
  $d.ShowNewFolderButton = $false
  $cur = Get-PhotoFolder; if ($cur -and (Test-Path -LiteralPath $cur)) { $d.SelectedPath = $cur }
  if ($d.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { return }
  New-Item -ItemType Directory -Force -Path $PhotoDir | Out-Null
  Set-Content -LiteralPath $PhotoCfg -Value (ConvertTo-Json -InputObject @{ folder = $d.SelectedPath } -Compress) -Encoding UTF8
  PhotoLog ('chose photo folder ' + $d.SelectedPath)
  $script:photoSetup = @{ stage = 'count'; since = Get-Date; folder = $d.SelectedPath; job = $null }
  $acc = Test-PhotoAccess
  PhotoLog ('port ' + $PhotoPort + ' reserved for the photos: ' + $(if ($acc) { 'yes' } else { 'no, asking Windows' }))
  if (-not $acc) {
    [void][System.Windows.Forms.MessageBox]::Show("Windows will ask for permission once, so the TVs can reach the photos (port $PhotoPort, home network only). Click Yes on Windows' question.", 'TV photos')
    # the sddl value is quoted: unquoted, PowerShell reads its ; as the end of the command (2026.12.30/31 bug)
    $plog = Join-Path $PhotoDir 'photos.log'
    $cmd = "& { 'permission step:'; netsh http add urlacl url=$PhotoUrl 'sddl=D:(A;;GX;;;WD)'; " +
      "netsh advfirewall firewall delete rule name=`"LMS Monitor TV photos`"; " +
      "netsh advfirewall firewall add rule name=`"LMS Monitor TV photos`" dir=in action=allow protocol=TCP localport=$PhotoPort remoteip=localsubnet profile=any " +
      "} *>&1 | Out-File -Append -Encoding UTF8 -FilePath '$plog'"
    if (-not (Invoke-Elevated $cmd)) { PhotoLog 'Windows permission: you said No'; $script:photoSetup = $null; return }
    $script:photoSetup.stage = 'access'
  }
}
function Start-PhotoCount {
  $ps = [PowerShell]::Create()
  [void]$ps.AddScript({
    param($Port)
    for ($i = 0; $i -lt 60; $i++) {
      Start-Sleep -Seconds 2
      try { return [int](Invoke-RestMethod -Uri "http://localhost:$Port/photos/list" -TimeoutSec 300 -UseBasicParsing).count } catch { }
    }
    return -1
  }).AddArgument($PhotoPort)
  $script:photoSetup.job = @{ PS = $ps; Handle = $ps.BeginInvoke() }
}
$script:photoRetryAt = [datetime]::MinValue
function Step-PhotoSetup {
  $ps = $script:photoSetup
  if (-not $ps) {
    # a photo folder is set but the photo server isn't running (it couldn't start, for example while Windows was
    # still reserving the port): try again once a minute
    if (((Get-Date) - $script:photoRetryAt).TotalSeconds -ge 60) {
      $script:photoRetryAt = Get-Date
      if ((-not $script:photo -or $script:photo.Handle.IsCompleted) -and (Get-PhotoFolder)) { Start-PhotoServer }
    }
    return
  }
  if ($ps.stage -eq 'access') {
    if (Test-PhotoAccess) { PhotoLog 'Windows permission step done: port reserved'; $ps.stage = 'count' }
    elseif (((Get-Date) - $ps.since).TotalMinutes -gt 3) {
      PhotoLog 'Windows permission step: port still not reserved after 3 minutes'
      $script:photoSetup = $null
      [void][System.Windows.Forms.MessageBox]::Show("Windows didn't finish the permission step, so the TVs can't reach the photos yet. Choose TV photos folder... again to try once more.", 'TV photos')
    }
    return
  }
  if ($ps.stage -eq 'count' -and -not $ps.job) { Start-PhotoServer; Start-PhotoCount; return }
  if ($ps.job -and $ps.job.Handle.IsCompleted) {
    $n = -1; try { $n = [int]($ps.job.PS.EndInvoke($ps.job.Handle) | Select-Object -Last 1) } catch { }
    try { $ps.job.PS.Dispose() } catch { }
    $script:photoSetup = $null   # before the message: the timer keeps ticking while it is open
    PhotoLog ('photo count: ' + $(if ($n -lt 0) { 'no answer from the photo server' } else { "$n photos" }))
    if ($n -lt 0) { $err = Get-PhotoServerErrors; if ($err) { PhotoLog ('photo server errors: ' + $err) } }
    if ($n -lt 0) { [void][System.Windows.Forms.MessageBox]::Show("The photo sharing didn't start. Details are in C:\ProgramData\LMS-Monitor\photos.log.", 'TV photos'); return }
    [void][System.Windows.Forms.MessageBox]::Show("Found $n photos in`n$($ps.folder)`n`nOn the phone remote: TV screens, pick a TV, When nothing plays: Photo slideshow.", 'TV photos')
  }
}

# ---- Admin actions (Windows asks for permission each time) ---------------------------------------
function Invoke-Elevated([string]$command) {
  $bytes = [System.Text.Encoding]::Unicode.GetBytes($command)
  $encoded = [Convert]::ToBase64String($bytes)
  try {
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -EncodedCommand $encoded" | Out-Null
    return $true
  } catch {
    # you said No to Windows' permission question: nothing to tell you
    return $false
  }
}
# Stopping LMS on purpose. On stora, Windows logs every LMS stop as "terminated unexpectedly", so its crash
# restart would bring LMS back a minute later. So: note Windows' crash-restart setting, switch it off, stop LMS
# (up to 2 minutes, then end it if it's stuck), and put the setting back exactly as it was. Windows only decides
# to restart at the moment LMS stops, so putting it back afterwards doesn't restart anything, and real crashes
# stay covered. What happened is written to C:\ProgramData\LMS-Monitor\last-action.log.
$StopTemplate = @'
$name = '__NAME__'
$logDir = Join-Path $env:ProgramData 'LMS-Monitor'; New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'last-action.log'
function Note($t) { Add-Content -LiteralPath $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $t) }
Set-Content -LiteralPath $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  __ACTION__ LMS')
$q = & sc.exe qfailure $name | Out-String
$reset = '86400'; if ($q -match 'RESET_PERIOD[^:]*:\s*(\d+)') { $reset = $Matches[1] }
$acts = @([regex]::Matches($q, '(RESTART|REBOOT|RUN PROCESS) -- Delay = (\d+)') | ForEach-Object {
  $kind = switch ($_.Groups[1].Value) { 'RESTART' { 'restart' } 'REBOOT' { 'reboot' } default { 'run' } }
  $kind + '/' + $_.Groups[2].Value })
Note ('crash restart before: reset ' + $reset + ', actions ' + ($acts -join '/'))
if ($acts.Count) { Start-Process -FilePath sc.exe -ArgumentList ('failure ' + $name + ' reset= 0 actions= ""') -Wait -WindowStyle Hidden; Note 'crash restart switched off for the stop' }
try {
  $s = Get-Service -Name $name
  if ($s.Status -ne 'Stopped') {
    Stop-Service -Name $name -Force -NoWait
    try { $s.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(120)); Note 'LMS stopped' } catch {
      $procId = (Get-CimInstance Win32_Service -Filter ("Name='" + $name + "'")).ProcessId
      if ($procId) { Stop-Process -Id $procId -Force; Note ('LMS did not stop in 2 minutes; ended process ' + $procId) }
      Start-Sleep -Seconds 3
    }
  } else { Note 'LMS was already stopped' }
} finally {
  Start-Sleep -Seconds 3
  if ($acts.Count) {
    Start-Process -FilePath sc.exe -ArgumentList ('failure ' + $name + ' reset= ' + $reset + ' actions= ' + ($acts -join '/')) -Wait -WindowStyle Hidden
    Note 'crash restart put back as it was'
  }
}
'@
# Starting LMS. Windows only gives a service 30 seconds to report that it's running, and LMS often needs longer
# (right after an update, always), so Windows gave up and LMS stayed stopped. So: try up to 3 times, wait up to
# 3 minutes each time, write each step to the log, and raise Windows' 30-second limit to 3 minutes (that part
# takes effect the next time stora restarts).
$StartTemplate = @'
$name = '__NAME__'
$logDir = Join-Path $env:ProgramData 'LMS-Monitor'; New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'last-action.log'
function Note($t) { Add-Content -LiteralPath $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $t) }
$k = 'HKLM:\SYSTEM\CurrentControlSet\Control'
$cur = (Get-ItemProperty -Path $k -Name ServicesPipeTimeout -ErrorAction SilentlyContinue).ServicesPipeTimeout
if (-not $cur -or $cur -lt 180000) { New-ItemProperty -Path $k -Name ServicesPipeTimeout -PropertyType DWord -Value 180000 -Force | Out-Null; Note 'Windows now gives services 3 minutes to start (from the next stora restart)' }
$ok = $false
for ($i = 1; $i -le 3 -and -not $ok; $i++) {
  $s = Get-Service -Name $name
  if ($s.Status -eq 'Running') { $ok = $true; break }
  if ($s.Status -eq 'Stopped') { try { Start-Service -Name $name -ErrorAction Stop } catch { Note ('start attempt ' + $i + ': ' + $_.Exception.Message) } }
  try { (Get-Service -Name $name).WaitForStatus('Running', [TimeSpan]::FromSeconds(180)); $ok = $true } catch { Note ('LMS not running after attempt ' + $i); Start-Sleep -Seconds 5 }
}
if ($ok) { Note 'LMS started' } else { Note 'LMS did not start after 3 tries' }
'@
function Get-StartCommand([string]$name) { return $StartTemplate.Replace('__NAME__', $name) }
function Get-StopCommand([string]$name, [string]$action = 'Stop') {
  return $StopTemplate.Replace('__NAME__', $name).Replace('__ACTION__', $action)
}
function Restart-Lms {
  if (-not $script:svcName) { Notify 'LMS Monitor' 'The Lyrion Music Server service was not found.' 'Error'; return }
  $cmd = (Get-StopCommand $script:svcName 'Restart') + "`n" + (Get-StartCommand $script:svcName)
  if (Invoke-Elevated $cmd) {
    $script:userAction = $true; $script:stoppedByUser = $false; Set-State 'amber' $null; Start-Check -Force
  }
}
function Start-Lms {
  if (-not $script:svcName) { return }
  if (Invoke-Elevated (Get-StartCommand $script:svcName)) { $script:userAction = $true; $script:stoppedByUser = $false; Start-Check -Force }
}
function Stop-Lms {
  if (-not $script:svcName) { return }
  $ok = [System.Windows.Forms.MessageBox]::Show('Stop Lyrion Music Server? Music stops in every room, and LMS stays off until you choose Start LMS (or stora restarts).', 'LMS Monitor', 'YesNo', 'Question')
  if ($ok -ne 'Yes') { return }
  if (Invoke-Elevated (Get-StopCommand $script:svcName 'Stop')) {
    $script:userAction = $true; $script:stoppedByUser = $true
    Start-Check -Force
  }
}

# Windows' own service recovery: restart LMS 1 minute after it crashes (up to 3 times a day).
function Test-AutoRestart {
  if (-not $script:svcName) { return $false }
  $out = & sc.exe qfailure $script:svcName 2>$null | Out-String
  return ($out -match 'RESTART')
}
function Set-AutoRestart([bool]$on) {
  $n = $script:svcName
  # Start-Process passes the argument text as-is (PowerShell 5.1 would drop an empty "" argument)
  if ($on) { $scArgs = "failure $n reset= 86400 actions= restart/60000/restart/60000/restart/60000" }
  else { $scArgs = 'failure ' + $n + ' reset= 0 actions= ""' }
  $cmd = "Start-Process -FilePath sc.exe -ArgumentList '" + $scArgs.Replace("'", "''") + "' -Wait -WindowStyle Hidden"
  [void](Invoke-Elevated $cmd)   # the tick in the menu shows the result next time it opens
}

# ---- Start with Windows (a shortcut in this user's Startup folder) -------------------------------
$StartupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'LMS Monitor.lnk'
function Set-StartWithWindows([bool]$on) {
  if ($on) {
    $sh = New-Object -ComObject WScript.Shell
    $lnk = $sh.CreateShortcut($StartupLink)
    $lnk.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
    $lnk.Arguments = '"' + $Launcher + '"'
    $lnk.WorkingDirectory = $Here
    $lnk.Description = 'LMS Monitor tray icon'
    $lnk.Save()
  } elseif (Test-Path -LiteralPath $StartupLink) { Remove-Item -LiteralPath $StartupLink -Force }
}

# ---- Recent problems from server.log ---------------------------------------------------------------
function Show-Problems {
  $log = Find-LmsLog
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'LMS: recent problems'
  $form.Size = New-Object System.Drawing.Size 900, 520
  $form.StartPosition = 'CenterScreen'
  $box = New-Object System.Windows.Forms.TextBox
  $box.Multiline = $true; $box.ReadOnly = $true; $box.ScrollBars = 'Both'; $box.WordWrap = $false
  $box.Font = New-Object System.Drawing.Font 'Consolas', 9
  $box.Dock = 'Fill'
  if (-not $log) {
    $box.Text = "server.log was not found in ProgramData (looked in Lyrion, Squeezebox and Logitech Media Server\Logs)."
  } else {
    $lines = Get-Content -LiteralPath $log -Tail 3000 -ErrorAction SilentlyContinue
    $bad = @($lines | Where-Object { $_ -match '(?i)\b(error|warn|warning|failed|couldn''t|could not)\b' } | Select-Object -Last 60)
    if ($bad.Count) {
      $box.Text = "Last $($bad.Count) problem lines from $log (newest at the bottom):`r`n`r`n" + ($bad -join "`r`n")
    } else {
      $box.Text = "No errors or warnings in the last 3,000 lines of $log."
    }
  }
  $bar = New-Object System.Windows.Forms.FlowLayoutPanel
  $bar.Dock = 'Bottom'; $bar.Height = 40; $bar.FlowDirection = 'RightToLeft'
  $close = New-Object System.Windows.Forms.Button; $close.Text = 'Close'; $close.Width = 90; $close.Add_Click({ $form.Close() })
  $copy = New-Object System.Windows.Forms.Button; $copy.Text = 'Copy all'; $copy.Width = 90; $copy.Add_Click({ [System.Windows.Forms.Clipboard]::SetText($box.Text) })
  $open = New-Object System.Windows.Forms.Button; $open.Text = 'Open full log'; $open.Width = 110; $open.Enabled = [bool]$log
  $open.Add_Click({ Start-Process notepad.exe -ArgumentList ('"' + $log + '"') })
  $bar.Controls.AddRange(@($close, $copy, $open))
  $form.Controls.Add($box); $form.Controls.Add($bar)
  $box.SelectionStart = $box.Text.Length; $box.ScrollToCaret()
  [void]$form.ShowDialog()
}

# ---- Share addresses ------------------------------------------------------------------------------
# Remote 2.6.4 and later has a share page with a QR code per address (scan it with the phone's camera).
# On older versions that page is missing (LMS answers with an empty page), so show the Copy window instead.
function Open-Share {
  $url = "http://localhost:$Port/plugins/HomeRemote/html/share.html"
  $ok = $false
  try { $ok = ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri $url).Content.Length -gt 100) } catch { }
  # LMS lets browsers keep html/ files for a week, so ask for a fresh copy every time
  # (otherwise a browser that saw the empty page before 2.6.4 keeps showing it)
  if ($ok) { Start-Process ($url + '?t=' + [DateTime]::Now.Ticks) } else { Show-Share }
}
function Show-Share {
  $ver = '?'
  try {
    $ver = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri ("http://localhost:$Port/plugins/HomeRemote/html/version.txt?check=" + [Environment]::TickCount)).Content.Trim()
  } catch { }
  $form = New-Object System.Windows.Forms.Form
  $form.Text = "Share addresses (remote version $ver)"
  $form.Width = 720; $form.Height = 260; $form.StartPosition = 'CenterScreen'
  $form.FormBorderStyle = 'FixedDialog'; $form.MaximizeBox = $false; $form.MinimizeBox = $false
  $rows = @(
    @('Phone remote (open in Safari, then Share > Add to Home Screen)', $PhoneUrl),
    @('TV screen (open in BrowseHere on the TV; pick its room on the phone: Rooms > TV screens)', $TvUrl)
  )
  $y = 12
  foreach ($r in $rows) {
    $lbl = New-Object System.Windows.Forms.Label; $lbl.Text = $r[0]; $lbl.Left = 12; $lbl.Top = $y; $lbl.Width = 680
    $box = New-Object System.Windows.Forms.TextBox; $box.Text = $r[1]; $box.ReadOnly = $true
    $box.Left = 12; $box.Top = $y + 22; $box.Width = 580; $box.Font = New-Object System.Drawing.Font('Consolas', 10)
    $btn = New-Object System.Windows.Forms.Button; $btn.Text = 'Copy'; $btn.Left = 600; $btn.Top = $y + 20; $btn.Width = 90
    $btn.Tag = $r[1]; $btn.Add_Click({ [System.Windows.Forms.Clipboard]::SetText([string]$this.Tag); $this.Text = 'Copied' })
    $form.Controls.AddRange(@($lbl, $box, $btn))
    $y += 70
  }
  $close = New-Object System.Windows.Forms.Button; $close.Text = 'Close'; $close.Left = 600; $close.Top = $y + 4; $close.Width = 90
  $close.Add_Click({ $form.Close() }); $form.Controls.Add($close); $form.CancelButton = $close
  [void]$form.ShowDialog()
}

# ---- Menu -----------------------------------------------------------------------------------------
$menu = New-Object System.Windows.Forms.ContextMenuStrip
# ---- Scan the music library (LMS commands checked in the LMS 9.1 source, Slim/Control/Request.pm) --------
#   rescan            = look for new and changed music (LMS's normal scan)
#   rescan playlists  = playlists only
#   wipecache         = clear the library and scan everything again (slow)
function Send-Lms([string[]]$cmd) {
  $json = '{"id":1,"method":"slim.request","params":["",[' + (($cmd | ForEach-Object { '"' + $_ + '"' }) -join ',') + ']]}'
  Invoke-RestMethod -Uri "http://127.0.0.1:$Port/jsonrpc.js" -Method Post -Body $json -ContentType 'application/json' -TimeoutSec 10 -UseBasicParsing | Out-Null
}
function Start-Scan([string[]]$cmd, [string]$what) {
  if ($script:state -ne 'green') { Notify 'LMS Monitor' 'LMS is not running, so it cannot scan. Start it first.' 'Warning'; return }
  if ($cmd[0] -eq 'wipecache') {
    $ok = [System.Windows.Forms.MessageBox]::Show(
      "This clears LMS's music library and scans all your music again. It can take a while, and your library is incomplete until it finishes. Playlists, rooms and settings are kept.`n`nClear and rescan everything now?",
      'LMS Monitor', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)
    if ($ok -ne [System.Windows.Forms.DialogResult]::Yes) { return }
  }
  try {
    Send-Lms $cmd
    Note ('Scan started: ' + $what)
    $miStatus.Text = 'Scan started: ' + $what + ' (the status line shows "scanning music" until it finishes)'
    Start-Check -Force
  } catch {
    Notify 'LMS Monitor' ('LMS did not accept the scan: ' + $_.Exception.Message) 'Error'
  }
}

# ---- Update this monitor from GitHub (one click) ------------------------------------------------------
# Downloads the latest LMS-Monitor.ps1; if it differs from this one and has no syntax errors, keeps the old
# file as LMS-Monitor.ps1.bak, puts the new one in place, and restarts the monitor. Only the monitor itself
# is updated: not LMS, not plugins.
function Update-Monitor {
  $me = Join-Path $Here 'LMS-Monitor.ps1'
  $tmp = Join-Path $env:TEMP ('LMS-Monitor.new.' + [guid]::NewGuid().ToString('N') + '.ps1')
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri ($MonitorUpdateUrl + '?t=' + [DateTime]::UtcNow.Ticks) -OutFile $tmp -UseBasicParsing -TimeoutSec 30
  } catch {
    [void][System.Windows.Forms.MessageBox]::Show('Could not download the update: ' + $_.Exception.Message, 'LMS Monitor', 'OK', 'Warning'); return
  }
  try {
    if ((Get-FileHash -LiteralPath $tmp).Hash -eq (Get-FileHash -LiteralPath $me).Hash) {
      [void][System.Windows.Forms.MessageBox]::Show('The monitor is already up to date.', 'LMS Monitor', 'OK', 'Information'); return
    }
    $errors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($tmp, [ref]$null, [ref]$errors)
    if ($errors -and $errors.Count) {
      [void][System.Windows.Forms.MessageBox]::Show('The downloaded update has an error in it, so it was not installed. Your monitor is unchanged.', 'LMS Monitor', 'OK', 'Warning'); return
    }
    $go = [System.Windows.Forms.MessageBox]::Show('A newer LMS Monitor is available. Install it and restart the monitor now?', 'LMS Monitor', 'YesNo', 'Question')
    if ($go -ne [System.Windows.Forms.DialogResult]::Yes) { return }
    Copy-Item -LiteralPath $me -Destination ($me + '.bak') -Force
    Copy-Item -LiteralPath $tmp -Destination $me -Force
    try {   # a line in the monitor's log (Note only exists inside the Start/Stop scripts, so write it directly)
      $logDir = Join-Path $env:ProgramData 'LMS-Monitor'; New-Item -ItemType Directory -Force -Path $logDir | Out-Null
      Add-Content -LiteralPath (Join-Path $logDir 'last-action.log') -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  Monitor updated from GitHub (old version kept as LMS-Monitor.ps1.bak)')
    } catch { }
    # start the new copy a few seconds after this one has closed (only one copy may run at a time)
    $cmd = "Start-Sleep -Seconds 4; Start-Process -FilePath (Join-Path `$env:WINDIR 'System32\wscript.exe') -ArgumentList '""$Launcher""'"
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))   # avoids Windows stripping the quotes
    Start-Process -FilePath 'powershell.exe' -ArgumentList ('-NoProfile -WindowStyle Hidden -EncodedCommand ' + $enc) -WindowStyle Hidden
    $tray.Visible = $false
    [System.Windows.Forms.Application]::Exit()
  } catch {
    [void][System.Windows.Forms.MessageBox]::Show('The update did not finish: ' + $_.Exception.Message + ' Your old monitor is in LMS-Monitor.ps1.bak if needed.', 'LMS Monitor', 'OK', 'Warning')
  } finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}

$miStatus = $menu.Items.Add('Checking...'); $miStatus.Enabled = $false
[void]$menu.Items.Add('-')
$miWeb = $menu.Items.Add('Open Lyrion (settings and Material Skin)'); $miWeb.Add_Click({ Start-Process $WebUrl })
$miRemote = $menu.Items.Add('Open phone remote'); $miRemote.Add_Click({ Start-Process $RemoteUrl })
$miShare = $menu.Items.Add('Share addresses (QR codes)...'); $miShare.Add_Click({ Open-Share })
$miUpdates = $menu.Items.Add('Updates (Manage Plugins)...'); $miUpdates.Add_Click({ Start-Process $PluginsUrl })
$miScan = New-Object System.Windows.Forms.ToolStripMenuItem 'Scan music library'
$miScanNew = $miScan.DropDownItems.Add('Look for new and changed music'); $miScanNew.Add_Click({ Start-Scan @('rescan') 'new and changed music' })
$miScanLists = $miScan.DropDownItems.Add('Playlists only'); $miScanLists.Add_Click({ Start-Scan @('rescan', 'playlists') 'playlists only' })
[void]$miScan.DropDownItems.Add('-')
$miScanAll = $miScan.DropDownItems.Add('Clear and rescan everything (slow)...'); $miScanAll.Add_Click({ Start-Scan @('wipecache') 'clear and rescan everything' })
[void]$menu.Items.Add($miScan)
$miPhotos = $menu.Items.Add('TV photos folder...'); $miPhotos.Add_Click({ Choose-PhotoFolder })
$miSelfUpdate = $menu.Items.Add('Update this monitor...'); $miSelfUpdate.Add_Click({ Update-Monitor })
[void]$menu.Items.Add('-')
$miRestart = $menu.Items.Add('Restart LMS'); $miRestart.Add_Click({ Restart-Lms })
$miStart = $menu.Items.Add('Start LMS'); $miStart.Add_Click({ Start-Lms })
$miStop = $menu.Items.Add('Stop LMS'); $miStop.Add_Click({ Stop-Lms })
[void]$menu.Items.Add('-')
$miProblems = $menu.Items.Add('Recent problems...'); $miProblems.Add_Click({ Show-Problems })
$miLogs = $menu.Items.Add('Open LMS log folder'); $miLogs.Add_Click({ $l = Find-LmsLog; if ($l) { Start-Process explorer.exe -ArgumentList ('/select,"' + $l + '"') } })
# the monitor's own logs live in C:\ProgramData\LMS-Monitor, a hidden folder: open them from here
function Open-MonitorLog([string]$name) {
  $f = Join-Path $env:ProgramData ('LMS-Monitor\' + $name)
  if (Test-Path -LiteralPath $f) { Start-Process notepad.exe -ArgumentList ('"' + $f + '"') }
  else { [void][System.Windows.Forms.MessageBox]::Show("There is no $name yet: nothing has been written to it.", 'LMS Monitor') }
}
$miMonLogs = New-Object System.Windows.Forms.ToolStripMenuItem 'Monitor logs'
[void]$miMonLogs.DropDownItems.Add('TV photos log').Add_Click({ Open-MonitorLog 'photos.log' })
[void]$miMonLogs.DropDownItems.Add('Recently played log').Add_Click({ Open-MonitorLog 'recently-played.log' })
[void]$miMonLogs.DropDownItems.Add('Restart / start / stop log').Add_Click({ Open-MonitorLog 'last-action.log' })
[void]$miMonLogs.DropDownItems.Add('Open the folder').Add_Click({ $d = Join-Path $env:ProgramData 'LMS-Monitor'; New-Item -ItemType Directory -Force -Path $d | Out-Null; Start-Process explorer.exe -ArgumentList ('"' + $d + '"') })
[void]$menu.Items.Add($miMonLogs)
[void]$menu.Items.Add('-')
$miAuto = New-Object System.Windows.Forms.ToolStripMenuItem 'Restart automatically if LMS crashes'
$miAuto.Add_Click({ Set-AutoRestart (-not $miAuto.Checked) })
[void]$menu.Items.Add($miAuto)
$miBoot = New-Object System.Windows.Forms.ToolStripMenuItem 'Start this monitor when Windows starts'
$miBoot.Add_Click({ Set-StartWithWindows (-not $miBoot.Checked) })
[void]$menu.Items.Add($miBoot)
[void]$menu.Items.Add('-')
$miVer = $menu.Items.Add('LMS Monitor version ' + $MonitorVersion); $miVer.Enabled = $false
$miExit = $menu.Items.Add('Exit monitor'); $miExit.Add_Click({ $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() })
$menu.Add_Opening({
  $miAuto.Checked = Test-AutoRestart
  $miBoot.Checked = Test-Path -LiteralPath $StartupLink
  Start-Check -Force
})
$tray.ContextMenuStrip = $menu
# Left click opens the same menu
$tray.Add_MouseUp({
  param($s, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
    $m = [System.Windows.Forms.NotifyIcon].GetMethod('ShowContextMenu', [System.Reflection.BindingFlags]'Instance,NonPublic')
    if ($m) { $m.Invoke($tray, $null) }
  }
})
$script:balloonKind = ''
$script:updatesSeen = ''
$tray.Add_BalloonTipClicked({
  if ($script:balloonKind -eq 'updates') { Start-Process $PluginsUrl }
  elseif ($script:state -ne 'green') { Restart-Lms }
})

# ---- Applying a check result ----------------------------------------------------------------------
function Set-State([string]$new, $info) {
  $old = $script:state
  $script:state = $new
  $tray.Icon = $(if ($new -eq 'red' -and $script:stoppedByUser) { $Icons.grey } else { $Icons[$new] })
  if ($new -eq 'green') { $script:stoppedByUser = $false }
  $text = switch ($new) {
    'green' { 'LMS is running' + $(if ($info) { ' - ' + $info.Players + ' rooms' + $(if ($info.Scanning) { ' - scanning music' } else { '' }) + $(if ($info.NewPlugins -or $info.NewVersion) { ' - updates' } else { '' }) } else { '' }) }
    'amber' { $(if ($script:stoppedByUser) { 'LMS is stopping' } else { 'LMS is starting or not answering' }) }
    'red'   { $(if ($info -and -not $info.Found) { 'LMS service not found' } elseif ($script:stoppedByUser) { 'LMS is stopped (by you)' } else { 'LMS is stopped' }) }
  }
  $miStatus.Text = $text + '   (checked ' + (Get-Date -Format 'h:mm:ss tt') + ')'
  $tray.Text = ('LMS Monitor: ' + $text).Substring(0, [Math]::Min(63, ('LMS Monitor: ' + $text).Length))
  $running = $info -and ($info.Service -eq 'Running' -or $info.Service -eq 'StartPending')
  $miStart.Visible = -not $running
  $miStop.Visible = [bool]$running
  $miRestart.Enabled = [bool]($script:svcName)
  $miScan.Enabled = ($new -eq 'green') -and -not ($info -and $info.Scanning)
  $miScan.Text = $(if ($info -and $info.Scanning) { 'Scan music library (scanning now...)' } else { 'Scan music library' })

  # Updates waiting: mark the menu item, and say so once per new set of updates
  $upd = ''
  if ($info -and $info.NewPlugins) { $upd = 'Plugin updates are waiting' }
  if ($info -and $info.NewVersion) { $upd = $(if ($upd) { 'Plugin and LMS updates are waiting' } else { 'A new LMS version is available' }) }
  if ($upd) {
    $miUpdates.Text = 'Updates waiting: open Manage Plugins...'
    $miUpdates.Font = New-Object System.Drawing.Font ($menu.Font, [System.Drawing.FontStyle]::Bold)
    $key = [string]$info.NewPlugins + '|' + [string]$info.NewVersion
    if ($key -ne $script:updatesSeen) {
      $script:updatesSeen = $key
      Notify 'LMS updates' ($upd + '. Click here to open Manage Plugins, tick them, Apply, then restart LMS.') 'Info' 'updates'
    }
  } elseif ($new -eq 'green') {
    $miUpdates.Text = 'Updates (Manage Plugins)...'
    $miUpdates.Font = $menu.Font
    $script:updatesSeen = ''
  }

  if ($new -eq 'amber') { if ($old -ne 'amber') { $script:amberSince = Get-Date; $script:hungWarned = $false } }
  else { $script:amberSince = $null }

  if ($null -ne $old -and $old -ne $new) {
    if ($new -eq 'red' -and -not $script:userAction) { Notify 'LMS stopped' 'Lyrion Music Server is not running. Click here to start it.' 'Error' }
    # LMS came back by itself (after a crash or a hang): say so. After your own Start or Restart the green dot is enough.
    if ($new -eq 'green' -and $old -ne 'green' -and -not $script:userAction) { Notify 'LMS is running again' ('Ready, ' + $info.Players + ' rooms connected.') }
  }
  if ($new -eq 'green' -or $new -eq 'red') { $script:userAction = $false }
  if ($new -eq 'amber' -and $script:amberSince -and -not $script:hungWarned -and ((Get-Date) - $script:amberSince).TotalSeconds -gt $HungAfterSec) {
    $script:hungWarned = $true
    Notify 'LMS is not answering' 'It has been on for 3 minutes without answering. Click here to restart it.' 'Warning'
  }
}

function Start-Check([switch]$Force) {
  if ($script:job) { return }
  if (-not $Force -and ((Get-Date) - $script:lastStart).TotalSeconds -lt $CheckEverySec) { return }
  $script:lastStart = Get-Date
  $ps = [PowerShell]::Create()
  [void]$ps.AddScript($CheckScript).AddArgument($Port)
  $script:job = @{ PS = $ps; Handle = $ps.BeginInvoke() }
}
function Finish-Check {
  if (-not $script:job -or -not $script:job.Handle.IsCompleted) { return }
  $r = $null
  try { $r = $script:job.PS.EndInvoke($script:job.Handle) | Select-Object -Last 1 } catch { }
  $script:job.PS.Dispose(); $script:job = $null
  if (-not $r) { return }
  $script:info = $r
  if ($r.Found) { $script:svcName = $r.Name }
  if ($r.Web) { Set-State 'green' $r }
  elseif ($r.Service -eq 'Running' -or $r.Service -eq 'StartPending' -or $r.Service -eq 'StopPending') { Set-State 'amber' $r }
  else { Set-State 'red' $r }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$timer.Add_Tick({ Finish-Check; Start-Check; Step-PhotoSetup })
$timer.Start()
$s0 = Find-LmsService; if ($s0) { $script:svcName = $s0.Name }
Start-Check -Force
if (Get-PhotoFolder) { Start-PhotoServer }

$ctx = New-Object System.Windows.Forms.ApplicationContext
[System.Windows.Forms.Application]::Run($ctx)
Stop-PhotoServer
$tray.Visible = $false
$tray.Dispose()
$script:mutex.ReleaseMutex()
