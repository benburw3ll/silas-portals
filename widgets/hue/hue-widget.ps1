param([switch]$preview,[switch]$pickerPreview)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$ErrorActionPreference='Continue'
$dir="$WH_DATA"; $log="$dir\hue-widget.log"
$cfg=Get-Content "$WH_SECRETS\hue.json" -Raw|ConvertFrom-Json
if(-not ('HueCert' -as [type])){ Add-Type @"
using System.Net;using System.Net.Security;
public static class HueCert{public static string Ip;public static void Init(string ip){Ip=ip;ServicePointManager.ServerCertificateValidationCallback=(s,c,ch,e)=>{if(e==SslPolicyErrors.None)return true;var r=s as HttpWebRequest;return r!=null&&r.RequestUri.Host==Ip;};}}
"@ }
[HueCert]::Init($cfg.bridge); [Net.ServicePointManager]::SecurityProtocol='Tls12'
$script:B="https://$($cfg.bridge)/api/$($cfg.username)"
Add-Type -Namespace W -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr a,int x,int y,int cx,int cy,uint f);'

# ---------- async engine ----------
$script:pool=[runspacefactory]::CreateRunspacePool(1,4); $script:pool.Open()
$script:jobs=New-Object Collections.ArrayList
function Run([scriptblock]$sb,[object[]]$a,[scriptblock]$cb){
  $ps=[powershell]::Create(); $ps.RunspacePool=$script:pool; [void]$ps.AddScript($sb.ToString()).AddArgument($script:B); foreach($x in $a){[void]$ps.AddArgument($x)}
  [void]$script:jobs.Add(@{ps=$ps;h=$ps.BeginInvoke();cb=$cb}) }
$putSb={param($B,$p,$body) try{Invoke-RestMethod "$B$p" -Method PUT -Body $body -TimeoutSec 5}catch{$null}}
$loadSb={param($B) try{ $g=Invoke-RestMethod "$B/groups" -TimeoutSec 5; $l=Invoke-RestMethod "$B/lights" -TimeoutSec 5; $s=Invoke-RestMethod "$B/scenes" -TimeoutSec 5
  $sd=@{}; foreach($p in $s.PSObject.Properties){ if($p.Value.group){ try{$sd[$p.Name]=Invoke-RestMethod "$B/scenes/$($p.Name)" -TimeoutSec 5}catch{} } }
  @{g=$g;l=$l;sd=$sd} }catch{$null}}
function Put($p,$obj){ $script:pending++; Run $putSb @($p,($obj|ConvertTo-Json -Compress)) { $script:pending--; Load } }
function Load { Run $loadSb @() { param($r) if($r -and $r[0]){ Apply $r[0] } else { $script:title.Text='Hue  �  offline' } } }

# ---------- colors ----------
function Clamp($v){ [math]::Max(0,[math]::Min(255,[int]$v)) }
function Gam($c){ if($c -le 0.0031308){12.92*$c}else{1.055*[math]::Pow($c,1/2.4)-0.055} }
function XyRgb($cx,$cy){ $cx=[double]::Parse([string]$cx,[Globalization.CultureInfo]::InvariantCulture); $cy=[double]::Parse([string]$cy,[Globalization.CultureInfo]::InvariantCulture)
  if($cy -le 0){$cy=0.0001}; $vY=1.0;$vX=$cx/$cy;$vZ=(1-$cx-$cy)/$cy
  $r=$vX*1.656492-$vY*0.354851-$vZ*0.255038; $g=-$vX*0.707196+$vY*1.655397+$vZ*0.036152; $b=$vX*0.051713-$vY*0.121364+$vZ*1.011530
  $r=[math]::Max(0,$r);$g=[math]::Max(0,$g);$b=[math]::Max(0,$b)
  $m=[math]::Max($r,[math]::Max($g,$b)); if($m -gt 0){$r/=$m;$g/=$m;$b/=$m}
  [Windows.Media.Color]::FromRgb((Clamp (255*(Gam $r))),(Clamp (255*(Gam $g))),(Clamp (255*(Gam $b)))) }function CtRgb($ct){ $t=(1e6/[math]::Max(153,$ct))/100
  $r= if($t -le 66){255}else{329.7*[math]::Pow($t-60,-0.1332)}
  $g= if($t -le 66){99.47*[math]::Log($t)-161.12}else{288.12*[math]::Pow($t-60,-0.0755)}
  $b= if($t -ge 66){255}elseif($t -le 19){0}else{138.52*[math]::Log($t-10)-305.04}
  [Windows.Media.Color]::FromRgb((Clamp $r),(Clamp $g),(Clamp $b)) }
function HsRgb($hh,$ss){ $deg=$hh/65535*360;$sat=$ss/254;$ch=$sat;$xx=$ch*(1-[math]::Abs((($deg/60)%2)-1));$m=1-$ch
  $p=switch([int][math]::Floor($deg/60)%6){0{$ch,$xx,0}1{$xx,$ch,0}2{0,$ch,$xx}3{0,$xx,$ch}4{$xx,0,$ch}default{$ch,0,$xx}}
  [Windows.Media.Color]::FromRgb((Clamp (255*($p[0]+$m))),(Clamp (255*($p[1]+$m))),(Clamp (255*($p[2]+$m)))) }
