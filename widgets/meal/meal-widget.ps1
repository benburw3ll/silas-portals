param([switch]$preview)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$ErrorActionPreference='Continue'
$U="$WH_DATA"; $data="$U\meal-tracker.json"; $log="$U\meal.log"
if(-not (Test-Path $U)){New-Item -ItemType Directory -Force $U|Out-Null}
$DAYS=@('Mon','Tue','Wed','Thu','Fri','Sat','Sun')
$planFile="$U\meal-plan.json"
function Load-Plan { $script:plan=Get-Content $planFile -Raw -Encoding UTF8|ConvertFrom-Json
  $script:SPLIT=@($script:plan.split); $script:GROUPS=[ordered]@{}; foreach($g in $script:plan.groups){ $script:GROUPS[[string]$g.name]=@($g.items) } }
Load-Plan
function DayDate($d){ ([datetime]$script:st.week).AddDays([array]::IndexOf($DAYS,$d)) }
function PinsFor($d){ $r=@(); foreach($p in @($script:plan.pins)){
  if($p.days){ if(@($p.days) -contains $d){$r+=[string]$p.name} }
  elseif($p.everyDays){ $n=((DayDate $d)-[datetime]$p.start).Days; if($n -ge 0 -and $n % [int]$p.everyDays -eq 0){$r+=[string]$p.name} } }; $r }
function ItemsFor($g,$d){ if($g -eq 'Pins'){ PinsFor $d } else { $script:GROUPS[$g] } }
function AllFor($d){ $a=@(); foreach($g in @($script:GROUPS.Keys)+'Pins'){ foreach($it in (ItemsFor $g $d)){ $a+="$g|$it" } }; $a }
function End-Day { $d=$script:st.cur; $need=@(AllFor $d|?{$_ -notmatch 'optional'}); $key=(DayDate $d).ToString('yyyy-MM-dd')
  if($need.Count -and @($need|?{-not $script:st.checks["$d|$_"]}).Count -eq 0){ $script:st.perfect[$key]=$true } else { $script:st.perfect.Remove($key) }
  try{ $items=@(); foreach($g in @($script:GROUPS.Keys)+'Pins'){ $all= if($g -eq 'Pins'){@($script:plan.pins|%{[string]$_.name})}else{@($script:GROUPS[$g])}; $due=@(ItemsFor $g $d)
      foreach($it in $all){ $ck="$d|$g|$it"; $items+=[ordered]@{group=$g;item=$it;due=($due -contains $it);checked=[bool]$script:st.checks[$ck];checkedAt=$script:st.times[$ck];optional=($it -match 'optional')} } }
    $nd=@($items|?{$_.due -and -not $_.optional}); $rec=[ordered]@{date=$key;weekday=$d;endedAt=(Get-Date).ToString('s');perfect=[bool]$script:st.perfect[$key];dueCount=$nd.Count;doneCount=@($nd|?{$_.checked}).Count;missed=@($nd|?{-not $_.checked}|%{"$($_.group): $($_.item)"});trained=@($script:st.trained);items=$items}
    Add-Content "$U\meal-history.jsonl" ($rec|ConvertTo-Json -Depth 6 -Compress) -Encoding UTF8 }catch{ Add-Content $log "$(Get-Date -f s) history: $_" }
  $script:st.trained=@()
  $i=[array]::IndexOf($DAYS,$d)
  if($i -ge 6){ $script:st.week=([datetime]$script:st.week).AddDays(7).ToString('yyyy-MM-dd'); $script:st.checks=@{}; $script:st.times=@{}; $script:st.cur='Mon' } else { $script:st.cur=$DAYS[$i+1] }
  Save-State; Render }
function Streak { $d=(DayDate $script:st.cur).AddDays(-1); $n=0
  while($script:st.perfect[$d.ToString('yyyy-MM-dd')]){ $n++; $d=$d.AddDays(-1) }; $n }
