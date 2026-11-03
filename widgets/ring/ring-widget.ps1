param([switch]$preview)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$dir="$WH_DATA\ring"; $log="$dir\widget.log"; $S='http://127.0.0.1:8765'
Add-Type -Namespace W -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr a,int x,int y,int cx,int cy,uint f);'
$script:pool=[runspacefactory]::CreateRunspacePool(1,3); $script:pool.Open(); $script:jobs=New-Object Collections.ArrayList
function Run([scriptblock]$sb,[object[]]$a,[scriptblock]$cb){ $ps=[powershell]::Create(); $ps.RunspacePool=$script:pool; [void]$ps.AddScript($sb.ToString()); foreach($x in $a){[void]$ps.AddArgument($x)}; [void]$script:jobs.Add(@{ps=$ps;h=$ps.BeginInvoke();cb=$cb}) }
$getJson={param($u) try{ Invoke-RestMethod $u -TimeoutSec 20 }catch{ $null }}
$getSnap={param($u) try{ $wc=New-Object Net.WebClient; $b=$wc.DownloadData($u); @{b=$b;t=$wc.ResponseHeaders['X-Snapshot-Time']} }catch{ $null }}
function Hex($s){ New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function Txt($t,$sz,$wt,$col){ New-Object Windows.Controls.TextBlock -Property @{Text=$t;FontSize=$sz;FontWeight=$wt;Foreground=(Hex $col);TextTrimming='CharacterEllipsis';VerticalAlignment='Center'} }
$edge='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
function OpenApp($url,$wdt,$hgt){ Start-Process $edge -ArgumentList "--app=$url","--window-size=$wdt,$hgt","--user-data-dir=$dir\edge-profile" }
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
$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;Topmost=$false;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Left=($wa.Right-404-372);Top=26;FontFamily=(New-Object Windows.Media.FontFamily 'Segoe UI Variable Display, Segoe UI');Opacity=0}
$w.Resources=$res; . "$WH_SHARED\layout-lib.ps1"; LoadPos 'ring'
$outer=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=20;Padding='16,14,16,16';Background=(New-Object Windows.Media.SolidColorBrush ([Windows.Media.Color]::FromArgb(222,22,22,26)));BorderBrush=(Hex '#22FFFFFF');BorderThickness=1}
$outer.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=24;ShadowDepth=4;Opacity=0.55;Direction=270}
$root=New-Object Windows.Controls.StackPanel -Property @{Width=340}; $outer.Child=$root; $w.Content=$outer
$hdr=New-Object Windows.Controls.DockPanel -Property @{Margin='2,0,0,12';Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll'}
$live=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Padding='12,6';FontSize=12;FontWeight='SemiBold'}
$lp=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; $lp.Children.Add((New-Object Windows.Shapes.Ellipse -Property @{Width=8;Height=8;Fill=(Hex '#FFFF4D4D');Margin='0,0,6,0'}))|Out-Null; $lp.Children.Add((Txt 'Go live' 12 'SemiBold' '#FFFFFFFF'))|Out-Null; $live.Content=$lp
[Windows.Controls.DockPanel]::SetDock($live,'Right'); $hdr.Children.Add($live)|Out-Null
$ts=New-Object Windows.Controls.StackPanel; $script:title=Txt 'Ring' 20 'Bold' '#FFFFFFFF'; $script:sub=Txt 'Connecting.' 11 'Normal' '#99FFFFFF'
$ts.Children.Add($script:title)|Out-Null; $ts.Children.Add($script:sub)|Out-Null; $hdr.Children.Add($ts)|Out-Null; $root.Children.Add($hdr)|Out-Null
# camera card
$card=New-Object Windows.Controls.Border -Property @{CornerRadius=16;Height=200;Background=(Hex '#FF2A2A30');Cursor='Hand';ClipToBounds=$true}
$cg=New-Object Windows.Controls.Grid; $card.Child=$cg
$script:img=New-Object Windows.Media.ImageBrush -Property @{Stretch='UniformToFill'}; $imgB=New-Object Windows.Controls.Border -Property @{CornerRadius=16;Background=$script:img}; $cg.Children.Add($imgB)|Out-Null
$grad=New-Object Windows.Media.LinearGradientBrush; $grad.StartPoint='0,0.5'; $grad.EndPoint='0,1'; $grad.GradientStops.Add((New-Object Windows.Media.GradientStop ([Windows.Media.Color]::FromArgb(0,0,0,0)),0)); $grad.GradientStops.Add((New-Object Windows.Media.GradientStop ([Windows.Media.Color]::FromArgb(200,0,0,0)),1))
$cg.Children.Add((New-Object Windows.Controls.Border -Property @{CornerRadius=16;Background=$grad}))|Out-Null
$cap=New-Object Windows.Controls.StackPanel -Property @{VerticalAlignment='Bottom';Margin='14,0,14,12'}
$script:camName=Txt 'Camera' 16 'Bold' '#FFFFFFFF'; $script:camInfo=Txt '' 11 'Normal' '#DDFFFFFF'
$cap.Children.Add($script:camName)|Out-Null; $cap.Children.Add($script:camInfo)|Out-Null; $cg.Children.Add($cap)|Out-Null
$script:noImg=Txt 'Loading snapshot.' 12 'Normal' '#88FFFFFF'; $script:noImg.HorizontalAlignment='Center'; $cg.Children.Add($script:noImg)|Out-Null
$root.Children.Add($card)|Out-Null
$hh=Txt 'RECENT ACTIVITY' 10 'SemiBold' '#AAFFFFFF'; $hh.Margin='4,14,0,6'; $root.Children.Add($hh)|Out-Null
$sv=New-Object Windows.Controls.ScrollViewer -Property @{VerticalScrollBarVisibility='Auto';MaxHeight=300}; $script:hist=New-Object Windows.Controls.StackPanel; $sv.Content=$script:hist; $root.Children.Add($sv)|Out-Null
$script:camId=$null
$live.Add_Click({ if($script:camId){ OpenApp "$S/live/$($script:camId)" 1000 660 } })
$card.Add_MouseLeftButtonUp({ if($script:camId){ OpenApp "$S/live/$($script:camId)" 1000 660 } })
function Icon($k,$cv){ switch($k){ 'ding'{[char]::ConvertFromUtf32(0x1F514)} 'on_demand'{[char]::ConvertFromUtf32(0x1F4F9)} default{ if($cv -eq 'human'){[char]::ConvertFromUtf32(0x1F6B6)}elseif($cv -match 'vehicle'){[char]::ConvertFromUtf32(0x1F697)}elseif($cv -match 'package'){[char]::ConvertFromUtf32(0x1F4E6)}else{[char]::ConvertFromUtf32(0x1F3C3)} } } }
function Label($k,$cv){ switch($k){ 'ding'{'Doorbell ring'} 'on_demand'{'Live view'} default{ if($cv -eq 'human'){'Person detected'}elseif($cv){"Motion · $cv"}else{'Motion'} } } }
function SetSnap($bytes,$at){ if(-not $bytes -or $bytes.Length -lt 100){ if(-not $script:img.ImageSource){$script:noImg.Text='Snapshot unavailable'}; return }
  $bi=New-Object Windows.Media.Imaging.BitmapImage; $bi.BeginInit(); $bi.CacheOption='OnLoad'; $bi.StreamSource=New-Object IO.MemoryStream (,[byte[]]$bytes); $bi.EndInit(); $bi.Freeze()
  $script:img.ImageSource=$bi; $script:noImg.Visibility='Collapsed'; $script:snapAt= try{ [DateTimeOffset]::Parse($at).LocalDateTime }catch{ Get-Date }; UpdInfo }
