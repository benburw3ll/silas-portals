# The #386 spike (spike/scene-windows, never merged): kills every WebView2 renderer process in the
# shell's own process tree, as a renderer crash would end them, so the spike can see each window
# come back (windows.rs, reload_on_crash). Only descendants of -RootPid; never another app's
# WebView2. Prints how many it killed; never prints command lines.
param([int]$RootPid)

$procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine
$children = @{}
foreach ($p in $procs) {
  $k = [int]$p.ParentProcessId
  if (-not $children.ContainsKey($k)) { $children[$k] = @() }
  $children[$k] += [int]$p.ProcessId
}
$seen = @{}
$queue = New-Object System.Collections.Queue
$queue.Enqueue($RootPid)
while ($queue.Count -gt 0) {
  $id = $queue.Dequeue()
  if ($seen.ContainsKey($id)) { continue }
  $seen[$id] = $true
  if ($children.ContainsKey($id)) { foreach ($c in $children[$id]) { $queue.Enqueue($c) } }
}
$killed = 0
foreach ($p in $procs) {
  if ($seen.ContainsKey([int]$p.ProcessId) -and $p.Name -eq 'msedgewebview2.exe' -and
      "$($p.CommandLine)" -like '*--type=renderer*') {
    try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop; $killed++ } catch {}
  }
}
[pscustomobject]@{ killed = $killed } | ConvertTo-Json -Compress
