. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'
# ---------- WHOOP shared helpers (config, tokens, fetch, snapshot) ----------
$script:WD="$WH_DATA\whoop"; $script:WCfg="$WH_SECRETS\whoop-config.json"; $script:WTok="$WH_SECRETS\whoop-tokens.json"; $script:WSnap="$script:WD\latest.json"; $script:WLog="$script:WD\whoop.log"
$script:WApi='https://api.prod.whoop.com/developer'; $script:WTokUrl='https://api.prod.whoop.com/oauth/oauth2/token'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
function WLog($m){ try{ Add-Content $script:WLog "$(Get-Date -f s) $m" }catch{} }
function WReadJson($p){ if(Test-Path $p){ (Get-Content $p -Raw).TrimStart([char]0xFEFF)|ConvertFrom-Json } }
function WWriteJson($p,$o){ $t="$p.tmp"; [IO.File]::WriteAllText($t,($o|ConvertTo-Json -Depth 8),(New-Object Text.UTF8Encoding $false)); Move-Item -LiteralPath $t -Destination $p -Force }
function WSaveTokens($r){ $old=WReadJson $script:WTok; $rt= if($r.refresh_token){$r.refresh_token}elseif($old){$old.refresh_token}else{$null}
  WWriteJson $script:WTok ([ordered]@{access_token=$r.access_token;refresh_token=$rt;expires_at=(Get-Date).ToUniversalTime().AddSeconds([int]$r.expires_in).ToString('o');scope=$r.scope;saved_at=(Get-Date).ToString('o')}) }
function WRefresh { $c=WReadJson $script:WCfg; $t=WReadJson $script:WTok; if(-not $t.refresh_token){ throw 'no refresh token' }
  $r=Invoke-RestMethod -Method Post -Uri $script:WTokUrl -ContentType 'application/x-www-form-urlencoded' -Body @{grant_type='refresh_token';refresh_token=$t.refresh_token;client_id=$c.client_id;client_secret=$c.client_secret;scope='offline'} -TimeoutSec 30
  WSaveTokens $r; WLog 'token refreshed' }
function WhoopGet($path){ $t=WReadJson $script:WTok
  try{ Invoke-RestMethod -Uri "$script:WApi$path" -Headers @{Authorization="Bearer $($t.access_token)"} -TimeoutSec 30 }
  catch{ if($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401){ WRefresh; $t=WReadJson $script:WTok; Invoke-RestMethod -Uri "$script:WApi$path" -Headers @{Authorization="Bearer $($t.access_token)"} -TimeoutSec 30 } else { throw } } }
function WPaged($path,$n){ $out=@(); $nt=$null; do{ $q="$path"+$(if($path -match '\?'){'&'}else{'?'})+"limit=25"+$(if($nt){"&nextToken=$([uri]::EscapeDataString($nt))"}else{''}); $r=WhoopGet $q; $out+=@($r.records); $nt=$r.next_token }while($nt -and $out.Count -lt $n); $out }
function WHistory { $st=[DateTimeOffset]::UtcNow.AddDays(-9).ToString('yyyy-MM-ddTHH:mm:ss.fffZ'); $cy=WPaged "/v2/cycle?start=$st" 12; $rc=WPaged "/v2/recovery?start=$st" 12; $rm=@{}; foreach($r in $rc){ $rm["$($r.cycle_id)"]=$r }
  $h=@(); foreach($c in ($cy|sort {[DateTimeOffset]::Parse($_.start)})){ $off=[TimeSpan]::Zero; try{ $off=[TimeSpan]::Parse(($c.timezone_offset -replace '^\+','')) }catch{}; $ld=[DateTimeOffset]::Parse($c.start).ToOffset($off)
    $r=$rm["$($c.id)"]; $h+=[ordered]@{date=$ld.ToString('yyyy-MM-dd');weekday=$ld.ToString('ddd');cycle_id=$c.id;recovery=$r.score.recovery_score;strain=$(if($c.score){[math]::Round($c.score.strain,1)});hrv_ms=$(if($r.score){[math]::Round($r.score.hrv_rmssd_milli,1)});resting_hr=$r.score.resting_heart_rate} }
  if(-not $h.Count){ return @() }; $bd=@{}; foreach($x in $h){ $bd[$x.date]=$x }; $last=[datetime]::ParseExact($h[-1].date,'yyyy-MM-dd',$null); $o=@()
  for($i=6;$i -ge 0;$i--){ $dd=$last.AddDays(-$i); $k=$dd.ToString('yyyy-MM-dd'); if($bd[$k]){ $o+=$bd[$k] } else { $o+=[ordered]@{date=$k;weekday=$dd.ToString('ddd');cycle_id=$null;recovery=$null;strain=$null;hrv_ms=$null;resting_hr=$null} } }; $o }
