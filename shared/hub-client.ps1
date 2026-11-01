# hub-client.ps1 - route xAI calls through the local WidgetHub gateway (127.0.0.1), fall back to direct on connection failure.
function Invoke-XaiChat([string]$caller,[string]$body,[string]$key,[int]$timeout=120){
  $tok=$null
  try{ $tok=((Get-Content (Join-Path $WH_SECRETS 'hub-tokens.json') -Raw -ErrorAction Stop | ConvertFrom-Json).$caller) }catch{}
  if($tok){
    try{
      $r=Invoke-RestMethod 'http://127.0.0.1:8766/ai/chat' -Method Post -Headers @{Authorization="Bearer $tok"} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec $timeout
      $r | Add-Member -NotePropertyName _hub -NotePropertyValue $true -Force; return $r
    }catch{
      if($_.Exception.Response){ throw }   # hub answered with an error (e.g. budget cap) - do not bypass
    }
  }
  if(-not $key){ throw 'hub unavailable and no xAI key' }
  Invoke-RestMethod 'https://api.x.ai/v1/chat/completions' -Method Post -Headers @{Authorization="Bearer $key"} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec $timeout
}