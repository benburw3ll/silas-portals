# WidgetButler central paths - dot-source this from every widget/helper script
$WH_ROOT    = 'C:\Users\Ben\widgetbutler'
$WH_WIDGETS = "$WH_ROOT\widgets"
$WH_SHARED  = "$WH_ROOT\shared"
$WH_HUB     = "$WH_ROOT\hub"
$WH_DATA    = "$WH_ROOT\data"
$WH_SECRETS = "$WH_ROOT\secrets"
$WH_DOCS    = [Environment]::GetFolderPath('MyDocuments')   # Gratitude / Physique / Weight user data stays in Documents

. (Join-Path $WH_SHARED 'hub-client.ps1')
