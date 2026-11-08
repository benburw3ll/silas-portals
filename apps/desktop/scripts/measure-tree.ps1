# Sums the memory of a process tree: the given root pids, or every process named -Name (default
# SilasPortals, the shell), plus all their descendants: core, WebView2's browser, renderer and GPU
# processes. Prints one JSON object. This is how ADR-0010 measured the shell against v0.1; the
# working set is the 1.7 GB baseline's metric, and the private working set is Task Manager's
# "Memory" column. It never prints command lines.
#   powershell -File apps\desktop\scripts\measure-tree.ps1
#   powershell -File apps\desktop\scripts\measure-tree.ps1 -RootPid 1234,5678
param([int[]]$RootPid = @(), [string]$Name = 'SilasPortals')

$procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
$perf = @{}
Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $perf[[int]$_.IDProcess] = $_ }

$roots = if ($RootPid.Count -gt 0) { $RootPid } else {
  $procs | Where-Object { $_.Name -eq "$Name.exe" } | ForEach-Object { [int]$_.ProcessId }
}
$children = @{}
foreach ($p in $procs) {
  $k = [int]$p.ParentProcessId
  if (-not $children.ContainsKey($k)) { $children[$k] = @() }
  $children[$k] += [int]$p.ProcessId
}
$seen = @{}
$queue = New-Object System.Collections.Queue
foreach ($r in $roots) { $queue.Enqueue([int]$r) }
while ($queue.Count -gt 0) {
  $id = $queue.Dequeue()
  if ($seen.ContainsKey($id)) { continue }
  # Never this script itself, when a process in the tree runs it (the #386 spike does).
  if ($id -eq $PID) { continue }
  $seen[$id] = $true
  if ($children.ContainsKey($id)) { foreach ($c in $children[$id]) { $queue.Enqueue($c) } }
}

$byName = @{}
$ws = 0; $pws = 0; $pb = 0
foreach ($id in $seen.Keys) {
  $p = $procs | Where-Object { $_.ProcessId -eq $id } | Select-Object -First 1
  if (-not $p) { continue }
  $byName[$p.Name] = 1 + [int]$byName[$p.Name]
  $c = $perf[$id]
  if ($c) { $ws += [double]$c.WorkingSet; $pws += [double]$c.WorkingSetPrivate; $pb += [double]$c.PrivateBytes }
}
[pscustomobject]@{
  processes = $seen.Count
  byName = $byName
  workingSetMB = [math]::Round($ws / 1MB, 1)
  privateWorkingSetMB = [math]::Round($pws / 1MB, 1)
  privateBytesMB = [math]::Round($pb / 1MB, 1)
} | ConvertTo-Json -Compress
