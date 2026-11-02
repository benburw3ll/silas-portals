param([switch]$preview,[string]$selftest,[string]$dataRoot,[switch]$harness,[switch]$reflectPreview)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$ErrorActionPreference='Continue'
$U="$WH_DATA"; $log="$U\gratitude.log"
$tz=[TimeZoneInfo]::FindSystemTimeZoneById('Central Standard Time')
function Today { [TimeZoneInfo]::ConvertTime([DateTimeOffset]::Now,$tz) }
# ---------- storage ----------
$docs=[Environment]::GetFolderPath('MyDocuments'); $script:primary=Join-Path $docs 'Gratitude'
$script:mirrors=@("$U\gratitude-backup")
if($env:OneDrive -and (Test-Path $env:OneDrive) -and -not $docs.StartsWith($env:OneDrive,[StringComparison]::OrdinalIgnoreCase)){ $script:mirrors+=(Join-Path $env:OneDrive 'Gratitude') }
if($dataRoot){ $script:primary=Join-Path $dataRoot 'Gratitude'; $script:mirrors=@((Join-Path $dataRoot 'backup'),(Join-Path $dataRoot 'onedrive')); $log=Join-Path $dataRoot 'gratitude.log' }
$utf8=New-Object Text.UTF8Encoding $false
function AtomicAppend($path,$text){ $dir=Split-Path $path; if(-not (Test-Path $dir)){New-Item -ItemType Directory -Force $dir|Out-Null}
  $old= if(Test-Path $path){[IO.File]::ReadAllText($path,$utf8)}else{''}
  $tmp="$path.tmp"; [IO.File]::WriteAllText($tmp,$old+$text,$utf8)
  if(Test-Path $path){ [IO.File]::Replace($tmp,$path,[NullString]::Value) } else { [IO.File]::Move($tmp,$path) } }
function Mirror($name){ foreach($m in $script:mirrors){ try{ if(-not (Test-Path $m)){New-Item -ItemType Directory -Force $m|Out-Null}; $src=Join-Path $script:primary $name; $tmp=Join-Path $m "$name.tmp"; Copy-Item $src $tmp -Force; $dst=Join-Path $m $name; if(Test-Path $dst){[IO.File]::Replace($tmp,$dst,[NullString]::Value)}else{Move-Item $tmp $dst} }catch{ Add-Content $log "$(Get-Date -f s) mirror $m : $($_.Exception.Message)" } } }
function DayKey($d){ $d.ToString('yyyy-MM-dd') }
function ReadDay($d){ $f=Join-Path $script:primary "gratitude-$($d.Year).md"; $r=@{}; if(-not (Test-Path $f)){return $r}
  $in=$false; $hdr="## $(DayKey $d)"
  foreach($l in [IO.File]::ReadAllLines($f,$utf8)){ if($l.StartsWith('## ')){ $in=$l.StartsWith($hdr); continue }; if($in -and $l -match '^([123])\. (\(correction\) )?(.*)$'){ $r[[int]$matches[1]]=$matches[3] } }; $r }
function SaveEntry($n,$text){ $d=Today; $text=($text -replace '[\r\n]+',' ').Trim(); if(-not $text){return $false}
  $md=Join-Path $script:primary "gratitude-$($d.Year).md"; $existing=ReadDay $d
  $body=''; $lastHdr=$null
  if(Test-Path $md){ $lastHdr=([IO.File]::ReadAllLines($md,$utf8)|?{$_.StartsWith('## ')}|select -Last 1) } else { $body="# Gratitude $($d.Year)`n" }
  $hdr="## $(DayKey $d) $($d.ToString('ddd',[Globalization.CultureInfo]::InvariantCulture))"
  if($lastHdr -ne $hdr){ $body+="`n$hdr`n`n" }
  $corr= if($existing.ContainsKey($n)){'(correction) '}else{''}
  AtomicAppend $md "$body$n. $corr$text`n"
  $csv=Join-Path $script:primary 'gratitude-all.csv'; $pre= if(Test-Path $csv){''}else{"date,number,text,saved_at`n"}
  $q='"'+($corr+$text).Replace('"','""')+'"'
  AtomicAppend $csv "$pre$(DayKey $d),$n,$q,$((Get-Date).ToString('o'))`n"
  Mirror (Split-Path $md -Leaf); Mirror 'gratitude-all.csv'; $true }
function RandomPastDay { $days=@{}; Get-ChildItem $script:primary -Filter 'gratitude-*.md' -EA SilentlyContinue | % { $cur=$null; foreach($l in [IO.File]::ReadAllLines($_.FullName,$utf8)){ if($l -match '^## (\d{4}-\d{2}-\d{2})(.*)$'){ $cur=$matches[1]+$matches[2]; if(-not $days[$cur]){$days[$cur]=@{}} } elseif($cur -and $l -match '^([123])\. (\(correction\) )?(.*)$'){ $days[$cur][[int]$matches[1]]=$matches[3] } } }
  $today=DayKey (Today); $past=@($days.Keys|?{-not $_.StartsWith($today)}); if(-not $past.Count){return $null}; $k=$past|Get-Random; @{day=$k;items=$days[$k]} }