function Hex($s){ New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function Txt($t,$sz,$wt,$col){ New-Object Windows.Controls.TextBlock -Property @{Text=$t;FontSize=$sz;FontWeight=$wt;Foreground=(Hex $col);VerticalAlignment='Center';TextWrapping='Wrap'} }
function WeekKey { $d=(Get-Date).Date; $off=(([int]$d.DayOfWeek)+6)%7; $d.AddDays(-$off).ToString('yyyy-MM-dd') }
function Load-State { $s=@{week=(WeekKey);cur=$DAYS[((([int](Get-Date).DayOfWeek)+6)%7)];split=@{};checks=@{};perfect=@{};times=@{};trained=@();left=$null;top=$null}
  if(Test-Path $data){ try{ $j=Get-Content $data -Raw|ConvertFrom-Json
    if($j.split){$j.split.PSObject.Properties|%{$s.split[$_.Name]=[bool]$_.Value}}
    if($j.week){$s.week=[string]$j.week}; if($j.cur){$s.cur=[string]$j.cur}; if($j.checks){$j.checks.PSObject.Properties|%{$s.checks[$_.Name]=[bool]$_.Value}}
    if($j.times){$j.times.PSObject.Properties|%{$s.times[$_.Name]=[string]$_.Value}}; if($j.trained){$s.trained=@($j.trained)}; if($j.perfect){$j.perfect.PSObject.Properties|%{$s.perfect[$_.Name]=$true}}
    $s.left=$j.left; $s.top=$j.top }catch{ Add-Content $log "$(Get-Date -f s) load: $_" } }; $s }
function Save-State { try{ $o=[ordered]@{week=$script:st.week;cur=$script:st.cur;split=$script:st.split;checks=$script:st.checks;perfect=$script:st.perfect;times=$script:st.times;trained=@($script:st.trained);left=$w.Left;top=$w.Top}; $tmp="$data.tmp"; ($o|ConvertTo-Json -Depth 5)|Set-Content $tmp -Encoding UTF8; Move-Item $tmp $data -Force }catch{ Add-Content $log "$(Get-Date -f s) save: $_" } }
$script:st=Load-State
$script:impText='Import new plan PDF'; $script:job=$null
function Import-Pdf { if($script:job){return}
  $dlg=New-Object Microsoft.Win32.OpenFileDialog -Property @{Filter='PDF files (*.pdf)|*.pdf';Title='Pick your new plan from your coach'}
  if(-not $dlg.ShowDialog()){return}
  $script:impText='Reading plan...'; Render
  $ps=[powershell]::Create(); [void]$ps.AddScript((Get-Content "$WH_WIDGETS\meal\meal-ai.ps1" -Raw)).AddArgument($U).AddArgument($dlg.FileName); $script:job=@{ps=$ps;h=$ps.BeginInvoke()} }
$jt=New-Object Windows.Threading.DispatcherTimer; $jt.Interval=[TimeSpan]::FromMilliseconds(500)
$jt.Add_Tick({ $j=$script:job; if($j -and $j.h.IsCompleted){ $script:job=$null; try{ $o=@($j.ps.EndInvoke($j.h))[-1]
  if($o.ok){ Load-Plan; $script:st.split=@{}; $script:st.checks=@{}; Save-State; $script:impText='New plan loaded '+[char]0x2714 } else { Add-Content $log "$(Get-Date -f s) import: $($o.err)"; $script:impText="Import failed, tap to retry" } }catch{ Add-Content $log "$(Get-Date -f s) import: $($_.Exception.Message -replace 'sk-ant-[A-Za-z0-9_-]+','***')"; $script:impText='Import failed, tap to retry' }; $j.ps.Dispose(); Render } }); $jt.Start()
$script:day=$DAYS[((([int](Get-Date).DayOfWeek)+6)%7)]

$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Title='Meal Plan';FontFamily='Segoe UI';Topmost=$false}
$wa=[Windows.SystemParameters]::WorkArea
if($script:st.left -ne $null){$w.Left=$script:st.left;$w.Top=$script:st.top}else{$w.Left=$wa.Right-670;$w.Top=$wa.Top+40}
$outer=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=20;Padding='18,14,18,16';Background=(New-Object Windows.Media.SolidColorBrush ([Windows.Media.Color]::FromArgb(215,22,22,26)));BorderBrush=(Hex '#22FFFFFF');BorderThickness=1;Width=620}
$outer.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=28;ShadowDepth=4;Opacity=0.55;Direction=270}
$root=New-Object Windows.Controls.StackPanel; $outer.Child=$root; $w.Content=$outer

