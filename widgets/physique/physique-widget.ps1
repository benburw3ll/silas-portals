param([switch]$preview,[string]$dataRoot,[string]$judgeTest,[string]$pasteTest)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$ErrorActionPreference='Continue'
$U="$WH_DATA"; $log="$U\physique.log"
$docs=[Environment]::GetFolderPath('MyDocuments'); $P=Join-Path $docs 'Physique'; $PH=Join-Path $P 'photos'; $data=Join-Path $P 'checkins.json'
if($dataRoot){ $P=$dataRoot; $PH=Join-Path $P 'photos'; $data=Join-Path $P 'checkins.json'; $log=Join-Path $P 'physique.log' }
$INS=Join-Path $P 'inspiration'; $INSA=Join-Path $INS 'archive'; $insFile=Join-Path $P 'inspiration.json'; $setFile=Join-Path $P 'settings.json'
foreach($d in @($P,$PH,$INS,$INSA)){ if(-not (Test-Path $d)){New-Item -ItemType Directory -Force $d|Out-Null} }
$CATS=@('Shoulders/arms','Chest','Back width','Midsection','Grooming','Overall')
$FOCUS=@('Training consistency','Nutrition','Grooming'); $focusFile=Join-Path $WH_DATA 'physique\default-focus.txt'; if(Test-Path $focusFile){ $fx=@(Get-Content $focusFile -Encoding UTF8 | ?{$_.Trim()}); if($fx.Count){ $FOCUS=$fx } }
$utf8=New-Object Text.UTF8Encoding $false
$promptFile=Join-Path $P 'prompt.txt'
$DEFPROMPT='You are a constructive fitness coach and stylist. Score shoulders/arms, chest, back width, midsection, grooming, and overall out of 10. Then give: top 3 training/diet priorities, grooming advice, and fashion advice. If a photo shows an outfit, critique the outfit. Return JSON with scores, physique_notes, grooming, fashion, priorities.'; $defFile=Join-Path $WH_DATA 'physique\default-prompt.txt'; if(Test-Path $defFile){ $dp=(Get-Content $defFile -Raw -Encoding UTF8).Trim(); if($dp){ $DEFPROMPT=$dp } }
if(-not (Test-Path $promptFile)){ [IO.File]::WriteAllText($promptFile,$DEFPROMPT,$utf8) }
$script:sel=-1; $script:open=@{}; $script:status=''; $script:statusCol='#99FFFFFF'; $script:job=$null
function SaveData($list){ try{ $tmp="$data.tmp"; [IO.File]::WriteAllText($tmp,(ConvertTo-Json -InputObject @($list) -Depth 6),$utf8); if(Test-Path $data){[IO.File]::Replace($tmp,$data,[NullString]::Value)}else{[IO.File]::Move($tmp,$data)} }catch{ Add-Content $log "$(Get-Date -f s) save: $_" } }
if(-not (Test-Path $data)){
  $seed=[ordered]@{date='2026-10-31';weight=$null;note='Initial review';photos=@();status='reviewed';scores=[ordered]@{'Shoulders/arms'=8;'Chest'=6;'Back width'=5;'Midsection'=4;'Grooming'=6;'Overall'=6};focus=$FOCUS}
  SaveData @($seed) }
function LoadData { try{ $j=[IO.File]::ReadAllText($data,$utf8)|ConvertFrom-Json; @($j|%{$_}|?{$_ -and $_.date}) }catch{ Add-Content $log "$(Get-Date -f s) load: $_"; @() } }
function LoadInspo { if(-not (Test-Path $insFile)){return @()}; try{ $j=[IO.File]::ReadAllText($insFile,$utf8)|ConvertFrom-Json; @($j|%{$_}|?{$_ -and $_.file}) }catch{ Add-Content $log "$(Get-Date -f s) inspo load: $_"; @() } }
function SaveInspo($list){ try{ $tmp="$insFile.tmp"; [IO.File]::WriteAllText($tmp,(ConvertTo-Json -InputObject @($list) -Depth 4),$utf8); if(Test-Path $insFile){[IO.File]::Replace($tmp,$insFile,[NullString]::Value)}else{[IO.File]::Move($tmp,$insFile)} }catch{ Add-Content $log "$(Get-Date -f s) inspo save: $_" } }
function GetCompare { try{ if(Test-Path $setFile){ $s=[IO.File]::ReadAllText($setFile,$utf8)|ConvertFrom-Json; if($s.compare_inspiration -ne $null){ return [bool]$s.compare_inspiration } } }catch{}; $true }
function SetCompare($v){ try{ [IO.File]::WriteAllText($setFile,(@{compare_inspiration=[bool]$v}|ConvertTo-Json),$utf8) }catch{} }
function Hex($s){ New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function Txt($t,$sz,$wt,$col){ New-Object Windows.Controls.TextBlock -Property @{Text=$t;FontSize=$sz;FontWeight=$wt;Foreground=(Hex $col);VerticalAlignment='Center';TextWrapping='Wrap'} }
function Btn($label,$click){ $b=New-Object Windows.Controls.Border -Property @{CornerRadius=10;Padding='12,6';Margin='0,0,6,0';Cursor='Hand';BorderThickness=1;Background=(Hex '#22FFFFFF');BorderBrush=(Hex '#30FFFFFF')}
  $t=Txt $label 12 'SemiBold' '#E6FFFFFF'; $t.TextWrapping='NoWrap'; $b.Child=$t; $b.Add_MouseLeftButtonUp($click)
  $b.Add_MouseEnter({ $this.Background=Hex '#38FFFFFF' }); $b.Add_MouseLeave({ $this.Background=Hex '#22FFFFFF' }); $b }
function Section($t){ $s=Txt $t 11 'Bold' '#99FFFFFF'; $s.Margin='2,10,0,6'; $s }
function ScoreCol($v){ if($v -ge 8){'#FF7BE08A'}elseif($v -ge 6){'#FF8FB8FF'}elseif($v -ge 5){'#FFFFB86B'}else{'#FFFF7A7A'} }

$w=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;ShowInTaskbar=$false;SizeToContent='WidthAndHeight';Title='Physique & Grooming';FontFamily='Segoe UI';Topmost=$false}
$w.Left=852; $w.Top=2
. "$WH_SHARED\layout-lib.ps1"; LoadPos 'physique'
$outer=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=20;Padding='18,14,18,16';Background=(New-Object Windows.Media.SolidColorBrush ([Windows.Media.Color]::FromArgb(215,22,22,26)));BorderBrush=(Hex '#22FFFFFF');BorderThickness=1;Width=400}
$outer.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=28;ShadowDepth=4;Opacity=0.55;Direction=270}
$root=New-Object Windows.Controls.StackPanel; $outer.Child=$root; $w.Content=$outer