function StColor($st){ if($st.colormode -eq 'xy' -and $st.xy){XyRgb $st.xy[0] $st.xy[1]} elseif($st.colormode -eq 'ct' -and $st.ct){CtRgb $st.ct} elseif($st.colormode -eq 'hs'){HsRgb $st.hue $st.sat} elseif($st.xy){XyRgb $st.xy[0] $st.xy[1]} elseif($st.ct){CtRgb $st.ct} else {[Windows.Media.Color]::FromRgb(255,214,160)} }
function Br($c){ $b=New-Object Windows.Media.SolidColorBrush $c; $b }
function Hex($s){ Br ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function Dim($c,$f){ [Windows.Media.Color]::FromRgb([byte]($c.R*$f),[byte]($c.G*$f),[byte]($c.B*$f)) }

# ---------- styles ----------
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
$font=New-Object Windows.Media.FontFamily 'Segoe UI Variable Display, Segoe UI'
# ---------- color picker ----------
$pkXaml=@"
<ResourceDictionary xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">
 <Style x:Key="RailThumb" TargetType="Thumb"><Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Thumb"><Ellipse Width="22" Height="22" Fill="White" Stroke="#40000000" StrokeThickness="1"><Ellipse.Effect><DropShadowEffect BlurRadius="6" ShadowDepth="1" Opacity="0.5"/></Ellipse.Effect></Ellipse></ControlTemplate></Setter.Value></Setter></Style>
 <Style x:Key="Rail" TargetType="Slider"><Setter Property="IsMoveToPointEnabled" Value="True"/><Setter Property="Focusable" Value="False"/><Setter Property="Cursor" Value="Hand"/>
  <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Slider"><Grid Height="26"><Border CornerRadius="13" Background="{TemplateBinding Background}" BorderBrush="#30FFFFFF" BorderThickness="1"/>
   <Track x:Name="PART_Track" Margin="2,0"><Track.DecreaseRepeatButton><RepeatButton Command="{x:Static Slider.DecreaseLarge}" Opacity="0" Focusable="False"/></Track.DecreaseRepeatButton><Track.IncreaseRepeatButton><RepeatButton Command="{x:Static Slider.IncreaseLarge}" Opacity="0" Focusable="False"/></Track.IncreaseRepeatButton><Track.Thumb><Thumb Style="{StaticResource RailThumb}"/></Track.Thumb></Track></Grid></ControlTemplate></Setter.Value></Setter></Style>
</ResourceDictionary>
"@
$res.MergedDictionaries.Add([Windows.Markup.XamlReader]::Parse($pkXaml))
function Grad($cols,$vert){ $gb=New-Object Windows.Media.LinearGradientBrush; $gb.StartPoint='0,0'; $gb.EndPoint= if($vert){'0,1'}else{'1,0'}; for($i=0;$i -lt $cols.Count;$i++){ $gb.GradientStops.Add((New-Object Windows.Media.GradientStop $cols[$i],($i/($cols.Count-1)))) }; $gb }
$script:rainbow=@(0,10923,21845,32768,43690,54613,65535|%{ HsRgb $_ 254 })
$script:pk=$null; $script:data=$null
function PkSwatch { $k=$script:pk; if(-not $k){return}; $c= if($k.mode -eq 'white' -and $k.hasCt){CtRgb $k.cur.ct}elseif($k.hasCol){HsRgb $k.cur.hue $k.cur.sat}else{[Windows.Media.Color]::FromRgb(255,214,160)}; $k.sw.Fill=Br (Dim $c (0.45+0.55*$k.cur.bri/254)) }
function PkWant($body,$mode){ $k=$script:pk; if(-not $k){return}; $k.want=$body; $k.final=$body; if($mode){$k.mode=$mode}; PkSwatch }
function PkFinal { $k=$script:pk; $script:drag=$false; if(-not $k -or -not $k.final){return}; $k.want=$null; $f=$k.final; $k.final=$null; Put $k.path $f }
function PkMarker { $k=$script:pk; if(-not $k -or -not $k.mk){return}; [Windows.Controls.Canvas]::SetLeft($k.mk,$k.cur.hue/65535*$k.pad.ActualWidth-10); [Windows.Controls.Canvas]::SetTop($k.mk,(1-$k.cur.sat/254)*$k.pad.ActualHeight-10); $k.mk.Fill=Br (HsRgb $k.cur.hue $k.cur.sat) }
function PkPadAt($pt){ $k=$script:pk; $padW=$k.pad.ActualWidth; $padH=$k.pad.ActualHeight; if($padW -le 0){return}
  $fx=[math]::Max(0,[math]::Min(1,$pt.X/$padW)); $fy=[math]::Max(0,[math]::Min(1,$pt.Y/$padH))
  $k.cur.hue=[int]($fx*65535); $k.cur.sat=[int]((1-$fy)*254); $k.mode='color'; PkMarker; PkWant @{on=$true;hue=$k.cur.hue;sat=$k.cur.sat} 'color' }
function PkTab($m){ $k=$script:pk; if(-not $k){return}; $k.cbx.Visibility= if($m -eq 'color' -and $k.hasCol){'Visible'}else{'Collapsed'}; $k.wbx.Visibility= if($m -eq 'white' -and $k.hasCt){'Visible'}else{'Collapsed'}
  if($k.tc){ $k.tc.Opacity= if($m -eq 'color'){1}else{0.5}; $k.tw.Opacity= if($m -eq 'white'){1}else{0.5} } }
function PkSync($m){ $k=$script:pk; $k.init=$true; if($k.ct){$k.ct.Value=$k.cur.ct}; if($k.bs){$k.bs.Value=$k.cur.bri}; PkMarker; PkTab $m; $k.mode=$m; $k.init=$false; PkSwatch }
function PkOpen($kind,$id){ try{ if($script:pk -and $script:pk.win){ $script:pk.win.Close() } }catch{}
  $d=$script:data; if(-not $d){return}; $ctLo=153; $ctHi=500
  if($kind -eq 'l'){ $lt=$d.l.$id; if(-not $lt){return}; $stt=$lt.state; $nmTxt=$lt.name.Trim(); $path="/lights/$id/state"
    $hasCol=[bool]($stt.PSObject.Properties['hue'] -or $stt.PSObject.Properties['xy']); $hasCt=[bool]$stt.PSObject.Properties['ct']; $reach=[bool]$stt.reachable
    try{ if($lt.capabilities.control.ct){ $ctLo=[int]$lt.capabilities.control.ct.min; $ctHi=[int]$lt.capabilities.control.ct.max } }catch{} }
  else { if($id -eq '0'){ $stt=$null; $nmTxt='All lights' } else { $gp=$d.g.$id; if(-not $gp){return}; $stt=$gp.action; $nmTxt=$gp.name }; $path="/groups/$id/action"; $hasCol=$true; $hasCt=$true; $reach=$true }
  $cur=@{bri=254;hue=8000;sat=140;ct=366}; if($stt){ foreach($kk in 'bri','hue','sat','ct'){ if($stt.$kk -ne $null){ $cur[$kk]=[int]$stt.$kk } } }
  $cur.ct=[math]::Max($ctLo,[math]::Min($ctHi,$cur.ct))
  $mode= if($hasCol -and -not ($stt -and $stt.colormode -eq 'ct')){'color'}else{'white'}
  $k=@{path=$path;want=$null;final=$null;init=$true;cur=$cur;hasCol=$hasCol;hasCt=$hasCt;mode=$mode}; $script:pk=$k
  $pw=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';FontFamily=$font;Title="Color - $nmTxt";Topmost=$false}
  $pw.Resources=$res; $k.win=$pw; if(Get-Command Hide-FromAltTab -EA SilentlyContinue){Hide-FromAltTab $pw}
  $ob=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=20;Padding='16,14,16,12';Background=(Br ([Windows.Media.Color]::FromArgb(240,22,22,26)));BorderBrush=(Hex '#22FFFFFF');BorderThickness=1}
  $ob.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=24;ShadowDepth=4;Opacity=0.55;Direction=270}
  $sp=New-Object Windows.Controls.StackPanel -Property @{Width=300}; $ob.Child=$sp; $pw.Content=$ob
  $hd=New-Object Windows.Controls.DockPanel -Property @{Margin='0,0,0,12';Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll'}
  $cb=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Width=30;Height=30;Padding='0';Content=[string][char]0x2715;FontSize=12}; [Windows.Controls.DockPanel]::SetDock($cb,'Right'); $hd.Children.Add($cb)|Out-Null
  $sw0=New-Object Windows.Shapes.Ellipse -Property @{Width=22;Height=22;Margin='0,0,10,0';Stroke=(Hex '#50FFFFFF');StrokeThickness=1;VerticalAlignment='Center'}; [Windows.Controls.DockPanel]::SetDock($sw0,'Left'); $hd.Children.Add($sw0)|Out-Null; $k.sw=$sw0
  $hs=New-Object Windows.Controls.StackPanel; $hs.Children.Add((Txt $nmTxt 16 'Bold' '#FFFFFFFF'))|Out-Null
  $capT= if(-not $reach){'Unreachable'}elseif($hasCol -and $hasCt){'Color + white'}elseif($hasCol){'Color'}elseif($hasCt){'White ambiance'}else{'Dimmable white'}
  $hs.Children.Add((Txt $capT 11 'Normal' $(if($reach){'#99FFFFFF'}else{'#FFFF7A70'})))|Out-Null; $hd.Children.Add($hs)|Out-Null; $sp.Children.Add($hd)|Out-Null
  $body=New-Object Windows.Controls.StackPanel; $sp.Children.Add($body)|Out-Null; if(-not $reach){ $body.IsEnabled=$false; $body.Opacity=0.4 }
  if($hasCol -and $hasCt){ $tabs=New-Object Windows.Controls.Primitives.UniformGrid -Property @{Columns=2;Margin='0,0,0,10'}
    $tc=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Padding='0,6';Margin='0,0,4,0';Content='Color';FontSize=12;FontWeight='SemiBold'}
    $tw=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Padding='0,6';Margin='4,0,0,0';Content='White';FontSize=12;FontWeight='SemiBold'}
    $tabs.Children.Add($tc)|Out-Null; $tabs.Children.Add($tw)|Out-Null; $body.Children.Add($tabs)|Out-Null; $k.tc=$tc; $k.tw=$tw
    $tc.Add_Click({ PkTab 'color' }); $tw.Add_Click({ PkTab 'white' }) }
  $colorBox=New-Object Windows.Controls.StackPanel; $whiteBox=New-Object Windows.Controls.StackPanel; $body.Children.Add($colorBox)|Out-Null; $body.Children.Add($whiteBox)|Out-Null; $k.cbx=$colorBox; $k.wbx=$whiteBox
  if($hasCol){ $pad=New-Object Windows.Controls.Grid -Property @{Height=140;Cursor='Cross';Margin='0,0,0,12';Background=[Windows.Media.Brushes]::Transparent}
    $rc1=New-Object Windows.Shapes.Rectangle -Property @{RadiusX=14;RadiusY=14;Fill=(Grad $script:rainbow $false)}
    $rc2=New-Object Windows.Shapes.Rectangle -Property @{RadiusX=14;RadiusY=14;Fill=(Grad @([Windows.Media.Color]::FromArgb(0,255,255,255),[Windows.Media.Color]::FromArgb(255,255,255,255)) $true)}
    $cv=New-Object Windows.Controls.Canvas -Property @{IsHitTestVisible=$false}
    $mk=New-Object Windows.Shapes.Ellipse -Property @{Width=20;Height=20;Stroke=[Windows.Media.Brushes]::White;StrokeThickness=3}; $mk.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=6;ShadowDepth=0;Opacity=0.7}; $cv.Children.Add($mk)|Out-Null
    foreach($el in $rc1,$rc2,$cv){ $pad.Children.Add($el)|Out-Null }; $colorBox.Children.Add($pad)|Out-Null; $k.pad=$pad; $k.mk=$mk
    $pad.Add_MouseLeftButtonDown({ param($o,$ev) [void]$o.CaptureMouse(); $script:drag=$true; PkPadAt ($ev.GetPosition($o)) })
    $pad.Add_MouseMove({ param($o,$ev) if($o.IsMouseCaptured){ PkPadAt ($ev.GetPosition($o)) } })
    $pad.Add_MouseLeftButtonUp({ param($o,$ev) if($o.IsMouseCaptured){ $o.ReleaseMouseCapture(); PkPadAt ($ev.GetPosition($o)); PkFinal } })
    $pad.Add_SizeChanged({ PkMarker }) }
  if($hasCt){ $wl=Txt 'COLOR TEMPERATURE' 10 'SemiBold' '#AAFFFFFF'; $wl.Margin='2,0,0,6'; $whiteBox.Children.Add($wl)|Out-Null
    $cs=New-Object Windows.Controls.Slider -Property @{Style=$res['Rail'];Minimum=$ctLo;Maximum=$ctHi;IsDirectionReversed=$true;Margin='0,0,0,12'}; $cs.Background=Grad @((CtRgb $ctHi),(CtRgb $ctLo)) $false
    $whiteBox.Children.Add($cs)|Out-Null; $k.ct=$cs
    $cs.Add_ValueChanged({ param($o) if($script:pk.init){return}; $script:pk.cur.ct=[int]$o.Value; PkWant @{on=$true;ct=[int]$o.Value} 'white' })
    $cs.Add_PreviewMouseDown({$script:drag=$true}); $cs.Add_PreviewMouseUp({ PkFinal }) }
  $bl=Txt 'BRIGHTNESS' 10 'SemiBold' '#AAFFFFFF'; $bl.Margin='2,0,0,6'; $body.Children.Add($bl)|Out-Null
  $bs=New-Object Windows.Controls.Slider -Property @{Style=$res['Big'];Minimum=1;Maximum=254;Margin='0,0,0,12'}; $body.Children.Add($bs)|Out-Null; $k.bs=$bs
  $bs.Add_ValueChanged({ param($o) if($script:pk.init){return}; $script:pk.cur.bri=[int]$o.Value; PkWant @{on=$true;bri=[int]$o.Value} $null })
  $bs.Add_PreviewMouseDown({$script:drag=$true}); $bs.Add_PreviewMouseUp({ PkFinal })
  $sws=@(@('Warm white',@{ct=454}),@('Cool white',@{ct=233}),@('Red',@{hue=0;sat=254}),@('Orange',@{hue=5461;sat=254}),@('Yellow',@{hue=10923;sat=254}),@('Green',@{hue=21845;sat=254}),@('Cyan',@{hue=32768;sat=254}),@('Blue',@{hue=43690;sat=254}),@('Purple',@{hue=50062;sat=254}),@('Pink',@{hue=58254;sat=200}))
  $wp=New-Object Windows.Controls.WrapPanel; $body.Children.Add($wp)|Out-Null
  foreach($swd in $sws){ $isW=$swd[1].ContainsKey('ct'); if(($isW -and -not $hasCt) -or (-not $isW -and -not $hasCol)){continue}
    $swc= if($isW){CtRgb $swd[1].ct}else{HsRgb $swd[1].hue $swd[1].sat}
    $btn=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Width=24;Height=24;Padding='0';Margin='0,0,5,5';ToolTip=$swd[0];Tag=$swd[1]}
    $btn.Content=New-Object Windows.Shapes.Ellipse -Property @{Width=16;Height=16;Fill=(Br $swc)}
    $btn.Add_Click({ param($o) $t=$o.Tag; $b2=@{on=$true}; foreach($kk in $t.Keys){ $script:pk.cur[$kk]=$t[$kk]; $b2[$kk]=$t[$kk] }; $m= if($t.ContainsKey('ct')){'white'}else{'color'}; $script:pk.final=$b2; PkSync $m; PkFinal })
    $wp.Children.Add($btn)|Out-Null }
  if(-not $hasCol -and -not $hasCt){ $wp.Visibility='Collapsed' }
  $cb.Add_Click({ $script:pk.win.Close() }); $hd.Add_MouseLeftButtonDown({ try{$script:pk.win.DragMove()}catch{} })
  $pw.Add_KeyDown({ param($o,$ev) if($ev.Key -eq 'Escape'){$o.Close()} })
  $pw.Add_Closed({ param($o) if($script:pk -and $script:pk.win -eq $o){ PkFinal; $script:pk=$null; $script:drag=$false } })
  $pw.Left=[math]::Max(0,$w.Left-330); $pw.Top=[math]::Max(0,$w.Top+40)
  PkSync $(if($hasCol -and $mode -eq 'color'){'color'}elseif($hasCt){'white'}else{'color'})
  if(-not $pickerPreview){ $pw.Show(); [void]$pw.Activate() } }