function Hex($s){ New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function Txt($t,$sz,$wt,$col){ New-Object Windows.Controls.TextBlock -Property @{Text=$t;FontSize=$sz;FontWeight=$wt;Foreground=(Hex $col);VerticalAlignment='Center';TextWrapping='Wrap'} }
function Emo($cp){ [char]::ConvertFromUtf32($cp) }
$xaml=@"
<ResourceDictionary xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">
 <Style x:Key="Pill" TargetType="ToggleButton"><Setter Property="Cursor" Value="Hand"/><Setter Property="Focusable" Value="False"/>
  <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="ToggleButton">
   <Border x:Name="bg" Width="56" Height="30" CornerRadius="15" Background="#40FFFFFF" BorderBrush="#30FFFFFF" BorderThickness="1">
    <Ellipse x:Name="knob" Width="24" Height="24" Fill="#E6FFFFFF" HorizontalAlignment="Left" Margin="2,0,0,0">
     <Ellipse.RenderTransform><TranslateTransform X="0"/></Ellipse.RenderTransform>
     <Ellipse.Effect><DropShadowEffect BlurRadius="6" ShadowDepth="1" Opacity="0.45"/></Ellipse.Effect></Ellipse></Border>
   <ControlTemplate.Triggers>
    <Trigger Property="IsChecked" Value="True"><Setter TargetName="bg" Property="Background" Value="#F2FFFFFF"/><Setter TargetName="knob" Property="Fill" Value="#FF2A2A30"/>
     <Trigger.EnterActions><BeginStoryboard><Storyboard><DoubleAnimation Storyboard.TargetName="knob" Storyboard.TargetProperty="(UIElement.RenderTransform).(TranslateTransform.X)" To="26" Duration="0:0:0.18"><DoubleAnimation.EasingFunction><CubicEase EasingMode="EaseOut"/></DoubleAnimation.EasingFunction></DoubleAnimation></Storyboard></BeginStoryboard></Trigger.EnterActions>
     <Trigger.ExitActions><BeginStoryboard><Storyboard><DoubleAnimation Storyboard.TargetName="knob" Storyboard.TargetProperty="(UIElement.RenderTransform).(TranslateTransform.X)" To="0" Duration="0:0:0.18"><DoubleAnimation.EasingFunction><CubicEase EasingMode="EaseOut"/></DoubleAnimation.EasingFunction></DoubleAnimation></Storyboard></BeginStoryboard></Trigger.ExitActions></Trigger>
    <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="bg" Property="BorderBrush" Value="#80FFFFFF"/></Trigger>
    <Trigger Property="IsEnabled" Value="False"><Setter TargetName="bg" Property="Opacity" Value="0.35"/></Trigger>
   </ControlTemplate.Triggers></ControlTemplate></Setter.Value></Setter></Style>
 <Style x:Key="Fill" TargetType="RepeatButton"><Setter Property="Focusable" Value="False"/><Setter Property="Template"><Setter.Value><ControlTemplate TargetType="RepeatButton"><Border CornerRadius="14,0,0,14" Background="#D9FFFFFF" Margin="0,0,-14,0"/></ControlTemplate></Setter.Value></Setter></Style>
 <Style x:Key="Empty" TargetType="RepeatButton"><Setter Property="Focusable" Value="False"/><Setter Property="Template"><Setter.Value><ControlTemplate TargetType="RepeatButton"><Border Background="Transparent"/></ControlTemplate></Setter.Value></Setter></Style>
 <Style x:Key="Knob" TargetType="Thumb"><Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Thumb">
   <Grid Width="28" Height="28"><Ellipse x:Name="e" Fill="White" Stroke="#30000000" StrokeThickness="1"><Ellipse.Effect><DropShadowEffect BlurRadius="8" ShadowDepth="1" Opacity="0.5"/></Ellipse.Effect></Ellipse>
    <Ellipse Width="8" Height="8" Fill="#FFB0B0B8"/></Grid>
   <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter TargetName="e" Property="Fill" Value="#FFF4F4FF"/></Trigger></ControlTemplate.Triggers></ControlTemplate></Setter.Value></Setter></Style>
 <Style x:Key="Big" TargetType="Slider"><Setter Property="IsMoveToPointEnabled" Value="True"/><Setter Property="Focusable" Value="False"/><Setter Property="Cursor" Value="Hand"/>
  <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Slider">
   <Grid Height="28"><Border CornerRadius="14" Background="#38000000" BorderBrush="#25FFFFFF" BorderThickness="1"/>
    <Border CornerRadius="14" ClipToBounds="True"><Track x:Name="PART_Track">
     <Track.DecreaseRepeatButton><RepeatButton Command="{x:Static Slider.DecreaseLarge}" Style="{StaticResource Fill}"/></Track.DecreaseRepeatButton>
     <Track.IncreaseRepeatButton><RepeatButton Command="{x:Static Slider.IncreaseLarge}" Style="{StaticResource Empty}"/></Track.IncreaseRepeatButton>
     <Track.Thumb><Thumb Style="{StaticResource Knob}"/></Track.Thumb></Track></Border></Grid>
  </ControlTemplate></Setter.Value></Setter></Style>
 <Style x:Key="Tile" TargetType="Button"><Setter Property="Cursor" Value="Hand"/><Setter Property="Focusable" Value="False"/><Setter Property="Foreground" Value="White"/>
  <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
   <Border x:Name="b" CornerRadius="12" Padding="{TemplateBinding Padding}" BorderBrush="#30FFFFFF" BorderThickness="1"><Border.Background><SolidColorBrush Color="#30FFFFFF"/></Border.Background>
    <Border.RenderTransformOrigin>0.5,0.5</Border.RenderTransformOrigin><Border.RenderTransform><ScaleTransform/></Border.RenderTransform>
    <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/></Border>
   <ControlTemplate.Triggers>
    <Trigger Property="IsMouseOver" Value="True"><Trigger.EnterActions><BeginStoryboard><Storyboard><ColorAnimation Storyboard.TargetName="b" Storyboard.TargetProperty="(Border.Background).(SolidColorBrush.Color)" To="#55FFFFFF" Duration="0:0:0.15"/></Storyboard></BeginStoryboard></Trigger.EnterActions>
     <Trigger.ExitActions><BeginStoryboard><Storyboard><ColorAnimation Storyboard.TargetName="b" Storyboard.TargetProperty="(Border.Background).(SolidColorBrush.Color)" To="#30FFFFFF" Duration="0:0:0.2"/></Storyboard></BeginStoryboard></Trigger.ExitActions></Trigger>
    <Trigger Property="IsPressed" Value="True"><Setter TargetName="b" Property="Opacity" Value="0.75"/></Trigger>
   </ControlTemplate.Triggers></ControlTemplate></Setter.Value></Setter></Style>
</ResourceDictionary>
"@
$res=[Windows.Markup.XamlReader]::Parse($xaml)
$wa=[Windows.SystemParameters]::WorkArea
$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;Topmost=$false;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Left=1766;Top=637;FontFamily=(New-Object Windows.Media.FontFamily 'Segoe UI Variable Display, Segoe UI, Segoe UI Emoji');Opacity=0}
$w.Resources=$res; . "$WH_SHARED\layout-lib.ps1"; LoadPos 'gratitude'
$outer=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=20;Padding='16,14,16,16';Background=(New-Object Windows.Media.SolidColorBrush ([Windows.Media.Color]::FromArgb(222,22,22,26)));BorderBrush=(Hex '#22FFFFFF');BorderThickness=1}
$outer.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=24;ShadowDepth=4;Opacity=0.55;Direction=270}
$root=New-Object Windows.Controls.StackPanel -Property @{Width=340}; $outer.Child=$root; $w.Content=$outer
$hdr=New-Object Windows.Controls.StackPanel -Property @{Margin='2,0,0,12';Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll'}
$script:title=Txt "Enter your 3 $(Emo 0x2728)" 20 'Bold' '#FFFFFFFF'; $script:sub=Txt '' 11 'Normal' '#99FFFFFF'
$hdr.Children.Add($script:title)|Out-Null; $hdr.Children.Add($script:sub)|Out-Null; $script:cd=Txt '' 11 'Normal' '#88FFD27A'; $script:cd.Margin='0,3,0,0'; $hdr.Children.Add($script:cd)|Out-Null; $script:trk=Txt '' 11 'Normal' '#88FFFFFF'; $script:trk.Margin='0,3,0,0'; $hdr.Children.Add($script:trk)|Out-Null; $root.Children.Add($hdr)|Out-Null
$script:list=New-Object Windows.Controls.StackPanel; $root.Children.Add($script:list)|Out-Null
$script:done=New-Object Windows.Controls.Border -Property @{CornerRadius=16;Padding='16,14';Visibility='Collapsed'}
$dg=New-Object Windows.Media.LinearGradientBrush ([Windows.Media.Color]::FromArgb(70,255,196,80)),([Windows.Media.Color]::FromArgb(40,255,120,160)),45; $script:done.Background=$dg
$script:doneSp=New-Object Windows.Controls.StackPanel; $script:done.Child=$script:doneSp; $root.Children.Add($script:done)|Out-Null
$foot=New-Object Windows.Controls.DockPanel -Property @{Margin='4,12,4,0'}
$open=Txt 'Open folder' 11 'Normal' '#77FFFFFF'; $open.Cursor='Hand'; [Windows.Controls.DockPanel]::SetDock($open,'Right'); $foot.Children.Add($open)|Out-Null
$past=Txt "$(Emo 0x1F4D6)  A day from the past" 11 'SemiBold' '#AAFFD27A'; $past.Cursor='Hand'; $foot.Children.Add($past)|Out-Null; $root.Children.Add($foot)|Out-Null
$script:pastBox=New-Object Windows.Controls.Border -Property @{CornerRadius=14;Padding='14,10';Margin='0,8,0,0';Background=(Hex '#14FFFFFF');Visibility='Collapsed'}; $root.Children.Add($script:pastBox)|Out-Null
$open.Add_MouseLeftButtonUp({ Start-Process explorer.exe $script:primary })
$past.Add_MouseLeftButtonUp({ if($script:pastBox.Visibility -eq 'Visible'){ $script:pastBox.Visibility='Collapsed'; return }
  $p=RandomPastDay; $sp=New-Object Windows.Controls.StackPanel; $script:pastBox.Child=$sp
  if(-not $p){ $sp.Children.Add((Txt 'No past days yet. Come back tomorrow and this will start to fill up.' 12 'Normal' '#AAFFFFFF'))|Out-Null }
  else { $sp.Children.Add((Txt $p.day 12 'SemiBold' '#FFFFD27A'))|Out-Null; foreach($i in 1..3){ if($p.items[$i]){ $t=Txt "$i.  $($p.items[$i])" 12 'Normal' '#DDFFFFFF'; $t.Margin='0,4,0,0'; $sp.Children.Add($t)|Out-Null } } }
  $script:pastBox.Visibility='Visible'; $script:pastBox.Opacity=0; $script:pastBox.BeginAnimation([Windows.UIElement]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(250)))) })
