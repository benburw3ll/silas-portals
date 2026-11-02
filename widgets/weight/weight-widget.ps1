param([switch]$preview)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$ErrorActionPreference='Continue'
$U="$WH_DATA"; $log="$U\weight.log"
$inv=[Globalization.CultureInfo]::InvariantCulture
# ---------- storage (10+ yr plain CSV, atomic, mirrored) ----------
$docs=[Environment]::GetFolderPath('MyDocuments'); $script:primary=Join-Path $docs 'Weight'; $script:csv=Join-Path $script:primary 'weight-log.csv'
$script:mirrors=@("$U\weight-backup"); if($env:OneDrive -and (Test-Path $env:OneDrive) -and -not $docs.StartsWith($env:OneDrive,[StringComparison]::OrdinalIgnoreCase)){ $script:mirrors+=(Join-Path $env:OneDrive 'Weight') }
$utf8=New-Object Text.UTF8Encoding $false
function Log($m){ try{ Add-Content $log "$(Get-Date -f s) $m" }catch{} }
function AtomicWrite($path,$text){ $dir=Split-Path $path; if(-not (Test-Path $dir)){ New-Item -ItemType Directory -Force $dir|Out-Null }
  $tmp="$path.tmp"; [IO.File]::WriteAllText($tmp,$text,$utf8)
  if(Test-Path $path){ [IO.File]::Replace($tmp,$path,"$path.bak") } else { [IO.File]::Move($tmp,$path) } }
function ReadLog { $m=@{}; if(Test-Path $script:csv){ foreach($r in @(Import-Csv -LiteralPath $script:csv -Encoding UTF8)){ $dd=[datetime]::MinValue; $wv=0.0
      if([datetime]::TryParseExact([string]$r.date,'yyyy-MM-dd',$inv,[Globalization.DateTimeStyles]::None,[ref]$dd) -and [double]::TryParse([string]$r.weight_lbs,[Globalization.NumberStyles]::Float,$inv,[ref]$wv)){ $m[$dd.ToString('yyyy-MM-dd')]=@{d=$dd;v=$wv;at=[string]$r.logged_at} } } }
  @($m.Values|sort {$_.d}) }
function WriteLog($rows){ $sb=New-Object Text.StringBuilder; [void]$sb.Append("date,weight_lbs,logged_at`n")
  foreach($r in ($rows|sort {$_.d})){ [void]$sb.Append("$($r.d.ToString('yyyy-MM-dd')),$($r.v.ToString('0.0',$inv)),$($r.at)`n") }
  $txt=$sb.ToString(); AtomicWrite $script:csv $txt
  foreach($mm in $script:mirrors){ try{ AtomicWrite (Join-Path $mm 'weight-log.csv') $txt }catch{ Log "mirror $mm : $($_.Exception.Message)" } } }
function SampleRows { $rs=@(); $rnd=New-Object Random 7; $t0=(Get-Date).Date.AddDays(-200)
  for($i=0;$i -le 200;$i++){ if($rnd.NextDouble() -lt 0.12 -and $i -lt 198){continue}; $vv=196.0-($i*0.07)+[math]::Sin($i/9.0)*1.2+($rnd.NextDouble()-0.5)*1.6; $rs+=@{d=$t0.AddDays($i);v=[math]::Round($vv,1);at=(Get-Date).ToString('o')} }; $rs }
