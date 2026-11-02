# hub-client.ps1 - send AI chat requests through the local WidgetButler gateway (127.0.0.1:8766), which calls Claude.
# The body is OpenAI-style (messages, response_format, image_url parts); the reply has the same shape (choices[0].message.content, .model).
# There is no direct fallback: the gateway holds the key and enforces the cost caps, so if the hub is down the call fails.
function Invoke-AiChat([string]$caller,[string]$body,[int]$timeout=120){
  $tok=$null
  try{ $tok=((Get-Content (Join-Path $WH_SECRETS 'hub-tokens.json') -Raw -ErrorAction Stop | ConvertFrom-Json).$caller) }catch{}
  if(-not $tok){ throw "No hub token for '$caller' (is WidgetButler set up?)" }
  try{
    Invoke-RestMethod 'http://127.0.0.1:8766/ai/chat' -Method Post -Headers @{Authorization="Bearer $tok"} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec $timeout
  }catch{
    if($_.Exception.Response){ throw }   # hub answered with an error (e.g. budget cap or Claude error)
    throw 'WidgetButler is not running, so AI is unavailable. Start it and try again.'
  }
}
