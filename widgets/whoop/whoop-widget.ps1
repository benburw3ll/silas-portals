param([switch]$preview)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$ErrorActionPreference='Continue'
$U="$WH_DATA"; $D="$WH_WIDGETS\whoop"; $log="$WH_DATA\whoop\whoop.log"
function Log($m){ try{ Add-Content $log "$(Get-Date -f s) widget: $m" }catch{} }
# ---------- look (shared dark palette) ----------
$PAL=@{bg='#FF111217';panel='#FF181B1F';border='#FF2A2D35';text='#FFCCCCDC';muted='#FF8E8E9E';blue='#FF5794F2';orange='#FFFF9830';yellow='#FFFADE2A';green='#FF73BF69';wg='#FF16EC06';wy='#FFFFDE00';wr='#FFFF0026';strain='#FF0093E7';sleep='#FF7BA1BB'}
$mono=New-Object Windows.Media.FontFamily 'Cascadia Mono, Consolas'; $uiFont=New-Object Windows.Media.FontFamily 'Segoe UI'
function Hex($s){ New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function T($t,$sz,$col,$mo,$wt){ $tb=New-Object Windows.Controls.TextBlock -Property @{Text=$t;FontSize=$sz;Foreground=(Hex $col);VerticalAlignment='Center'}; if($mo){$tb.FontFamily=$mono}; if($wt){$tb.FontWeight=$wt}; $tb }
function RecCol($v){ if($v -eq $null){$PAL.muted}elseif($v -ge 67){$PAL.wg}elseif($v -ge 34){$PAL.wy}else{$PAL.wr} }
function Stat($title,$wd){ $b=New-Object Windows.Controls.Border -Property @{Width=$wd;Height=58;Background=(Hex $PAL.panel);BorderBrush=(Hex $PAL.border);BorderThickness=1;CornerRadius=3;Padding='8,4,8,5'}
  $sp=New-Object Windows.Controls.StackPanel; $b.Child=$sp; $sp.Children.Add((T $title 10 $PAL.muted))|Out-Null
  $ln=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; $v=T '--' 20 $PAL.text $true 'SemiBold'; $u=T '' 10 $PAL.muted; $u.VerticalAlignment='Bottom'; $u.Margin='3,0,0,4'
  $ln.Children.Add($v)|Out-Null; $ln.Children.Add($u)|Out-Null; $sp.Children.Add($ln)|Out-Null; @{b=$b;v=$v;u=$u} }
# ---------- window ----------
$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;Topmost=$false;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Left=1380;Top=8;Title='WHOOP';FontFamily=$uiFont;Opacity=0}
. "$WH_SHARED\layout-lib.ps1"; $hadPos=$false; try{ $hadPos=[bool]((Get-Content "$U\layout.json" -Raw|ConvertFrom-Json).whoop) }catch{}; LoadPos 'whoop'
$outer=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=6;Padding='12,10,12,12';Background=(Hex $PAL.bg);BorderBrush=(Hex $PAL.border);BorderThickness=1}
$outer.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=22;ShadowDepth=4;Opacity=0.55;Direction=270}
$root=New-Object Windows.Controls.StackPanel -Property @{Width=300}; $outer.Child=$root; $w.Content=$outer
$hdr=New-Object Windows.Controls.StackPanel -Property @{Margin='0,0,0,8';Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll'}
$hdr.Children.Add((T 'WHOOP' 17 '#FFFFFFFF' $false 'Bold'))|Out-Null; $script:status=T '' 11 $PAL.muted; $hdr.Children.Add($script:status)|Out-Null; $root.Children.Add($hdr)|Out-Null
# connected body: 4 dials row + compact info line
$script:body=New-Object Windows.Controls.StackPanel
function ArcGeo($pct,$r,$c){ $a=[math]::Max(0.001,[math]::Min(99.999,[double]$pct))/100*2*[math]::PI; $ic=[Globalization.CultureInfo]::InvariantCulture
  $ex=$c+$r*[math]::Sin($a); $ey=$c-$r*[math]::Cos($a); [Windows.Media.Geometry]::Parse(("M {0},{1} A {2},{2} 0 {3} 1 {4},{5}" -f $c.ToString($ic),($c-$r).ToString($ic),$r.ToString($ic),$(if($a -gt [math]::PI){1}else{0}),$ex.ToString($ic),$ey.ToString($ic))) }
function Dial($label){ $sp=New-Object Windows.Controls.StackPanel -Property @{Width=69;Margin='0,0,2,0'}
  $g=New-Object Windows.Controls.Grid -Property @{Width=62;Height=62;HorizontalAlignment='Center'}
  $g.Children.Add((New-Object Windows.Shapes.Ellipse -Property @{Stroke=(Hex '#FF22252B');StrokeThickness=5}))|Out-Null
  $arc=New-Object Windows.Shapes.Path -Property @{StrokeThickness=5;StrokeStartLineCap='Round';StrokeEndLineCap='Round'}; $g.Children.Add($arc)|Out-Null
  $v=T '--' 15 $PAL.muted $true 'Bold'; $v.HorizontalAlignment='Center'; $g.Children.Add($v)|Out-Null; $sp.Children.Add($g)|Out-Null
  $l=T $label 10 $PAL.muted $false 'SemiBold'; $l.HorizontalAlignment='Center'; $l.Margin='0,3,0,0'; $sp.Children.Add($l)|Out-Null
  $s=T '' 9 $PAL.muted; $s.HorizontalAlignment='Center'; $sp.Children.Add($s)|Out-Null; @{sp=$sp;arc=$arc;v=$v;s=$s} }
function SetDial($dl,$txt,$frac,$col,$sub){ $dl.v.Text=$txt; $dl.v.Foreground=Hex $col; $dl.s.Text=$sub; if($frac -ne $null -and $frac -gt 0){ $dl.arc.Data=ArcGeo ($frac*100) 28.5 31; $dl.arc.Stroke=Hex $col } else { $dl.arc.Data=$null } }
$db=New-Object Windows.Controls.Border -Property @{Background=(Hex $PAL.panel);BorderBrush=(Hex $PAL.border);BorderThickness=1;CornerRadius=3;Padding='6,8,4,6'}
$dr=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; $db.Child=$dr
$script:dRec=Dial 'RECOVERY'; $script:dStr=Dial 'STRAIN'; $script:dSlp=Dial 'SLEEP'; $script:dSts=Dial 'STRESS'
foreach($x in $script:dRec,$script:dStr,$script:dSlp,$script:dSts){ $dr.Children.Add($x.sp)|Out-Null }
$script:dSts.sp.ToolTip="WHOOP's Stress Monitor score isn't available in the WHOOP developer API (v2), so it can't be shown here."
$script:body.Children.Add($db)|Out-Null
$script:info=T '' 10 $PAL.text $true; $script:info.Margin='2,6,0,0'; $script:body.Children.Add($script:info)|Out-Null
$hb=New-Object Windows.Controls.Border -Property @{Background=(Hex $PAL.panel);BorderBrush=(Hex $PAL.border);BorderThickness=1;CornerRadius=3;Padding='8,5,8,6';Margin='0,8,0,0'}
$hsp=New-Object Windows.Controls.StackPanel; $hb.Child=$hsp; $hh=New-Object Windows.Controls.DockPanel -Property @{LastChildFill=$false;Margin='0,0,0,4'}; $hh.Children.Add((T 'Last 7 days' 11 $PAL.text $false 'SemiBold'))|Out-Null
$lgd=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; [Windows.Controls.DockPanel]::SetDock($lgd,'Right')
$lgd.Children.Add((New-Object Windows.Shapes.Rectangle -Property @{Width=8;Height=8;Fill=(Hex $PAL.wg);Margin='0,0,4,0';VerticalAlignment='Center'}))|Out-Null; $lgd.Children.Add((T 'recovery %' 9 $PAL.muted))|Out-Null
$lgd.Children.Add((New-Object Windows.Shapes.Rectangle -Property @{Width=10;Height=2;Fill=(Hex $PAL.strain);Margin='8,0,4,0';VerticalAlignment='Center'}))|Out-Null; $lgd.Children.Add((T 'strain' 9 $PAL.muted))|Out-Null
$hh.Children.Add($lgd)|Out-Null; $hsp.Children.Add($hh)|Out-Null
$script:hc=New-Object Windows.Controls.Canvas -Property @{Width=282;Height=118;ClipToBounds=$true}; $hsp.Children.Add($script:hc)|Out-Null; $script:body.Children.Add($hb)|Out-Null; $root.Children.Add($script:body)|Out-Null
# connect state
$script:conn=New-Object Windows.Controls.StackPanel -Property @{Visibility='Collapsed'}
$cm1=T 'Not connected to WHOOP yet.' 12 $PAL.text; $cm1.Margin='0,0,0,8'; $script:conn.Children.Add($cm1)|Out-Null
$cb=New-Object Windows.Controls.Border -Property @{Background=(Hex '#FF3D71D9');CornerRadius=2;Padding='14,7';Cursor='Hand';HorizontalAlignment='Left'}; $cb.Child=(T 'Connect WHOOP' 13 '#FFFFFFFF' $false 'SemiBold')
$cb.Add_MouseEnter({ param($o) $o.Opacity=0.85 }); $cb.Add_MouseLeave({ param($o) $o.Opacity=1 })
$cb.Add_MouseLeftButtonUp({ Start-Process powershell.exe -ArgumentList @('-NoProfile','-STA','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',"`"$D\whoop-login.ps1`"") -WindowStyle Hidden })
$script:conn.Children.Add($cb)|Out-Null; $root.Children.Add($script:conn)|Out-Null
# ---------- logic ----------
function SetArc($pct,$col){ $a=[math]::Max(0.001,[math]::Min(99.999,[double]$pct))/100*2*[math]::PI; $r=35.5; $cx=39; $cy=39
  $sx=$cx; $sy=$cy-$r; $ex=$cx+$r*[math]::Sin($a); $ey=$cy-$r*[math]::Cos($a); $lg= if($a -gt [math]::PI){1}else{0}
  $script:arc.Data=[Windows.Media.Geometry]::Parse(("M {0},{1} A {2},{2} 0 {3} 1 {4},{5}" -f $sx,$sy,$r,$lg,$ex.ToString([Globalization.CultureInfo]::InvariantCulture),$ey.ToString([Globalization.CultureInfo]::InvariantCulture))); $script:arc.Stroke=Hex $col }
function Ago($iso){ try{ $d=[DateTimeOffset]::Parse($iso).LocalDateTime; $m=[int]((Get-Date)-$d).TotalMinutes; $tt=$d.ToString('h:mm tt'); if($m -lt 1){"just now ($tt)"}elseif($m -lt 60){"$m min ago ($tt)"}else{"$($d.ToString('ddd h:mm tt'))"} }catch{''} }
function N($v,$f){ if($v -eq $null -or "$v" -eq ''){'--'}else{ ([double]$v).ToString($f,[Globalization.CultureInfo]::InvariantCulture) } }
function Ln($x1,$y1,$x2,$y2,$col,$th){ $script:hc.Children.Add((New-Object Windows.Shapes.Line -Property @{X1=$x1;Y1=$y1;X2=$x2;Y2=$y2;Stroke=(Hex $col);StrokeThickness=$th}))|Out-Null }
function At($el,$x,$y){ [Windows.Controls.Canvas]::SetLeft($el,$x); [Windows.Controls.Canvas]::SetTop($el,$y); $script:hc.Children.Add($el)|Out-Null }
function DrawHist($hist){ $cv=$script:hc; $cv.Children.Clear(); $hist=@($hist|?{$_}); if(-not $hist.Count){ At (T 'No history yet' 10 $PAL.muted) 100 50; return }
  $lw=24; $rw=20; $ph=96; $pw=282-$lw-$rw; $n=7; $slot=$pw/$n
  foreach($g in 0,50,100){ $y=[math]::Round($ph*(1-$g/100))+0.5; Ln $lw $y ($lw+$pw) $y '#FF262A31' 1; At (T "$g" 8 $PAL.muted $true) 0 ([math]::Max(0,[math]::Min($ph-10,$y-6))) }
  foreach($sv in 0,7,14,21){ $y=$ph*(1-$sv/21); $tb=T "$sv" 8 $PAL.strain $true; At $tb ($lw+$pw+4) ([math]::Max(0,[math]::Min($ph-10,$y-6))) }
  $off=$n-$hist.Count; $pts=@()
  for($i=0;$i -lt $hist.Count;$i++){ $d=$hist[$i]; $cx=$lw+$slot*($i+$off)+$slot/2
    if($d.recovery -ne $null){ $hgt=[math]::Max(2,$ph*[double]$d.recovery/100); $rc=New-Object Windows.Shapes.Rectangle -Property @{Width=[math]::Max(4,$slot-12);Height=$hgt;RadiusX=2;RadiusY=2;Fill=(Hex (RecCol $d.recovery));Opacity=0.85;ToolTip="$($d.weekday) $($d.date): recovery $($d.recovery)%, strain $($d.strain)"}; At $rc ($cx-($slot-12)/2) ($ph-$hgt)
      $lt=T "$(N $d.recovery '0')" 8 '#FF111217' $true 'Bold'; if($hgt -ge 14){ $lt.Width=$slot-12; $lt.TextAlignment='Center'; At $lt ($cx-($slot-12)/2) ($ph-$hgt+1) } }
    if($d.strain -ne $null){ $pts+=[Windows.Point]::new($cx,$ph*(1-[double]$d.strain/21)) }
    $wl=T "$($d.weekday)" 9 $(if($i -eq $hist.Count-1){$PAL.text}else{$PAL.muted}); $wl.Width=$slot; $wl.TextAlignment='Center'; At $wl ($cx-$slot/2) ($ph+3) }
  if($pts.Count -gt 1){ $pl=New-Object Windows.Shapes.Polyline -Property @{Stroke=(Hex $PAL.strain);StrokeThickness=2;StrokeLineJoin='Round'}; foreach($p in $pts){$pl.Points.Add($p)}; $cv.Children.Add($pl)|Out-Null }
  foreach($p in $pts){ $e=New-Object Windows.Shapes.Ellipse -Property @{Width=6;Height=6;Fill=(Hex $PAL.strain);Stroke=(Hex '#FF111217');StrokeThickness=1}; At $e ($p.X-3) ($p.Y-3) } }
function Render { $s=$null; try{ if(Test-Path "$WH_DATA\whoop\latest.json"){ $s=(Get-Content "$WH_DATA\whoop\latest.json" -Raw).TrimStart([char]0xFEFF)|ConvertFrom-Json } }catch{ Log "read: $($_.Exception.Message)" }
  $tokOk=Test-Path "$WH_SECRETS\whoop-tokens.json"
  if(-not $tokOk -or ($s -and ($s.status -eq 'not_connected' -or $s.status -eq 'reauth_needed'))){ $script:body.Visibility='Collapsed'; $script:conn.Visibility='Visible'
    $script:status.Text= if($s.status -eq 'reauth_needed'){"$([char]0x25CF) Login expired - reconnect"}else{"$([char]0x25CF) Connect WHOOP to see your data"}; $script:status.Foreground=Hex $PAL.yellow; return }
  $script:conn.Visibility='Collapsed'; $script:body.Visibility='Visible'
  $d= if($s.status -eq 'ok'){$s}elseif($s.last_good){$s.last_good}else{$null}
  if(-not $d){ $script:status.Text= if($s.status -eq 'error'){"$([char]0x25CF) Can't reach WHOOP - retrying"}else{'Loading...'}; $script:status.Foreground=Hex $PAL.muted; return }
  $rv=$d.recovery.score; $rc=RecCol $rv
  SetDial $script:dRec $(if($rv -ne $null){"$(N $rv '0')%"}else{'--'}) $(if($rv -ne $null){[double]$rv/100}) $rc $(if($rv -eq $null){'no data'}elseif($rv -ge 67){'green'}elseif($rv -ge 34){'yellow'}else{'red'})
  $sv=$d.strain.day_strain; SetDial $script:dStr (N $sv '0.0') $(if($sv -ne $null){[double]$sv/21}) $PAL.strain 'of 21'
  $sl=$d.sleep.performance_pct; $h=$d.sleep.hours_slept; $hs= if($h -ne $null){ "{0}:{1:00} h" -f [math]::Floor($h),[math]::Round(($h-[math]::Floor($h))*60) }else{''}
  SetDial $script:dSlp $(if($sl -ne $null){"$(N $sl '0')%"}else{'--'}) $(if($sl -ne $null){[double]$sl/100}) $PAL.sleep $hs
  SetDial $script:dSts 'n/a' $null $PAL.muted 'not in API'
  $dot=" $([char]0x00B7) "; $script:info.Text="HRV $(N $d.recovery.hrv_ms '0') ms${dot}RHR $(N $d.recovery.resting_hr '0') bpm${dot}SpO2 $(N $d.recovery.spo2 '0')%${dot}Skin $(N $d.recovery.skin_temp_c '0.0')$([char]0x00B0)C"
  DrawHist $d.history
  if($s.status -eq 'ok'){ $script:status.Text="$([char]0x2713) Updated $(Ago $s.updated_at)"; $script:status.Foreground=Hex $PAL.green2 } else { $script:status.Text="$([char]0x25CF) Offline - last data $(Ago $d.updated_at)"; $script:status.Foreground=Hex $PAL.orange }
  if(-not $script:status.Foreground){} }
$PAL.green2='#FF73BF69'
function StartFetch { if($preview){return}; try{ Start-Process powershell.exe -ArgumentList @('-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',"`"$D\whoop-fetch.ps1`"") -WindowStyle Hidden; $script:lastFetch=Get-Date }catch{ Log "fetch start: $($_.Exception.Message)" } }
# ---------- desktop behaviour ----------
Add-Type -Namespace WTW -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr a,int x,int y,int cx,int cy,uint f);'
function Bot { if($script:locked -eq $false){return}; $h=(New-Object Windows.Interop.WindowInteropHelper $w).Handle; if($h -ne [IntPtr]::Zero){[WTW.Z]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0013)|Out-Null} }
$w.Add_ContentRendered({ $wa=[Windows.SystemParameters]::WorkArea; if($w.Top+$w.ActualHeight -gt $wa.Bottom){ $w.Top=[math]::Max($wa.Top,$wa.Bottom-$w.ActualHeight); SavePos 'whoop' } }); $w.Add_SourceInitialized({Bot}); $w.Add_Deactivated({Bot})
$w.Add_Loaded({ $w.BeginAnimation([Windows.Window]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(350)))) })
$hdr.Add_MouseLeftButtonDown({ param($s,$e) if($script:locked -ne $false){return}; try{$w.DragMove()}catch{}; SavePos 'whoop' })
$cm=New-Object Windows.Controls.ContextMenu; $mi=New-Object Windows.Controls.MenuItem -Property @{Header='Refresh now'}; $mi.Add_Click({StartFetch}); $cm.Items.Add($mi)|Out-Null
$mr=New-Object Windows.Controls.MenuItem -Property @{Header='Reconnect WHOOP'}; $mr.Add_Click({ Start-Process powershell.exe -ArgumentList @('-NoProfile','-STA','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',"`"$D\whoop-login.ps1`"") -WindowStyle Hidden }); $cm.Items.Add($mr)|Out-Null
$mo=New-Object Windows.Controls.MenuItem -Property @{Header='Open folder'}; $mo.Add_Click({ Start-Process explorer.exe $D }); $cm.Items.Add($mo)|Out-Null
$mc=New-Object Windows.Controls.MenuItem -Property @{Header='Close'}; $mc.Add_Click({$w.Close()}); $cm.Items.Add($mc)|Out-Null; $outer.ContextMenu=$cm
$w.Dispatcher.Add_UnhandledException({ param($s,$e) Log $e.Exception.Message; $e.Handled=$true })
$script:lastFetch=[datetime]::MinValue; $script:lastM=$null; $script:hadTok=Test-Path "$WH_SECRETS\whoop-tokens.json"
$tm=New-Object Windows.Threading.DispatcherTimer; $tm.Interval=[TimeSpan]::FromSeconds(10)
$tm.Add_Tick({ $tok=Test-Path "$WH_SECRETS\whoop-tokens.json"; if($tok -and -not $script:hadTok){ StartFetch }; $script:hadTok=$tok
  if($tok -and ((Get-Date)-$script:lastFetch).TotalMinutes -ge 15){ StartFetch }
  $m= try{ (Get-Item "$WH_DATA\whoop\latest.json" -EA Stop).LastWriteTimeUtc }catch{ $null }; if($m -ne $script:lastM){ $script:lastM=$m; Render } elseif(((Get-Date).Second) -lt 10){ Render }
  if(-not $w.IsActive){Bot} }); $tm.Start()
. "$WH_SHARED\lock-lib.ps1"; AttachLock 'whoop' {SavePos 'whoop'}
Render; if($script:hadTok){ StartFetch }
if($preview){ $w.Left=-5000; $w.ShowActivated=$false; $pv=New-Object Windows.Threading.DispatcherTimer; $pv.Interval=[TimeSpan]::FromMilliseconds(800)
  $pv.Add_Tick({ $pv.Stop(); $w.UpdateLayout(); $el=$w.Content; $pwd=$w.ActualWidth; $pht=$w.ActualHeight; $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$pwd),([int]$pht),96,96,([Windows.Media.PixelFormats]::Pbgra32)
    $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$pwd,$pht)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $el),$null,(New-Object Windows.Rect 0,0,$pwd,$pht)); $dc.Close(); $rt.Render($dv)
    $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$WH_ROOT\archive\whoop-widget\whoop-preview.png"); $en.Save($fs); $fs.Close(); "preview saved"|Out-Host; $w.Close() }); $pv.Start() }
elseif(-not $hadPos){ $w.Add_ContentRendered({ SavePos 'whoop' }) }
if(-not $preview){ try{ . "$WH_SHARED\widget-ipc.ps1"; Start-WidgetIpc 'whoop' $w }catch{} }
$w.ShowDialog()|Out-Null