$pkT=New-Object Windows.Threading.DispatcherTimer; $pkT.Interval=[TimeSpan]::FromMilliseconds(150)
$pkT.Add_Tick({ $k=$script:pk; if($k -and $k.want){ $wb=$k.want; $k.want=$null; Run $putSb @($k.path,($wb|ConvertTo-Json -Compress)) {} } }); $pkT.Start()

# ---------- window ----------
$wa=[Windows.SystemParameters]::WorkArea
$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;Topmost=$false;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Left=($wa.Right-404);Top=175;FontFamily=$font;Opacity=0}
$w.Resources=$res; . "$WH_SHARED\layout-lib.ps1"; LoadPos 'hue'
$outer=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=20;Padding='16,14,16,16';Background=(Br ([Windows.Media.Color]::FromArgb(222,22,22,26)));BorderBrush=(Hex '#22FFFFFF');BorderThickness=1}
$outer.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=24;ShadowDepth=4;Opacity=0.55;Direction=270}
$root=New-Object Windows.Controls.StackPanel -Property @{Width=340}; $outer.Child=$root; $w.Content=$outer
$hdr=New-Object Windows.Controls.DockPanel -Property @{Margin='2,0,0,12';Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll'}
$ao=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Padding='14,6';Content='All off';FontSize=12;FontWeight='SemiBold'}
[Windows.Controls.DockPanel]::SetDock($ao,'Right'); $hdr.Children.Add($ao)|Out-Null; $ac=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Width=34;Height=30;Padding='0';Margin='0,0,6,0';ToolTip='All lights color'}; $ac.Content=New-Object Windows.Shapes.Ellipse -Property @{Width=16;Height=16;IsHitTestVisible=$false;Fill=(Grad $script:rainbow $false)}; [Windows.Controls.DockPanel]::SetDock($ac,'Right'); $hdr.Children.Add($ac)|Out-Null; $ac.Add_Click({ PkOpen 'g' '0' })
$ts=New-Object Windows.Controls.StackPanel
$script:title=New-Object Windows.Controls.TextBlock -Property @{Text='Hue';Foreground=[Windows.Media.Brushes]::White;FontSize=20;FontWeight='Bold'}
$script:sub=New-Object Windows.Controls.TextBlock -Property @{Text='Connecting.';Foreground=(Hex '#99FFFFFF');FontSize=11}
$ts.Children.Add($script:title)|Out-Null; $ts.Children.Add($script:sub)|Out-Null; $hdr.Children.Add($ts)|Out-Null
$root.Children.Add($hdr)|Out-Null
# ---------- AI prompt ----------
$script:aiSb=[scriptblock]::Create((Get-Content "$WH_WIDGETS\hue\hue-ai.ps1" -Raw))
$pb=New-Object Windows.Controls.Border -Property @{CornerRadius=16;Padding='14,4,4,4';Margin='0,0,0,6';Background=(Hex '#24FFFFFF');BorderBrush=(Hex '#30FFFFFF');BorderThickness=1}
$pg=New-Object Windows.Controls.DockPanel; $pb.Child=$pg
$go=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Width=36;Height=32;Padding='0';FontSize=15;Content=[string][char]0x2794}
[Windows.Controls.DockPanel]::SetDock($go,'Right'); $pg.Children.Add($go)|Out-Null
$spin=New-Object Windows.Shapes.Ellipse -Property @{Width=18;Height=18;StrokeThickness=2.5;Margin='6,0,6,0';Visibility='Collapsed';RenderTransformOrigin='0.5,0.5'}
$spin.Stroke=New-Object Windows.Media.LinearGradientBrush ([Windows.Media.Colors]::White),([Windows.Media.Color]::FromArgb(0,255,255,255)),0
$spin.RenderTransform=New-Object Windows.Media.RotateTransform
$ra=New-Object Windows.Media.Animation.DoubleAnimation 0,360,([TimeSpan]::FromSeconds(0.9)); $ra.RepeatBehavior=[Windows.Media.Animation.RepeatBehavior]::Forever; $spin.RenderTransform.BeginAnimation([Windows.Media.RotateTransform]::AngleProperty,$ra)
[Windows.Controls.DockPanel]::SetDock($spin,'Right'); $pg.Children.Add($spin)|Out-Null
$tg2=New-Object Windows.Controls.Grid; $pg.Children.Add($tg2)|Out-Null
$ph=New-Object Windows.Controls.TextBlock -Property @{Text="Describe a vibe$([char]0x2026) e.g. cozy movie night";Foreground=(Hex '#80FFFFFF');FontSize=13;VerticalAlignment='Center';IsHitTestVisible=$false}
$script:tb=New-Object Windows.Controls.TextBox -Property @{Background=[Windows.Media.Brushes]::Transparent;BorderThickness=0;Foreground=[Windows.Media.Brushes]::White;CaretBrush=[Windows.Media.Brushes]::White;FontSize=13;VerticalContentAlignment='Center';Padding='0,6'}
$tg2.Children.Add($ph)|Out-Null; $tg2.Children.Add($script:tb)|Out-Null
$script:tb.Add_TextChanged({ $ph.Visibility= if($script:tb.Text){'Hidden'}else{'Visible'} })
$script:tb.Add_GotFocus({ $pb.BorderBrush=Hex '#90FFFFFF' }); $script:tb.Add_LostFocus({ $pb.BorderBrush=Hex '#30FFFFFF' })
$script:aiMsg=New-Object Windows.Controls.TextBlock -Property @{Foreground=(Hex '#CCFFFFFF');FontSize=11;TextWrapping='Wrap';Margin='6,0,6,10';Visibility='Collapsed'}
function Ask { $q=$script:tb.Text.Trim(); if(-not $q -or $script:asking){return}; $script:asking=$true; $spin.Visibility='Visible'; $go.IsEnabled=$false
  $script:aiMsg.Visibility='Visible'; $script:aiMsg.Text="Setting the mood$([char]0x2026)"
  Run $script:aiSb @($q,$null,$null) { param($r) $script:asking=$false; $spin.Visibility='Collapsed'; $go.IsEnabled=$true
    $o= if($r){$r[0]}; if($o -and $o.ok){ $script:aiMsg.Text="$([char]0x2728) $($o.summary)  ($($o.n) lights)"; $script:tb.Text='' }
    else { $e= if($o){$o.err}else{'no response'}; $script:aiMsg.Text="Couldn't set that vibe: $e"; Add-Content $log "$(Get-Date -f s) ai: $e" }
    Load } }
