<#
  iTunes playlists -> Lyrion Music Server (LMS) playlists

  Reads the iTunes library XML ("iTunes Library.xml") and writes one .m3u file per playlist into the
  LMS playlists folder. Run it on the machine that holds the music (stora).

  - Skips iTunes' built-in lists (Library, Music, Movies, Podcasts, ...) and playlist folders.
  - Smart Playlists come over as fixed song lists, as they are right now.
  - Playlist folders are flattened: a playlist inside the folder "Rock" becomes "Rock - <name>".
  - Re-running it overwrites the files it made before (it never deletes anything).
  - Writes a list of songs whose files can't be found to the Desktop.

  Usage (in Windows PowerShell):
    powershell -ExecutionPolicy Bypass -File .\itunes-playlists-to-lms.ps1 -DryRun     # report only, writes nothing
    powershell -ExecutionPolicy Bypass -File .\itunes-playlists-to-lms.ps1             # write the playlists

  Then in LMS: Settings > Basic Settings > Rescan media library > "Only playlists" > Rescan.
#>
param(
  [string]$XmlPath = 'Z:\Underground_iTunes_library\iTunes\iTunes Library.xml',
  [string]$OutDir  = 'Z:\MyMusic\Playlists',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $XmlPath)) { throw "Can't find the iTunes library file: $XmlPath" }
if (-not $DryRun -and -not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

Write-Host "Reading $XmlPath ..."
[xml]$x = Get-Content -LiteralPath $XmlPath -Raw -Encoding UTF8

# A plist <dict> is a list of <key> elements each followed by its value. Turn one into a hashtable.
function Read-Dict($node) {
  $h = @{}
  $c = @($node.ChildNodes)
  for ($i = 0; $i -lt $c.Count - 1; $i += 2) {
    $v = $c[$i + 1]
    switch ($v.Name) {
      'true'  { $h[$c[$i].InnerText] = $true }
      'false' { $h[$c[$i].InnerText] = $false }
      'dict'  { $h[$c[$i].InnerText] = $v }
      'array' { $h[$c[$i].InnerText] = $v }
      default { $h[$c[$i].InnerText] = $v.InnerText }
    }
  }
  return $h
}

function Get-PathFromLocation($loc) {
  $p = [Uri]::UnescapeDataString(($loc -replace '^file://localhost', '' -replace '^file://', ''))
  if ($p -match '^/[A-Za-z]:') { $p = $p.Substring(1) }
  return ($p -replace '/', '\')
}

function Safe-Name($name) {
  $bad = [IO.Path]::GetInvalidFileNameChars()
  $s = -join ($name.ToCharArray() | ForEach-Object { if ($bad -contains $_) { '_' } else { $_ } })
  $s = $s.Trim().TrimEnd('.')
  if (-not $s) { $s = 'Playlist' }
  return $s
}

$top = Read-Dict $x.plist.dict

# Tracks: id -> info
$tracks = @{}
foreach ($t in @($top['Tracks'].ChildNodes | Where-Object { $_.Name -eq 'dict' })) {
  $d = Read-Dict $t
  if (-not $d['Location']) { continue }   # Apple Music / cloud items have no file
  $tracks[[string]$d['Track ID']] = @{
    Path   = Get-PathFromLocation $d['Location']
    Name   = [string]$d['Name']
    Artist = [string]$d['Artist']
    Secs   = if ($d['Total Time']) { [int]([long]$d['Total Time'] / 1000) } else { -1 }
  }
}
Write-Host ("Songs with files in iTunes: {0}" -f $tracks.Count)

# Playlists
$all = @($top['Playlists'].ChildNodes | Where-Object { $_.Name -eq 'dict' } | ForEach-Object { Read-Dict $_ })
$folders = @{}
foreach ($p in $all) { if ($p['Folder'] -eq $true) { $folders[[string]$p['Playlist Persistent ID']] = [string]$p['Name'] } }

$utf8 = New-Object System.Text.UTF8Encoding($true)   # with BOM; LMS strips it
$used = @{}; $written = 0; $skipped = 0; $empty = 0; $missingRows = @()

foreach ($p in $all) {
  $name = [string]$p['Name']
  if ($p['Master'] -eq $true -or $p['Distinguished Kind'] -or $p['Folder'] -eq $true -or $p['Visible'] -eq $false) { $skipped++; continue }

  $title = $name
  $parent = [string]$p['Parent Persistent ID']
  if ($parent -and $folders.ContainsKey($parent)) { $title = $folders[$parent] + ' - ' + $name }

  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('#EXTM3U')
  $count = 0
  if ($p['Playlist Items']) {
    foreach ($it in @($p['Playlist Items'].ChildNodes | Where-Object { $_.Name -eq 'dict' })) {
      $id = [string](Read-Dict $it)['Track ID']
      if (-not $tracks.ContainsKey($id)) { continue }
      $t = $tracks[$id]
      if (-not (Test-Path -LiteralPath $t.Path)) {
        $missingRows += [pscustomobject]@{ Playlist = $title; Artist = $t.Artist; Song = $t.Name; Path = $t.Path }
        continue
      }
      $label = if ($t.Artist) { "$($t.Artist) - $($t.Name)" } else { $t.Name }
      $lines.Add("#EXTINF:$($t.Secs),$label")
      $lines.Add($t.Path)
      $count++
    }
  }
  if ($count -eq 0) { $empty++; continue }

  $file = Safe-Name $title
  $key = $file.ToLower(); $n = 2
  while ($used.ContainsKey($key)) { $file = (Safe-Name $title) + " ($n)"; $key = $file.ToLower(); $n++ }
  $used[$key] = $true

  $smart = if ($p['Smart Info']) { ' (smart, saved as a fixed list)' } else { '' }
  if ($DryRun) {
    Write-Host ("  would write: {0}.m3u  ({1} songs){2}" -f $file, $count, $smart)
  } else {
    [IO.File]::WriteAllLines((Join-Path $OutDir ($file + '.m3u')), $lines, $utf8)
    Write-Host ("  wrote: {0}.m3u  ({1} songs){2}" -f $file, $count, $smart)
  }
  $written++
}

$desk = [Environment]::GetFolderPath('Desktop')
if ($missingRows.Count) { $missingRows | Export-Csv (Join-Path $desk 'playlist-songs-not-found.csv') -NoTypeInformation -Encoding UTF8 }

Write-Host ''
Write-Host ("Playlists {0}: {1}" -f ($(if ($DryRun) { 'that would be written' } else { 'written' })), $written)
Write-Host ("Skipped (iTunes built-in lists and folders): {0}" -f $skipped)
Write-Host ("Skipped because empty or only missing songs: {0}" -f $empty)
Write-Host ("Songs not found on disk: {0}{1}" -f $missingRows.Count, $(if ($missingRows.Count) { "  (list on Desktop: playlist-songs-not-found.csv)" } else { '' }))
if (-not $DryRun) { Write-Host "Next: LMS > Settings > Basic Settings > Rescan media library > Only playlists > Rescan" }
