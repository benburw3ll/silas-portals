# Sums the memory of a process tree: the given root pids, or every process whose command line
# matches -Match, plus all their descendants (WebView2's browser, renderer and GPU processes).
# Prints one JSON object. Reads command lines only to match; never prints them.
param([int[]]$RootPid = @(), [string]$Match = '')

$procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine
$perf = @{}
Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $perf[[int]$_.IDProcess] = $_ }

$roots = if ($RootPid.Count -gt 0) { $RootPid } else {
  $procs | Where-Object { $_.CommandLine -and $_.CommandLine -match $Match } | ForEach-Object { [int]$_.ProcessId }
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
