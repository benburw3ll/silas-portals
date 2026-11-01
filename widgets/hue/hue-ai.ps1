param($B,$prompt,$keyPath,$allowed,$model='grok-4.20-0309-non-reasoning')
. 'C:\Users\Ben\widgethub\shared\paths.ps1'
try{
 $AllL=Invoke-RestMethod "$B/lights" -TimeoutSec 5; $G=Invoke-RestMethod "$B/groups" -TimeoutSec 5
 $info=@{}; $desc=foreach($p in $AllL.PSObject.Properties){ $l=$p.Value; if($allowed -and $p.Name -notin $allowed){continue}
   $cap= if($l.state.PSObject.Properties['xy']){'color'}elseif($l.state.PSObject.Properties['ct']){'ambiance'}else{'dimmable'}
   $room=($G.PSObject.Properties|?{$_.Value.type -eq 'Room' -and $p.Name -in $_.Value.lights}|select -First 1).Value.name
   $info[$p.Name]=@{cap=$cap;reach=[bool]$l.state.reachable}; $grad= if($l.name -match 'gradient|Signe|Play'){'; gradient strip (single color only)'}else{''}
   "- id $($p.Name): `"$($l.name.Trim())`" in $room; $cap$grad; $(if($l.state.reachable){'reachable'}else{'UNREACHABLE (do not use)'}); currently $(if($l.state.on){"on bri $($l.state.bri)"}else{'off'})" }
 $sys="You control Philips Hue lights. Lights:`n$($desc -join "`n")`nTurn the user's description into light settings. Reply with STRICT JSON only, no prose, no code fences: {`"summary`":`"one short friendly sentence`",`"lights`":[{`"id`":`"<id>`",`"on`":true,`"bri`":1-254,`"xy`":[x,y]} or with `"ct`":153-500 instead of xy]}. Use xy only for color lights; ct for ambiance or color lights; dimmable lights get only on/bri. Omit lights that should stay unchanged. Never include unreachable lights.`nReference xy (Gamut C): red 0.6915,0.3083; orange 0.58,0.40; yellow 0.44,0.52; green 0.17,0.70; cyan 0.16,0.30; blue 0.16,0.05 to 0.17,0.10; indigo 0.20,0.08; purple 0.25,0.10; violet 0.28,0.12; magenta 0.38,0.16; pink 0.45,0.25; warm white = ct 400.`nWhen several colors are named, spread them across lights and rooms so each named color is clearly visible (alternate within rooms). If the user says `"all`" or `"everything`", include EVERY reachable light. Gradient strips take one color each."
 $key=(Get-Content $keyPath -Raw).Trim()
 $body=@{model=$model;temperature=0.4;response_format=@{type='json_object'};messages=@(@{role='system';content=$sys},@{role='user';content=$prompt})}|ConvertTo-Json -Depth 6
 $r=Invoke-XaiChat 'hue' $body $key 45
 $key=$null; . (Join-Path $WH_SHARED 'xai-usage-lib.ps1'); Write-XaiUsage $WH_DATA 'hue' $model $r
 function FixUtf8($s){ try{ $b=[Text.Encoding]::GetEncoding(28591).GetBytes($s); $t=[Text.Encoding]::UTF8.GetString($b); if($t -notmatch [char]0xFFFD){$t}else{$s} }catch{$s} }; $txt=FixUtf8 $r.choices[0].message.content -replace '^\s*```(json)?','' -replace '```\s*$',''
 $j=$txt|ConvertFrom-Json; $applied=@(); $n=0; $skipped=0
 foreach($x in @($j.lights)){ $id=[string]$x.id; $i=$info[$id]; if(-not $i -or -not $i.reach){$skipped++;continue}
   $inv=[Globalization.CultureInfo]::InvariantCulture; $s=@{transitiontime=4}; if($null -ne $x.on){$s.on=[bool]$x.on}
   if($s.on -ne $false){
     if($null -ne $x.bri){$s.bri=[int][math]::Max(1,[math]::Min(254,[double]::Parse([string]$x.bri,$inv)))}
     if($x.xy -and $i.cap -eq 'color' -and @($x.xy).Count -eq 2){$s.xy=@([math]::Round([math]::Max(0,[math]::Min(1,[double]::Parse([string]@($x.xy)[0],$inv))),4),[math]::Round([math]::Max(0,[math]::Min(1,[double]::Parse([string]@($x.xy)[1],$inv))),4))}
     elseif($null -ne $x.ct -and $i.cap -ne 'dimmable'){$s.ct=[int][math]::Max(153,[math]::Min(500,[double]::Parse([string]$x.ct,$inv)))} }
   $applied+=@{id=$id;state=$s}; Invoke-RestMethod "$B/lights/$id/state" -Method PUT -Body ($s|ConvertTo-Json -Compress) -TimeoutSec 5 | Out-Null; $n++ }
 try{ @{time=(Get-Date).ToString('s');model=$model;prompt=$prompt;raw=$txt;applied=$applied}|ConvertTo-Json -Depth 6|Set-Content ($keyPath -replace 'xai\.key$','hue-ai-last.json') -Encoding UTF8 }catch{}
 @{ok=$true;summary=[string]$j.summary;n=$n;skipped=$skipped;raw=$txt}
}catch{ $m=$_.Exception.Message; if($m -match 'xai-[A-Za-z0-9]+'){$m='API error'}; @{ok=$false;err=$m} }