$ph=@{1='Something that made you smile.';2='Someone you''re thankful for.';3='A small thing that went right.'}
$accent=@{1='#FFFFB86B';2='#FFFF7EB6';3='#FF8FB8FF'}
$script:rows=@{}
function Chip($n,$text){ $b=New-Object Windows.Controls.Border -Property @{CornerRadius=14;Padding='12,8';Margin='0,0,0,8';Background=(Hex '#1434C759');BorderBrush=(Hex '#3334C759');BorderThickness=1}
  $dp=New-Object Windows.Controls.DockPanel; $b.Child=$dp
  $ok=New-Object Windows.Controls.Border -Property @{CornerRadius=10;Padding='8,2';Background=(Hex '#3334C759')}; $ok.Child=(Txt "$([char]0x2713) saved" 11 'SemiBold' '#FF7BE08A'); [Windows.Controls.DockPanel]::SetDock($ok,'Right'); $dp.Children.Add($ok)|Out-Null
  $t=Txt "$n.  $text" 12 'Normal' '#BBFFFFFF'; $t.TextTrimming='CharacterEllipsis'; $t.TextWrapping='NoWrap'; $t.Margin='0,0,8,0'; $dp.Children.Add($t)|Out-Null; $b }
function Row($n){ $b=New-Object Windows.Controls.Border -Property @{CornerRadius=16;Padding='8,6,6,6';Margin='0,0,0,8';Background=(Hex '#1EFFFFFF');BorderBrush=(Hex '#22FFFFFF');BorderThickness=1}
  $b.RenderTransform=New-Object Windows.Media.TranslateTransform
  $dp=New-Object Windows.Controls.DockPanel; $b.Child=$dp
  $num=New-Object Windows.Controls.Border -Property @{Width=28;Height=28;CornerRadius=14;Background=(Hex $accent[$n]);Margin='0,0,10,0'}; $num.Child=(New-Object Windows.Controls.TextBlock -Property @{Text="$n";FontWeight='Bold';FontSize=13;Foreground=(Hex '#FF1A1A1E');HorizontalAlignment='Center';VerticalAlignment='Center'})
  [Windows.Controls.DockPanel]::SetDock($num,'Left'); $dp.Children.Add($num)|Out-Null
  $go=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Width=34;Height=30;Padding='0';Content=[string][char]0x2713;FontSize=14;Tag=$n}; [Windows.Controls.DockPanel]::SetDock($go,'Right'); $dp.Children.Add($go)|Out-Null
  $g=New-Object Windows.Controls.Grid; $dp.Children.Add($g)|Out-Null
  $p=New-Object Windows.Controls.TextBlock -Property @{Text=$ph[$n];Foreground=(Hex '#66FFFFFF');FontSize=13;VerticalAlignment='Center';IsHitTestVisible=$false;FontStyle='Italic'}
  $tb=New-Object Windows.Controls.TextBox -Property @{Background=[Windows.Media.Brushes]::Transparent;BorderThickness=0;Foreground=[Windows.Media.Brushes]::White;CaretBrush=[Windows.Media.Brushes]::White;FontSize=13;VerticalContentAlignment='Center';Padding='0,5';Tag=$n;MaxLength=500}
  $g.Children.Add($p)|Out-Null; $g.Children.Add($tb)|Out-Null
  $tb.Add_TextChanged({ param($o) $script:rows[$o.Tag].p.Visibility= if($o.Text){'Hidden'}else{'Visible'} })
  $tb.Add_GotFocus({ param($o) $script:rows[$o.Tag].b.BorderBrush=Hex '#80FFFFFF' }); $tb.Add_LostFocus({ param($o) $script:rows[$o.Tag].b.BorderBrush=Hex '#22FFFFFF' })
  $tb.Add_KeyDown({ param($o,$e) if($e.Key -eq 'Return'){ Submit $o.Tag } }); $go.Add_Click({ param($o) Submit $o.Tag })
  @{b=$b;tb=$tb;p=$p} }