# ---------- look ----------
$PAL=@{bg='#FF111217';panel='#FF181B1F';border='#FF2A2D35';text='#FFCCCCDC';muted='#FF8E8E9E';grid='#FF262A31';green='#FF73BF69';yellow='#FFFADE2A';blue='#FF5794F2';orange='#FFFF9830';empty='#FF22252B'}
$mono=New-Object Windows.Media.FontFamily 'Cascadia Mono, Consolas'; $uiFont=New-Object Windows.Media.FontFamily 'Segoe UI'
function Hex($s){ New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function T($t,$sz,$col,$mo,$wt){ $tb=New-Object Windows.Controls.TextBlock -Property @{Text=$t;FontSize=$sz;Foreground=(Hex $col);VerticalAlignment='Center'}; if($mo){$tb.FontFamily=$mono}; if($wt){$tb.FontWeight=$wt}; $tb }
function Panel($title,$wd,$ht){ $b=New-Object Windows.Controls.Border -Property @{Width=$wd;Height=$ht;Background=(Hex $PAL.panel);BorderBrush=(Hex $PAL.border);BorderThickness=1;CornerRadius=3;Padding='8,5,8,6'}
  $dp=New-Object Windows.Controls.DockPanel; $b.Child=$dp; $hd=New-Object Windows.Controls.DockPanel -Property @{Margin='0,0,0,4';LastChildFill=$false}; [Windows.Controls.DockPanel]::SetDock($hd,'Top')
  $hd.Children.Add((T $title 11 $PAL.text $false 'SemiBold'))|Out-Null; $dp.Children.Add($hd)|Out-Null
  $cv=New-Object Windows.Controls.Canvas -Property @{ClipToBounds=$true}; $dp.Children.Add($cv)|Out-Null; @{b=$b;hd=$hd;cv=$cv;cw=($wd-18);ch=($ht-13-22)} }
function Ln($cv,$x1,$y1,$x2,$y2,$col,$th){ $cv.Children.Add((New-Object Windows.Shapes.Line -Property @{X1=$x1;Y1=$y1;X2=$x2;Y2=$y2;Stroke=(Hex $col);StrokeThickness=$th}))|Out-Null }
function At($cv,$el,$lx,$ty){ [Windows.Controls.Canvas]::SetLeft($el,$lx); [Windows.Controls.Canvas]::SetTop($el,$ty); $cv.Children.Add($el)|Out-Null }
function Placeholder($cv,$cw,$chh,$m){ $tb=T $m 11 $PAL.muted; $tb.Width=$cw; $tb.TextAlignment='Center'; $tb.TextWrapping='Wrap'; At $cv $tb 0 ([math]::Max(0,$chh/2-16)) }
function NiceRange($lo,$hi){ if($hi-$lo -lt 2){ $mid=($hi+$lo)/2; $lo=$mid-1; $hi=$mid+1 }; $pad=($hi-$lo)*0.12; @([math]::Floor($lo-$pad),[math]::Ceiling($hi+$pad)) }
function F1($v){ $v.ToString('0.0',$inv) }
function Key($dd){ $dd.ToString('yyyy-MM-dd') }
# ---------- panels ----------
$script:range='90d'
function DrawTS { $p=$script:pTS; $cv=$p.cv; $cv.Children.Clear(); $cw=$p.cw; $chh=$p.ch; $rows=$script:rows; $today=(Get-Date).Date
  $nd=@{'30d'=30;'90d'=90;'1y'=365;'All'=1000000}[$script:range]; $sel=@($rows|?{ ($today-$_.d).TotalDays -lt $nd })
  if($sel.Count -eq 0){ Placeholder $cv $cw $chh $(if($rows.Count){"No weigh-ins in the last $($script:range)."}else{'No weigh-ins yet. Log your first one above and your trend starts here.'}); return }
  $vals=@($sel|%{$_.v})+@($sel|%{$_.ma}); $rg=NiceRange (($vals|measure -Minimum).Minimum) (($vals|measure -Maximum).Maximum); $lo=$rg[0]; $hi=$rg[1]
  $lw=34; $bh=14; $pw=$cw-$lw-4; $ph=$chh-$bh
  if($script:range -eq 'All'){ $d0=$sel[0].d; $d1=$today } else { $d0=$today.AddDays(-$nd+1); $d1=$today }; $span=[math]::Max(1,($d1-$d0).TotalDays)
  for($i=0;$i -le 4;$i++){ $yy=[math]::Round($ph*$i/4)+0.5; Ln $cv $lw $yy ($cw) $yy $PAL.grid 1; At $cv (T (($hi-($hi-$lo)*$i/4).ToString('0',$inv)) 9 $PAL.muted $true) 0 ([math]::Max(0,$yy-7)) }
  for($i=0;$i -le 4;$i++){ $dd=$d0.AddDays([math]::Round($span*$i/4)); $xx=[math]::Round($lw+$pw*(($dd-$d0).TotalDays/$span))+0.5; Ln $cv $xx 0 $xx $ph $PAL.grid 1; At $cv (T $dd.ToString('M/d') 9 $PAL.muted $true) ([math]::Min($cw-26,[math]::Max($lw,$xx-12))) ($ph+1) }
  $pts=@(); $mas=@(); foreach($r in $sel){ $px=$lw+$pw*(($r.d-$d0).TotalDays/$span); $pts+=[Windows.Point]::new($px,$ph*(1-($r.v-$lo)/($hi-$lo))); $mas+=[Windows.Point]::new($px,$ph*(1-($r.ma-$lo)/($hi-$lo))) }
  if($sel.Count -eq 1){ $e=New-Object Windows.Shapes.Ellipse -Property @{Width=7;Height=7;Fill=(Hex $PAL.green)}; At $cv $e ($pts[0].X-3.5) ($pts[0].Y-3.5); At $cv (T 'One weigh-in so far - the trend line appears after a few more days.' 10 $PAL.muted) ($lw+6) 2; return }
  $pg=New-Object Windows.Shapes.Polygon -Property @{Fill=(Hex '#2273BF69')}; foreach($pt in $pts){$pg.Points.Add($pt)}; $pg.Points.Add([Windows.Point]::new($pts[-1].X,$ph)); $pg.Points.Add([Windows.Point]::new($pts[0].X,$ph)); $cv.Children.Add($pg)|Out-Null
  $pl=New-Object Windows.Shapes.Polyline -Property @{Stroke=(Hex $PAL.green);StrokeThickness=1.5;StrokeLineJoin='Round'}; foreach($pt in $pts){$pl.Points.Add($pt)}; $cv.Children.Add($pl)|Out-Null
  $pm=New-Object Windows.Shapes.Polyline -Property @{Stroke=(Hex $PAL.yellow);StrokeThickness=2;StrokeLineJoin='Round'}; foreach($pt in $mas){$pm.Points.Add($pt)}; $cv.Children.Add($pm)|Out-Null
  if($sel.Count -le 45){ foreach($pt in $pts){ At $cv (New-Object Windows.Shapes.Ellipse -Property @{Width=4;Height=4;Fill=(Hex $PAL.green)}) ($pt.X-2) ($pt.Y-2) } } }
function ValAtOrBefore($dd){ $best=$null; foreach($r in $script:rows){ if($r.d -le $dd){$best=$r}else{break} }; $best }
function StatSet($p,$big,$unit,$col,$sub){ $cv=$p.cv; $cv.Children.Clear(); $sp=New-Object Windows.Controls.StackPanel
  $ln1=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; $nb=T $big 20 $col $true 'SemiBold'; $ln1.Children.Add($nb)|Out-Null
  if($unit){ $ut=T " $unit" 10 $PAL.muted; $ut.VerticalAlignment='Bottom'; $ut.Margin='0,0,0,4'; $ln1.Children.Add($ut)|Out-Null }
  $sp.Children.Add($ln1)|Out-Null; $sp.Children.Add((T $sub 9 $PAL.muted))|Out-Null; At $cv $sp 0 0 }
function DeltaStat($p,$base,$label){ $last=$script:rows[-1]; if(-not $base -or $base -eq $last){ StatSet $p '--' '' $PAL.muted $label; return }
  $dv=$last.v-$base.v; $col= if($dv -lt -0.05){$PAL.green}elseif($dv -gt 0.05){$PAL.orange}else{$PAL.text}
  $sg= if($dv -gt 0.05){'+'}elseif($dv -lt -0.05){[string][char]0x2212}else{''}; StatSet $p ($sg+(F1 ([math]::Abs($dv)))) 'lbs' $col "vs $(F1 $base.v) on $($base.d.ToString('M/d'))" }
function DrawStats { if(-not $script:rows.Count){ foreach($p in $script:pS){ StatSet $p '--' '' $PAL.muted 'no data yet' }; return }
  $last=$script:rows[-1]; StatSet $script:pS[0] (F1 $last.v) 'lbs' $PAL.blue "as of $($last.d.ToString('ddd M/d'))"
  DeltaStat $script:pS[1] (ValAtOrBefore $last.d.AddDays(-7)) 'need 7+ days'
  DeltaStat $script:pS[2] (ValAtOrBefore $last.d.AddDays(-30)) 'need 30+ days'
  DeltaStat $script:pS[3] $script:rows[0] 'need 2+ entries' }
function WeekStart($dd){ $dd.Date.AddDays(-((([int]$dd.DayOfWeek)+6)%7)) }
function DrawWeeks { $p=$script:pWk; $cv=$p.cv; $cv.Children.Clear(); $cw=$p.cw; $chh=$p.ch; $mon=WeekStart (Get-Date); $wk=@()
  for($i=11;$i -ge 0;$i--){ $ws=$mon.AddDays(-7*$i); $we=$ws.AddDays(7); $vs=@($script:rows|?{$_.d -ge $ws -and $_.d -lt $we}|%{$_.v}); $wk+=@{s=$ws;a=$(if($vs.Count){($vs|measure -Average).Average}else{$null});n=$vs.Count} }
  $have=@($wk|?{$_.a -ne $null}); if(-not $have.Count){ Placeholder $cv $cw $chh 'Weekly averages appear once you start logging.'; return }
  $rg=NiceRange (($have|%{$_.a}|measure -Minimum).Minimum) (($have|%{$_.a}|measure -Maximum).Maximum); $lo=$rg[0]; $hi=$rg[1]
  $lw=28; $bh=13; $pw=$cw-$lw; $ph=$chh-$bh
  for($i=0;$i -le 2;$i++){ $yy=[math]::Round($ph*$i/2)+0.5; Ln $cv $lw $yy $cw $yy $PAL.grid 1; At $cv (T (($hi-($hi-$lo)*$i/2).ToString('0',$inv)) 9 $PAL.muted $true) 0 ([math]::Max(0,$yy-7)) }
  $slot=$pw/12; for($i=0;$i -lt 12;$i++){ $bx=$lw+$slot*$i+2
    if($wk[$i].a -ne $null){ $hgt=[math]::Max(2,$ph*($wk[$i].a-$lo)/($hi-$lo)); $rc=New-Object Windows.Shapes.Rectangle -Property @{Width=[math]::Max(2,$slot-4);Height=$hgt;Fill=(Hex $(if($i -eq 11){$PAL.blue}else{'#B35794F2'}));ToolTip="Week of $($wk[$i].s.ToString('M/d')): $(F1 $wk[$i].a) lbs ($($wk[$i].n) days)"}; At $cv $rc $bx ($ph-$hgt) }
    if($i % 3 -eq 0){ At $cv (T $wk[$i].s.ToString('M/d') 9 $PAL.muted $true) ($bx-2) ($ph+1) } }
  $lastA=$have[-1]; $tl=T "$(F1 $lastA.a)" 10 $PAL.blue $true; At $cv $tl ($cw-34) 0 }
function LoggedSet { $set=@{}; foreach($r in $script:rows){ $set[(Key $r.d)]=1 }; $set }
function Streak($set){ $dd=(Get-Date).Date; if(-not $set[(Key $dd)]){ $dd=$dd.AddDays(-1) }; $n=0; while($set[(Key $dd)]){ $n++; $dd=$dd.AddDays(-1) }; $n }
function DrawHeat { $p=$script:pHm; $cv=$p.cv; $cv.Children.Clear(); $cw=$p.cw; $today=(Get-Date).Date; $start=(WeekStart $today).AddDays(-77); $set=LoggedSet
  $cs=11; $gp=2; $x0=14; $cnt=0; $tot=0
  foreach($di in 0,2,4){ At $cv (T @('M','T','W','T','F','S','S')[$di] 8 $PAL.muted $true) 0 ($di*($cs+$gp)-1) }
  for($wi=0;$wi -lt 12;$wi++){ for($di=0;$di -lt 7;$di++){ $dd=$start.AddDays($wi*7+$di); if($dd -gt $today){continue}; $tot++; $on=[bool]$set[(Key $dd)]; if($on){$cnt++}
      $rc=New-Object Windows.Shapes.Rectangle -Property @{Width=$cs;Height=$cs;RadiusX=2;RadiusY=2;Fill=(Hex $(if($on){$PAL.green}else{$PAL.empty}));ToolTip="$($dd.ToString('ddd M/d'))$(if($on){' - logged'}else{''})"}
      if($dd -eq $today){ $rc.Stroke=Hex $PAL.text; $rc.StrokeThickness=1 }; At $cv $rc ($x0+$wi*($cs+$gp)) ($di*($cs+$gp)) } }
  $sx=$x0+12*($cs+$gp)+8; $st=Streak $set; $sp=New-Object Windows.Controls.StackPanel
  $sp.Children.Add((T "$st" 26 $(if($st -gt 0){$PAL.green}else{$PAL.muted}) $true 'SemiBold'))|Out-Null; $sp.Children.Add((T $(if($st -eq 1){'day streak'}else{'day streak'}) 10 $PAL.text))|Out-Null
  $sp.Children.Add((T "$cnt/$tot days" 9 $PAL.muted $true))|Out-Null; $sp.Children.Add((T 'logged, 12 wks' 9 $PAL.muted))|Out-Null; At $cv $sp $sx 0 }
# ---------- window ----------
$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;Topmost=$false;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Left=36;Top=8;Title='Weight';FontFamily=$uiFont;Opacity=0}
. "$WH_SHARED\layout-lib.ps1"; $hadPos=$false; try{ $hadPos=[bool]((Get-Content "$U\layout.json" -Raw|ConvertFrom-Json).weight) }catch{}; LoadPos 'weight'
$outer=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=6;Padding='12,10,12,12';Background=(Hex $PAL.bg);BorderBrush=(Hex $PAL.border);BorderThickness=1}
$outer.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=22;ShadowDepth=4;Opacity=0.55;Direction=270}
$root=New-Object Windows.Controls.StackPanel -Property @{Width=536}; $outer.Child=$root; $w.Content=$outer
$hdr=New-Object Windows.Controls.DockPanel -Property @{Margin='0,0,0,8';Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll'}
$inRow=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';VerticalAlignment='Center';Margin='0,0,16,0'}; [Windows.Controls.DockPanel]::SetDock($inRow,'Right')
$inBox=New-Object Windows.Controls.Border -Property @{Background=(Hex '#FF0B0C0E');BorderBrush=(Hex $PAL.border);BorderThickness=1;CornerRadius=2;Padding='6,0';Cursor='IBeam'}
$ib=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; $inBox.Child=$ib
$script:tb=New-Object Windows.Controls.TextBox -Property @{Width=64;Background=[Windows.Media.Brushes]::Transparent;BorderThickness=0;Foreground=(Hex $PAL.text);CaretBrush=(Hex $PAL.text);FontFamily=$mono;FontSize=15;Padding='0,4';MaxLength=6;VerticalContentAlignment='Center'}
$ib.Children.Add($script:tb)|Out-Null; $ib.Children.Add((T 'lbs' 11 $PAL.muted))|Out-Null; $inRow.Children.Add($inBox)|Out-Null
function Btn($label,$bg,$fg){ $b=New-Object Windows.Controls.Border -Property @{Background=(Hex $bg);CornerRadius=2;Padding='12,5';Margin='6,0,0,0';Cursor='Hand';VerticalAlignment='Center'}; $b.Child=(T $label 12 $fg $false 'SemiBold'); $b.Add_MouseEnter({ param($o) $o.Opacity=0.85 }); $b.Add_MouseLeave({ param($o) $o.Opacity=1 }); $b }
$save=Btn 'Save' '#FF3D71D9' '#FFFFFFFF'; $inRow.Children.Add($save)|Out-Null; $hdr.Children.Add($inRow)|Out-Null
$ts=New-Object Windows.Controls.StackPanel; $ttl=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; $ttl.Children.Add((T 'Weight' 17 '#FFFFFFFF' $false 'Bold'))|Out-Null
if($preview){ $bd=New-Object Windows.Controls.Border -Property @{Background=(Hex '#33FF9830');CornerRadius=2;Padding='6,1';Margin='8,0,0,0';VerticalAlignment='Center'}; $bd.Child=(T 'SAMPLE DATA - preview only' 9 $PAL.orange $true 'SemiBold'); $ttl.Children.Add($bd)|Out-Null }
$ts.Children.Add($ttl)|Out-Null; $script:status=T '' 11 $PAL.muted; $ts.Children.Add($script:status)|Out-Null; $hdr.Children.Add($ts)|Out-Null; $root.Children.Add($hdr)|Out-Null
$script:msg=T '' 11 $PAL.muted; $script:msg.Margin='2,-4,0,6'; $script:msg.Visibility='Collapsed'; $root.Children.Add($script:msg)|Out-Null
$script:cf=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,-4,0,8';Visibility='Collapsed'}; $script:cfTxt=T '' 11 $PAL.yellow; $script:cf.Children.Add($script:cfTxt)|Out-Null
$cfY=Btn 'Replace' '#FF3D71D9' '#FFFFFFFF'; $cfN=Btn 'Cancel' '#FF2A2D35' $PAL.text; $cfY.Padding='10,2'; $cfN.Padding='10,2'; $script:cf.Children.Add($cfY)|Out-Null; $script:cf.Children.Add($cfN)|Out-Null; $root.Children.Add($script:cf)|Out-Null
function Msg($t,$col){ $script:msg.Text=$t; $script:msg.Foreground=Hex $col; $script:msg.Visibility='Visible' }
# stat row
$sr=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,0,0,8'}; $script:pS=@()
foreach($nm in 'Current','Change 7d','Change 30d','Since start'){ $p=Panel $nm 128 76; if($script:pS.Count){$p.b.Margin='8,0,0,0'}; $sr.Children.Add($p.b)|Out-Null; $script:pS+=$p }; $root.Children.Add($sr)|Out-Null
# time series
$script:pTS=Panel 'Daily weight' 536 168; $script:pTS.b.Margin='0,0,0,8'; $root.Children.Add($script:pTS.b)|Out-Null
$lg=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='10,0,0,0'}; foreach($li in @(@('daily',$PAL.green),@('7d avg',$PAL.yellow))){ $lg.Children.Add((New-Object Windows.Shapes.Rectangle -Property @{Width=10;Height=2;Fill=(Hex $li[1]);Margin='6,0,4,0';VerticalAlignment='Center'}))|Out-Null; $lg.Children.Add((T $li[0] 10 $PAL.muted))|Out-Null }
$script:pTS.hd.Children.Add($lg)|Out-Null
$rgp=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; [Windows.Controls.DockPanel]::SetDock($rgp,'Right'); $script:rgBtns=@{}
foreach($rk in '30d','90d','1y','All'){ $rb=New-Object Windows.Controls.Border -Property @{CornerRadius=2;Padding='6,0';Margin='2,0,0,0';Cursor='Hand';Tag=$rk}; $rb.Child=(T $rk 10 $PAL.text $true); $rb.Add_MouseLeftButtonUp({ param($o) $script:range=$o.Tag; PaintRange; DrawTS }); $rgp.Children.Add($rb)|Out-Null; $script:rgBtns[$rk]=$rb }
$script:pTS.hd.Children.Add($rgp)|Out-Null
function PaintRange { foreach($rk in $script:rgBtns.Keys){ $rb=$script:rgBtns[$rk]; if($rk -eq $script:range){ $rb.Background=Hex '#FF3D71D9' } else { $rb.Background=Hex '#FF22252B' } } }
# bottom row
$br=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}
$script:pWk=Panel 'Weekly average (12 wks)' 264 132; $script:pHm=Panel 'Logging consistency' 264 132; $script:pHm.b.Margin='8,0,0,0'
$br.Children.Add($script:pWk.b)|Out-Null; $br.Children.Add($script:pHm.b)|Out-Null; $root.Children.Add($br)|Out-Null
# ---------- logic ----------
function Refresh { $script:dayKey=Key (Get-Date); $script:rows= if($preview){ @(SampleRows) } else { try{ @(ReadLog) }catch{ Log "read: $($_.Exception.Message)"; @() } }
  $rows=$script:rows; $j=0; $sum=0.0; for($i=0;$i -lt $rows.Count;$i++){ $sum+=$rows[$i].v; while(($rows[$i].d-$rows[$j].d).TotalDays -ge 7){ $sum-=$rows[$j].v; $j++ }; $rows[$i].ma=$sum/($i-$j+1) }
  $td=@($rows|?{ (Key $_.d) -eq $script:dayKey })
  if($td.Count){ $at=''; try{ $at=' at '+([DateTimeOffset]::Parse($td[0].at)).LocalDateTime.ToString('h:mm tt') }catch{}; $script:status.Text="$([char]0x2713) Today: $(F1 $td[0].v) lbs logged$at"; $script:status.Foreground=Hex $PAL.green }
  else { $script:status.Text="$([char]0x25CF) Log today - no weigh-in yet"; $script:status.Foreground=Hex $PAL.yellow }
  PaintRange; DrawStats; DrawTS; DrawWeeks; DrawHeat }
