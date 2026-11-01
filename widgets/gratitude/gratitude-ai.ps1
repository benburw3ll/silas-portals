param($dir,$day)
. 'C:\Users\Ben\widgethub\shared\paths.ps1'
function FixUtf8($s){ try{ $b=[Text.Encoding]::GetEncoding(28591).GetBytes($s); $t=[Text.Encoding]::UTF8.GetString($b); if($t -notmatch [char]0xFFFD){$t}else{$s} }catch{$s} }
try{
 $hp=Join-Path $dir 'gratitude-prompts.json'; $h= if(Test-Path $hp){Get-Content $hp -Raw -Encoding UTF8|ConvertFrom-Json}else{$null}
 $recent=@(); if($h -and $h.days){ $recent=@($h.days.PSObject.Properties|sort Name -Desc|select -First 30|%{$_.Value}) }
 $cfg=Get-Content (Join-Path $dir 'xai-config.json') -Raw|ConvertFrom-Json; $model=$cfg.model
 $sys='You write prompts for a daily gratitude journal. The user is rebuilding his self-worth after a hard stretch of life, and the journal should gently help with that. Reply with STRICT JSON only: {"prompts":["...","...","..."]}. Exactly 3 prompts, each under 45 characters, written as a plain sentence fragment he completes (not a question, no question mark), ending with the single character "…". No emojis. Center the prompts on rebuilding self-worth: his own strengths and qualities, resilience (times he kept going or got through something hard), progress and growth, people who showed up or stayed, ways he helped or was kind to someone, boundaries he kept, things he did well, effort he is proud of, support he received, choices that took courage. At least one of the 3 must be about himself (a quality, an effort, or a win). Pick 3 different themes. Tone: gentle, affirming, plain and practical, everyday language. Never ask him to revisit painful events or people who hurt him, never use guilt or "should" framing, no clinical or therapy language, no whimsy, no sensory themes (scents, sounds, textures, tastes, colors), no nature imagery, no poetic phrasing. Good examples: "A strength that got you through this week…", "Something you handled better than before…", "Someone who showed up for you…", "A way you were kind to someone…", "Effort you put in that you''re proud of…", "A quality people appreciate in you…", "A hard day you made it through…", "A boundary you kept for yourself…". Do not repeat or closely paraphrase any of the recent prompts.'
 $usr="Today is $day. Recent prompts to avoid:`n" + (($recent|%{"- $_"}) -join "`n")
 $key=(Get-Content (Join-Path $WH_SECRETS 'xai.key') -Raw).Trim()
 $body=@{model=$model;temperature=0.9;response_format=@{type='json_object'};messages=@(@{role='system';content=$sys},@{role='user';content=$usr})}|ConvertTo-Json -Depth 5
 $r=Invoke-XaiChat 'gratitude' $body $key 30
 $key=$null; . (Join-Path $WH_SHARED 'xai-usage-lib.ps1'); Write-XaiUsage $dir 'gratitude' $model $r
 $p=@(((FixUtf8 $r.choices[0].message.content)|ConvertFrom-Json).prompts|%{ $t=([string]$_).Trim().TrimEnd('?','.','!',[char]0x2026) -replace '\.\.\.$',[string][char]0x2026; $t=$t.TrimEnd([char[]]'?.! ')+[char]0x2026; if($t.Length -gt 50){$t=$t.Substring(0,48).TrimEnd()+[char]0x2026}; $t }|?{$_.Length -gt 3}|select -First 3)
 if($p.Count -ne 3){ throw 'bad prompt count' }
 $days=[ordered]@{}; if($h -and $h.days){ foreach($x in ($h.days.PSObject.Properties|sort Name -Desc|select -First 29)){ $days[$x.Name]=@($x.Value) } }
 $days[$day]=$p; $out=[ordered]@{}; foreach($k in ($days.Keys|sort -Desc|select -First 30)){ $out[$k]=$days[$k] }
 $tmp="$hp.tmp"; @{days=$out}|ConvertTo-Json -Depth 4|Set-Content $tmp -Encoding UTF8; Move-Item $tmp $hp -Force
 @{ok=$true;prompts=$p}
}catch{ $m=$_.Exception.Message -replace 'xai-[A-Za-z0-9]+','***'; @{ok=$false;err=$m} }