function Submit($n){ $r=$script:rows[$n]; $text=$r.tb.Text.Trim(); if(-not $text){return}
  try{ if(-not (SaveEntry $n $text)){return} }catch{ Add-Content $log "$(Get-Date -f s) save: $($_.Exception.Message)"; $script:sub.Text="Couldn't save, please try again"; $script:sub.Foreground=Hex '#FFFF7A70'; return }
  $script:saved[$n]=$text; $b=$r.b
  $sb=New-Object Windows.Media.Animation.DoubleAnimation 0,40,([TimeSpan]::FromMilliseconds(280)); $fa=New-Object Windows.Media.Animation.DoubleAnimation 1,0,([TimeSpan]::FromMilliseconds(280))
  $fa.Add_Completed({ Render }.GetNewClosure()); $b.RenderTransform.BeginAnimation([Windows.Media.TranslateTransform]::XProperty,$sb); $b.BeginAnimation([Windows.UIElement]::OpacityProperty,$fa) }
function Stats { $csv=Join-Path $script:primary 'gratitude-all.csv'; $days=@{}
  if(Test-Path $csv){ foreach($r in @(Import-Csv -LiteralPath $csv -Encoding UTF8)){ if($r.date -match '^\d{4}-\d{2}-\d{2}$' -and $r.number -match '^[123]$' -and $r.text){ if(-not $days[$r.date]){$days[$r.date]=@{}}; $days[$r.date][$r.number]=1 } } }
  $things=0; $full=0; foreach($k in $days.Keys){ $c=$days[$k].Count; $things+=$c; if($c -ge 3){$full++} }
  $t=(Today).Date; if(-not $days[$t.ToString('yyyy-MM-dd')]){ $t=$t.AddDays(-1) }; $st=0; while($days[$t.ToString('yyyy-MM-dd')]){ $st++; $t=$t.AddDays(-1) }
  @{lists=$days.Count;full=$full;things=$things;streak=$st} }