function Submit($force){ $raw=$script:tb.Text.Trim().Replace(',','.'); $v=0.0
  if(-not [double]::TryParse($raw,[Globalization.NumberStyles]::Float,$inv,[ref]$v) -or $v -lt 50 -or $v -gt 700){ $script:cf.Visibility='Collapsed'; Msg 'Enter a weight between 50 and 700 lbs.' $PAL.orange; return }
  $v=[math]::Round($v,1); $k=Key (Get-Date); $ex=@($script:rows|?{ (Key $_.d) -eq $k })
  if($ex.Count -and -not $force){ $script:pendingV=$v; $script:cfTxt.Text="Replace today's $(F1 $ex[0].v) with $(F1 $v)?"; $script:cf.Visibility='Visible'; $script:msg.Visibility='Collapsed'; return }
  $script:cf.Visibility='Collapsed'; if($preview){ return }
  try{ $all=@(ReadLog|?{ (Key $_.d) -ne $k }); $all+=@{d=(Get-Date).Date;v=$v;at=(Get-Date).ToString('o')}; WriteLog $all }catch{ Log "save: $($_.Exception.Message)"; Msg "Couldn't save - please try again." $PAL.orange; return }
  $script:tb.Text=''; Msg "Saved $(F1 $v) lbs" $PAL.green; Refresh }