$go.Add_Click({Ask}); $script:tb.Add_KeyDown({ param($s,$e) if($e.Key -eq 'Return'){Ask} })
$root.Children.Add($pb)|Out-Null; $root.Children.Add($script:aiMsg)|Out-Null
$sv=New-Object Windows.Controls.ScrollViewer -Property @{VerticalScrollBarVisibility='Auto';MaxHeight=[math]::Max(300,($wa.Bottom-$w.Top-260))}
$cards=New-Object Windows.Controls.StackPanel; $sv.Content=$cards; $root.Children.Add($sv)|Out-Null
$ao.Add_Click({ Put '/groups/0/action' @{on=$false} })
$hdr.Add_MouseLeftButtonDown({ param($s,$e) if($e.OriginalSource -isnot [Windows.Controls.Button] -and -not ($e.OriginalSource -is [Windows.Controls.ContentPresenter])){ if($script:locked -ne $false){return}; try{$w.DragMove()}catch{}; SavePos 'hue'; Bot } })

$script:ui=@{}; $script:lui=@{}; $script:drag=$false; $script:pending=0; $script:built=$false
function Txt($t,$sz,$wt,$col){ New-Object Windows.Controls.TextBlock -Property @{Text=$t;FontSize=$sz;FontWeight=$wt;Foreground=(Hex $col);TextTrimming='CharacterEllipsis'} }