function Tracker { try{ $x=Stats; $dot=" $([char]0x00B7) "; $s="$(Emo 0x1F4DD)  $($x.lists) lists$dot$($x.things) things$dot$($x.full) full"; if($x.streak -gt 0){ $s+="$dot$(Emo 0x1F525) $($x.streak)-day streak" }; $script:trk.Text=$s }catch{ Add-Content $log "$(Get-Date -f s) tracker: $($_.Exception.Message)" } }
function Render { $d=Today; $script:day=DayKey $d; SubLine; Tracker; $script:list.Children.Clear(); $script:rows=@{}
  $cnt=@($script:saved.Keys).Count
  if($cnt -ge 3){ $script:title.Text="Done for today $(Emo 0x1F49B)"; $script:list.Visibility='Collapsed'; $script:doneSp.Children.Clear()
    foreach($i in 1..3){ $t=Txt "$i.  $($script:saved[$i])" 13 'Normal' '#DDFFFFFF'; $t.Margin='0,3,0,3'; $script:doneSp.Children.Add($t)|Out-Null }
    $script:done.Visibility='Visible'; if(Get-Command AutoReflect -EA SilentlyContinue){AutoReflect}; $script:done.Opacity=0; $script:done.BeginAnimation([Windows.UIElement]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(500)))); return }
  $script:title.Text="Enter your 3 $(Emo 0x2728)"; $script:list.Visibility='Visible'; $script:done.Visibility='Collapsed'
  foreach($i in 1..3){ if($script:saved.ContainsKey($i)){ $script:list.Children.Add((Chip $i $script:saved[$i]))|Out-Null } else { $r=Row $i; $script:rows[$i]=$r; $script:list.Children.Add($r.b)|Out-Null } }
  $nx=$script:rows.Keys|sort|select -First 1; if($nx -and $w.IsActive){ $t=$script:rows[$nx].tb; $w.Dispatcher.BeginInvoke([Action]{ [void]$t.Focus(); [Windows.Input.Keyboard]::Focus($t)|Out-Null }.GetNewClosure(),[Windows.Threading.DispatcherPriority]::Input)|Out-Null } }
$script:aiJob=$null; $script:aiDay=$null; $script:aiToday=$false
function ApplyPrompts($p){ for($i=1;$i -le 3;$i++){ $ph[$i]=$p[$i-1]; if($script:rows[$i]){ $script:rows[$i].p.Text=$p[$i-1]; $script:rows[$i].p.Opacity=0; $script:rows[$i].p.BeginAnimation([Windows.UIElement]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(600)))) } }; $script:aiToday=$true; SubLine }
function SubLine { $s=(Today).ToString('dddd, MMMM d'); if($script:aiToday -and @($script:saved.Keys).Count -lt 3){ $s+="   $([char]0x00B7)   $([char]0x2728) today's prompts" }; $script:sub.Text=$s }
function Prompts { $d=DayKey (Today); if($script:aiDay -eq $d){return}; $script:aiDay=$d; $script:aiToday=$false
  $ph[1]='Something that made you smile.'; $ph[2]='Someone you''re thankful for.'; $ph[3]='A small thing that went right.'
  try{ $hp="$U\gratitude-prompts.json"; if(Test-Path $hp){ $j=Get-Content $hp -Raw -Encoding UTF8|ConvertFrom-Json; $t=$j.days.$d; if($t -and @($t).Count -eq 3){ ApplyPrompts @($t); return } } }catch{}
  if($dataRoot){return}
  $ps=[powershell]::Create(); [void]$ps.AddScript((Get-Content "$WH_WIDGETS\gratitude\gratitude-ai.ps1" -Raw)).AddArgument($U).AddArgument($d); $script:aiJob=@{ps=$ps;h=$ps.BeginInvoke()} }