function UpdInfo { $b= if($script:batt){"  ·  $([char]::ConvertFromUtf32(0x1F50B)) $($script:batt)%"}else{''}; $t= if($script:snapAt){"Snapshot $($script:snapAt.ToString($(if($script:snapAt.Date -eq (Get-Date).Date){'h:mm tt'}else{'MMM d, h:mm tt'})))"}else{''}; $script:camInfo.Text="$t$b" }
# The server hands out its cached photo; a battery camera takes a new one at most every 10 minutes, or when forced (the Refresh menu).
function Snap([switch]$force){ if($script:camId){ Run $getSnap @("$S/api/snapshot/$($script:camId)$(if($force){'?force=1'})") { param($r) if($r){ SetSnap $r[0].b $r[0].t } } } }
function Hist { if($script:camId){ Run $getJson @("$S/api/history/$($script:camId)?limit=15") { param($r) $ev=@($r|%{$_}|?{$_}); if(-not $ev.Count){return}; $script:hist.Children.Clear()
  foreach($e in $ev){ $b=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Padding='12,8';Margin='0,0,0,6';HorizontalContentAlignment='Stretch';Tag=$e.id}
    $dp=New-Object Windows.Controls.DockPanel -Property @{Width=300}
    $play=Txt ([string][char]0x25B6) 11 'Normal' '#AAFFFFFF'; [Windows.Controls.DockPanel]::SetDock($play,'Right'); $dp.Children.Add($play)|Out-Null
    $ic=New-Object Windows.Controls.Border -Property @{Width=30;Height=30;CornerRadius=15;Background=(Hex $(if($e.kind -eq 'ding'){'#5539A0FF'}else{'#35FFFFFF'}));Margin='0,0,10,0'}
    $ic.Child=(New-Object Windows.Controls.TextBlock -Property @{Text=(Icon $e.kind $e.cv);FontFamily='Segoe UI Emoji';FontSize=14;HorizontalAlignment='Center';VerticalAlignment='Center'})
    [Windows.Controls.DockPanel]::SetDock($ic,'Left'); $dp.Children.Add($ic)|Out-Null
    $tx=New-Object Windows.Controls.StackPanel -Property @{VerticalAlignment='Center'}; $tx.Children.Add((Txt (Label $e.kind $e.cv) 13 'SemiBold' '#FFFFFFFF'))|Out-Null; $tx.Children.Add((Txt $e.local 11 'Normal' '#99FFFFFF'))|Out-Null; $dp.Children.Add($tx)|Out-Null
    $b.Content=$dp; $b.Add_Click({ param($o) OpenApp "$S/clip/$($script:camId)/$($o.Tag)" 960 620 }); $script:hist.Children.Add($b)|Out-Null }
  $script:sub.Text="Updated $((Get-Date).ToString('h:mm tt'))" } } }
