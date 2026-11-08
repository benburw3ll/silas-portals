# The #386 spike (spike/scene-windows, never merged): CPU and GPU use of the shell's process tree
# over a span, with core's own subtree counted apart. Prints one JSON object; never prints command
# lines. The shell runs it on itself (apps/desktop/src-tauri/src/spike.rs).
#   powershell -File apps\desktop\scripts\spike-sample.ps1 -RootPid <shell> -CorePid <core> -Seconds 10
param([int]$RootPid, [int]$CorePid = 0, [int]$Seconds = 10)

function Get-Tree([int]$root) {
  $procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
  $children = @{}
  foreach ($p in $procs) {
    $k = [int]$p.ParentProcessId
    if (-not $children.ContainsKey($k)) { $children[$k] = @() }
    $children[$k] += [int]$p.ProcessId
  }
  $seen = @{}
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue($root)
  while ($queue.Count -gt 0) {
    $id = $queue.Dequeue()
    if ($seen.ContainsKey($id)) { continue }
    # Never this script itself: the shell runs it, so it sits in the shell's tree.
    if ($id -eq $PID) { continue }
    $seen[$id] = $true
    if ($children.ContainsKey($id)) { foreach ($c in $children[$id]) { $queue.Enqueue($c) } }
  }
  return @($seen.Keys)
}

function Get-CpuTimes {
  $t = @{}
  Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object {
    $t[[int]$_.IDProcess] = [double]$_.PercentProcessorTime
  }
  return $t
}

$tree = Get-Tree $RootPid
$core = if ($CorePid -gt 0) { Get-Tree $CorePid } else { @() }
$shell = @($tree | Where-Object { $core -notcontains $_ })

# GPU: the "GPU Engine" counters, whose instances name the pid ("pid_1234_luid_..."). Summed over
# the shell's processes (not core's) per sample, then averaged over the samples.
$interval = [math]::Max(1, [math]::Floor($Seconds / 60))
$samples = [math]::Max(1, [math]::Floor($Seconds / $interval))
$before = Get-CpuTimes
$t0 = Get-Date
$gpu = $null
$gpuError = $null
try {
  $sets = Get-Counter '\GPU Engine(*)\Utilization Percentage' -SampleInterval $interval -MaxSamples $samples -ErrorAction Stop
  $sums = foreach ($set in $sets) {
    $sum = 0.0
    foreach ($s in $set.CounterSamples) {
      if ($s.InstanceName -match '^pid_(\d+)_') {
        if ($shell -contains [int]$Matches[1]) { $sum += $s.CookedValue }
      }
    }
    $sum
  }
  $gpu = [math]::Round((($sums | Measure-Object -Average).Average), 2)
} catch {
  $gpuError = 'GPU Engine counters not readable'
  Start-Sleep -Seconds $Seconds
}
$after = Get-CpuTimes
$elapsed = ((Get-Date) - $t0).TotalSeconds

function Cpu-Percent($ids) {
  $d = 0.0
  foreach ($id in $ids) {
    if ($before.ContainsKey($id) -and $after.ContainsKey($id)) { $d += $after[$id] - $before[$id] }
  }
  # PercentProcessorTime is in 100 ns units: percent of one logical processor.
  return [math]::Round($d / 1e7 / $elapsed * 100, 2)
}

[pscustomobject]@{
  seconds = [math]::Round($elapsed, 1)
  shellProcesses = $shell.Count
  shellCpuPercentOfOneCore = Cpu-Percent $shell
  coreCpuPercentOfOneCore = Cpu-Percent $core
  logicalProcessors = [Environment]::ProcessorCount
  shellGpuPercent = $gpu
  gpuError = $gpuError
} | ConvertTo-Json -Compress
