function Write-XaiUsage($dir,$source,$model,$resp){ try{ if($resp._hub){return}; $us=$resp.usage; if(-not $us){return}
  $cached=0; if($us.prompt_tokens_details -and $us.prompt_tokens_details.cached_tokens){$cached=[int]$us.prompt_tokens_details.cached_tokens}
  $line=[ordered]@{time=(Get-Date).ToString('o');source=$source;model=$model;prompt_tokens=[int]$us.prompt_tokens;cached_tokens=$cached;completion_tokens=[int]$us.completion_tokens;reasoning_tokens=[int]$us.completion_tokens_details.reasoning_tokens}
  Add-Content -Path (Join-Path $dir 'xai-usage.jsonl') -Value ($line|ConvertTo-Json -Compress) -Encoding UTF8 }catch{} }
