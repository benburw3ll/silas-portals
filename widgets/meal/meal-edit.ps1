param($dir,$req)
. 'C:\Users\Ben\widgethub\shared\paths.ps1'
try{
 $planPath=Join-Path $dir 'meal-plan.json'; $plan=Get-Content $planPath -Raw -Encoding UTF8
 $sys=@'
You edit a bodybuilder's meal plan JSON based on his request. Return ONLY a JSON object: {"plan": <the full updated plan>, "summary": "<one or two plain sentences saying exactly what changed>"}.
Rules: keep the exact same schema and keys (split, groups[{name,items[]}], pins, and any other existing fields). Change only what the request asks; keep every untouched item text byte-identical. Items are short strings like "Jasmine rice (1/2 cup)". He only eats jasmine rice as a carb; respect that unless he explicitly asks otherwise. Do not change pins/medication doses or schedule unless explicitly asked. If the request is unclear or impossible, return the plan unchanged and explain in summary.
'@
 $cfg=Get-Content (Join-Path $dir 'xai-config.json') -Raw|ConvertFrom-Json; $model=$cfg.model
 $key=(Get-Content (Join-Path $WH_SECRETS 'xai.key') -Raw).Trim()
 $body=@{model=$model;temperature=0.1;response_format=@{type='json_object'};messages=@(@{role='system';content=$sys},@{role='user';content="CURRENT PLAN:`n$plan`n`nREQUEST: $req"})}|ConvertTo-Json -Depth 8
 $r=Invoke-XaiChat 'meal' $body $key 120
 $key=$null; try{ . (Join-Path $WH_SHARED 'xai-usage-lib.ps1'); Write-XaiUsage $dir 'meal' $model $r }catch{}
 $o=[string]$r.choices[0].message.content | ConvertFrom-Json
 if(-not $o.plan -or -not $o.plan.groups){ throw 'AI returned no plan' }
 Copy-Item $planPath (Join-Path $dir ("meal-plan.$(Get-Date -f yyyyMMddHHmmss).bak"))
 [IO.File]::WriteAllText($planPath,($o.plan|ConvertTo-Json -Depth 8),(New-Object Text.UTF8Encoding $false))
 @{ok=$true;summary=[string]$o.summary}
}catch{ @{ok=$false;err=($_.Exception.Message -replace 'xai-[A-Za-z0-9]+','***')} }