function Thumb($path){ try{ $bi=New-Object Windows.Media.Imaging.BitmapImage; $bi.BeginInit(); $bi.UriSource=New-Object Uri $path; $bi.DecodePixelHeight=140; $bi.CacheOption='OnLoad'; $bi.EndInit(); $bi.Freeze()
  $img=New-Object Windows.Controls.Image -Property @{Source=$bi;Height=70;Stretch='UniformToFill';Width=56}
  $b=New-Object Windows.Controls.Border -Property @{CornerRadius=8;Margin='0,0,6,6';Cursor='Hand';ClipToBounds=$true;BorderThickness=1;BorderBrush=(Hex '#30FFFFFF')}; $b.Child=$img; $p=$path
  $b.Add_MouseLeftButtonUp({ Start-Process $p }.GetNewClosure()); $b }catch{ Add-Content $log "$(Get-Date -f s) thumb $path : $_"; $null } }

function SaveInspoFiles($files,$label,$note){ $list=@(LoadInspo); $tag=Get-Date -f 'yyyyMMdd-HHmmss'; $i=1
  foreach($src in $files){ try{ $nm="$tag-$i"+[IO.Path]::GetExtension($src).ToLower(); Copy-Item -LiteralPath $src -Destination (Join-Path $INS $nm) -Force
    $list+=[pscustomobject][ordered]@{id="$tag-$i";file=$nm;label=$label;note=$note;original=(Split-Path $src -Leaf);added_at=(Get-Date).ToString('o')}; $i++ }catch{ Add-Content $log "$(Get-Date -f s) inspo copy $src : $_" } }
  SaveInspo $list; $script:status="Added $($i-1) inspiration photo(s)."; $script:statusCol='#FF7BE08A' }
function RemoveInspo($id){ $list=@(LoadInspo); $e=$list|?{$_.id -eq $id}|select -First 1; if(-not $e){return}
  $nm= if($e.label){"'$($e.label)' ($($e.file))"}else{$e.file}
  if([Windows.MessageBox]::Show("Remove inspiration $nm?`nThe photo will be moved to inspiration\archive, not deleted.",'Remove inspiration','YesNo','Question') -ne 'Yes'){return}
  try{ $src=Join-Path $INS $e.file; if(Test-Path $src){ Move-Item $src (Join-Path $INSA $e.file) -Force } }catch{ Add-Content $log "$(Get-Date -f s) archive: $_" }
  SaveInspo @($list|?{$_.id -ne $id}); $script:status='Inspiration moved to archive.'; $script:statusCol='#99FFFFFF'; Render }
function InspoThumb($e){ $full=Join-Path $INS $e.file; if(-not (Test-Path $full)){return $null}; $t=Thumb $full; if(-not $t){return $null}
  $tip=@($e.label,$e.note)|?{$_}; if($tip){$t.ToolTip=($tip -join ' - ')}
  $cm=New-Object Windows.Controls.ContextMenu; $mi=New-Object Windows.Controls.MenuItem -Property @{Header='Remove (move to archive)...'}; $id=$e.id; $mi.Add_Click({ RemoveInspo $id }.GetNewClosure()); $cm.Items.Add($mi)|Out-Null; $t.ContextMenu=$cm; $t }
function SetSt($n,$v){ Set-Variable -Scope Script -Name $n -Value $v }
function SetOpen($k,$v){ $script:open[$k]=$v }
function ToggleOpen($k){ $script:open[$k]=-not [bool]$script:open[$k] }
$IMGX='\.(jpe?g|png|bmp|gif|webp|tiff?|heic)$'
$PASTE=Join-Path $env:TEMP 'physique-paste'
function PasteItems { $out=New-Object Collections.ArrayList; $err=$null
  if(-not (Test-Path $PASTE)){New-Item -ItemType Directory -Force $PASTE|Out-Null}
  $stamp="clip-"+(Get-Date -f 'yyyyMMdd-HHmmss-fff')
  try{
    if([Windows.Clipboard]::ContainsFileDropList()){ foreach($f in [Windows.Clipboard]::GetFileDropList()){ if($f -match $IMGX -and (Test-Path -LiteralPath $f)){[void]$out.Add($f)} }; if(-not $out.Count){$err='The copied files are not images.'} }
    elseif([Windows.Clipboard]::ContainsImage()){ $img=[Windows.Clipboard]::GetImage(); if(-not $img){ throw 'Clipboard image could not be read.' }
      $dst=Join-Path $PASTE "$stamp.png"; $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($img)); $fs=[IO.File]::Create($dst); try{$en.Save($fs)}finally{$fs.Close()}; [void]$out.Add($dst) }
    elseif([Windows.Clipboard]::ContainsText()){ $k=0
      foreach($ln in ([Windows.Clipboard]::GetText() -split "[\r\n]+")){ $t=$ln.Trim().Trim('"').Trim("'"); if(-not $t){continue}; $k++
        if($t -match '^https?://'){ try{ $tmp=Join-Path $PASTE "$stamp-$k.dl"; $old=$ProgressPreference; $ProgressPreference='SilentlyContinue'
            [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
            $r=Invoke-WebRequest -Uri $t -OutFile $tmp -PassThru -UseBasicParsing -TimeoutSec 20 -UserAgent 'Mozilla/5.0'; $ProgressPreference=$old
            $ct=[string]$r.Headers['Content-Type']; $ext= if($ct -match 'png'){'.png'}elseif($ct -match 'jpe?g'){'.jpg'}elseif($ct -match 'gif'){'.gif'}elseif($ct -match 'webp'){'.webp'}elseif($ct -match 'bmp'){'.bmp'}elseif($t -match '(\.(jpe?g|png|gif|webp|bmp))(\?|$)'){$matches[1]}else{$null}
            if(-not $ext -or ($ct -and $ct -notmatch '^image/')){ Remove-Item $tmp -Force -EA SilentlyContinue; $err="That link isn't a direct image (got '$ct'). Right-click the picture and choose 'Copy image' or 'Copy image address' instead."; continue }
            $dst=[IO.Path]::ChangeExtension($tmp,$ext); Move-Item $tmp $dst -Force; [void]$out.Add($dst)
          }catch{ $err="Couldn't download the image from that link: $($_.Exception.Message). Try 'Copy image' in the browser, or save it and use Choose photos." } }
        elseif(Test-Path -LiteralPath $t -PathType Leaf){ if($t -match $IMGX){[void]$out.Add($t)}else{$err="Not an image file: $t"} }
        else{ $err= if($k -eq 1){'The clipboard has text, but not an image, an image file path or a link.'}else{$err} } } }
    else{ $err='Nothing pasteable on the clipboard. Copy an image, an image file, or an image link first.' }
  }catch{ $err="Paste failed: $($_.Exception.Message)" }
  @{files=@($out);err=$err} }