function Build($data){
  $cards.Children.Clear(); $script:ui=@{}; $script:lui=@{}
  foreach($p in $data.g.PSObject.Properties){ $id=$p.Name; $g=$p.Value; if($g.type -notin 'Room','Zone' -or @($g.lights).Count -eq 0){continue}
    $card=New-Object Windows.Controls.Border -Property @{CornerRadius=16;Margin='0,0,0,10';ClipToBounds=$true}
    $card.RenderTransformOrigin='0.5,0.5'; $card.RenderTransform=New-Object Windows.Media.ScaleTransform 1,1
    $shade=New-Object Windows.Controls.Border -Property @{CornerRadius=16;Padding='16,14,16,14';Background=(Hex '#26000000')}
    $card.Child=$shade; $st=New-Object Windows.Controls.StackPanel; $shade.Child=$st
    $top=New-Object Windows.Controls.DockPanel
    $tg=New-Object Windows.Controls.Primitives.ToggleButton -Property @{Style=$res['Pill'];Tag=$id;VerticalAlignment='Center'}
    [Windows.Controls.DockPanel]::SetDock($tg,'Right'); $top.Children.Add($tg)|Out-Null
    $nm=New-Object Windows.Controls.StackPanel
    $kind= if($g.type -eq 'Zone'){'  ZONE'}else{''}
    $n=Txt $g.name 16 'Bold' '#FFFFFFFF'; $n.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=4;ShadowDepth=0;Opacity=0.5}
    $s=Txt '' 12 'Normal' '#DDFFFFFF'
    $nm.Cursor='Hand'; $nm.Tag=$id; $nm.Background=[Windows.Media.Brushes]::Transparent; $nm.ToolTip='Room color'; $nm.Add_MouseLeftButtonUp({ param($o) PkOpen 'g' $o.Tag }); $nm.Children.Add($n)|Out-Null; $nm.Children.Add($s)|Out-Null; $top.Children.Add($nm)|Out-Null; $st.Children.Add($top)|Out-Null
    $sl=New-Object Windows.Controls.Slider -Property @{Style=$res['Big'];Minimum=1;Maximum=254;Tag=$id;Margin='0,12,0,0'}
    $st.Children.Add($sl)|Out-Null
    $ex=Txt "?  $(@($g.lights).Count) lights" 11 'SemiBold' '#CCFFFFFF'; $ex.Margin='2,10,0,0'; $ex.Cursor='Hand'
    $lp=New-Object Windows.Controls.StackPanel -Property @{Visibility='Collapsed';Margin='0,6,0,0'}
    $ex.Tag=@{p=$lp;n=@($g.lights).Count}
    $ex.Add_MouseLeftButtonUp({ param($o) $t=$o.Tag; if($t.p.Visibility -eq 'Visible'){$t.p.Visibility='Collapsed';$o.Text="?  $($t.n) lights"}else{$t.p.Visibility='Visible';$o.Text="?  $($t.n) lights";$t.p.Opacity=0;$t.p.BeginAnimation([Windows.UIElement]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(200))))} })
    $st.Children.Add($ex)|Out-Null; $st.Children.Add($lp)|Out-Null
    foreach($lid in $g.lights){ $L=$data.l.$lid; if(-not $L){continue}
      $row=New-Object Windows.Controls.Border -Property @{CornerRadius=10;Padding='10,6';Margin='0,3,0,0';Background=(Hex '#30000000')}
      $rd=New-Object Windows.Controls.DockPanel; $row.Child=$rd
      $lt=New-Object Windows.Controls.Primitives.ToggleButton -Property @{Style=$res['Pill'];Tag=$lid;VerticalAlignment='Center'}
      $lt.LayoutTransform=New-Object Windows.Media.ScaleTransform 0.7,0.7
      [Windows.Controls.DockPanel]::SetDock($lt,'Right'); $rd.Children.Add($lt)|Out-Null
      $dot=New-Object Windows.Shapes.Ellipse -Property @{Width=12;Height=12;Margin='0,0,10,0';VerticalAlignment='Center';Stroke=(Hex '#40FFFFFF')}
      [Windows.Controls.DockPanel]::SetDock($dot,'Left'); $rd.Children.Add($dot)|Out-Null
      $ln=Txt $L.name.Trim() 12 'Normal' '#FFFFFFFF'; $ln.VerticalAlignment='Center'; $rd.Children.Add($ln)|Out-Null
      $lt.Add_Click({ param($o) Put "/lights/$($o.Tag)/state" @{on=[bool]$o.IsChecked} })
      $dot.Width=14; $dot.Height=14; $dot.Cursor='Hand'; $ln.Cursor='Hand'; $dot.Tag=$lid; $ln.Tag=$lid; $dot.ToolTip='Color'; $dot.Add_MouseLeftButtonUp({ param($o) PkOpen 'l' $o.Tag }); $ln.Add_MouseLeftButtonUp({ param($o) PkOpen 'l' $o.Tag }); $lp.Children.Add($row)|Out-Null
      if(-not $script:lui[$lid]){$script:lui[$lid]=@()}; $script:lui[$lid]+=@{row=$row;t=$lt;dot=$dot;n=$ln;name=$L.name.Trim()} }
    $scs=@($data.sd.GetEnumerator()|?{$_.Value.group -eq $id})
    if($scs.Count){ $sh=Txt 'SCENES' 10 'SemiBold' '#AAFFFFFF'; $sh.Margin='2,10,0,4'; $st.Children.Add($sh)|Out-Null
      $wp=New-Object Windows.Controls.WrapPanel; $st.Children.Add($wp)|Out-Null
      foreach($sc in $scs){ $b=New-Object Windows.Controls.Button -Property @{Style=$res['Tile'];Padding='10,8';Margin='0,0,6,6';Tag=@{g=$id;s=$sc.Key};MinWidth=96}
        $bp=New-Object Windows.Controls.StackPanel; $sw=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,0,0,5';HorizontalAlignment='Center'}
        $cols=@(); if($sc.Value.lightstates){ foreach($ls in $sc.Value.lightstates.PSObject.Properties){ if($ls.Value.on -ne $false){$cols+=StColor $ls.Value} } }
        if(-not $cols.Count){$cols=@([Windows.Media.Color]::FromRgb(255,214,160))}
        foreach($c in ($cols|select -First 4)){ $sw.Children.Add((New-Object Windows.Shapes.Ellipse -Property @{Width=14;Height=14;Margin='-3,0,0,0';Fill=(Br $c);Stroke=(Hex '#80000000');StrokeThickness=1}))|Out-Null }
        $bp.Children.Add($sw)|Out-Null; $bt=Txt $sc.Value.name 11 'SemiBold' '#FFFFFFFF'; $bt.HorizontalAlignment='Center'; $bp.Children.Add($bt)|Out-Null; $b.Content=$bp
        $b.Add_Click({ param($o) Put "/groups/$($o.Tag.g)/action" @{scene=$o.Tag.s} })
        $wp.Children.Add($b)|Out-Null } }
    $tg.Add_Click({ param($o) Put "/groups/$($o.Tag)/action" @{on=[bool]$o.IsChecked} })
    $sl.Add_PreviewMouseDown({$script:drag=$true})
    $sl.Add_PreviewMouseUp({ param($o) $script:drag=$false; Put "/groups/$($o.Tag)/action" @{on=$true;bri=[int]$o.Value} })
    $card.Add_MouseEnter({ param($o) $a=New-Object Windows.Media.Animation.DoubleAnimation 1.012,([TimeSpan]::FromMilliseconds(150)); $o.RenderTransform.BeginAnimation([Windows.Media.ScaleTransform]::ScaleXProperty,$a); $o.RenderTransform.BeginAnimation([Windows.Media.ScaleTransform]::ScaleYProperty,$a) })
    $card.Add_MouseLeave({ param($o) $a=New-Object Windows.Media.Animation.DoubleAnimation 1,([TimeSpan]::FromMilliseconds(200)); $o.RenderTransform.BeginAnimation([Windows.Media.ScaleTransform]::ScaleXProperty,$a); $o.RenderTransform.BeginAnimation([Windows.Media.ScaleTransform]::ScaleYProperty,$a) })
    $cards.Children.Add($card)|Out-Null
    $script:ui[$id]=@{card=$card;tg=$tg;sl=$sl;s=$s;lights=@($g.lights);type=$g.type} }
  $script:built=$true }

