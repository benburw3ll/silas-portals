# hide-ci-windows.ps1: the owner's self-hosted CI runners start console programs for each job, and
# Windows hands some of those consoles to Windows Terminal, which shows a window for each. Closing
# such a window kills the CI step inside it, so this script HIDES the window instead (the step keeps
# running, and the window goes away with it when it ends). See docs/ci-runners.md.
#
#   -RunnersFolder <folder>  the folder that holds one folder per runner (required)
#   -List                    print the matching windows and do nothing
#
# It only touches windows of a Windows Terminal that Windows started by itself (-Embedding) and whose
# title is a path inside the runners' folder. It has no end time: it runs until the file
# stop-hide-ci-windows exists in the runners' folder, or until its powershell process ends. It logs
# to hide-ci-windows.log in the runners' folder.
param(
  [Parameter(Mandatory = $true)][string]$RunnersFolder,
  [switch]$List
)

$folder = (Resolve-Path -LiteralPath $RunnersFolder -ErrorAction Stop).Path.TrimEnd('\')
# A drive root would match every path on the drive: refuse it.
if ($folder -match '^[A-Za-z]:$' -or $folder -match '^\\\\[^\\]+\\[^\\]+$') { throw "Give the runners' folder, not a drive root: $folder" }

Add-Type @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WinList {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  public static List<string> Visible() {
    var list = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      if (sb.Length == 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      list.Add(h.ToInt64() + "|" + pid + "|" + sb.ToString());
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
'@

$log = Join-Path $folder 'hide-ci-windows.log'
$stop = Join-Path $folder 'stop-hide-ci-windows'
# A title that is a path inside the runners' folder, with Windows Terminal's "Administrator: "
# prefix when elevated (case-insensitive, as Windows paths are).
$title = '^(Administrator: )?' + [regex]::Escape($folder + '\')

function Find-CiWindows {
  $embedded = @{}
  Get-CimInstance Win32_Process -Filter "Name = 'WindowsTerminal.exe'" | ForEach-Object {
    if ($_.CommandLine -match '-Embedding') { $embedded[[uint32]$_.ProcessId] = $true }
  }
  foreach ($line in [WinList]::Visible()) {
    $parts = $line.Split('|', 3)
    if ($embedded.ContainsKey([uint32]$parts[1]) -and $parts[2] -match $title) {
      [pscustomobject]@{ Handle = [IntPtr][int64]$parts[0]; ProcessId = $parts[1]; Title = $parts[2] }
    }
  }
}

if ($List) {
  [WinList]::Visible() | ForEach-Object { $p = $_.Split('|', 3); "{0,8} {1}" -f $p[1], $p[2] }
  "--- would hide:"
  Find-CiWindows | ForEach-Object { "{0,8} {1}" -f $_.ProcessId, $_.Title }
  return
}

# A stop file left by the last stop would end this run at once.
Remove-Item -LiteralPath $stop -ErrorAction SilentlyContinue
Add-Content -Path $log -Value ("{0} watching windows under {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $folder)
while (-not (Test-Path -LiteralPath $stop)) {
  foreach ($w in Find-CiWindows) {
    [void][WinList]::ShowWindow($w.Handle, 0)   # SW_HIDE
    Add-Content -Path $log -Value ("{0} hid {1}" -f (Get-Date -Format 'HH:mm:ss'), $w.Title)
  }
  Start-Sleep -Milliseconds 700
}
Add-Content -Path $log -Value ("{0} stopped" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