function QThumb($path,$onRemove){ $g=New-Object Windows.Controls.Grid -Property @{Margin='0,0,6,6'}
  try{ $bi=New-Object Windows.Media.Imaging.BitmapImage; $bi.BeginInit(); $bi.UriSource=New-Object Uri $path; $bi.DecodePixelHeight=120; $bi.CacheOption='OnLoad'; $bi.EndInit(); $bi.Freeze()
    $b=New-Object Windows.Controls.Border -Property @{CornerRadius=8;ClipToBounds=$true;BorderThickness=1;BorderBrush=(Hex '#30FFFFFF');ToolTip=(Split-Path $path -Leaf)}; $b.Child=New-Object Windows.Controls.Image -Property @{Source=$bi;Height=60;Width=48;Stretch='UniformToFill'}; $g.Children.Add($b)|Out-Null
  }catch{ $b=New-Object Windows.Controls.Border -Property @{Width=48;Height=60;CornerRadius=8;Background=(Hex '#40FF7A7A');ToolTip="Can't preview: $(Split-Path $path -Leaf)"}; $b.Child=(Txt '?' 16 'Bold' '#FFFFFFFF'); $b.Child.HorizontalAlignment='Center'; $g.Children.Add($b)|Out-Null }
  $x=New-Object Windows.Controls.Border -Property @{Width=18;Height=18;CornerRadius=9;Background=(Hex '#E0101014');HorizontalAlignment='Right';VerticalAlignment='Top';Margin='0,-4,-4,0';Cursor='Hand';ToolTip='Remove'}
  $x.Child=(Txt ([string][char]0x2715) 10 'Bold' '#FFFFFFFF'); $x.Child.HorizontalAlignment='Center'; $x.Add_MouseLeftButtonUp($onRemove); $g.Children.Add($x)|Out-Null; $g }
function TBox($h){ $p=@{FontSize=13;Padding='6,4';Background=(Hex '#22FFFFFF');Foreground=(Hex '#FFFFFFFF');BorderBrush=(Hex '#30FFFFFF');CaretBrush=(Hex '#FFFFFFFF')}; if($h){$p.Height=$h;$p.TextWrapping='Wrap';$p.AcceptsReturn=$true}; New-Object Windows.Controls.TextBox -Property $p }
function QueueDialog($kind,$initial){
  $isIn=($kind -eq 'inspo'); $q=New-Object Collections.ArrayList; foreach($f in @($initial)){ if($f){[void]$q.Add($f)} }
  $dw=New-Object Windows.Window -Property @{WindowStyle='None';AllowsTransparency=$true;Background=[Windows.Media.Brushes]::Transparent;SizeToContent='WidthAndHeight';Title=$(if($isIn){'Add inspiration'}else{'Add check-in'});FontFamily='Segoe UI';Topmost=$true;Left=$w.Left;Top=$w.Top+40}
  $bd=New-Object Windows.Controls.Border -Property @{Margin='14';CornerRadius=18;Padding='18,14';Width=380;Background=(New-Object Windows.Media.SolidColorBrush ([Windows.Media.Color]::FromArgb(240,26,26,30)));BorderBrush=(Hex '#30FFFFFF');BorderThickness=1}
  $bd.Effect=New-Object Windows.Media.Effects.DropShadowEffect -Property @{BlurRadius=28;ShadowDepth=4;Opacity=0.6;Direction=270}
  $sp=New-Object Windows.Controls.StackPanel; $bd.Child=$sp; $dw.Content=$bd
  $h=Txt $dw.Title 16 'Bold' '#FFFFFFFF'; $h.Cursor='SizeAll'; $h.Add_MouseLeftButtonDown({ try{$dw.DragMove()}catch{} }.GetNewClosure()); $sp.Children.Add($h)|Out-Null
  $sp.Children.Add((Txt 'Choose photos, or paste (Ctrl+V) an image, copied image files, a file path or an image link. Paste again to add more.' 11 'Normal' '#88FFFFFF'))|Out-Null
  $qp=New-Object Windows.Controls.WrapPanel -Property @{Margin='0,10,0,0'}; $ql=Txt '' 11 'Normal' '#99FFFFFF'; $msg=Txt '' 11 'Normal' '#FFFF7A7A'
  $ctx=@{}
  $ctx.refresh={ $qp.Children.Clear(); foreach($f in @($q)){ $ff=$f; $qp.Children.Add((QThumb $ff ({ [void]$q.Remove($ff); $msg.Text=''; & $ctx.refresh }.GetNewClosure())))|Out-Null }; $ql.Text= if($q.Count){"$($q.Count) image(s) queued"}else{'No images queued'} }.GetNewClosure()
  $ctx.paste={ $r=PasteItems; $n=0; foreach($f in $r.files){ if(-not $q.Contains($f)){[void]$q.Add($f);$n++} }; $msg.Text= if($r.err){$r.err}else{''}; if($n -and -not $r.err){$msg.Text=''}; $msg.Foreground= if($r.err){Hex '#FFFF7A7A'}else{Hex '#FF7BE08A'}; if($n -and -not $r.err){$msg.Text="Pasted $n image(s)."}; & $ctx.refresh }.GetNewClosure()
  $row1=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,10,0,0'}
  $row1.Children.Add((Btn 'Choose photos...' ({ $od=New-Object Microsoft.Win32.OpenFileDialog -Property @{Multiselect=$true;Title='Choose photos';Filter='Images|*.jpg;*.jpeg;*.png;*.bmp;*.gif;*.heic;*.webp|All files|*.*'}; if($od.ShowDialog($dw)){ foreach($f in $od.FileNames){ if(-not $q.Contains($f)){[void]$q.Add($f)} }; & $ctx.refresh } }.GetNewClosure())))|Out-Null
  $row1.Children.Add((Btn 'Paste from clipboard' ({ & $ctx.paste }.GetNewClosure())))|Out-Null; $sp.Children.Add($row1)|Out-Null
  $sp.Children.Add($qp)|Out-Null; $sp.Children.Add($ql)|Out-Null
  if($isIn){ $sp.Children.Add((Section 'NAME / LABEL (OPTIONAL)'))|Out-Null; $f1=TBox 0; $sp.Children.Add($f1)|Out-Null; $sp.Children.Add((Section 'WHAT YOU LIKE ABOUT THE LOOK (OPTIONAL)'))|Out-Null; $f2=TBox 60; $sp.Children.Add($f2)|Out-Null }
  else { $sp.Children.Add((Section 'WEIGHT (LB)'))|Out-Null; $f1=TBox 0; $sp.Children.Add($f1)|Out-Null; $sp.Children.Add((Section 'NOTE (OPTIONAL)'))|Out-Null; $f2=TBox 60; $sp.Children.Add($f2)|Out-Null }
  $msg.Margin='0,6,0,0'; $sp.Children.Add($msg)|Out-Null
  $ctx.save={
    if($isIn){ if(-not $q.Count){ $msg.Foreground=Hex '#FFFF7A7A'; $msg.Text='Add at least one image.'; return }; SaveInspoFiles @($q) $f1.Text.Trim() $f2.Text.Trim(); SetOpen 'inspo' $true }
    else { $wv=$null; $raw=$f1.Text.Trim()
      if($raw){ $d=0.0; if([double]::TryParse($raw,[ref]$d) -and $d -gt 50 -and $d -lt 700){$wv=[math]::Round($d,1)}else{ $msg.Foreground=Hex '#FFFF7A7A'; $msg.Text='Enter a weight in lb (e.g. 192.4)'; return } }
      if(-not $raw -and -not $q.Count){ $msg.Foreground=Hex '#FFFF7A7A'; $msg.Text='Add photos or a weight'; return }
      SaveCheckin @($q) $wv $f2.Text.Trim() }
    $dw.Close(); Render }.GetNewClosure()
  $row=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,10,0,0'}
  $row.Children.Add((Btn $(if($isIn){'Save'}else{'Save check-in'}) ({ & $ctx.save }.GetNewClosure())))|Out-Null; $row.Children.Add((Btn 'Cancel' ({ $dw.Close() }.GetNewClosure())))|Out-Null; $sp.Children.Add($row)|Out-Null
  $dw.Add_PreviewKeyDown({ param($o,$e)
    if($e.Key -eq 'Escape'){ $o.Close(); return }
    if($e.Key -eq 'V' -and ([Windows.Input.Keyboard]::Modifiers -band [Windows.Input.ModifierKeys]::Control)){
      $tb=[Windows.Input.Keyboard]::FocusedElement -is [Windows.Controls.TextBox]
      $txtOnly=[Windows.Clipboard]::ContainsText() -and -not [Windows.Clipboard]::ContainsImage() -and -not [Windows.Clipboard]::ContainsFileDropList()
      $looks= if($txtOnly){ $t=[Windows.Clipboard]::GetText().Trim().Trim('"'); ($t -match '^https?://') -or (Test-Path -LiteralPath $t -PathType Leaf -EA SilentlyContinue) }else{$true}
      if(-not $tb -or $looks){ & $ctx.paste; $e.Handled=$true } } }.GetNewClosure())
  $dw.Add_PreviewMouseDown({ if(-not $this.IsActive){ [void]$this.Activate() } })
  & $ctx.refresh; SetSt lastDlg @{w=$dw;q=$q;ctx=$ctx;f1=$f1;f2=$f2;msg=$msg}
  $dw.Show(); [void]$dw.Activate(); [void]$f1.Focus() }