function OnFor($id){ try{ $e=$script:onsince.groups.$id; if(-not $e -or -not $e.since){return ""}; $t=[DateTimeOffset]::Parse($e.since).ToLocalTime(); $m=[int][math]::Floor(([DateTimeOffset]::Now-$t).TotalMinutes); if($m -lt 1){return "  �  on since $($t.ToString("h:mm tt"))"}; "  �  on $([math]::Floor($m/60))h $($m%60)m" }catch{""} }
function Apply($data){ $script:data=$data; try{ $script:onsince=Get-Content "$WH_DATA\hub\hue-onsince.json" -Raw -EA Stop|ConvertFrom-Json }catch{ $script:onsince=$null }
  if(-not $script:built){ Build $data }
  if($script:drag -or $script:pending -gt 0){return}
  $script:title.Text='Hue'; $on=0; $tot=0
  foreach($id in $script:ui.Keys){ $u=$script:ui[$id]; $g=$data.g.$id; if(-not $g){continue}
    $ls=@($u.lights|%{$data.l.$_}|?{$_}); $onL=@($ls|?{$_.state.on -and $_.state.reachable})
    $u.tg.IsChecked=[bool]$g.state.any_on
    $bri= if($onL.Count){[int](($onL|%{$_.state.bri}|measure -Average).Average)}else{[int]$g.action.bri}
    if($bri -gt 0){$u.sl.Value=$bri}; $pct=[math]::Round($bri/254*100)
    $u.s.Text= if($g.state.all_on){"All lights on  �  $pct%$(OnFor $id)"}elseif($g.state.any_on){"$($onL.Count) of $($ls.Count) on  �  $pct%$(OnFor $id)"}else{'Off'}
    $gb=New-Object Windows.Media.LinearGradientBrush; $gb.StartPoint='0,0'; $gb.EndPoint='1,1'
    if($onL.Count){ $cs=@($onL|%{StColor $_.state}); if($cs.Count -eq 1){$cs+=Dim $cs[0] 0.6}
      $f=0.55+0.45*($bri/254); for($i=0;$i -lt $cs.Count;$i++){ $gb.GradientStops.Add((New-Object Windows.Media.GradientStop (Dim $cs[$i] $f),($i/([math]::Max(1,$cs.Count-1))))) }
      $u.card.Opacity=1 }
    else { $gb.GradientStops.Add((New-Object Windows.Media.GradientStop ([Windows.Media.Color]::FromRgb(58,58,64)),0)); $gb.GradientStops.Add((New-Object Windows.Media.GradientStop ([Windows.Media.Color]::FromRgb(36,36,40)),1)); $u.card.Opacity=0.85 }
    $u.card.Background=$gb
    if($u.type -eq 'Room'){ $tot+=$ls.Count; $on+=$onL.Count } }
  foreach($lid in $script:lui.Keys){ $L=$data.l.$lid; if(-not $L){continue}; foreach($x in $script:lui[$lid]){
    $r=[bool]$L.state.reachable; $x.t.IsEnabled=$r; $x.t.IsChecked=($r -and [bool]$L.state.on)
    $x.row.Opacity= if($r){1}else{0.45}; $x.n.Text= if($r){$x.name}else{"$($x.name)  �  unreachable"}
    $x.dot.Fill= if($r -and $L.state.on){Br (StColor $L.state)}else{Hex '#55606068'} } }
  $script:sub.Text="$on of $tot lights on  �  updated $((Get-Date).ToString('h:mm tt'))"
  if($preview){ $script:previewReady=$true } }

