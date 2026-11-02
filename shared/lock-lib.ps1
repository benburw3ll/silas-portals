# ---------- shared pin/lock toggle ----------
$script:lockFile="C:\Users\Ben\widgetbutler\data\layout.json"
function LockBrush($s){ New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($s)) }
function LockRead($k){ try{ $j=Get-Content $script:lockFile -Raw|ConvertFrom-Json; if($j.locks -and $j.locks.PSObject.Properties[$k]){ return [bool]$j.locks.$k } }catch{}; $true }
function LockWrite($k,$v){ try{ $j= if(Test-Path $script:lockFile){Get-Content $script:lockFile -Raw|ConvertFrom-Json}else{New-Object psobject}; $l=$j.locks; if(-not $l){$l=New-Object psobject}; $l|Add-Member -Force -NotePropertyName $k -NotePropertyValue ([bool]$v); $j|Add-Member -Force -NotePropertyName locks -NotePropertyValue $l; $j|ConvertTo-Json -Depth 5|Set-Content $script:lockFile -Encoding UTF8 }catch{} }
function LockPaint { $b=$script:lockBtn; $t=$script:lockTxt; if(-not $b){return}
  if($script:locked){ $t.Text=[string][char]0xE72E; $t.Foreground=LockBrush '#CCFFFFFF'; $b.Background=LockBrush '#D91C1C22'; $b.BorderBrush=LockBrush '#33FFFFFF'; $b.Opacity=0.55; $b.ToolTip='Pinned - click to unlock and move' }
  else { $t.Text=[string][char]0xE785; $t.Foreground=LockBrush '#FF1A1A1E'; $b.Background=LockBrush '#FFFFD27A'; $b.BorderBrush=LockBrush '#80FFFFFF'; $b.Opacity=1; $b.ToolTip='Unlocked - drag to move, click to pin here' } }
function ToggleLock { if($script:locked){ $script:locked=$false; LockWrite $script:lockKey $false; LockPaint; try{[void]$w.Activate()}catch{} }
  else { $script:locked=$true; try{ & $script:onLock }catch{}; LockWrite $script:lockKey $true; LockPaint; if(Get-Command Bot -EA SilentlyContinue){Bot} } }
function AttachLock($k,[scriptblock]$onLock){ $script:lockKey=$k; $script:onLock=$onLock; $script:locked=LockRead $k
  $c=$w.Content; $w.Content=$null; $g=New-Object Windows.Controls.Grid; $g.Children.Add($c)|Out-Null
  $b=New-Object Windows.Controls.Border -Property @{Width=24;Height=24;CornerRadius=12;HorizontalAlignment='Right';VerticalAlignment='Top';Margin='0,4,4,0';Cursor='Hand';BorderThickness=1}
  $t=New-Object Windows.Controls.TextBlock -Property @{FontFamily=(New-Object Windows.Media.FontFamily 'Segoe Fluent Icons, Segoe MDL2 Assets');FontSize=11;HorizontalAlignment='Center';VerticalAlignment='Center'}
  $b.Child=$t; $g.Children.Add($b)|Out-Null; $w.Content=$g; $script:lockBtn=$b; $script:lockTxt=$t
  $b.Add_MouseEnter({ $script:lockBtn.Opacity=1 }); $b.Add_MouseLeave({ LockPaint })
  $b.Add_MouseLeftButtonDown({ param($s,$e) $e.Handled=$true }); $b.Add_MouseLeftButtonUp({ param($s,$e) $e.Handled=$true; ToggleLock })
  LockPaint }