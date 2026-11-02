# ---------- shared layout ----------
$script:lf="C:\Users\Ben\widgetbutler\data\layout.json"
function LoadPos($k){ try{ if(-not (Test-Path $script:lf)){return}; $j=Get-Content $script:lf -Raw|ConvertFrom-Json; $p=$j.$k; if($p){$w.Left=[double]$p.left;$w.Top=[double]$p.top} }catch{} }
function SavePos($k){ try{ $j= if(Test-Path $script:lf){Get-Content $script:lf -Raw|ConvertFrom-Json}else{New-Object psobject}; $j|Add-Member -Force -NotePropertyName $k -NotePropertyValue ([ordered]@{left=[int]$w.Left;top=[int]$w.Top}); $j|ConvertTo-Json|Set-Content $script:lf -Encoding UTF8 }catch{} }