function SaveCheckin($files,$wv,$note){ $stamp=Get-Date -f 'yyyy-MM-dd'; $tag=Get-Date -f 'yyyyMMdd-HHmmss'; $copied=@(); $i=1
  foreach($f in $files){ try{ $ext=[IO.Path]::GetExtension($f).ToLower(); if(-not $ext){$ext='.png'}; $dst=Join-Path $PH ("$tag-$i"+$ext); Copy-Item -LiteralPath $f -Destination $dst -Force; $copied+=(Split-Path $dst -Leaf); $i++ }catch{ Add-Content $log "$(Get-Date -f s) copy $f : $_" } }
  $list=@(LoadData); $list+=[pscustomobject][ordered]@{date=$stamp;saved_at=(Get-Date).ToString('o');weight=$wv;note=$note;photos=$copied;status='pending review';scores=$null}
  SaveData $list; $script:sel=-1; $script:status= if($copied.Count){"Check-in saved with $($copied.Count) photo(s)."}else{'Check-in saved.'}; $script:statusCol='#FF7BE08A' }
function AddInspiration($initial){ QueueDialog 'inspo' $initial }
function AddCheckin($initial){ QueueDialog 'checkin' $initial }
function MainPaste { $r=PasteItems; if(-not $r.files.Count){ $script:status= if($r.err){$r.err}else{'Nothing to paste.'}; $script:statusCol='#FFFFB86B'; Render; return }
  $a=[Windows.MessageBox]::Show($w,"Add $($r.files.Count) pasted image(s) as inspiration or check-in?`n`nYes = Inspiration`nNo = Check-in",'Paste image','YesNoCancel','Question')
  if($a -eq 'Yes'){ AddInspiration $r.files } elseif($a -eq 'No'){ AddCheckin $r.files } }