function WFetch { # returns snapshot object and writes latest.json
  $m=New-Object Threading.Mutex($false,'Local\WhoopWidgetFetch'); [void]$m.WaitOne(60000)
  try{
    $t=WReadJson $script:WTok
    if(-not $t -or -not $t.refresh_token){ $s=[ordered]@{status='not_connected';updated_at=(Get-Date).ToString('o')}; WWriteJson $script:WSnap $s; return $s }
    if([DateTimeOffset]::Parse($t.expires_at) -lt [DateTimeOffset]::UtcNow.AddMinutes(5)){ WRefresh }
    $rec=@((WhoopGet '/v2/recovery?limit=1').records)[0]; $cyc=@((WhoopGet '/v2/cycle?limit=1').records)[0]
    $sl=@((WhoopGet '/v2/activity/sleep?limit=5').records|?{ -not $_.nap })[0]
    $hrs=$null; if($sl.score.stage_summary){ $ss=$sl.score.stage_summary; $hrs=[math]::Round(($ss.total_light_sleep_time_milli+$ss.total_slow_wave_sleep_time_milli+$ss.total_rem_sleep_time_milli)/3600000,2) }
    $s=[ordered]@{status='ok';updated_at=(Get-Date).ToString('o')
      recovery=[ordered]@{score=$rec.score.recovery_score;hrv_ms=$(if($rec.score){[math]::Round($rec.score.hrv_rmssd_milli,1)});resting_hr=$rec.score.resting_heart_rate;spo2=$rec.score.spo2_percentage;skin_temp_c=$rec.score.skin_temp_celsius;score_state=$rec.score_state;cycle_id=$rec.cycle_id;created_at=$rec.created_at}
      strain=[ordered]@{day_strain=$(if($cyc.score){[math]::Round($cyc.score.strain,1)});kilojoule=$cyc.score.kilojoule;avg_hr=$cyc.score.average_heart_rate;max_hr=$cyc.score.max_heart_rate;cycle_start=$cyc.start;cycle_end=$cyc.end;score_state=$cyc.score_state}
      history=@(WHistory)
      stress=[ordered]@{available=$false;score=$null;note='WHOOP Stress Monitor (0-3) is not exposed by the WHOOP developer API v2; no stress endpoint or field exists.'}
      sleep=[ordered]@{performance_pct=$sl.score.sleep_performance_percentage;hours_slept=$hrs;efficiency_pct=$(if($sl.score){[math]::Round($sl.score.sleep_efficiency_percentage,1)});respiratory_rate=$sl.score.respiratory_rate;start=$sl.start;end=$sl.end;score_state=$sl.score_state}}
    WWriteJson $script:WSnap $s; WLog "fetch ok rec=$($s.recovery.score) strain=$($s.strain.day_strain)"; return $s
  } catch { $msg=$_.Exception.Message; WLog "fetch error: $msg"; $prev=WReadJson $script:WSnap
    $s=[ordered]@{status='error';error=$msg;error_at=(Get-Date).ToString('o')}; if($prev -and $prev.status -eq 'ok'){ $s.last_good=$prev }elseif($prev.last_good){ $s.last_good=$prev.last_good }
    if($msg -match 'no refresh token|invalid_grant|400'){ $s.status='reauth_needed' }; WWriteJson $script:WSnap $s; return $s
  } finally { $m.ReleaseMutex() } }