function Bot { if($script:locked -eq $false){return}; $h=(New-Object Windows.Interop.WindowInteropHelper $w).Handle; if($h -ne [IntPtr]::Zero){[W.Z]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0013)|Out-Null} }
$w.Add_SourceInitialized({Bot}); $w.Add_Activated({Bot})
$w.Add_Loaded({ $w.BeginAnimation([Windows.Window]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(350)))) })
$cm=New-Object Windows.Controls.ContextMenu; $mi=New-Object Windows.Controls.MenuItem -Property @{Header='Refresh'}; $mi.Add_Click({Load}); $cm.Items.Add($mi)|Out-Null
$mc=New-Object Windows.Controls.MenuItem -Property @{Header='Close'}; $mc.Add_Click({$w.Close()}); $cm.Items.Add($mc)|Out-Null; $outer.ContextMenu=$cm
$w.Dispatcher.Add_UnhandledException({ param($s,$e) Add-Content $log "$(Get-Date -f s) $($e.Exception.Message)"; $e.Handled=$true })

$poll=New-Object Windows.Threading.DispatcherTimer; $poll.Interval=[TimeSpan]::FromMilliseconds(120)
$poll.Add_Tick({ for($i=$script:jobs.Count-1;$i -ge 0;$i--){ $j=$script:jobs[$i]; if($j.h.IsCompleted){ $script:jobs.RemoveAt($i); $r=$null; try{$r=$j.ps.EndInvoke($j.h)}catch{Add-Content $log "$(Get-Date -f s) $($_.Exception.Message)"}; $j.ps.Dispose(); try{& $j.cb $r}catch{Add-Content $log "$(Get-Date -f s) cb: $($_.Exception.Message) @ $($_.InvocationInfo.ScriptLineNumber)"} } } })
$poll.Start()
$tm=New-Object Windows.Threading.DispatcherTimer; $tm.Interval=[TimeSpan]::FromSeconds(10); $tm.Add_Tick({Load;Bot}); $tm.Start()
. "$WH_SHARED\lock-lib.ps1"; AttachLock 'hue' {SavePos 'hue'}
if($preview){ $script:previewReady=$false; $pv=New-Object Windows.Threading.DispatcherTimer; $pv.Interval=[TimeSpan]::FromMilliseconds(500); $script:pvn=0
  $pv.Add_Tick({ $script:pvn++; if($script:previewReady -and $script:pvn -ge 3){
    if($script:pvn -eq 3 -or -not $script:expanded){ foreach($c in $cards.Children){ $sp=$c.Child.Child; foreach($ch in $sp.Children){ if($ch -is [Windows.Controls.TextBlock] -and $ch.Text -like '?*'){ $ch.Tag.p.Visibility='Visible'; $ch.Text=$ch.Text -replace '?','?'; break } }; break }; $script:expanded=$true; return }
    $w.UpdateLayout(); $el=$w.Content; $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$el.ActualWidth+28),([int]$el.ActualHeight+28),96,96,([Windows.Media.PixelFormats]::Pbgra32)
    $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,($el.ActualWidth+28),($el.ActualHeight+28))); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $el),$null,(New-Object Windows.Rect 0,0,($el.ActualWidth+28),($el.ActualHeight+28))); $dc.Close()
    $rt.Render($dv); $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$dir\hue-preview.png"); $en.Save($fs); $fs.Close()
    "preview saved; cards=$($cards.Children.Count) sub=$($script:sub.Text)" | Out-Host; $w.Close() } elseif($script:pvn -gt 40){ 'preview timeout' | Out-Host; $w.Close() } }); $pv.Start(); $w.Left=-5000; $w.ShowActivated=$false }