function Render {
  $root.Children.Clear(); $list=@(LoadData)
  $hdr=New-Object Windows.Controls.DockPanel -Property @{Background=[Windows.Media.Brushes]::Transparent;Cursor='SizeAll';Margin='0,0,0,4'}
  $x=Txt ([string][char]0x2715) 13 'Normal' '#88FFFFFF'; $x.Cursor='Hand'; [Windows.Controls.DockPanel]::SetDock($x,'Right'); $x.Add_MouseLeftButtonUp({$w.Close()}); $hdr.Children.Add($x)|Out-Null
  $hdr.Children.Add((Txt 'Physique & Grooming' 18 'Bold' '#FFFFFFFF'))|Out-Null
  $hdr.Add_MouseLeftButtonDown({ if($script:locked -ne $false){return}; try{$w.DragMove()}catch{}; SavePos 'physique' }); $root.Children.Add($hdr)|Out-Null
  if($script:sel -lt 0 -or $script:sel -ge $list.Count){ $script:sel=$list.Count-1 }; $idx=$script:sel; $latest= if($list.Count){$list[$idx]}else{$null}; $scored= if($latest -and $latest.scores){$latest}else{$null}; $isLatest=($idx -eq $list.Count-1)
  $sub= if($latest){"$(if($isLatest){'Latest check-in'}else{"Check-in $($idx+1) of $($list.Count)"}) $($latest.date)"+$(if($latest.weight -ne $null){"  $([char]0x2022)  $($latest.weight) lb"}else{''})+$(if($latest.status -eq 'pending review'){'  '+[char]0x2022+'  scores pending review'}else{''})}else{'No check-ins yet'}
  $s=Txt $sub 11 'Normal' '#99FFFFFF'; $root.Children.Add($s)|Out-Null
  $root.Children.Add((Section $(if($scored){"SCORES /10  ($($scored.date))"}else{'SCORES /10'})))|Out-Null
  $g=New-Object Windows.Controls.Primitives.UniformGrid -Property @{Columns=3}
  foreach($c in $CATS){ $v=$null; if($latest -and $latest.scores){$v=$latest.scores.$c}
    $card=New-Object Windows.Controls.Border -Property @{CornerRadius=12;Padding='8,6';Margin='0,0,6,6';Background=(Hex '#16FFFFFF');BorderBrush=(Hex '#14FFFFFF');BorderThickness=1}
    $cs=New-Object Windows.Controls.StackPanel
    if($v -ne $null){ $n=Txt "$v" 22 'Bold' (ScoreCol ([double]$v)); $n.Inlines.Add((New-Object Windows.Documents.Run -Property @{Text='/10';FontSize=11;Foreground=(Hex '#77FFFFFF')})) } else { $n=Txt 'pending' 14 'SemiBold' '#77FFFFFF'; $n.Margin='0,5,0,5' }
    $cs.Children.Add($n)|Out-Null; $cs.Children.Add((Txt $c 11 'Normal' '#CCFFFFFF'))|Out-Null
    if($v -ne $null){ $bar=New-Object Windows.Controls.Border -Property @{Height=3;CornerRadius=2;Margin='0,4,0,0';Background=(Hex '#22FFFFFF')}; $fill=New-Object Windows.Controls.Border -Property @{Height=3;CornerRadius=2;HorizontalAlignment='Left';Width=(9.6*[double]$v);Background=(Hex (ScoreCol ([double]$v)))}; $bar.Child=$fill; $cs.Children.Add($bar)|Out-Null }
    $card.Child=$cs; $g.Children.Add($card)|Out-Null }
  $root.Children.Add($g)|Out-Null
  $root.Children.Add((Section 'TOP 3 FOCUS'))|Out-Null
  $foc=$FOCUS; $lf=@($list[0..$idx]|?{$_.focus})|select -Last 1; if($lf){$foc=@($lf.focus)}
  $i=1; foreach($f in $foc|select -First 3){ $r=New-Object Windows.Controls.DockPanel -Property @{Margin='0,0,0,6'}
    $nb=New-Object Windows.Controls.Border -Property @{Width=20;Height=20;CornerRadius=10;Margin='0,0,10,0';VerticalAlignment='Top';Background=(Hex '#E6FFFFFF')}; $nb.Child=(Txt "$i" 11 'Bold' '#FF1E1E22'); $nb.Child.HorizontalAlignment='Center'
    [Windows.Controls.DockPanel]::SetDock($nb,'Left'); $r.Children.Add($nb)|Out-Null; $r.Children.Add((Txt $f 13 'Normal' '#E6FFFFFF'))|Out-Null; $root.Children.Add($r)|Out-Null; $i++ }
  $ws=@($list|?{$_.weight -ne $null}|select -Last 5)
  if($ws.Count -gt 1){ $root.Children.Add((Section 'WEIGHT TREND (LAST 5)'))|Out-Null
    $vals=@($ws|%{[double]$_.weight}); $mn=($vals|measure -Minimum).Minimum; $mx=($vals|measure -Maximum).Maximum; $rg=[math]::Max(1,$mx-$mn)
    $cv=New-Object Windows.Controls.Canvas -Property @{Height=54;Width=360;Margin='0,0,0,4'}; $pl=New-Object Windows.Shapes.Polyline -Property @{Stroke=(Hex '#FF8FB8FF');StrokeThickness=2}
    for($k=0;$k -lt $vals.Count;$k++){ $px=20+$k*(320/($vals.Count-1)); $py=8+(1-($vals[$k]-$mn)/$rg)*28; $pl.Points.Add((New-Object Windows.Point $px,$py))
      $dot=New-Object Windows.Shapes.Ellipse -Property @{Width=6;Height=6;Fill=(Hex '#FFFFFFFF')}; [Windows.Controls.Canvas]::SetLeft($dot,$px-3); [Windows.Controls.Canvas]::SetTop($dot,$py-3); $cv.Children.Add($dot)|Out-Null
      $lb=Txt "$($vals[$k])" 10 'Normal' '#AAFFFFFF'; [Windows.Controls.Canvas]::SetLeft($lb,$px-14); [Windows.Controls.Canvas]::SetTop($lb,40); $cv.Children.Add($lb)|Out-Null }
    $cv.Children.Insert(0,$pl); $root.Children.Add($cv)|Out-Null
    $dl=$vals[-1]-$vals[0]; $root.Children.Add((Txt ("{0:+0.0;-0.0;0.0} lb since {1}" -f $dl,$ws[0].date) 11 'Normal' $(if($dl -le 0){'#FF7BE08A'}else{'#FFFFB86B'})))|Out-Null }
  elseif($ws.Count -eq 1){ $root.Children.Add((Section 'WEIGHT'))|Out-Null; $root.Children.Add((Txt "$($ws[0].weight) lb on $($ws[0].date)" 12 'Normal' '#CCFFFFFF'))|Out-Null }
  $root.Children.Add((Section 'PHOTOS'))|Out-Null
  $tp=New-Object Windows.Controls.WrapPanel; $phl=@(); if($latest){$phl=@($latest.photos|?{$_})}
  foreach($pf in $phl|select -First 6){ $full=Join-Path $PH $pf; if(Test-Path $full){ $t=Thumb $full; if($t){$tp.Children.Add($t)|Out-Null} } }
  if($tp.Children.Count){ $root.Children.Add($tp)|Out-Null } else { $root.Children.Add((Txt 'No photos yet' 11 'Normal' '#77FFFFFF'))|Out-Null }
  if($latest -and $latest.note){ $n=Txt "$([char]0x201C)$($latest.note)$([char]0x201D)" 11 'Normal' '#AAFFFFFF'; $n.FontStyle='Italic'; $n.Margin='2,4,0,0'; $root.Children.Add($n)|Out-Null }
  $br=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,12,0,0'}
  $br.Children.Add((Btn '+ Add check-in' {AddCheckin}))|Out-Null; $br.Children.Add((Btn 'Open photos folder' {Start-Process explorer.exe $PH}))|Out-Null
  $jb=Btn $(if($script:job){'Judging...'}else{'Judge me'}) { StartJudge }; if($script:job){$jb.Opacity=0.5}else{$jb.Background=Hex '#FF3B6FD8'; $jb.Add_MouseLeave({ $this.Background=Hex '#FF3B6FD8' })}; $br.Children.Add($jb)|Out-Null
  $root.Children.Add($br)|Out-Null
  $br2=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,6,0,0'}
  $br2.Children.Add((Btn '+ Add inspiration' {AddInspiration}))|Out-Null
  $cmp=GetCompare; $tg=Btn "$(if($cmp){[char]0x2714}else{[char]0x25CB}) Compare to inspiration" { SetCompare (-not (GetCompare)); Render }
  if($cmp){ $tg.Background=Hex '#E6FFFFFF'; $tg.Child.Foreground=Hex '#FF1E1E22'; $tg.Add_MouseLeave({ $this.Background=Hex '#E6FFFFFF' }) }; $br2.Children.Add($tg)|Out-Null; $root.Children.Add($br2)|Out-Null
  if($script:status){ $st=Txt $script:status 11 'Normal' $script:statusCol; $st.Margin='2,8,0,0'; $root.Children.Add($st)|Out-Null }
  if($latest -and $latest.ai){ Fold 'advice' "ADVICE  ($(if($latest.judged_at){([datetime]$latest.judged_at).ToString('MMM d h:mm tt')}))" {
      $sv=New-Object Windows.Controls.ScrollViewer -Property @{VerticalScrollBarVisibility='Auto';MaxHeight=320}; $bd=New-Object Windows.Controls.StackPanel; $sv.Content=$bd
      if($latest.ai.ref_note){ $rn=Txt $latest.ai.ref_note 11 'Normal' '#FFFFB86B'; $rn.Margin='2,0,8,8'; $bd.Children.Add($rn)|Out-Null } elseif($latest.ai.refs_used){ $rn=Txt "Compared against $($latest.ai.refs_used) inspiration photo(s)." 11 'Normal' '#99FFFFFF'; $rn.Margin='2,0,8,8'; $bd.Children.Add($rn)|Out-Null }
      foreach($s in @(@('physique_notes','Physique','#FFFFB86B'),@('priorities','Priorities','#FF7BE08A'),@('vs_inspiration','Vs. inspiration','#FFFF9FD0'),@('grooming','Grooming','#FF8FB8FF'),@('fashion','Fashion','#FFE0A0FF'))){ $items=@($latest.ai.($s[0])|?{$_}); if(-not $items.Count){continue}
        $card=New-Object Windows.Controls.Border -Property @{CornerRadius=12;Padding='10,8';Margin='0,0,8,8';Background=(Hex '#16FFFFFF')}; $cs=New-Object Windows.Controls.StackPanel; $card.Child=$cs
        $cs.Children.Add((Txt $s[1] 12 'Bold' $s[2]))|Out-Null
        foreach($it in $items){ $r=New-Object Windows.Controls.DockPanel -Property @{Margin='0,4,0,0'}; $dot=New-Object Windows.Shapes.Ellipse -Property @{Width=5;Height=5;Fill=(Hex $s[2]);Margin='2,7,8,0';VerticalAlignment='Top'}; [Windows.Controls.DockPanel]::SetDock($dot,'Left'); $r.Children.Add($dot)|Out-Null; $r.Children.Add((Txt ([string]$it) 12 'Normal' '#E6FFFFFF'))|Out-Null; $cs.Children.Add($r)|Out-Null }
        $bd.Children.Add($card)|Out-Null }
      $sv } }
  if($list.Count -gt 1){ Fold 'history' "HISTORY  ($($list.Count) check-ins)" {
      $sv=New-Object Windows.Controls.ScrollViewer -Property @{VerticalScrollBarVisibility='Auto';MaxHeight=220}; $hs=New-Object Windows.Controls.StackPanel; $sv.Content=$hs
      for($k=$list.Count-1;$k -ge 0;$k--){ $e=$list[$k]; $kk=$k
        $row=New-Object Windows.Controls.Border -Property @{CornerRadius=8;Padding='8,5';Margin='0,0,8,4';Cursor='Hand';Background=(Hex $(if($k -eq $idx){'#38FFFFFF'}else{'#12FFFFFF'}))}
        $sc= if($e.scores -and $e.scores.Overall -ne $null){"overall $($e.scores.Overall)/10"}else{'pending review'}
        $t="$($e.date)   "+$(if($e.weight -ne $null){"$($e.weight) lb   "}else{''})+"$(@($e.photos|?{$_}).Count) photo(s)   $sc"
        $row.Child=(Txt $t 11 'Normal' '#E6FFFFFF'); $row.Add_MouseLeftButtonUp({ SetSt sel $kk; SetSt status ''; Render }.GetNewClosure()); $hs.Children.Add($row)|Out-Null }
      $sv } }
  $insL=@(LoadInspo)
  Fold 'inspo' "INSPIRATION  ($($insL.Count))" {
      $sp=New-Object Windows.Controls.StackPanel
      if(-not $insL.Count){ $sp.Children.Add((Txt 'No inspiration yet. Use + Add inspiration.' 11 'Normal' '#77FFFFFF'))|Out-Null; return $sp }
      $sv=New-Object Windows.Controls.ScrollViewer -Property @{HorizontalScrollBarVisibility='Auto';VerticalScrollBarVisibility='Disabled'}; $wp=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal'}; $sv.Content=$wp
      foreach($e in ($insL|sort added_at -Descending)){ $t=InspoThumb $e; if($t){$wp.Children.Add($t)|Out-Null} }
      $sp.Children.Add($sv)|Out-Null; $sp.Children.Add((Txt "Click to open, right-click to remove. Judge me sends the newest 3 when Compare is on." 10 'Normal' '#77FFFFFF'))|Out-Null; $sp }
  Fold 'prompt' 'JUDGE PROMPT' {
      $sp=New-Object Windows.Controls.StackPanel
      $tb=New-Object Windows.Controls.TextBox -Property @{FontSize=11;Padding='6,4';Height=130;TextWrapping='Wrap';AcceptsReturn=$true;VerticalScrollBarVisibility='Auto';Background=(Hex '#22FFFFFF');Foreground=(Hex '#FFFFFFFF');BorderBrush=(Hex '#30FFFFFF');CaretBrush=(Hex '#FFFFFFFF')}
      $tb.Text=[IO.File]::ReadAllText($promptFile,$utf8); $sp.Children.Add($tb)|Out-Null
      $pr=New-Object Windows.Controls.StackPanel -Property @{Orientation='Horizontal';Margin='0,6,0,0'}
      $pr.Children.Add((Btn 'Save prompt' ({ [IO.File]::WriteAllText($promptFile,$tb.Text,$utf8); SetSt status 'Prompt saved.'; SetSt statusCol '#FF7BE08A'; Render }.GetNewClosure())))|Out-Null
      $pr.Children.Add((Btn 'Reset to default' ({ $tb.Text=$DEFPROMPT }.GetNewClosure())))|Out-Null; $sp.Children.Add($pr)|Out-Null; $sp } }