$aiT=New-Object Windows.Threading.DispatcherTimer; $aiT.Interval=[TimeSpan]::FromMilliseconds(300)
$aiT.Add_Tick({ $j=$script:aiJob; if($j -and $j.h.IsCompleted){ $script:aiJob=$null; try{ $r=$j.ps.EndInvoke($j.h); $o=$r[0]; if($o.ok){ ApplyPrompts @($o.prompts) } else { Add-Content $log "$(Get-Date -f s) prompts: $($o.err)" } }catch{ Add-Content $log "$(Get-Date -f s) prompts: $($_.Exception.Message -replace 'sk-ant-[A-Za-z0-9_-]+','***')" }; $j.ps.Dispose() } }); $aiT.Start()
function MidTarget { $n=Today; $nd=$n.Date.AddDays(1); $script:mid=New-Object DateTimeOffset $nd,($tz.GetUtcOffset($nd)) }
function Countdown { if(-not $script:mid){MidTarget}; $left=$script:mid-(Today); if($left.TotalSeconds -lt 0){$left=[TimeSpan]::Zero}
  $t= if($left.TotalHours -ge 1){ "{0}h {1:D2}m" -f [int][math]::Floor($left.TotalHours),$left.Minutes } else { "{0}m {1:D2}s" -f $left.Minutes,$left.Seconds }
  $script:cd.Text="$([char]0x23F3)  New day in $t" }
function Load { foreach($r in @($script:rows.Values)){ $r.tb.Text='' }; $script:pastBox.Visibility='Collapsed'; $script:saved=ReadDay (Today); Render; Prompts; SubLine; MidTarget; $script:loadedDay=DayKey (Today); Countdown }
# ---------- reflection ----------
$script:rfJob=$null; $script:rfAutoDay=$null; $script:rfShow=$false
function RfCache { try{ $p="$U\reflection-cache.json"; if(Test-Path $p){ Get-Content $p -Raw -Encoding UTF8|ConvertFrom-Json } }catch{ $null } }
$rfBtn=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Padding='12,8';Margin='0,10,0,0';HorizontalAlignment='Stretch'}
$script:rfTxt=Txt "$(Emo 0x2728)  Reflect on my journey" 12 'SemiBold' '#FFFFD27A'; $script:rfTxt.HorizontalAlignment='Center'; $rfBtn.Content=$script:rfTxt
$root.Children.Insert($root.Children.IndexOf($foot),$rfBtn)
$rfBtn.Add_Click({ $cc=RfCache; if($cc -and $cc.date -eq (DayKey (Today))){ ShowReflection $cc } else { StartReflect $true } })
function StartReflect($show){ if($script:rfJob){ $script:rfShow=$script:rfShow -or $show; return }; $script:rfShow=$show; $script:rfTxt.Text="$(Emo 0x2728)  Reflecting on your entries$([char]0x2026)"
  $ps=[powershell]::Create(); [void]$ps.AddScript((Get-Content "$WH_WIDGETS\gratitude\reflection-ai.ps1" -Raw)).AddArgument($U).AddArgument($script:primary).AddArgument($script:mirrors); $script:rfJob=@{ps=$ps;h=$ps.BeginInvoke()} }
$rfT=New-Object Windows.Threading.DispatcherTimer; $rfT.Interval=[TimeSpan]::FromMilliseconds(300)
$rfT.Add_Tick({ $j=$script:rfJob; if($j -and $j.h.IsCompleted){ $script:rfJob=$null; $script:rfTxt.Text="$(Emo 0x2728)  Reflect on my journey"
  try{ $r=$j.ps.EndInvoke($j.h); $o=$r[0]; if($o.ok){ $script:rfTxt.Text="$(Emo 0x2728)  Your reflection is ready"; if($script:rfShow){ ShowReflection (RfCache) } } else { Add-Content $log "$(Get-Date -f s) reflect: $($o.err)"; $script:rfTxt.Text="Couldn't reflect right now, tap to retry" } }catch{ Add-Content $log "$(Get-Date -f s) reflect: $($_.Exception.Message -replace 'sk-ant-[A-Za-z0-9_-]+','***')" }; $j.ps.Dispose() } }); $rfT.Start()
