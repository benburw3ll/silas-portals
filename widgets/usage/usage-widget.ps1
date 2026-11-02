param([switch]$preview,[switch]$test)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$tz=[TimeZoneInfo]::FindSystemTimeZoneById('Central Standard Time')
function Fmt($dto){ $t=[TimeZoneInfo]::ConvertTime($dto,$tz); $n=[TimeZoneInfo]::ConvertTime([DateTimeOffset]::Now,$tz); if($t.Date -eq $n.Date){$t.ToString('h:mm tt')}else{$t.ToString('ddd h:mm tt')} }
function Get-Codex {
  $r=@{}; $files=Get-ChildItem "$env:USERPROFILE\.codex\sessions" -Recurse -Filter *.jsonl -EA SilentlyContinue | sort LastWriteTime -Desc | select -First 10
  foreach($f in $files){ $m=Select-String -Path $f.FullName -Pattern '"primary":\{' -EA SilentlyContinue | select -Last 1
    if($m){ try{ $o=$m.Line|ConvertFrom-Json; $rl=$o.payload.rate_limits
      foreach($k in 'primary','secondary'){ $rw=$rl.$k; if($rw){ $used=[double]$rw.used_percent
        $ra= if($rw.resets_at){[DateTimeOffset]::FromUnixTimeSeconds([long]$rw.resets_at)} else {([DateTimeOffset]$o.timestamp).AddSeconds([double]$rw.resets_in_seconds)}
        if($ra -lt [DateTimeOffset]::Now){$used=0}
        $r[$k]=@{left=[math]::Round(100-$used);reset=$ra;min=$rw.window_minutes} } }
      return $r }catch{} } }
  $r }
function Get-Claude { $r=@{}; try{ $f=Get-Item "$WH_DATA\claude-limits.json" -EA Stop; $o=Get-Content $f.FullName -Raw|ConvertFrom-Json; $r.upd=[DateTimeOffset]$f.LastWriteTime
  foreach($k in 'five_hour','seven_day'){ $rw=$o.$k; if($rw -and $rw.resets_at){ $used=[double]$rw.used_percentage; $ra=[DateTimeOffset]::FromUnixTimeSeconds([long]$rw.resets_at)
    if($ra -lt [DateTimeOffset]::Now){$used=0}; $r[$k]=@{left=[math]::Round(100-$used);reset=$ra} } } }catch{}; $r }