function Fold($key,$title,$build){ $h=New-Object Windows.Controls.DockPanel -Property @{Cursor='Hand';Background=[Windows.Media.Brushes]::Transparent}; $on=[bool]$script:open[$key]
  $a=Txt $(if($on){[string][char]0x25BE}else{[string][char]0x25B8}) 11 'Bold' '#99FFFFFF'; $a.Margin='2,10,6,6'; [Windows.Controls.DockPanel]::SetDock($a,'Left'); $h.Children.Add($a)|Out-Null
  $s=Section $title; $s.Margin='0,10,0,6'; $h.Children.Add($s)|Out-Null; $k=$key; $h.Add_MouseLeftButtonUp({ ToggleOpen $k; Render }.GetNewClosure()); $root.Children.Add($h)|Out-Null
  if($on){ $root.Children.Add((& $build))|Out-Null } }
function StartJudge { if($script:job){return}; $list=@(LoadData); $e=$list[$script:sel]; if(-not $e){return}
  $files=@($e.photos|?{$_}|%{Join-Path $PH $_}|?{Test-Path $_}); if(-not $files.Count){ $script:status='This check-in has no photos to judge. Add a check-in with photos first.'; $script:statusCol='#FFFFB86B'; Render; return }
  $refs=@(); if(GetCompare){ $refs=@(LoadInspo|sort added_at -Descending|%{ $pth=Join-Path $INS $_.file; if(Test-Path $pth){ @{path=$pth;label=$_.label;note=$_.note} } }|select -First 3) }
  $script:status="Sending $($files.Count) photo(s)"+$(if($refs.Count){" + $($refs.Count) inspiration reference(s)"}else{''})+" to Claude for judging..."; $script:statusCol='#99FFFFFF'
  $ps=[powershell]::Create(); [void]$ps.AddScript((Get-Content "$WH_WIDGETS\physique\physique-ai.ps1" -Raw)).AddArgument($U).AddArgument($files).AddArgument([IO.File]::ReadAllText($promptFile,$utf8)).AddArgument($refs)
  $script:job=@{ps=$ps;h=$ps.BeginInvoke();i=$script:sel;key="$($e.date)|$($e.saved_at)"}; Render }