function ShowReflection($cc){ if(-not $cc){return}; $rf=$cc.reflection
  $pw=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';FontFamily=$w.FontFamily;Title='Reflection'}
  $pw.Resources=$res; if(Get-Command Hide-FromAltTab -EA SilentlyContinue){Hide-FromAltTab $pw}; $pw.Left=[math]::Max(0,$w.Left-500); $pw.Top=[math]::Max(0,$w.Top-200)
  $ob=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=20;Padding='20,16,20,18';Background=(New-Object Windows.Media.SolidColorBrush ([Windows.Media.Color]::FromArgb(240,22,22,26)));BorderBrush=(Hex '#22FFFFFF');BorderThickness=1}
  $ob.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=28;ShadowDepth=4;Opacity=0.6;Direction=270}
  $rs=New-Object Windows.Controls.StackPanel -Property @{Width=440}; $ob.Child=$rs; $pw.Content=$ob
  $hd=New-Object Windows.Controls.DockPanel -Property @{Margin='0,0,0,10';Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll'}
  $x=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Width=30;Height=30;Padding='0';Content=[string][char]0x2715;FontSize=12}; [Windows.Controls.DockPanel]::SetDock($x,'Right'); $hd.Children.Add($x)|Out-Null
  $ht=New-Object Windows.Controls.StackPanel; $ht.Children.Add((Txt "Your reflection $(Emo 0x1F49B)" 20 'Bold' '#FFFFFFFF'))|Out-Null
  $sv=''; try{ $sv=([DateTimeOffset]::Parse($cc.saved_at)).ToString('ddd, MMM d · h:mm tt') }catch{}; $ht.Children.Add((Txt "Saved $sv  ·  from $($cc.count) entries" 11 'Normal' '#99FFFFFF'))|Out-Null; $hd.Children.Add($ht)|Out-Null; $rs.Children.Add($hd)|Out-Null
  $hl=New-Object Windows.Controls.Border -Property @{CornerRadius=14;Padding='14,12';Margin='0,0,0,10'}; $hl.Background=New-Object Windows.Media.LinearGradientBrush ([Windows.Media.Color]::FromArgb(70,255,196,80)),([Windows.Media.Color]::FromArgb(40,255,120,160)),45
  $hl.Child=(Txt $rf.headline 15 'SemiBold' '#FFFFFFFF'); $rs.Children.Add($hl)|Out-Null
  $scv=New-Object Windows.Controls.ScrollViewer -Property @{VerticalScrollBarVisibility='Auto';MaxHeight=[math]::Min(620,[Windows.SystemParameters]::WorkArea.Height-260)}; $body=New-Object Windows.Controls.StackPanel; $scv.Content=$body; $rs.Children.Add($scv)|Out-Null
  if($rf.note){ $n=Txt $rf.note 12 'Normal' '#CCFFD27A'; $n.FontStyle='Italic'; $n.Margin='4,0,4,10'; $body.Children.Add($n)|Out-Null }
  foreach($s in @(@('going_for_you',0x1F4AA,'What you have going for you','#FFFFB86B'),@('patterns_to_be_proud_of',0x1F331,'Patterns to be proud of','#FF7BE08A'),@('suggestions',0x1F9ED,'Small next steps','#FF8FB8FF'))){
    $card=New-Object Windows.Controls.Border -Property @{CornerRadius=16;Padding='14,12';Margin='0,0,0,10';Background=(Hex '#16FFFFFF');BorderBrush=(Hex '#14FFFFFF');BorderThickness=1}; $cs=New-Object Windows.Controls.StackPanel; $card.Child=$cs
    $h=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,0,0,6'}; $ic=Txt (Emo $s[1]) 15 'Normal' '#FFFFFFFF'; $ic.FontFamily='Segoe UI Emoji'; $ic.Margin='0,0,8,0'; $h.Children.Add($ic)|Out-Null; $h.Children.Add((Txt $s[2] 14 'Bold' $s[3]))|Out-Null; $cs.Children.Add($h)|Out-Null
    foreach($it in @($rf.($s[0]))){ $row=New-Object Windows.Controls.DockPanel -Property @{Margin='0,4,0,0'}; $dot=New-Object Windows.Shapes.Ellipse -Property @{Width=6;Height=6;Fill=(Hex $s[3]);Margin='2,7,10,0';VerticalAlignment='Top'}; [Windows.Controls.DockPanel]::SetDock($dot,'Left'); $row.Children.Add($dot)|Out-Null; $row.Children.Add((Txt $it 13 'Normal' '#E6FFFFFF'))|Out-Null; $cs.Children.Add($row)|Out-Null }
    $body.Children.Add($card)|Out-Null }
  $ft=New-Object Windows.Controls.DockPanel -Property @{Margin='0,6,0,0'}
  $rg=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Padding='12,6';Content='Reflect again';FontSize=12}; [Windows.Controls.DockPanel]::SetDock($rg,'Right'); $ft.Children.Add($rg)|Out-Null
  $of=Txt 'Open reflections folder' 11 'Normal' '#77FFFFFF'; $of.Cursor='Hand'; $ft.Children.Add($of)|Out-Null; $rs.Children.Add($ft)|Out-Null
  $x.Add_Click({ $pw.Close() }.GetNewClosure()); $rg.Add_Click({ $pw.Close(); StartReflect $true }.GetNewClosure()); $of.Add_MouseLeftButtonUp({ Start-Process explorer.exe (Join-Path $script:primary 'reflections') })
  $hd.Add_MouseLeftButtonDown({ try{$pw.DragMove()}catch{} }.GetNewClosure()); $pw.Add_KeyDown({ param($o,$e) if($e.Key -eq 'Escape'){$o.Close()} })
  $pw.Opacity=0; $pw.Add_Loaded({ $pw.BeginAnimation([Windows.Window]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(300)))) }.GetNewClosure())
  $script:lastPopup=$pw; if(-not $reflectPreview){ $pw.Show(); [void]$pw.Activate() } }