function Chip($label,$on,$click){
  $b=New-Object Windows.Controls.Border -Property @{CornerRadius=10;Padding='10,6';Margin='0,0,6,6';Cursor='Hand';BorderThickness=1}
  if($on){$b.Background=Hex '#E6FFFFFF';$b.BorderBrush=Hex '#FFFFFFFF'}else{$b.Background=Hex '#22FFFFFF';$b.BorderBrush=Hex '#30FFFFFF'}
  $sp=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}
  $mk= if($on){[string][char]0x2714}else{[string][char]0x25CB}
  $c= if($on){'#FF1E1E22'}else{'#E6FFFFFF'}
  $m=Txt $mk 12 'Bold' $c; $m.Margin='0,0,6,0'; $sp.Children.Add($m)|Out-Null
  $t=Txt $label 12 'SemiBold' $c; $t.TextWrapping='NoWrap'; if($on){$t.TextDecorations=[Windows.TextDecorations]::Strikethrough}; $sp.Children.Add($t)|Out-Null
  $b.Child=$sp; $b.Add_MouseLeftButtonUp($click); $b }

$script:onChip={ param($o,$e) $k=[string]$o.Tag; $script:st.split[$k]=-not [bool]$script:st.split[$k]; if($script:st.split[$k]){$script:st.trained=@($script:st.trained|?{$_ -ne $k})+$k}else{$script:st.trained=@($script:st.trained|?{$_ -ne $k})}; if(@($script:SPLIT|?{$script:st.split[$_]}).Count -eq $script:SPLIT.Count){$script:st.split=@{}}; Save-State; Render }
$script:onCell={ param($o,$e) $k=[string]$o.Tag; $script:st.checks[$k]=-not [bool]$script:st.checks[$k]; if($script:st.checks[$k]){$script:st.times[$k]=(Get-Date).ToString('s')}else{$script:st.times.Remove($k)}; Save-State; Render }
$script:dragStart=$null
$script:onLbDown={ param($o,$e) $script:dragStart=$e.GetPosition($w) }
$script:ghost=New-Object Windows.Controls.Primitives.Popup -Property @{AllowsTransparency=$true;Placement='Absolute';IsHitTestVisible=$false}
$script:onLbMove={ param($o,$e)
  if($e.LeftButton -ne 'Pressed' -or -not $script:dragStart){ return }
  $p=$e.GetPosition($w); if([math]::Abs($p.X-$script:dragStart.X) -lt 6 -and [math]::Abs($p.Y-$script:dragStart.Y) -lt 6){ return }
  $script:dragStart=$null
  $gb=New-Object Windows.Controls.Border -Property @{CornerRadius=8;Padding='10,5';Background=(Hex '#E62A2A30');BorderBrush=(Hex '#FFFFD27A');BorderThickness=1;Opacity=0.92}
  $gb.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=14;ShadowDepth=3;Opacity=0.6}
  $gb.Child=(Txt ([string]$o.Tag).Split('|',2)[1] 12 'SemiBold' '#FFFFFFFF'); $gb.RenderTransform=New-Object Windows.Media.ScaleTransform 1.05,1.05
  $script:ghost.Child=$gb; Move-Ghost $e; $script:ghost.IsOpen=$true; $o.Opacity=0.35
  try{ [Windows.DragDrop]::DoDragDrop($o,[string]$o.Tag,'Move')|Out-Null } finally { $script:ghost.IsOpen=$false; $o.Opacity=1 } }
function Move-Ghost($e){ $p=$w.PointToScreen($e.GetPosition($w)); $sc=[Windows.PresentationSource]::FromVisual($w).CompositionTarget.TransformFromDevice; $q=$sc.Transform($p); $script:ghost.HorizontalOffset=$q.X+12; $script:ghost.VerticalOffset=$q.Y-10 }
$root.AllowDrop=$true; $root.Background=[Windows.Media.Brushes]::Transparent
$w.AllowDrop=$true; $w.Add_PreviewDragOver({ param($o,$e) if($script:ghost.IsOpen){ Move-Ghost $e } })
$script:onDrop={ param($o,$e) $gn=[string]$o.Tag; $v=[string]$e.Data.GetData([string]); $src,$item=$v.Split('|',2); $o.Background=[Windows.Media.Brushes]::Transparent; $script:ghost.IsOpen=$false
  if($src -and $src -ne $gn){ Move-Food $src $gn $item } }