function FinishJudge { $j=$script:job; $script:job=$null; $r=$null; try{ $r=@($j.ps.EndInvoke($j.h))|select -Last 1 }catch{ $r=@{ok=$false;err=$_.Exception.Message} }; $j.ps.Dispose()
  if($r -and $r.ok){ $list=@(LoadData); $i=$j.i; if($i -ge $list.Count -or "$($list[$i].date)|$($list[$i].saved_at)" -ne $j.key){ $i=-1; for($k=0;$k -lt $list.Count;$k++){ if("$($list[$k].date)|$($list[$k].saved_at)" -eq $j.key){$i=$k} } }
    if($i -ge 0){ $e=$list[$i];       $e|Add-Member -Force -NotePropertyName scores -NotePropertyValue $r.data.scores; $e|Add-Member -Force -NotePropertyName status -NotePropertyValue 'reviewed'
      $e|Add-Member -Force -NotePropertyName focus -NotePropertyValue @($r.data.priorities|select -First 3); $e|Add-Member -Force -NotePropertyName ai -NotePropertyValue $r.data
      $e|Add-Member -Force -NotePropertyName judged_at -NotePropertyValue (Get-Date).ToString('o'); $e|Add-Member -Force -NotePropertyName model -NotePropertyValue $r.model
      SaveData $list; $script:sel=$i; $script:open['advice']=$true; if($r.data.ref_note){ $script:status="Judged by $($r.model) WITHOUT inspiration: The AI declined the reference images; try different ones."; $script:statusCol='#FFFFB86B' } else { $script:status="Judged by $($r.model)"+$(if($r.data.refs_used){" vs $($r.data.refs_used) inspiration photo(s)."}else{'.'}); $script:statusCol='#FF7BE08A' } } }
  else { $m= if($r){$r.err}else{'No response'}; Add-Content $log "$(Get-Date -f s) judge: $m"
    $script:status="AI couldn't judge this check-in: $m"+$(if($r -and $r.refusal){"`nIt may have declined the photos; try different ones."}else{"`nIf it keeps failing, try different photos."}); $script:statusCol='#FFFF7A7A' }
  Render }