$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;Topmost=$false;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Left=([Windows.SystemParameters]::WorkArea.Right-300);Top=40}
$wa=[Windows.SystemParameters]::WorkArea
function Hex($s){ New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function Txt($t,$sz,$wt,$col){ New-Object Windows.Controls.TextBlock -Property @{Text=$t;FontSize=$sz;FontWeight=$wt;Foreground=(Hex $col);VerticalAlignment='Center'} }
$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;Topmost=$false;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Left=($wa.Right-402);Top=2;FontFamily=(New-Object Windows.Media.FontFamily 'Segoe UI Variable Display, Segoe UI');Opacity=0}
. "$WH_SHARED\layout-lib.ps1"; LoadPos 'usage'
$outer=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=20;Padding='16,14,16,16';Background=(New-Object Windows.Media.SolidColorBrush ([Windows.Media.Color]::FromArgb(222,22,22,26)));BorderBrush=(Hex '#22FFFFFF');BorderThickness=1}
$outer.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=24;ShadowDepth=4;Opacity=0.55;Direction=270}
$root=New-Object Windows.Controls.StackPanel -Property @{Width=340}; $outer.Child=$root; $w.Content=$outer
$hdr=New-Object Windows.Controls.StackPanel -Property @{Margin='2,0,0,10';Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll'}
$hdr.Children.Add((Txt 'Usage' 20 'Bold' '#FFFFFFFF'))|Out-Null; $script:sub=Txt '' 11 'Normal' '#99FFFFFF'; $hdr.Children.Add($script:sub)|Out-Null; $root.Children.Add($hdr)|Out-Null
function Section($name,$accent){ $c=New-Object Windows.Controls.Border -Property @{CornerRadius=16;Padding='14,10,14,12';Margin='0,0,0,10';Background=(Hex '#14FFFFFF');BorderBrush=(Hex '#14FFFFFF');BorderThickness=1}
  $sp=New-Object Windows.Controls.StackPanel; $c.Child=$sp; $h=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,0,0,2'}
  $h.Children.Add((New-Object Windows.Shapes.Ellipse -Property @{Width=8;Height=8;Fill=(Hex $accent);Margin='0,0,8,0';VerticalAlignment='Center'}))|Out-Null; $h.Children.Add((Txt $name 15 'Bold' '#FFFFFFFF'))|Out-Null
  $sp.Children.Add($h)|Out-Null; $root.Children.Add($c)|Out-Null; $sp }
function Bar($parent,$label){ $dp=New-Object Windows.Controls.DockPanel -Property @{Margin='0,8,0,4'}
  $v=Txt '' 13 'SemiBold' '#FFFFFFFF'; [Windows.Controls.DockPanel]::SetDock($v,'Right'); $dp.Children.Add($v)|Out-Null; $dp.Children.Add((Txt $label 12 'Normal' '#CCFFFFFF'))|Out-Null; $parent.Children.Add($dp)|Out-Null
  $track=New-Object Windows.Controls.Border -Property @{Height=10;CornerRadius=5;Background=(Hex '#2EFFFFFF')}
  $g=New-Object Windows.Controls.Grid; $track.Child=$g
  $fill=New-Object Windows.Controls.Border -Property @{CornerRadius=5;HorizontalAlignment='Left';Width=0}; $g.Children.Add($fill)|Out-Null; $parent.Children.Add($track)|Out-Null
  $r=Txt '' 11 'Normal' '#88FFFFFF'; $r.Margin='0,4,0,0'; $parent.Children.Add($r)|Out-Null
  $cd=New-Object Windows.Controls.Border -Property @{CornerRadius=10;Padding='10,6';Margin='0,6,0,0';Visibility='Collapsed';Background=(Hex '#26FF453A');BorderBrush=(Hex '#55FF7A50');BorderThickness=1}
  $cdp=New-Object Windows.Controls.DockPanel; $cd.Child=$cdp
  $ck=Txt '' 11 'Normal' '#AAFFFFFF'; [Windows.Controls.DockPanel]::SetDock($ck,'Right'); $cdp.Children.Add($ck)|Out-Null
  $ct=Txt '' 14 'SemiBold' '#FFFFB4A0'; $ct.FontFamily='Segoe UI Variable Display, Segoe UI, Segoe UI Emoji'; $cdp.Children.Add($ct)|Out-Null
  $pa=New-Object Windows.Media.Animation.DoubleAnimation 1,0.55,([TimeSpan]::FromSeconds(1.1)); $pa.AutoReverse=$true; $pa.RepeatBehavior=[Windows.Media.Animation.RepeatBehavior]::Forever; $ct.BeginAnimation([Windows.UIElement]::OpacityProperty,$pa)
  $parent.Children.Add($cd)|Out-Null
  @{v=$v;fill=$fill;r=$r;cd=$cd;ct=$ct;ck=$ck;target=$null} }
function Col($p){ if($p -ge 50){'#FF34C759','#FF7BE08A'}elseif($p -ge 20){'#FFFF9F0A','#FFFFC861'}else{'#FFFF453A','#FFFF7A70'} }
function SetBar($b,$left,$reset,$extra=''){ if($null -eq $left){ $b.v.Text='n/a'; $b.r.Text='No data yet'; $b.fill.Width=0; return }
  $b.v.Text="$left% left"; $cs=Col $left; $gb=New-Object Windows.Media.LinearGradientBrush ([Windows.Media.ColorConverter]::ConvertFromString($cs[0])),([Windows.Media.ColorConverter]::ConvertFromString($cs[1])),0; $b.fill.Background=$gb
  $b.fill.BeginAnimation([Windows.FrameworkElement]::WidthProperty,(New-Object Windows.Media.Animation.DoubleAnimation ([double](308*[math]::Max(0,[math]::Min(100,$left))/100)),([TimeSpan]::FromMilliseconds(450))))
  $b.r.Text="Resets $(Fmt $reset)$extra"
  if($left -lt 1 -and $reset -gt [DateTimeOffset]::Now){ $b.target=$reset; $b.r.Visibility='Collapsed'; $b.cd.Visibility='Visible'; $b.cd.Background=Hex '#26FF453A'; $b.cd.BorderBrush=Hex '#55FF7A50'; $b.ck.Text=(Fmt $reset); Tick1 $b }
  else { $b.target=$null; $b.r.Visibility='Visible'; $b.cd.Visibility='Collapsed' } }
function Tick1($b){ if(-not $b.target){return}; $s=($b.target-[DateTimeOffset]::Now).TotalSeconds
  if($s -le 0){ $b.target=$null; $b.ct.Text="Unlocked $([char]0x2713)"; $b.ct.Foreground=Hex '#FF7BE08A'; $b.cd.Background=Hex '#2234C759'; $b.cd.BorderBrush=Hex '#5534C759'; $script:needUpd=$true; return }
  $b.ct.Foreground=Hex '#FFFFB4A0'; $t=[TimeSpan]::FromSeconds([math]::Floor($s))
  $txt= if($t.TotalDays -ge 1){'{0}d {1}h {2:00}m' -f [int][math]::Floor($t.TotalDays),$t.Hours,$t.Minutes}else{'{0}h {1:00}m {2:00}s' -f [int][math]::Floor($t.TotalHours),$t.Minutes,$t.Seconds}
  $b.ct.Text="$([char]::ConvertFromUtf32(0x1F512)) Unlocks in $txt" }
$cx=Section 'Codex' '#FF10A37F'; $b5=Bar $cx '5-hour window'; $bw=Bar $cx 'Weekly'
$cc=Section 'Claude' '#FFCC785C'; $c5=Bar $cc '5-hour window'; $cw=Bar $cc 'Weekly'
$xx=Section 'Claude API' '#FFD97757'; $bx=Bar $xx 'AI budget (daily / monthly / total caps)'
$root.Children[$root.Children.Count-1].Margin='0'
function Get-Ai { $t=(Get-Content (Join-Path $WH_SECRETS 'hub-tokens.json') -Raw|ConvertFrom-Json).usage
  $s=Invoke-RestMethod 'http://127.0.0.1:8766/ai/usage' -Headers @{Authorization="Bearer $t"} -TimeoutSec 5; $k=$s.caps
  $pct={ param($spent,$cap) 100*([double]$cap-[double]$spent)/[double]$cap }
  $left=[math]::Round([math]::Max(0,[math]::Min((& $pct $s.today $k.daily_usd),[math]::Min((& $pct $s.month $k.monthly_usd),(& $pct $s.total $k.total_usd)))),1)
  $why= if([double]$s.total -ge [double]$k.total_usd){'Total AI cap reached'}elseif([double]$s.month -ge [double]$k.monthly_usd){'Monthly AI cap reached'}else{'Daily AI cap reached'}
  @{s=$s;left=$left;why=$why} }
function SetAi { $x=Get-Ai; $s=$x.s; $bx.v.Text="$($x.left)% left"; $cs=Col $x.left
  $bx.fill.Background=New-Object Windows.Media.LinearGradientBrush ([Windows.Media.ColorConverter]::ConvertFromString($cs[0])),([Windows.Media.ColorConverter]::ConvertFromString($cs[1])),0
  $bx.fill.BeginAnimation([Windows.FrameworkElement]::WidthProperty,(New-Object Windows.Media.Animation.DoubleAnimation ([double](308*$x.left/100)),([TimeSpan]::FromMilliseconds(450))))
  $bx.r.Text=('${0:N3} today of ${1}  {4}  ${2:N2} month of ${3}  {4}  {5} calls today' -f [double]$s.today,$s.caps.daily_usd,[double]$s.month,$s.caps.monthly_usd,[char]0xB7,$s.todayCalls)
  if($x.left -lt 1){ $bx.r.Visibility='Collapsed'; $bx.cd.Visibility='Visible'; $bx.ct.Text="$([char]::ConvertFromUtf32(0x1F512)) $($x.why)"; $bx.ck.Text= if($x.why -like 'Daily*'){'resets at midnight'}else{'see ai-config.json'} } else { $bx.r.Visibility='Visible'; $bx.cd.Visibility='Collapsed' } }
function Upd { $c=Get-Codex
  if($c['primary']){SetBar $b5 $c['primary'].left $c['primary'].reset}else{SetBar $b5 $null $null}
  if($c['secondary']){SetBar $bw $c['secondary'].left $c['secondary'].reset}else{SetBar $bw $null $null}
  $a=Get-Claude; $st= if($a.upd -and ([DateTimeOffset]::Now-$a.upd).TotalHours -gt 6){"  $([char]0xB7)  stale"}else{''}
  if($a['five_hour']){SetBar $c5 $a['five_hour'].left $a['five_hour'].reset $st}else{SetBar $c5 $null $null}
  if($a['seven_day']){SetBar $cw $a['seven_day'].left $a['seven_day'].reset $st}else{SetBar $cw $null $null}
  try{SetAi}catch{$bx.v.Text='n/a'}; $script:sub.Text="Updated $((Get-Date).ToString('h:mm tt'))" }
Add-Type -Namespace W -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr a,int x,int y,int cx,int cy,uint f);'
function Bot { if($script:locked -eq $false){return}; $h=(New-Object Windows.Interop.WindowInteropHelper $w).Handle; if($h -ne [IntPtr]::Zero){[W.Z]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0013)|Out-Null} }
$w.Add_SourceInitialized({Bot}); $w.Add_Activated({Bot})
$w.Add_Loaded({ $w.BeginAnimation([Windows.Window]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(350)))) })
$outer.Add_MouseLeftButtonDown({ if($script:locked -ne $false){return}; try{$w.DragMove()}catch{}; SavePos 'usage'; Bot })
$cm=New-Object Windows.Controls.ContextMenu; $mi=New-Object Windows.Controls.MenuItem -Property @{Header='Refresh'}; $mi.Add_Click({Upd}); $cm.Items.Add($mi)|Out-Null
$mc=New-Object Windows.Controls.MenuItem -Property @{Header='Close'}; $mc.Add_Click({$w.Close()}); $cm.Items.Add($mc)|Out-Null; $outer.ContextMenu=$cm
$tm=New-Object Windows.Threading.DispatcherTimer; $tm.Interval=[TimeSpan]::FromSeconds(60); $tm.Add_Tick({Upd;Bot}); $tm.Start()
$tk=New-Object Windows.Threading.DispatcherTimer; $tk.Interval=[TimeSpan]::FromSeconds(1); $tk.Add_Tick({ foreach($x in $b5,$bw,$c5,$cw){Tick1 $x}; if($script:needUpd){ $script:needUpd=$false; $tk2=New-Object Windows.Threading.DispatcherTimer; $tk2.Interval=[TimeSpan]::FromSeconds(3); $tk2.Add_Tick({ param($o) $o.Stop(); Upd }); $tk2.Start() } }); $tk.Start()
Upd
if($test){ "CD5h=[$($b5.ct.Text) @ $($b5.ck.Text) vis=$($b5.cd.Visibility)] $($b5.v.Text) $($b5.r.Text) | $($bw.v.Text) $($bw.r.Text) | Claude $($c5.v.Text) $($c5.r.Text) / $($cw.v.Text) $($cw.r.Text) | AI $($bx.v.Text) $($bx.r.Text)"; return }
. "$WH_SHARED\lock-lib.ps1"; AttachLock 'usage' {SavePos 'usage'}
if($preview){ $pv=New-Object Windows.Threading.DispatcherTimer; $pv.Interval=[TimeSpan]::FromMilliseconds(900); $pv.Add_Tick({ $pv.Stop(); $w.UpdateLayout(); $el=$w.Content; $W2=$w.ActualWidth; $H2=$w.ActualHeight
  $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$W2),([int]$H2),96,96,([Windows.Media.PixelFormats]::Pbgra32); $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen()
  $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $w.Content),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.Close(); $rt.Render($dv)
  $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$WH_ROOT\archive\usage-widgets\usage-preview.png"); $en.Save($fs); $fs.Close()
  "saved $($b5.ct.Text)"|Out-Host; $w.Close() }); $pv.Start(); $w.Left=-5000; $w.ShowActivated=$false }
if(-not $preview){ try{ . "$WH_SHARED\widget-ipc.ps1"; Start-WidgetIpc 'usage' $w }catch{} }
$w.ShowDialog()|Out-Null