function Open-Ask {
  $aw=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;SizeToContent='Height';Width=520;Title='Ask about my plan';FontFamily='Segoe UI';WindowStartupLocation='CenterScreen';Topmost=$true}
  $ob=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=18;Padding='16,12,16,14';Background=(New-Object Windows.Media.SolidColorBrush ([Windows.Media.Color]::FromArgb(235,22,22,26)));BorderBrush=(Hex '#22FFFFFF');BorderThickness=1}
  $sp=New-Object Windows.Controls.StackPanel; $ob.Child=$sp; $aw.Content=$ob
  $hd=New-Object Windows.Controls.DockPanel -Property @{Background=[Windows.Media.Brushes]::Transparent;Margin='0,0,0,8'}
  $cx=Txt ([string][char]0x2715) 13 'Normal' '#88FFFFFF'; $cx.Cursor='Hand'; [Windows.Controls.DockPanel]::SetDock($cx,'Right'); $cx.Add_MouseLeftButtonUp({$aw.Close()}.GetNewClosure()); $hd.Children.Add($cx)|Out-Null
  $hd.Children.Add((Txt 'Ask about my results' 15 'Bold' '#FFFFFFFF'))|Out-Null; $hd.Add_MouseLeftButtonDown({try{$aw.DragMove()}catch{}}.GetNewClosure()); $sp.Children.Add($hd)|Out-Null
  $n=@(); if(Test-Path "$U\meal-history.jsonl"){ $n=@(Get-Content "$U\meal-history.jsonl"|?{$_.Trim()}) }
  $sp.Children.Add((Txt "$($n.Count) logged days so far" 10 'Normal' '#88FFFFFF'))|Out-Null
  $tb=New-Object Windows.Controls.TextBox -Property @{Margin='0,8,0,8';Padding='8,6';FontSize=12;Background=(Hex '#22FFFFFF');Foreground=(Hex '#FFFFFFFF');BorderBrush=(Hex '#30FFFFFF');CaretBrush=(Hex '#FFFFFFFF');Text='What have I been missing most, and any patterns?'}
  $sp.Children.Add($tb)|Out-Null
  $go=New-Object Windows.Controls.Border -Property @{CornerRadius=8;Padding='12,5';Cursor='Hand';HorizontalAlignment='Left';Background=(Hex '#40FFD27A');BorderBrush=(Hex '#80FFD27A');BorderThickness=1}
  $gt=Txt 'Ask' 12 'Bold' '#FFFFFFFF'; $go.Child=$gt; $sp.Children.Add($go)|Out-Null
  $sv=New-Object Windows.Controls.ScrollViewer -Property @{MaxHeight=380;VerticalScrollBarVisibility='Auto';Margin='0,10,0,0'}
  $ans=Txt '' 12 'Normal' '#E6FFFFFF'; $sv.Content=$ans; $sp.Children.Add($sv)|Out-Null
  $ctx=@{ps=$null;h=$null}
  $tmr=New-Object Windows.Threading.DispatcherTimer; $tmr.Interval=[TimeSpan]::FromMilliseconds(400)
  $tmr.Add_Tick({ if($ctx.h -and $ctx.h.IsCompleted){ $tmr.Stop(); try{ $o=@($ctx.ps.EndInvoke($ctx.h))[-1]; $ans.Text= if($o.ok){$o.text}else{"Couldn't get an answer: $($o.err)"} }catch{ $ans.Text="Couldn't get an answer." }; $ctx.ps.Dispose(); $ctx.h=$null; $gt.Text='Ask' } }.GetNewClosure())
  $ask={ if($ctx.h){return}; $gt.Text='Thinking...'; $ans.Text=''
    $ps=[powershell]::Create(); [void]$ps.AddScript((Get-Content "$WH_WIDGETS\meal\meal-ask.ps1" -Raw)).AddArgument($U).AddArgument($tb.Text); $ctx.ps=$ps; $ctx.h=$ps.BeginInvoke(); $tmr.Start() }.GetNewClosure()
  $go.Add_MouseLeftButtonUp($ask); $tb.Add_KeyDown({ param($o,$e) if($e.Key -eq 'Return'){ & $ask } }.GetNewClosure())
  $aw.Show(); $tb.Focus()|Out-Null; $tb.SelectAll() }