Add-Type -Namespace PW -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h,System.IntPtr a,int x,int y,int cx,int cy,uint f);'
function Bot { if($script:locked -eq $false){return}; $h=(New-Object Windows.Interop.WindowInteropHelper $w).Handle; if($h -ne [IntPtr]::Zero){[PW.Z]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0013)|Out-Null} }
$w.Add_SourceInitialized({Bot}); $w.Add_Deactivated({Bot})
$w.Add_PreviewMouseDown({ if(-not $w.IsActive){ [void]$w.Activate(); [void]$outer.Focus() } }); $outer.Focusable=$true; [Windows.Input.KeyboardNavigation]::SetIsTabStop($outer,$false)
$w.Add_KeyDown({ param($o,$e) if($e.Key -eq 'V' -and ([Windows.Input.Keyboard]::Modifiers -band [Windows.Input.ModifierKeys]::Control) -and -not ([Windows.Input.Keyboard]::FocusedElement -is [Windows.Controls.TextBox])){ $e.Handled=$true; MainPaste } })
$cm=New-Object Windows.Controls.ContextMenu; foreach($m in @(@('Refresh',{Render}),@('Add check-in',{AddCheckin}),@('Paste image (Ctrl+V)',{MainPaste}),@('Open data folder',{Start-Process explorer.exe $P}),@('Close',{$w.Close()}))){ $mi=New-Object Windows.Controls.MenuItem -Property @{Header=$m[0]}; $mi.Add_Click($m[1]); $cm.Items.Add($mi)|Out-Null }; $outer.ContextMenu=$cm
$w.Dispatcher.Add_UnhandledException({ param($s,$e) Add-Content $log "$(Get-Date -f s) $($e.Exception.Message)"; $e.Handled=$true })
$tm=New-Object Windows.Threading.DispatcherTimer; $tm.Interval=[TimeSpan]::FromSeconds(60); $tm.Add_Tick({ if(-not $w.IsActive){Bot} }); $tm.Start()
$jt=New-Object Windows.Threading.DispatcherTimer; $jt.Interval=[TimeSpan]::FromMilliseconds(500); $jt.Add_Tick({ if($script:job -and $script:job.h.IsCompleted){ FinishJudge } }); $jt.Start()
Render
function Snap2 { $w.UpdateLayout(); $W2=$w.ActualWidth;$H2=$w.ActualHeight; $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$W2),([int]$H2),96,96,([Windows.Media.PixelFormats]::Pbgra32); $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex "#FF3A4A6A"),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $w.Content),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.Close(); $rt.Render($dv); $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$U\physique-ai-test.png"); $en.Save($fs); $fs.Close() }
function SnapWin($win,$file){ $win.UpdateLayout(); $W2=$win.ActualWidth;$H2=$win.ActualHeight; $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$W2),([int]$H2),96,96,([Windows.Media.PixelFormats]::Pbgra32); $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex "#FF3A4A6A"),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $win.Content),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.Close(); $rt.Render($dv); $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create($file); $en.Save($fs); $fs.Close() }
. "$WH_SHARED\lock-lib.ps1"; AttachLock 'physique' {SavePos 'physique'}
if($pasteTest){ $w.Left=-5000; $w.ShowActivated=$false; $script:pt=0
  function Say($s){ Add-Content (Join-Path $P 'paste-test.txt') $s }
  function QS { $d=$script:lastDlg; "queue=$($d.q.Count) msg='$($d.msg.Text)'" }
  $bmp=New-Object Windows.Media.Imaging.BitmapImage; $bmp.BeginInit(); $bmp.UriSource=New-Object Uri $pasteTest; $bmp.CacheOption='OnLoad'; $bmp.EndInit()
  $pv=New-Object Windows.Threading.DispatcherTimer; $pv.Interval=[TimeSpan]::FromMilliseconds(700)
  $pv.Add_Tick({ $script:pt++; $d=$script:lastDlg
    switch($script:pt){
      1 { [Windows.Clipboard]::SetImage($bmp); AddCheckin; $d=$script:lastDlg; $d.w.Left=-4000; & $d.ctx.paste; Say "1 bitmap image: $(QS)" }
      2 { $fc=New-Object Collections.Specialized.StringCollection; [void]$fc.Add($pasteTest); [Windows.Clipboard]::SetFileDropList($fc); & $d.ctx.paste; Say "2 file drop (same file, dedup expected): $(QS)" }
      3 { $c2=Join-Path $P 'copy2.png'; Copy-Item $pasteTest $c2; [Windows.Clipboard]::SetText("`"$c2`""); & $d.ctx.paste; Say "3 text path: $(QS)" }
      4 { [Windows.Clipboard]::SetText('https://example.com/definitely-missing.png'); & $d.ctx.paste; Say "4 bad url: $(QS)" }
      5 { [Windows.Clipboard]::SetText('https://example.com/'); & $d.ctx.paste; Say "5 html url: $(QS)" }
      6 { [Windows.Clipboard]::SetText('https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_272x92dp.png'); & $d.ctx.paste; Say "6 image url: $(QS)" }
      7 { [Windows.Clipboard]::SetText('just some words'); & $d.ctx.paste; Say "7 plain text: $(QS)" }
      8 { [void]$d.q.RemoveAt(1); & $d.ctx.refresh; Say "8 removed one: $(QS)"; SnapWin $d.w "$U\physique-paste-dialog.png"; $d.f1.Text='201.2'; $d.f2.Text='paste test'; & $d.ctx.save; $l=@(LoadData)[-1]; Say "8 saved check-in: weight=$($l.weight) photos=$(@($l.photos) -join ',') status=$($l.status)" }
      9 { [Windows.Clipboard]::SetImage($bmp); $r=PasteItems; AddInspiration $r.files; $d=$script:lastDlg; $d.w.Left=-4000; Say "9 inspo dialog prequeued: $(QS)"; $d.f1.Text='Paste test'; & $d.ctx.save; $i=@(LoadInspo)[-1]; Say "9 saved inspo: label=$($i.label) file=$($i.file)" }
      10 { SetOpen 'inspo' $true; Render; SnapWin $w "$U\physique-paste-main.png"; $w.Close() } } })
  $pv.Start(); $w.ShowDialog()|Out-Null; exit }
if($judgeTest){ if($env:PHYS_TEST_INSPO){ SaveInspoFiles @($env:PHYS_TEST_INSPO -split '\|') 'Test reference' 'thick beard, broad shoulders'; SetCompare $true }; $nm="test-"+(Split-Path $judgeTest -Leaf); Copy-Item $judgeTest (Join-Path $PH $nm) -Force; $l=@(LoadData); $l+=[pscustomobject][ordered]@{date=(Get-Date -f yyyy-MM-dd);saved_at=(Get-Date).ToString("o");weight=200.5;note="harness";photos=@($nm);status="pending review";scores=$null}; SaveData $l; $script:sel=-1; Render; StartJudge
  $w.Left=-5000; $w.ShowActivated=$false; $script:jw=0; $ht=New-Object Windows.Threading.DispatcherTimer; $ht.Interval=[TimeSpan]::FromSeconds(1); $ht.Add_Tick({ $script:jw++; if((-not $script:job) -or $script:jw -gt 150){ "status: $($script:status)"|Out-Host; $script:open["history"]=$true; Render; $preview=$true; $w.UpdateLayout(); Snap2; $w.Close() } }); $ht.Start(); $w.ShowDialog()|Out-Null; exit }
if($preview){ $w.Left=-5000; $w.ShowActivated=$false; $w.Show(); $w.UpdateLayout(); $W2=$w.ActualWidth;$H2=$w.ActualHeight
  $rt=New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$W2),([int]$H2),96,96,([Windows.Media.PixelFormats]::Pbgra32); $dv=New-Object Windows.Media.DrawingVisual; $dc=$dv.RenderOpen(); $dc.DrawRectangle((Hex '#FF3A4A6A'),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.DrawRectangle((New-Object Windows.Media.VisualBrush $w.Content),$null,(New-Object Windows.Rect 0,0,$W2,$H2)); $dc.Close(); $rt.Render($dv)
  $en=New-Object Windows.Media.Imaging.PngBitmapEncoder; $en.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt)); $fs=[IO.File]::Create("$U\physique-preview.png"); $en.Save($fs); $fs.Close(); "preview ok $W2 x $H2"; $w.Close(); exit }
if(-not $preview){ try{ . "$WH_SHARED\widget-ipc.ps1"; Start-WidgetIpc 'physique' $w }catch{} }
$w.ShowDialog()|Out-Null












