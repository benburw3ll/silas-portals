param($dir,$pdf)
. 'C:\Users\Ben\widgethub\shared\paths.ps1'
try{
 Add-Type -AssemblyName System.Runtime.WindowsRuntime
 $asTask=([System.WindowsRuntimeSystemExtensions].GetMethods()|?{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
 function Await($op,$t){ $tk=$asTask.MakeGenericMethod($t).Invoke($null,@($op)); $tk.Wait(-1)|Out-Null; $tk.Result }
 function AwaitA($op){ $m=[System.WindowsRuntimeSystemExtensions].GetMethods()|?{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' }|select -First 1; $m.Invoke($null,@($op)).Wait(-1)|Out-Null }
 [void][Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
 [void][Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
 [void][Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
 $f=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pdf)) ([Windows.Storage.StorageFile])
 $doc=Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($f)) ([Windows.Data.Pdf.PdfDocument])
 $content=@(@{type='text';text='Here is my coach''s plan. Build the tracker JSON.'})
 for($i=0;$i -lt [math]::Min($doc.PageCount,8);$i++){ $pg=$doc.GetPage($i); $ms=New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  $opt=New-Object Windows.Data.Pdf.PdfPageRenderOptions; $opt.DestinationWidth=1400
  AwaitA ($pg.RenderToStreamAsync($ms,$opt)); $st=[System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($ms.GetInputStreamAt(0)); $mem=New-Object IO.MemoryStream; $st.CopyTo($mem)
  $content+=@{type='image_url';image_url=@{url="data:image/png;base64,$([Convert]::ToBase64String($mem.ToArray()))";detail='high'}} }
 $sys=@'
You convert a bodybuilding coach's plan into JSON for a daily checklist widget. Reply with STRICT JSON only, shaped:
{"split":["Back & Traps",...],"groups":[{"name":"Meal 1","items":["..."]},...,{"name":"Training","items":[...]}],"pins":[{"name":"Test C/E 150mg","days":["Mon","Wed","Fri"]},{"name":"Anastrozole 0.25mg","everyDays":3,"start":"YYYY-MM-DD"}]}
Rules: split = training split day names in the order given, including Rest. groups = one group per meal in order ("Meal N", add " - post workout" if the plan says so), each food as a short item with its amount in parentheses; put supplements with the meal they go with (e.g. multivitamin with breakfast). The user ONLY eats jasmine rice for carbs: whenever a meal offers a carb choice (rice OR potato OR beans), list only "Jasmine rice (amount)". Where veggies are a choice, join them with "/" in one item. Last group "Training" holds preworkout/intra supplements, cardio, and water goals. pins = injectable/oral meds and dosage. For "Nx/week" use Mon/Wed/Fri for 3x, Mon/Thu for 2x, Mon-Sun list for daily, and so on spread evenly. For "every N days" use everyDays N and start = the plan's med start date (YYYY-MM-DD) or today. Skip meds marked hold off. Skip workouts/exercise lists, macro lines, and phone numbers. Days use Mon Tue Wed Thu Fri Sat Sun.
'@
 $cfg=Get-Content (Join-Path $dir 'xai-config.json') -Raw|ConvertFrom-Json; $model=$cfg.model
 $key=(Get-Content (Join-Path $WH_SECRETS 'xai.key') -Raw).Trim()
 $body=@{model=$model;temperature=0.1;response_format=@{type='json_object'};messages=@(@{role='system';content=$sys},@{role='user';content=$content})}|ConvertTo-Json -Depth 8
 $r=Invoke-XaiChat 'meal' $body $key 120
 $key=$null; try{ . (Join-Path $WH_SHARED 'xai-usage-lib.ps1'); Write-XaiUsage $dir 'meal' $model $r }catch{}
 $txt=$r.choices[0].message.content; $j=$txt|ConvertFrom-Json
 if(-not $j.split -or -not $j.groups){ throw 'AI reply missing split or meals' }
 $pf=Join-Path $dir 'meal-plan.json'; if(Test-Path $pf){ Copy-Item $pf "$pf.$(Get-Date -f yyyyMMdd-HHmmss).bak" -Force }
 [IO.File]::WriteAllText($pf,($j|ConvertTo-Json -Depth 6),(New-Object Text.UTF8Encoding $false))
 @{ok=$true}
}catch{ @{ok=$false;err=($_.Exception.Message -replace 'xai-[A-Za-z0-9]+','***')} }