function AutoReflect { if($dataRoot){return}; $d=DayKey (Today); if($script:rfAutoDay -eq $d){return}; $script:rfAutoDay=$d; $cc=RfCache; if($cc -and $cc.date -eq $d){ $script:rfTxt.Text="$(Emo 0x2728)  Your reflection is ready"; return }; StartReflect $false }
Add-Type -Namespace W -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr a,int x,int y,int cx,int cy,uint f);'
function Bot { if($script:locked -eq $false){return}; $h=(New-Object Windows.Interop.WindowInteropHelper $w).Handle; if($h -ne [IntPtr]::Zero){[W.Z]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0013)|Out-Null} }
$w.Add_SourceInitialized({Bot}); $w.Add_Deactivated({Bot})
$w.Add_Loaded({ $w.BeginAnimation([Windows.Window]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(350)))) })
$hdr.Add_MouseLeftButtonDown({ if($script:locked -ne $false){return}; try{$w.DragMove()}catch{}; SavePos 'gratitude' })
$cm=New-Object Windows.Controls.ContextMenu; $mi=New-Object Windows.Controls.MenuItem -Property @{Header='Refresh'}; $mi.Add_Click({Load}); $cm.Items.Add($mi)|Out-Null
$mo=New-Object Windows.Controls.MenuItem -Property @{Header='Open folder'}; $mo.Add_Click({Start-Process explorer.exe $script:primary}); $cm.Items.Add($mo)|Out-Null
$mc=New-Object Windows.Controls.MenuItem -Property @{Header='Close'}; $mc.Add_Click({$w.Close()}); $cm.Items.Add($mc)|Out-Null; $outer.ContextMenu=$cm
$w.Dispatcher.Add_UnhandledException({ param($s,$e) Add-Content $log "$(Get-Date -f s) $($e.Exception.Message)"; $e.Handled=$true })
$tm=New-Object Windows.Threading.DispatcherTimer; $tm.Interval=[TimeSpan]::FromSeconds(60); $tm.Add_Tick({ if(-not $w.IsActive){Bot} }); $tm.Start()
$cdT=New-Object Windows.Threading.DispatcherTimer; $cdT.Interval=[TimeSpan]::FromSeconds(1); $cdT.Add_Tick({ try{ if((DayKey (Today)) -ne $script:loadedDay){ Add-Content $log "$(Get-Date -f s) new day reset"; Load } else { Countdown } }catch{ Add-Content $log "$(Get-Date -f s) countdown: $($_.Exception.Message)" } }); $cdT.Start()
Load
function Snap($file){ $w.UpdateLayout(); $W2=$w.ActualWidth; $H2=$w.ActualHeight; $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$W2),([int]$H2),96,96,([Windows.Media.PixelFormats]::Pbgra32); $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen()
  $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $w.Content),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.Close(); $rt.Render($dv)
  $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create($file); $en.Save($fs); $fs.Close() }
. "$WH_SHARED\lock-lib.ps1"; AttachLock 'gratitude' {SavePos 'gratitude'}
if($reflectPreview){ $cc=RfCache; ShowReflection $cc; $p=$script:lastPopup; $p.Left=-6000; $p.ShowActivated=$false; $p.Opacity=1; $p.Show(); $p.UpdateLayout(); $W2=$p.ActualWidth; $H2=$p.ActualHeight
  $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$W2),([int]$H2),96,96,([Windows.Media.PixelFormats]::Pbgra32); $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $p.Content),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.Close(); $rt.Render($dv)
  $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$U\reflection-preview.png"); $en.Save($fs); $fs.Close(); "reflection preview saved $W2 x $H2"; $p.Close(); exit }
if($harness){ $w.Left=-5000; $w.ShowActivated=$false; $script:st=0; $hv=New-Object Windows.Threading.DispatcherTimer; $hv.Interval=[TimeSpan]::FromMilliseconds(600)
  $hv.Add_Tick({ $script:st++
    if($script:st -eq 1){ $script:rows[3].tb.Text='harness three'; $ev=New-Object Windows.Input.KeyEventArgs ([Windows.Input.Keyboard]::PrimaryDevice),([Windows.PresentationSource]::FromVisual($w)),0,([Windows.Input.Key]::Return); $ev.RoutedEvent=[Windows.UIElement]::KeyDownEvent; $script:rows[3].tb.RaiseEvent($ev) }
    elseif($script:st -eq 3){ $script:rows[2].tb.Text='harness two'; $btn=$script:rows[2].b.Child.Children|?{$_ -is [Windows.Controls.Button]}; $btn.RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Primitives.ButtonBase]::ClickEvent))) }
    elseif($script:st -eq 5){ "saved=$(@($script:saved.Keys|sort) -join ',') title=$($script:title.Text)"|Out-Host; $w.Close() } }); $hv.Start() }
if($preview -or $selftest){ $w.Left=-5000; $w.ShowActivated=$false; $script:st=0; $pv=New-Object Windows.Threading.DispatcherTimer; $pv.Interval=[TimeSpan]::FromMilliseconds(700)
  $pv.Add_Tick({ $script:st++
    if($selftest){ if($script:st -eq 1){ $script:rows[1].tb.Text=$selftest; Submit 1 } elseif($script:st -eq 3){ "after save: saved=$(@($script:saved.Keys) -join ',') chips=$(@($script:list.Children|?{-not $script:rows.Values.b.Contains($_)}).Count)"|Out-Host; Snap "$U\gratitude-test.png"; $w.Close() } }
    elseif($script:st -eq 2){ Snap "$U\gratitude-preview.png"; 'preview saved'|Out-Host; $w.Close() } }); $pv.Start() }
if(-not $preview){ try{ . "$WH_SHARED\widget-ipc.ps1"; Start-WidgetIpc 'gratitude' $w }catch{} }
$w.ShowDialog()|Out-Null




