param($dir,$q)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
try{
 $hist=@(); $hf=Join-Path $dir 'meal-history.jsonl'
 if(Test-Path $hf){ $hist=@(Get-Content $hf -Encoding UTF8 | ?{$_.Trim()} | Select -Last 120) }
 $plan=Get-Content (Join-Path $dir 'meal-plan.json') -Raw -Encoding UTF8
 $cur=''; $tf=Join-Path $dir 'meal-tracker.json'; if(Test-Path $tf){ $cur=Get-Content $tf -Raw -Encoding UTF8 }
 $sys="You analyze a bodybuilder's adherence to his coach's plan. Data: the plan JSON, a day-by-day history log (JSON lines, one per ended day: each item with group, due, checked, optional and the local time it was checked, plus which split days were trained, perfect-day flag, and when the day was ended), and the in-progress week state. Answer the user's question directly and concretely, citing dates, items and counts from the data. Look for misses, patterns (weekday, meal timing, pins skipped, late eating), and streaks. Never invent data; if history is thin, say so. You are not a doctor: for medication questions, stick to adherence facts and suggest asking the coach. Plain text, short paragraphs or brief bullet lists, under 250 words."
 $content="PLAN:`n$plan`n`nHISTORY ($($hist.Count) days):`n$($hist -join "`n")`n`nCURRENT WEEK STATE:`n$cur`n`nQUESTION: $q"
 $body=@{messages=@(@{role='system';content=$sys},@{role='user';content=$content})}|ConvertTo-Json -Depth 8
 $r=Invoke-AiChat 'meal' $body 120
 @{ok=$true;text=[string]$r.choices[0].message.content}
}catch{ @{ok=$false;err=($_.Exception.Message -replace 'sk-ant-[A-Za-z0-9_-]+','***')} }
