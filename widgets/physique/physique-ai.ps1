param($dir,$photos,$prompt,$refs)
. 'C:\Users\Ben\widgethub\shared\paths.ps1'
function FixUtf8($s){ try{ $b=[Text.Encoding]::GetEncoding(28591).GetBytes($s); $t=[Text.Encoding]::UTF8.GetString($b); if($t -notmatch [char]0xFFFD){$t}else{$s} }catch{$s} }
function Img64($f){ Add-Type -AssemblyName System.Drawing; $src=[Drawing.Image]::FromFile($f); try{ $s=[math]::Min(1.0,1024/[math]::Max($src.Width,$src.Height)); $bm=New-Object Drawing.Bitmap ([int]($src.Width*$s)),([int]($src.Height*$s)); $g=[Drawing.Graphics]::FromImage($bm); $g.InterpolationMode='HighQualityBicubic'; $g.DrawImage($src,0,0,$bm.Width,$bm.Height); $g.Dispose()
  $ms=New-Object IO.MemoryStream; $bm.Save($ms,[Drawing.Imaging.ImageFormat]::Jpeg); $bm.Dispose(); 'data:image/jpeg;base64,'+[Convert]::ToBase64String($ms.ToArray()) } finally { $src.Dispose() } }
$tip='Try different photos.'
try{
 $cfg=Get-Content (Join-Path $dir 'xai-config.json') -Raw|ConvertFrom-Json; $model= if($cfg.vision_model){$cfg.vision_model}else{$cfg.model}
 $sys=$prompt+"`n`nReply with STRICT JSON only, exactly this shape: {""scores"":{""shoulders_arms"":0,""chest"":0,""back_width"":0,""midsection"":0,""grooming"":0,""overall"":0},""physique_notes"":[""...""],""grooming"":[""...""],""fashion"":[""...""],""priorities"":[""..."",""..."",""...""],""vs_inspiration"":[""...""]}. Only include vs_inspiration when reference images are provided. Scores are integers 1-10. Each list item is one or two short sentences. If a body part is not visible, score it from what you can see and say so in physique_notes."
 function Call($useRefs){
  $s=$sys; if($useRefs){ $s+="`n`nThe reference images show the target look. Compare the user to them: what's similar, the biggest gaps, and what to change in training, grooming, and style to get closer. Put this comparison in vs_inspiration (3-6 items)." }
  $content=@(@{type='text';text="Here are $(@($photos).Count) photo(s) of ME from my check-in. Judge me."})
  foreach($p in @($photos)){ $content+=@{type='image_url';image_url=@{url=(Img64 $p);detail='high'}} }
  if($useRefs){ $n=1; foreach($rf in @($refs)){ $lbl="REFERENCE image $n (target look, NOT me)"; if($rf.label){$lbl+=": $($rf.label)"}; if($rf.note){$lbl+=" - I like: $($rf.note)"}; $content+=@{type='text';text=$lbl}; $content+=@{type='image_url';image_url=@{url=(Img64 $rf.path);detail='high'}}; $n++ } }
  $key=(Get-Content (Join-Path $WH_SECRETS 'xai.key') -Raw).Trim()
  $body=@{model=$model;temperature=0.4;response_format=@{type='json_object'};messages=@(@{role='system';content=$s},@{role='user';content=$content})}|ConvertTo-Json -Depth 8
  try{ $r=Invoke-XaiChat 'physique' $body $key 120 }
  catch{ $d=$_.ErrorDetails.Message; $m=$_.Exception.Message; if($d){ try{ $e=$d|ConvertFrom-Json; $m+=' - '+$(if($e.error.message){$e.error.message}elseif($e.error){$e.error}else{$d}) }catch{ $m+=" - $d" } }
   $m=$m -replace 'xai-[A-Za-z0-9]+','***'; return @{ok=$false;err=$m;refusal=($m -match 'refus|declin|safety|policy|content|moderat|inappropriate|explicit')} }
  . (Join-Path $WH_SHARED 'xai-usage-lib.ps1'); Write-XaiUsage $dir 'physique' $model $r
  $c=$r.choices[0]; $txt=FixUtf8 ([string]$c.message.content)
  if($c.message.refusal){ return @{ok=$false;err="AI declined: $($c.message.refusal)";refusal=$true} }
  try{ $j=$txt|ConvertFrom-Json }catch{ $j=$null }
  if(-not $j -or -not $j.scores){ $short= if($txt.Length -gt 300){$txt.Substring(0,300)+'...'}else{$txt}; return @{ok=$false;err="AI did not return a judgement: $short";refusal=($txt -match "can't|cannot|won't|unable|declin|explicit|policy|sorry")} }
  @{ok=$true;j=$j} }
 $useRefs=[bool](@($refs|?{$_}).Count); $res=Call $useRefs; $refNote=$null
 if($env:PHYS_FORCE_REF_FAIL -and $useRefs){ $res=@{ok=$false;err='(simulated) content policy: reference image rejected';refusal=$true} }
 if(-not $res.ok -and $useRefs){ $first=$res.err; $res=Call $false; if($res.ok){ $refNote="The AI refused with the reference images ($first), so this judgement was done without them. Try different reference images." } }
 if(-not $res.ok){ $res.tip=$tip; return $res }
 $j=$res.j
 $map=[ordered]@{'Shoulders/arms'='shoulders';'Chest'='chest';'Back width'='back';'Midsection'='mid|waist|abs';'Grooming'='groom';'Overall'='overall'}; $sc=[ordered]@{}
 foreach($k in $map.Keys){ $pp=$j.scores.PSObject.Properties|?{$_.Name -match $map[$k]}|select -First 1; if($pp){ $v=0.0; if([double]::TryParse([string]$pp.Value,[ref]$v)){ $sc[$k]=[math]::Round([math]::Max(0,[math]::Min(10,$v)),1) } } }
 @{ok=$true;model=$model;data=[ordered]@{scores=$sc;physique_notes=@($j.physique_notes);grooming=@($j.grooming);fashion=@($j.fashion);priorities=@($j.priorities);vs_inspiration=@($j.vs_inspiration|?{$_ -and $useRefs -and -not $refNote});refs_used=$(if($refNote -or -not $useRefs){0}else{@($refs).Count});ref_note=$refNote}}
}catch{ @{ok=$false;err=($_.Exception.Message -replace 'xai-[A-Za-z0-9]+','***');tip=$tip} }