$save.Add_MouseLeftButtonUp({ Submit $false }); $script:tb.Add_KeyDown({ param($o,$e) if($e.Key -eq 'Return'){ Submit $false } })
$cfY.Add_MouseLeftButtonUp({ Submit $true }); $cfN.Add_MouseLeftButtonUp({ $script:cf.Visibility='Collapsed'; $script:tb.Text='' })
# ---------- desktop behaviour ----------
Add-Type -Namespace WTW -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr a,int x,int y,int cx,int cy,uint f);'
function Bot { if($script:locked -eq $false){return}; $h=(New-Object Windows.Interop.WindowInteropHelper $w).Handle; if($h -ne [IntPtr]::Zero){[WTW.Z]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0013)|Out-Null} }
$w.Add_SourceInitialized({Bot}); $w.Add_Deactivated({Bot})
$w.Add_Loaded({ $w.BeginAnimation([Windows.Window]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(350)))) })
$hdr.Add_MouseLeftButtonDown({ param($s,$e) if($e.OriginalSource -is [Windows.Controls.TextBox] -or $script:locked -ne $false){return}; try{$w.DragMove()}catch{}; SavePos 'weight' })
$cm=New-Object Windows.Controls.ContextMenu; $mi=New-Object Windows.Controls.MenuItem -Property @{Header='Refresh'}; $mi.Add_Click({Refresh}); $cm.Items.Add($mi)|Out-Null
$mo=New-Object Windows.Controls.MenuItem -Property @{Header='Open folder'}; $mo.Add_Click({ Start-Process explorer.exe $script:primary }); $cm.Items.Add($mo)|Out-Null
$mc=New-Object Windows.Controls.MenuItem -Property @{Header='Close'}; $mc.Add_Click({$w.Close()}); $cm.Items.Add($mc)|Out-Null; $outer.ContextMenu=$cm
$w.Dispatcher.Add_UnhandledException({ param($s,$e) Log $e.Exception.Message; $e.Handled=$true })
$tm=New-Object Windows.Threading.DispatcherTimer; $tm.Interval=[TimeSpan]::FromSeconds(30); $tm.Add_Tick({ if((Key (Get-Date)) -ne $script:dayKey){ Refresh }; if(-not $w.IsActive){Bot} }); $tm.Start()
. "$WH_SHARED\lock-lib.ps1"; AttachLock 'weight' {SavePos 'weight'}
Refresh
if($preview){ $w.Left=-5000; $w.ShowActivated=$false; $pv=New-Object Windows.Threading.DispatcherTimer; $pv.Interval=[TimeSpan]::FromMilliseconds(800)
  $pv.Add_Tick({ $pv.Stop(); $w.UpdateLayout(); $el=$w.Content; $pwd=$w.ActualWidth; $pht=$w.ActualHeight; $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$pwd),([int]$pht),96,96,([Windows.Media.PixelFormats]::Pbgra32)
    $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$pwd,$pht)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $el),$null,(New-Object Windows.Rect 0,0,$pwd,$pht)); $dc.Close(); $rt.Render($dv)
    $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$U\weight-preview.png"); $en.Save($fs); $fs.Close(); "preview saved $pwd x $pht rows=$($script:rows.Count)"|Out-Host; $w.Close() }); $pv.Start() }
elseif(-not $hadPos){ $w.Add_ContentRendered({ SavePos 'weight' }) }
if(-not $preview){ try{ . "$WH_SHARED\widget-ipc.ps1"; Start-WidgetIpc 'weight' $w {Refresh} }catch{} }
$w.ShowDialog()|Out-Null