$script:editStatus=''; $script:editJob=$null; $script:editText=''
$cmdDir="$U\meal-cmds"; if(-not (Test-Path $cmdDir)){New-Item -ItemType Directory -Force $cmdDir|Out-Null}
function Remap-Checks { $n=@{}; $nt=@{}
  foreach($k in @($script:st.checks.Keys)){ $d,$g,$it=$k.Split('|',3); $ng=$null
    if($g -eq 'Pins'){ $ng='Pins' } elseif(@($script:GROUPS[$g]) -contains $it){ $ng=$g } else { foreach($gg in $script:GROUPS.Keys){ if(@($script:GROUPS[$gg]) -contains $it){$ng=$gg;break} } }
    if($ng){ $n["$d|$ng|$it"]=$script:st.checks[$k]; if($script:st.times[$k]){$nt["$d|$ng|$it"]=$script:st.times[$k]} } }
  $script:st.checks=$n; $script:st.times=$nt }
function Start-Edit($text,$reply){ if($script:editJob -or -not $text.Trim()){ if($reply){ Write-Reply $reply @{ok=$false;err='Busy with another edit, try again in a moment.'} }; return }
  $script:editStatus='Updating plan...'; $script:editText=$text; Render
  $ps=[powershell]::Create(); [void]$ps.AddScript((Get-Content "$WH_WIDGETS\meal\meal-edit.ps1" -Raw)).AddArgument($U).AddArgument($text); $script:editJob=@{ps=$ps;h=$ps.BeginInvoke();reply=$reply} }
function Write-Reply($id,$o){ try{ [IO.File]::WriteAllText("$cmdDir\$id.result.json",($o|ConvertTo-Json -Depth 4),(New-Object Text.UTF8Encoding $false)) }catch{} }
$et=New-Object Windows.Threading.DispatcherTimer; $et.Interval=[TimeSpan]::FromMilliseconds(700)
$et.Add_Tick({
  $j=$script:editJob; if($j -and $j.h.IsCompleted){ $script:editJob=$null; $res=@{ok=$false;err='unknown'}
    try{ $res=@($j.ps.EndInvoke($j.h))[-1]; if($res.ok){ Load-Plan; Remap-Checks; Save-State; $script:editStatus=[string]$res.summary; $script:editText='' } else { $script:editStatus="Couldn't update: $($res.err)"; Add-Content $log "$(Get-Date -f s) edit: $($res.err)" } }catch{ $script:editStatus="Couldn't update the plan."; $res=@{ok=$false;err=$_.Exception.Message} }
    $j.ps.Dispose(); if($j.reply){ Write-Reply $j.reply $res }; Render }
  foreach($f in @(Get-ChildItem $cmdDir -Filter '*.cmd.json' -EA SilentlyContinue)){
    $id=$f.BaseName -replace '\.cmd$',''; try{ $c=Get-Content $f.FullName -Raw -Encoding UTF8|ConvertFrom-Json }catch{ $c=$null }; Remove-Item $f.FullName -Force -EA SilentlyContinue
    if(-not $c){ continue }
    switch([string]$c.cmd){
      'edit' { Start-Edit ([string]$c.text) $id }
      'endday' { $was=$script:st.cur; $key=(DayDate $was).ToString('yyyy-MM-dd'); End-Day; Write-Reply $id @{ok=$true;summary="Ended $was ($key). Perfect day: $([bool]$script:st.perfect[$key]). Streak: $(Streak). Now on $($script:st.cur)."} }
      'check' { $q=([string]$c.text).ToLower(); $hit=$null; foreach($g in @($script:GROUPS.Keys)+'Pins'){ foreach($it in @(ItemsFor $g $script:st.cur)){ if(-not $hit -and $it.ToLower().Contains($q)){ $hit="$($script:st.cur)|$g|$it" } } }
        if($hit){ $script:st.checks[$hit]=$true; $script:st.times[$hit]=(Get-Date).ToString('s'); Save-State; Render; Write-Reply $id @{ok=$true;summary="Checked $($hit.Split('|',3)[2]) for $($script:st.cur)."} } else { Write-Reply $id @{ok=$false;err="No item matching '$($c.text)' due on $($script:st.cur)."} } }
      default { Write-Reply $id @{ok=$false;err='unknown command'} } } } })
