param($dir,$q)
. 'C:\Users\Ben\widgethub\shared\paths.ps1'
try{
 $hist=@(); $hf=Join-Path $dir 'meal-history.jsonl'
 if(Test-Path $hf){ $hist=@(Get-Content $hf -Encoding UTF8 | ?{$_.Trim()} | Select -Last 120) }
 $plan=Get-Content (Join-Path $dir 'meal-plan.json') -Raw -Encoding UTF8
 $cur=''; $tf=Join-Path $dir 'meal-tracker.json'; if(Test-Path $tf){ $cur=Get-Content $tf -Raw -Encoding UTF8 }
 $sys="You analyze a bodybuilder's adherence to his coach's plan. Data: the plan JSON, a day-by-day history log (JSON lines, one per ended day: each item with group, due, checked, optional and the local time it was checked, plus which split days were trained, perfect-day flag, and when the day was ended), and the in-progress week state. Answer the user's question directly and concretely, citing dates, items and counts from the data. Look for misses, patterns (weekday, meal timing, pins skipped, late eating), and streaks. Never invent data; if history is thin, say so. You are not a doctor: for medication questions, stick to adherence facts and suggest asking the coach. Plain text, short paragraphs or brief bullet lists, under 250 words."
 $content="PLAN:`n$plan`n`nHISTORY ($($hist.Count) days):`n$($hist -join "`n")`n`nCURRENT WEEK STATE:`n$cur`n`nQUESTION: $q"
 $cfg=Get-Content (Join-Path $dir 'xai-config.json') -Raw|ConvertFrom-Json; $model=$cfg.model
 $key=(Get-Content (Join-Path $WH_SECRETS 'xai.key') -Raw).Trim()
 $body=@{model=$model;temperature=0.3;messages=@(@{role='system';content=$sys},@{role='user';content=$content})}|ConvertTo-Json -Depth 8
 $r=Invoke-XaiChat 'meal' $body $key 120
 $key=$null; try{ . (Join-Path $WH_SHARED 'xai-usage-lib.ps1'); Write-XaiUsage $dir 'meal' $model $r }catch{}
 @{ok=$true;text=[string]$r.choices[0].message.content}
}catch{ @{ok=$false;err=($_.Exception.Message -replace 'xai-[A-Za-z0-9]+','***')} }
