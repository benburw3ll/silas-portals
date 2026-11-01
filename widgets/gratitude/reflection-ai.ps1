param($dir,$primary,$mirrors)
. 'C:\Users\Ben\widgethub\shared\paths.ps1'
function FixUtf8($s){ try{ $b=[Text.Encoding]::GetEncoding(28591).GetBytes($s); $t=[Text.Encoding]::UTF8.GetString($b); if($t -notmatch [char]0xFFFD){$t}else{$s} }catch{$s} }
try{
 $utf8=New-Object Text.UTF8Encoding $false
 $csv=Join-Path $primary 'gratitude-all.csv'; $map=[ordered]@{}
 if(Test-Path $csv){ foreach($r in (Import-Csv $csv -Encoding UTF8)){ $t=($r.text -replace '^\(correction\) ','').Trim(); if($t){ $map["$($r.date)|$($r.number)"]=$t } } }
 $entries=@($map.Keys|sort|%{ $p=$_.Split('|'); "$($p[0]) #$($p[1]): $($map[$_])" })
 $cfg=Get-Content (Join-Path $dir 'xai-config.json') -Raw|ConvertFrom-Json; $model=$cfg.model
 $sys=@"
You help a man reflect on his own gratitude journal. He is rebuilding his self-worth after abandonment, humiliation and life struggles. Read ALL his entries and reply with STRICT JSON only:
{"headline":"one warm sentence","going_for_you":["..."],"patterns_to_be_proud_of":["..."],"suggestions":["..."],"note":"optional"}
Each list has 3-5 short items (one or two sentences each).
- going_for_you: strengths and good things in his life, grounded ONLY in what he actually wrote; be specific and quote or paraphrase his entries.
- patterns_to_be_proud_of: recurring patterns he may not notice (e.g. he keeps showing up for others, keeps boundaries, keeps going), framed affirmingly, each with evidence from his entries.
- suggestions: gentle, practical, small next steps that build on those strengths.
Tone: warm, honest, plain everyday language, speak to him as "you". Not clinical: no diagnosing, no therapy jargon. No guilt or "should". Never invent facts beyond the entries. Never bring up or speculate about people who hurt him or past painful events. If there are fewer than about 5 entries, set "note" to a kind line saying this will get richer as he keeps writing, and still reflect honestly on what is there without overstating patterns.
"@
 $usr="My gratitude entries ($($entries.Count) total):`n" + ($entries -join "`n")
 $key=(Get-Content (Join-Path $WH_SECRETS 'xai.key') -Raw).Trim()
 $body=@{model=$model;temperature=0.5;response_format=@{type='json_object'};messages=@(@{role='system';content=$sys},@{role='user';content=$usr})}|ConvertTo-Json -Depth 5
 $resp=Invoke-XaiChat 'reflection' $body $key 60
 $key=$null; . (Join-Path $WH_SHARED 'xai-usage-lib.ps1'); Write-XaiUsage $dir 'reflection' $model $resp
 $j=(FixUtf8 $resp.choices[0].message.content)|ConvertFrom-Json
 $now=Get-Date; $day=$now.ToString('yyyy-MM-dd')
 $md="# Reflection $day`n`n_Saved $($now.ToString('yyyy-MM-dd h:mm tt')) · based on $($entries.Count) entries · ${model}_`n`n**$($j.headline)**`n"
 if($j.note){ $md+="`n> $($j.note)`n" }
 foreach($s in @(@('going_for_you','What you have going for you'),@('patterns_to_be_proud_of','Patterns to be proud of'),@('suggestions','Small next steps'))){ $md+="`n## $($s[1])`n`n"+((@($j.($s[0]))|%{"- $_"}) -join "`n")+"`n" }
 $rd=Join-Path $primary 'reflections'; if(-not (Test-Path $rd)){New-Item -ItemType Directory -Force $rd|Out-Null}
 $file=Join-Path $rd "reflection-$day.md"; $old= if(Test-Path $file){[IO.File]::ReadAllText($file,$utf8)+"`n---`n`n"}else{''}
 $tmp="$file.tmp"; [IO.File]::WriteAllText($tmp,$old+$md,$utf8); if(Test-Path $file){[IO.File]::Replace($tmp,$file,[NullString]::Value)}else{[IO.File]::Move($tmp,$file)}
 foreach($m in $mirrors){ try{ $mr=Join-Path $m 'reflections'; if(-not (Test-Path $mr)){New-Item -ItemType Directory -Force $mr|Out-Null}; Copy-Item $file (Join-Path $mr (Split-Path $file -Leaf)) -Force }catch{} }
 $cache=[ordered]@{date=$day;saved_at=$now.ToString('o');count=$entries.Count;reflection=$j}; $cache|ConvertTo-Json -Depth 5|Set-Content (Join-Path $dir 'reflection-cache.json') -Encoding UTF8
 @{ok=$true;data=$cache;file=$file}
}catch{ @{ok=$false;err=($_.Exception.Message -replace 'xai-[A-Za-z0-9]+','***')} }