function Init { Run $getJson @("$S/api/cameras") { param($r) $c=@($r|%{$_}|?{$_}); if(-not $c.Count){ $script:sub.Text='Ring server offline · retrying'; return }
  $script:camId=$c[0].id; $script:batt=$c[0].battery; $script:camName.Text=$c[0].name; $script:title.Text='Ring'; UpdInfo; Snap; Hist } }
# No snapshots while the hub has the widget hidden ($script:ipcSync comes from widget-ipc.ps1).
function Refresh([switch]$fresh){ if(-not $script:camId){Init}else{ if(-not $script:ipcSync -or $script:ipcSync.visible){Snap -force:$fresh}; Hist } }
function Bot { if($script:locked -eq $false){return}; $h=(New-Object Windows.Interop.WindowInteropHelper $w).Handle; if($h -ne [IntPtr]::Zero){[W.Z]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0013)|Out-Null} }
$w.Add_SourceInitialized({Bot}); $w.Add_Activated({Bot})
$w.Add_Loaded({ $w.BeginAnimation([Windows.Window]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(350)))) })
$hdr.Add_MouseLeftButtonDown({ param($s,$e) if(-not ($e.OriginalSource -is [Windows.Controls.ContentPresenter]) -and $e.OriginalSource -isnot [Windows.Controls.Button]){ if($script:locked -ne $false){return}; try{$w.DragMove()}catch{}; SavePos 'ring'; Bot } })
$cm=New-Object Windows.Controls.ContextMenu; $mi=New-Object Windows.Controls.MenuItem -Property @{Header='Refresh'}; $mi.Add_Click({Refresh -fresh}); $cm.Items.Add($mi)|Out-Null
$mc=New-Object Windows.Controls.MenuItem -Property @{Header='Close'}; $mc.Add_Click({$w.Close()}); $cm.Items.Add($mc)|Out-Null; $outer.ContextMenu=$cm
$w.Dispatcher.Add_UnhandledException({ param($s,$e) Add-Content $log "$(Get-Date -f s) $($e.Exception.Message)"; $e.Handled=$true })
$poll=New-Object Windows.Threading.DispatcherTimer; $poll.Interval=[TimeSpan]::FromMilliseconds(120)
$poll.Add_Tick({ for($i=$script:jobs.Count-1;$i -ge 0;$i--){ $j=$script:jobs[$i]; if($j.h.IsCompleted){ $script:jobs.RemoveAt($i); $r=$null; try{$r=$j.ps.EndInvoke($j.h)}catch{}; $j.ps.Dispose(); try{& $j.cb $r}catch{Add-Content $log "$(Get-Date -f s) cb: $($_.Exception.Message) @ $($_.InvocationInfo.ScriptLineNumber)"} } } }); $poll.Start()
$tm=New-Object Windows.Threading.DispatcherTimer; $tm.Interval=[TimeSpan]::FromSeconds(30); $tm.Add_Tick({Refresh;Bot}); $tm.Start()
. "$WH_SHARED\lock-lib.ps1"; AttachLock 'ring' {SavePos 'ring'}
if($preview){ $pv=New-Object Windows.Threading.DispatcherTimer; $pv.Interval=[TimeSpan]::FromMilliseconds(500); $script:pvn=0
  $pv.Add_Tick({ $script:pvn++; if(($script:img.ImageSource -and $script:hist.Children.Count) -or $script:pvn -gt 60){ $w.UpdateLayout(); $el=$w.Content; $W2=$el.ActualWidth+28; $H2=$el.ActualHeight+28
    $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$W2),([int]$H2),96,96,([Windows.Media.PixelFormats]::Pbgra32); $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen()
    $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $el),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.Close(); $rt.Render($dv)
    $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$dir\ring-preview.png"); $en.Save($fs); $fs.Close()
    "preview saved items=$($script:hist.Children.Count) snap=$([bool]$script:img.ImageSource)" | Out-Host; $w.Close() } }); $pv.Start(); $w.Left=-5000; $w.ShowActivated=$false }
Init
if(-not $preview){ try{ . "$WH_SHARED\widget-ipc.ps1"; Start-WidgetIpc 'ring' $w }catch{} }
$w.ShowDialog()|Out-Null
$script:pool.Close()