if($pickerPreview){ $w.Left=-5000; $w.ShowActivated=$false; $script:ppn=0; $script:ppOpen=$false; $ppT=New-Object Windows.Threading.DispatcherTimer; $ppT.Interval=[TimeSpan]::FromMilliseconds(500)
  $ppT.Add_Tick({ $script:ppn++; if($script:ppn -gt 40){ 'picker timeout'|Out-Host; $w.Close(); return }; if(-not $script:data){return}
    if(-not $script:ppOpen){ $plid=@($script:data.l.PSObject.Properties|?{ $_.Value.state.reachable -and $_.Value.state.PSObject.Properties['hue'] }|select -First 1).Name; if($plid){ PkOpen 'l' $plid } else { PkOpen 'g' '0' }; $pp=$script:pk.win; $pp.Left=-6000; $pp.ShowActivated=$false; $pp.Show(); $script:ppOpen=$true; return }
    $pp=$script:pk.win; $pp.UpdateLayout(); $el=$pp.Content; $pwd=$pp.ActualWidth; $pht=$pp.ActualHeight; $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$pwd),([int]$pht),96,96,([Windows.Media.PixelFormats]::Pbgra32)
    $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$pwd,$pht)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $el),$null,(New-Object Windows.Rect 0,0,$pwd,$pht)); $dc.Close(); $rt.Render($dv)
    $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$dir\hue-picker-preview.png"); $en.Save($fs); $fs.Close(); "picker preview saved $pwd x $pht ($($pp.Title))"|Out-Host; $pp.Close(); $w.Close() }); $ppT.Start() }
Load
if(-not $preview){ try{ . "$WH_SHARED\widget-ipc.ps1"; Start-WidgetIpc 'hue' $w }catch{} }
$w.ShowDialog()|Out-Null
$script:pool.Close()





