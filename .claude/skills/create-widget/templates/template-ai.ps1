param($dir,$text)
. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
# Runs in a background runspace started by __KEY__-widget.ps1 (or through runPs from tools.mjs). Returns one hashtable: ok plus results, or ok=$false and err.
try{
 $sys='<what the model is for>. Reply with STRICT JSON only: {"answer":"..."}'
 $body=@{response_format=@{type='json_object'};messages=@(@{role='system';content=$sys},@{role='user';content=[string]$text})}|ConvertTo-Json -Depth 5
 $r=Invoke-AiChat '__KEY__' $body 60
 $o=$r.choices[0].message.content|ConvertFrom-Json
 @{ok=$true;answer=[string]$o.answer}
}catch{ @{ok=$false;err=$_.Exception.Message} }
