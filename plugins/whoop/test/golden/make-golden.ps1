# Runs v0.1's own WHOOP code (widgets\whoop\whoop-lib.ps1) on a synthetic API scenario and writes
# the snapshot it makes, plus the requests it sent, so the plugin's port can be checked against
# it field for field. Nothing touches the network or v0.1's real files: the HTTP call and the
# token refresh are stubbed, and every file path points into a temporary folder.
# Run from the repo root, for each scenario (Windows PowerShell 5.1, as v0.1 runs):
#   powershell -NoProfile -ExecutionPolicy Bypass -File plugins\whoop\test\golden\make-golden.ps1 <name>
param([Parameter(Mandatory)][string]$Name)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$repo = (Resolve-Path "$here\..\..\..\..").Path
. "$repo\widgets\whoop\whoop-lib.ps1"

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("whoop-golden-" + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null
try {
  $script:WD = $tmp; $script:WCfg = "$tmp\config.json"; $script:WTok = "$tmp\tokens.json"
  $script:WSnap = "$tmp\latest.json"; $script:WLog = "$tmp\whoop.log"
  # A token that is far from expiring, so WFetch never refreshes.
  WWriteJson $script:WTok ([ordered]@{ access_token = 'fake-access'; refresh_token = 'fake-refresh'; expires_at = '2999-01-01T00:00:00.0000000Z'; scope = 'offline'; saved_at = '2026-01-01T00:00:00.0000000Z' })

  $api = Get-Content "$here\$Name.api.json" -Raw | ConvertFrom-Json
  $script:requests = New-Object Collections.ArrayList
  function WRefresh { throw 'the golden run must not refresh' }
  function WhoopGet($path) {
    [void]$script:requests.Add(($path -replace 'start=[^&]+', 'start=<start>'))
    $page = 0; if ($path -match 'nextToken=([^&]+)') { $page = [int]([uri]::UnescapeDataString($matches[1]) -replace '\D', '') - 1 }
    switch -Wildcard ($path) {
      '/v2/recovery?limit=1' { return $api.latestRecovery }
      '/v2/cycle?limit=1' { return $api.latestCycle }
      '/v2/activity/sleep?limit=5' { return $api.sleeps }
      '/v2/cycle?start=*' { return $api.cyclePages[$page] }
      '/v2/recovery?start=*' { return $api.recoveryPages[$page] }
      default { throw "unexpected request $path" }
    }
  }

  $s = WFetch
  if ($s.status -ne 'ok') { throw "WFetch said $($s.status): $($s.error)" }
  # The snapshot exactly as v0.1 wrote it, and the requests it sent, in order.
  Copy-Item $script:WSnap "$here\$Name.expected.json" -Force
  $requests = ConvertTo-Json -InputObject @($script:requests)
  [IO.File]::WriteAllText("$here\$Name.requests.json", $requests + "`n", (New-Object Text.UTF8Encoding $false))
  "wrote $Name.expected.json and $Name.requests.json"
} finally {
  Remove-Item -Recurse -Force $tmp
}
