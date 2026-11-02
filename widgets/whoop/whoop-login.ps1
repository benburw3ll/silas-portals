# One-time WHOOP OAuth login. Listens on the port in whoop-config.json redirect_uri (or callback_port), opens browser, saves tokens.
# Port 8765 is the Ring server (127.0.0.1); WHOOP should move to http://localhost:8767/callback once that URI is registered in the WHOOP developer dashboard.
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
. "C:\Users\Ben\widgetbutler\widgets\whoop\whoop-lib.ps1"
$c=WReadJson $script:WCfg
$state=-join ((48..57)+(97..122)|Get-Random -Count 24|%{[char]$_})
$scope='read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement offline'
$url="https://api.prod.whoop.com/oauth/oauth2/auth?response_type=code&client_id=$([uri]::EscapeDataString($c.client_id))&redirect_uri=$([uri]::EscapeDataString($c.redirect_uri))&scope=$([uri]::EscapeDataString($scope))&state=$state"
$script:done=$false
function Exchange($q){ $p=@{}; foreach($kv in ($q.TrimStart('?') -split '&')){ $a=$kv -split '=',2; if($a.Count -eq 2){ $p[[uri]::UnescapeDataString($a[0])]=[uri]::UnescapeDataString($a[1].Replace('+',' ')) } }
  if($p.error){ return "WHOOP returned: $($p.error) $($p.error_description)" }
  if(-not $p.code){ return 'No code found in that URL.' }; if($p.state -ne $state){ return 'State mismatch - please try again.' }
  try{ $r=Invoke-RestMethod -Method Post -Uri $script:WTokUrl -ContentType 'application/x-www-form-urlencoded' -Body @{grant_type='authorization_code';code=$p.code;redirect_uri=$c.redirect_uri;client_id=$c.client_id;client_secret=$c.client_secret} -TimeoutSec 30
    WSaveTokens $r; WLog 'login ok'; $script:done=$true; try{ WFetch|Out-Null }catch{}; return 'OK' } catch { WLog "exchange error: $($_.Exception.Message)"; return "Token exchange failed: $($_.Exception.Message)" } }
$cbPort= if($c.callback_port){ [int]$c.callback_port } else { try{ ([uri]$c.redirect_uri).Port }catch{ 8767 } }
$ls=$null; foreach($ip in @([Net.IPAddress]::IPv6Loopback,[Net.IPAddress]::Loopback)){ try{ $l=New-Object Net.Sockets.TcpListener($ip,$cbPort); $l.Start(); $ls=$l; break }catch{} }
$f=New-Object Windows.Forms.Form -Property @{Text='Connect WHOOP';Width=520;Height=210;StartPosition='CenterScreen';BackColor=[Drawing.Color]::FromArgb(17,18,23);ForeColor=[Drawing.Color]::FromArgb(204,204,220);TopMost=$true;FormBorderStyle='FixedDialog';MaximizeBox=$false}
$lb=New-Object Windows.Forms.Label -Property @{Left=14;Top=12;Width=480;Height=56;Text="Log in to WHOOP in the browser window that just opened and click Allow.`nIf the browser ends on an error page, copy its full address and paste it below."}
$tb=New-Object Windows.Forms.TextBox -Property @{Left=14;Top=74;Width=390}
$bt=New-Object Windows.Forms.Button -Property @{Left=412;Top=72;Width=80;Text='Submit';BackColor=[Drawing.Color]::FromArgb(61,113,217);FlatStyle='Flat'}
$st=New-Object Windows.Forms.Label -Property @{Left=14;Top=110;Width=480;Height=50;Text="Waiting for WHOOP... (listener: $(if($ls){$ls.LocalEndpoint}else{'unavailable - paste URL'}))"}
$f.Controls.AddRange(@($lb,$tb,$bt,$st))
$bt.Add_Click({ $u=$tb.Text.Trim(); $q= if($u -match '\?'){ $u.Substring($u.IndexOf('?')) } else { $u }; $res=Exchange $q; if($res -eq 'OK'){ $st.Text='Connected! You can close this.'; $tm.Stop(); $f.Close() } else { $st.Text=$res } })
$t0=Get-Date; $tm=New-Object Windows.Forms.Timer -Property @{Interval=300}
$tm.Add_Tick({ if(((Get-Date)-$t0).TotalMinutes -gt 10){ $tm.Stop(); $st.Text='Timed out. Run whoop-login.cmd again.'; return }
  if($ls -and $ls.Pending()){ $cl=$ls.AcceptTcpClient(); try{ $ns=$cl.GetStream(); $rd=New-Object IO.StreamReader($ns); $line=$rd.ReadLine(); while(($h=$rd.ReadLine()) -ne $null -and $h -ne ''){}
      $path=($line -split ' ')[1]; $res= if($path -like '/callback*'){ Exchange ($path.Substring($path.IndexOf('?')+1)) } else { 'ignored' }
      $ok=$res -eq 'OK'; $body="<html><body style='background:#111217;color:#ccccdc;font-family:Segoe UI;text-align:center;padding-top:80px'><h2>$(if($ok){'WHOOP connected &#10003;'}else{'WHOOP login problem'})</h2><p>$(if($ok){'You can close this tab. Your desktop widget will update shortly.'}else{[Net.WebUtility]::HtmlEncode($res)})</p></body></html>"
      $b=[Text.Encoding]::UTF8.GetBytes("HTTP/1.1 200 OK`r`nContent-Type: text/html; charset=utf-8`r`nContent-Length: $([Text.Encoding]::UTF8.GetByteCount($body))`r`nConnection: close`r`n`r`n$body"); $ns.Write($b,0,$b.Length); $ns.Flush()
      if($ok){ $st.Text='Connected! Closing...'; $tm.Stop(); $f.Close() } elseif($res -ne 'ignored'){ $st.Text=$res } } finally { $cl.Close() } } })
$f.Add_Shown({ Start-Process $url; $tm.Start() }); [void]$f.ShowDialog(); if($ls){ $ls.Stop() }
