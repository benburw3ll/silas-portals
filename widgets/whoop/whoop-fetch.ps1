# One refresh: token refresh if needed, pull recovery/cycle/sleep, write latest.json
. "C:\Users\Ben\widgetbutler\widgets\whoop\whoop-lib.ps1"
$s=WFetch; if($args -contains '-print'){ $s.status }
