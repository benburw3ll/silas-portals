# ---------- WidgetButler IPC: named pipe \\.\pipe\widgetbutler-<name> ----------
# Commands (one line): ping | show | hide | toggle | reload. Reply: one JSON line.
# Hide keeps the widget running and refreshing: window goes fully transparent and click-through.
# Widgets are tool windows, so Alt+Tab / Task View skip them (ShowInTaskbar=$false already keeps them off the taskbar).
if (-not ('WhIpc.Win' -as [type])) { Add-Type -Namespace WhIpc -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern int GetWindowLong(System.IntPtr h,int i); [DllImport("user32.dll")] public static extern int SetWindowLong(System.IntPtr h,int i,int v);' }
function Set-ToolWindowStyle($win) { $h = (New-Object Windows.Interop.WindowInteropHelper $win).Handle; if ($h -ne [IntPtr]::Zero) { [void][WhIpc.Win]::SetWindowLong($h, -20, (([WhIpc.Win]::GetWindowLong($h, -20) -bor 0x80) -band (-bnot 0x40000))) } }
function Hide-FromAltTab($win) { if ((New-Object Windows.Interop.WindowInteropHelper $win).Handle -ne [IntPtr]::Zero) { Set-ToolWindowStyle $win } else { $win.Add_SourceInitialized({ param($s) Set-ToolWindowStyle $s }) } }
function Start-WidgetIpc([string]$name, $win, [scriptblock]$onReload) {
  Hide-FromAltTab $win
  $sync = [hashtable]::Synchronized(@{ name = $name; visible = $true; q = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'; done = 0; posted = 0; pid = $PID })
  $script:ipcSync = $sync; $script:ipcWin = $win; $script:ipcReload = $onReload
  $script:crashLog = Join-Path $WH_DATA "$name-crash.log"; try { $win.Dispatcher.add_UnhandledException({ param($s,$e) try { Add-Content $script:crashLog ("{0} {1}`r`n{2}" -f (Get-Date -f o), $e.Exception.Message, $e.Exception.StackTrace) -Encoding UTF8 } catch {}; $e.Handled = $true }) } catch {}
  $t = New-Object Windows.Threading.DispatcherTimer; $t.Interval = [TimeSpan]::FromMilliseconds(150)
  $t.Add_Tick({ $s = $script:ipcSync; $c = $null
    while ($s.q.TryDequeue([ref]$c)) { try {
        switch ($c) {
          'hide'   { $script:ipcWin.Opacity = 0; $script:ipcWin.IsHitTestVisible = $false; $s.visible = $false }
          'show'   { $script:ipcWin.Opacity = 1; $script:ipcWin.IsHitTestVisible = $true; $s.visible = $true; try { if (Get-Command Bot -EA SilentlyContinue) { Bot } } catch {} }
          'toggle' { if ($s.visible) { $script:ipcWin.Opacity = 0; $script:ipcWin.IsHitTestVisible = $false; $s.visible = $false } else { $script:ipcWin.Opacity = 1; $script:ipcWin.IsHitTestVisible = $true; $s.visible = $true } }
          'reload' { if ($script:ipcReload) { & $script:ipcReload } elseif (Get-Command Load -EA SilentlyContinue) { Load } elseif (Get-Command Render -EA SilentlyContinue) { Render } }
        } } catch {} ; $s.done++ } })
  $t.Start(); $script:ipcTimer = $t
  $rs = [runspacefactory]::CreateRunspace(); $rs.Open(); $rs.SessionStateProxy.SetVariable('sync', $sync)
  $ps = [powershell]::Create(); $ps.Runspace = $rs
  [void]$ps.AddScript({
    while ($true) {
      $p = $null
      try {
        $sec = New-Object IO.Pipes.PipeSecurity
        $sec.AddAccessRule((New-Object IO.Pipes.PipeAccessRule([Security.Principal.WindowsIdentity]::GetCurrent().User, 'ReadWrite', 'Allow')))
        $p = New-Object IO.Pipes.NamedPipeServerStream("widgetbutler-$($sync.name)", 'InOut', 1, 'Byte', 'None', 4096, 4096, $sec)
        $p.WaitForConnection()
        $r = New-Object IO.StreamReader($p); $w = New-Object IO.StreamWriter($p); $w.AutoFlush = $true
        $cmd = ("" + $r.ReadLine()).Trim().ToLower()
        if ($cmd -in 'show', 'hide', 'toggle', 'reload') {
          $sync.posted++; $want = $sync.posted; $sync.q.Enqueue($cmd)
          $sw = [Diagnostics.Stopwatch]::StartNew(); while ($sync.done -lt $want -and $sw.ElapsedMilliseconds -lt 8000) { Start-Sleep -Milliseconds 50 }
          $ok = $sync.done -ge $want
        } elseif ($cmd -eq 'ping') { $ok = $true } else { $ok = $false }
        $w.WriteLine((@{ ok = $ok; name = $sync.name; visible = $sync.visible; pid = $sync.pid; cmd = $cmd } | ConvertTo-Json -Compress))
      } catch { Start-Sleep -Milliseconds 300 } finally { if ($p) { try { $p.Dispose() } catch {} } }
    }
  })
  $script:ipcHandle = $ps.BeginInvoke(); $script:ipcPs = $ps
}