$et.Start()
function Render {
  $root.Children.Clear()
  $hdr=New-Object Windows.Controls.DockPanel -Property @{Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll';Margin='0,0,0,10'}
  $x=Txt ([string][char]0x2715) 13 'Normal' '#88FFFFFF'; $x.Cursor='Hand'; [Windows.Controls.DockPanel]::SetDock($x,'Right'); $x.Add_MouseLeftButtonUp({$w.Close()}); $hdr.Children.Add($x)|Out-Null
  $sk=Streak; $sb=New-Object Windows.Controls.Border -Property @{CornerRadius=10;Padding='10,3';Margin='0,0,12,0';Background=(Hex $(if($sk){'#40FF9F43'}else{'#18FFFFFF'}));ToolTip='Perfect days in a row (everything checked, optional items skipped)'}
  $st2=Txt "$([char]::ConvertFromUtf32(0x1F525)) $sk day streak" 12 'Bold' '#FFFFFFFF'; $st2.FontFamily='Segoe UI Emoji, Segoe UI'; $sb.Child=$st2; [Windows.Controls.DockPanel]::SetDock($sb,'Right')
  $ak=Txt 'Ask AI' 11 'SemiBold' '#CCFFD27A'; $ak.Cursor='Hand'; $ak.Margin='0,0,14,0'; [Windows.Controls.DockPanel]::SetDock($ak,'Right'); $ak.Add_MouseLeftButtonUp({ Open-Ask }); $im=Txt $script:impText 11 'SemiBold' '#CCFFD27A'; $im.Cursor='Hand'; $im.Margin='0,0,14,0'; [Windows.Controls.DockPanel]::SetDock($im,'Right'); $im.Add_MouseLeftButtonUp({ Import-Pdf }); $hdr.Children.Add($sb)|Out-Null; $hdr.Children.Add($im)|Out-Null; $hdr.Children.Add($ak)|Out-Null
  $hdr.Children.Add((Txt 'Meal plan & split' 18 'Bold' '#FFFFFFFF'))|Out-Null
  $hdr.Add_MouseLeftButtonDown({ try{$w.DragMove()}catch{}; Save-State }); $root.Children.Add($hdr)|Out-Null

  $sh=New-Object Windows.Controls.DockPanel -Property @{Margin='0,0,0,6'}
  $rs=Txt 'reset' 11 'Normal' '#88FFFFFF'; $rs.Cursor='Hand'; [Windows.Controls.DockPanel]::SetDock($rs,'Right'); $rs.Add_MouseLeftButtonUp({$script:st.split=@{}; Save-State; Render}); $sh.Children.Add($rs)|Out-Null
  $sh.Children.Add((Txt 'SPLIT' 11 'Bold' '#99FFFFFF'))|Out-Null; $root.Children.Add($sh)|Out-Null
  $wp=New-Object Windows.Controls.WrapPanel -Property @{Margin='0,0,0,10'}
  $i=1; foreach($s in $script:SPLIT){ $k=$s; $on=[bool]$script:st.split[$k]
    $ch=Chip "$i. $s" $on $script:onChip; $ch.Tag=$k; $wp.Children.Add($ch)|Out-Null; $i++ }
  $root.Children.Add($wp)|Out-Null

  $today=$script:st.cur
  $LW=230; $CW=44
  $hr=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,4,0,4'}
  $hp=New-Object Windows.Controls.DockPanel -Property @{Width=$LW;LastChildFill=$false}
  $eb=New-Object Windows.Controls.Border -Property @{CornerRadius=8;Padding='9,2';Margin='0,0,8,0';Cursor='Hand';Background=(Hex '#40FFD27A');BorderBrush=(Hex '#80FFD27A');BorderThickness=1;ToolTip='Lock in today and move to the next day'}
  $eb.Child=(Txt "End $today" 11 'Bold' '#FFFFFFFF'); $eb.Add_MouseLeftButtonUp({ End-Day }); [Windows.Controls.DockPanel]::SetDock($eb,'Right')
  $hp.Children.Add((Txt 'THIS WEEK' 11 'Bold' '#99FFFFFF'))|Out-Null; $hp.Children.Add($eb)|Out-Null; $hr.Children.Add($hp)|Out-Null
  foreach($d in $DAYS){ $c= if($d -eq $today){'#FFFFFFFF'}else{'#88FFFFFF'}; $t=Txt $d 11 'Bold' $c; $t.Width=$CW; $t.TextAlignment='Center'; $hr.Children.Add($t)|Out-Null }
  $root.Children.Add($hr)|Out-Null
  foreach($g in @($script:GROUPS.Keys)+'Pins'){
    $gn=$g
    $sec=New-Object Windows.Controls.StackPanel -Property @{AllowDrop=$true;Background=[Windows.Media.Brushes]::Transparent;Margin='0,2,0,2'}
    $gl=Txt $g.ToUpper() 10 'Bold' '#88FFFFFF'; $gl.Margin='2,6,0,3'; $sec.Children.Add($gl)|Out-Null
    $items= if($g -eq 'Pins'){ @($script:plan.pins|%{[string]$_.name}) } else { @($script:GROUPS[$g]) }
    foreach($it in $items){ $iv=$it
      $row=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,1,0,1'}
      $lb=New-Object Windows.Controls.Border -Property @{Width=($LW-6);Margin='0,0,6,0';CornerRadius=8;Padding='8,4';Background=(Hex '#18FFFFFF')}
      $lt=Txt $it 12 'SemiBold' '#E6FFFFFF'; $lb.Child=$lt
      if($g -ne 'Pins'){ $lb.Cursor='SizeAll'; $lb.ToolTip='Drag to another meal'
        $lb.Tag="$gn|$iv"; $lb.Add_PreviewMouseLeftButtonDown($script:onLbDown); $lb.Add_MouseMove($script:onLbMove) }
      $row.Children.Add($lb)|Out-Null
      foreach($d in $DAYS){ $dd=$d
        $due= if($g -eq 'Pins'){ @(PinsFor $d) -contains $it } else { $true }
        $cell=New-Object Windows.Controls.Border -Property @{Width=($CW-6);Height=26;Margin='3,0,3,0';CornerRadius=7}
        if($due){ $k="$dd|$g|$iv"; $on=[bool]$script:st.checks[$k]; $cell.Cursor='Hand'; $cell.BorderThickness=1
          if($on){$cell.Background=Hex '#E6FFFFFF';$cell.BorderBrush=Hex '#FFFFFFFF';$m=Txt ([string][char]0x2714) 13 'Bold' '#FF1E1E22'}else{$cell.Background=Hex $(if($dd -eq $today){'#30FFFFFF'}else{'#14FFFFFF'});$cell.BorderBrush=Hex '#28FFFFFF';$m=Txt '' 12 'Normal' '#FFFFFFFF'}
          $m.HorizontalAlignment='Center'; $cell.Child=$m
          $cell.Tag=$k; $cell.Add_MouseLeftButtonUp($script:onCell) }
        $row.Children.Add($cell)|Out-Null }
      $sec.Children.Add($row)|Out-Null }
    if($g -ne 'Pins'){
      $sec.Add_DragOver({ param($o,$e) $o.Background=Hex '#20FFD27A'; $e.Effects='Move'; $e.Handled=$true })
      $sec.Add_DragLeave({ param($o,$e) $o.Background=[Windows.Media.Brushes]::Transparent })
      $sec.Tag=$gn; $sec.Add_Drop($script:onDrop) }
    $root.Children.Add($sec)|Out-Null }
  $ft=Txt 'Drag a food onto another meal to move it.' 10 'Normal' '#66FFFFFF'; $ft.Margin='2,8,0,0'; $root.Children.Add($ft)|Out-Null
  $pl=Txt 'CHANGE THE PLAN WITH AI' 11 'Bold' '#99FFFFFF'; $pl.Margin='0,14,0,6'; $root.Children.Add($pl)|Out-Null
  $pd=New-Object Windows.Controls.DockPanel
  $ab=New-Object Windows.Controls.Border -Property @{CornerRadius=8;Padding='12,5';Margin='8,0,0,0';Cursor='Hand';Background=(Hex '#40FFD27A');BorderBrush=(Hex '#80FFD27A');BorderThickness=1}
  $ab.Child=(Txt $(if($script:editJob){'Working...'}else{'Apply'}) 12 'Bold' '#FFFFFFFF'); [Windows.Controls.DockPanel]::SetDock($ab,'Right'); $pd.Children.Add($ab)|Out-Null
  $pt=New-Object Windows.Controls.TextBox -Property @{Padding='8,5';FontSize=12;Background=(Hex '#22FFFFFF');Foreground=(Hex '#FFFFFFFF');BorderBrush=(Hex '#30FFFFFF');CaretBrush=(Hex '#FFFFFFFF');Text=$script:editText;ToolTip='e.g. "put all the rice together" or "make it oatmeal and rice in meal 1"'}
  $pt.Add_TextChanged({ $script:editText=$script:promptBox.Text }); $pd.Children.Add($pt)|Out-Null; $root.Children.Add($pd)|Out-Null; $script:promptBox=$pt
  $ab.Add_MouseLeftButtonUp({ Start-Edit $script:promptBox.Text $null })
  $pt.Add_KeyDown({ param($o,$e) if($e.Key -eq 'Return'){ Start-Edit $o.Text $null } })
  $hint= if($script:editStatus){$script:editStatus}else{'Type a change like "put all the rice together" and hit Enter.'}
  $es=Txt $hint 11 'Normal' '#AAFFFFFF'; $es.Margin='2,6,0,0'; $root.Children.Add($es)|Out-Null
}
function Move-Food($from,$to,$item){
  foreach($g in $script:plan.groups){ if($g.name -eq $from){ $g.items=@($g.items|?{$_ -ne $item}) } }
  foreach($g in $script:plan.groups){ if($g.name -eq $to){ $g.items=@($g.items)+$item } }
  foreach($d in $DAYS){ $ok="$d|$from|$item"; if($script:st.checks[$ok]){ $script:st.checks["$d|$to|$item"]=$true }; $script:st.checks.Remove($ok) }
  [IO.File]::WriteAllText($planFile,($script:plan|ConvertTo-Json -Depth 6),(New-Object Text.UTF8Encoding $false))
  Load-Plan; Save-State; $w.Dispatcher.BeginInvoke([Action]{Render})|Out-Null }
Add-Type -Namespace MW -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr a,int x,int y,int cx,int cy,uint f);'
function Bot { $h=(New-Object Windows.Interop.WindowInteropHelper $w).Handle; if($h -ne [IntPtr]::Zero){[MW.Z]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0013)|Out-Null} }
$w.Add_SourceInitialized({Bot}); $w.Add_Deactivated({Bot})
$w.Dispatcher.Add_UnhandledException({ param($s,$e) Add-Content $log "$(Get-Date -f s) $($e.Exception.Message)"; $e.Handled=$true })
$tm=New-Object Windows.Threading.DispatcherTimer; $tm.Interval=[TimeSpan]::FromMinutes(5); 
Render
if($preview){ $w.Left=-5000; $w.ShowActivated=$false; $w.Show(); $w.UpdateLayout(); $W2=$w.ActualWidth;$H2=$w.ActualHeight
  $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$W2),([int]$H2),96,96,([Windows.Media.PixelFormats]::Pbgra32); $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $w.Content),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.Close(); $rt.Render($dv)
  $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$U\meal-preview.png"); $en.Save($fs); $fs.Close(); 'preview ok'; $w.Close(); exit }
if(-not $preview){ try{ . "$WH_SHARED\widget-ipc.ps1"; Start-WidgetIpc 'meal' $w }catch{} }
$w.ShowDialog()|Out-Null
