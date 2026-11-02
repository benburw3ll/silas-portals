param([switch]$preview)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$ErrorActionPreference='Continue'
$U="$WH_DATA"; $log="$U\__KEY__.log"
function Log($m){ try{ Add-Content $log "$(Get-Date -f s) $m" }catch{} }
# ---------- data ----------
$script:file=Join-Path $U '__KEY__.json'
function ReadData { if($preview){ return @{ updated=(Get-Date).ToString('o'); value=42 } }
  try{ if(Test-Path $script:file){ return (Get-Content $script:file -Raw -Encoding UTF8).TrimStart([char]0xFEFF)|ConvertFrom-Json } }catch{ Log "read: $($_.Exception.Message)" }; $null }
# ---------- look (shared dark palette) ----------
$PAL=@{bg='#FF111217';panel='#FF181B1F';border='#FF2A2D35';text='#FFCCCCDC';muted='#FF8E8E9E';green='#FF73BF69';yellow='#FFFADE2A';blue='#FF5794F2';orange='#FFFF9830'}
$uiFont=New-Object Windows.Media.FontFamily 'Segoe UI'
function Hex($s){ New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function T($t,$sz,$col,$wt){ $tb=New-Object Windows.Controls.TextBlock -Property @{Text=$t;FontSize=$sz;Foreground=(Hex $col);VerticalAlignment='Center'}; if($wt){$tb.FontWeight=$wt}; $tb }
# ---------- window ----------
$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;Topmost=$false;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Left=60;Top=60;Title='__NAME__';FontFamily=$uiFont;Opacity=0}
. "$WH_SHARED\layout-lib.ps1"; $hadPos=$false; try{ $hadPos=[bool]((Get-Content "$U\layout.json" -Raw|ConvertFrom-Json).'__KEY__') }catch{}; LoadPos '__KEY__'
$outer=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=6;Padding='12,10,12,12';Background=(Hex $PAL.bg);BorderBrush=(Hex $PAL.border);BorderThickness=1}
$outer.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=22;ShadowDepth=4;Opacity=0.55;Direction=270}
$root=New-Object Windows.Controls.StackPanel -Property @{Width=280}; $outer.Child=$root; $w.Content=$outer
$hdr=New-Object Windows.Controls.StackPanel -Property @{Margin='0,0,0,8';Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll'}
$ttl=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; $ttl.Children.Add((T '__NAME__' 17 '#FFFFFFFF' 'Bold'))|Out-Null
if($preview){ $bd=New-Object Windows.Controls.Border -Property @{Background=(Hex '#33FF9830');CornerRadius=2;Padding='6,1';Margin='8,0,0,0';VerticalAlignment='Center'}; $bd.Child=(T 'SAMPLE DATA - preview only' 9 $PAL.orange 'SemiBold'); $ttl.Children.Add($bd)|Out-Null }
$hdr.Children.Add($ttl)|Out-Null; $script:status=T '' 11 $PAL.muted; $hdr.Children.Add($script:status)|Out-Null; $root.Children.Add($hdr)|Out-Null
$script:body=T '' 28 $PAL.green 'SemiBold'; $root.Children.Add($script:body)|Out-Null
# ---------- logic ----------
function Refresh { $d=ReadData
  if($d){ $script:body.Text=[string]$d.value; $at=''; try{ $at=([DateTimeOffset]::Parse([string]$d.updated)).LocalDateTime.ToString('h:mm tt') }catch{}; $script:status.Text="Updated $at" }
  else { $script:body.Text='-'; $script:status.Text='No data yet' } }
# ---------- desktop behaviour ----------
# Bot sends the window to the bottom of the z-order while pinned, so it sits on the desktop under other windows.
Add-Type -Namespace WidgetZ -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr a,int x,int y,int cx,int cy,uint f);'
function Bot { if($script:locked -eq $false){return}; $h=(New-Object Windows.Interop.WindowInteropHelper $w).Handle; if($h -ne [IntPtr]::Zero){[WidgetZ.Z]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0013)|Out-Null} }
$w.Add_SourceInitialized({Bot}); $w.Add_Deactivated({Bot})
$w.Add_Loaded({ $w.BeginAnimation([Windows.Window]::OpacityProperty,(New-Object Windows.Media.Animation.DoubleAnimation 0,1,([TimeSpan]::FromMilliseconds(350)))) })
$hdr.Add_MouseLeftButtonDown({ param($s,$e) if($script:locked -ne $false){return}; try{$w.DragMove()}catch{}; SavePos '__KEY__' })
$cm=New-Object Windows.Controls.ContextMenu; $mi=New-Object Windows.Controls.MenuItem -Property @{Header='Refresh'}; $mi.Add_Click({Refresh}); $cm.Items.Add($mi)|Out-Null
$mc=New-Object Windows.Controls.MenuItem -Property @{Header='Close'}; $mc.Add_Click({$w.Close()}); $cm.Items.Add($mc)|Out-Null; $outer.ContextMenu=$cm
$w.Dispatcher.Add_UnhandledException({ param($s,$e) Log $e.Exception.Message; $e.Handled=$true })
$tm=New-Object Windows.Threading.DispatcherTimer; $tm.Interval=[TimeSpan]::FromSeconds(60); $tm.Add_Tick({ Refresh; if(-not $w.IsActive){Bot} }); $tm.Start()
. "$WH_SHARED\lock-lib.ps1"; AttachLock '__KEY__' {SavePos '__KEY__'}
Refresh
if($preview){ $w.Left=-5000; $w.ShowActivated=$false; $pv=New-Object Windows.Threading.DispatcherTimer; $pv.Interval=[TimeSpan]::FromMilliseconds(800)
  $pv.Add_Tick({ $pv.Stop(); $w.UpdateLayout(); $el=$w.Content; $pwd=$w.ActualWidth; $pht=$w.ActualHeight; $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$pwd),([int]$pht),96,96,([Windows.Media.PixelFormats]::Pbgra32)
    $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$pwd,$pht)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $el),$null,(New-Object Windows.Rect 0,0,$pwd,$pht)); $dc.Close(); $rt.Render($dv)
    $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$U\__KEY__-preview.png"); $en.Save($fs); $fs.Close(); "preview saved $pwd x $pht"|Out-Host; $w.Close() }); $pv.Start() }
elseif(-not $hadPos){ $w.Add_ContentRendered({ SavePos '__KEY__' }) }
if(-not $preview){ try{ . "$WH_SHARED\widget-ipc.ps1"; Start-WidgetIpc '__KEY__' $w {Refresh} }catch{} }
$w.ShowDialog()|Out-Null
