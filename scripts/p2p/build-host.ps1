param([string]$GOOS='windows',[string]$GOARCH='amd64')
$ErrorActionPreference='Stop'
$taskRoot=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$env:GOCACHE=Join-Path $taskRoot 'artifacts\p2p-tools\go-cache'
$env:GOMODCACHE=Join-Path $taskRoot 'artifacts\p2p-tools\go-mod-cache'
$env:GOENV='off'
$env:GOOS=$GOOS
$env:GOARCH=$GOARCH
$go=Join-Path $taskRoot 'artifacts\p2p-tools\go\bin\go.exe'
$suffix=if($GOOS -eq 'windows'){'.exe'}else{''}
$output=Join-Path $taskRoot "artifacts\p2p-host\$GOOS-$GOARCH\kaka-p2p$suffix"
& $go -C (Join-Path $taskRoot 'packages\p2p-host') build -trimpath -o $output .
if($LASTEXITCODE){throw 'P2P host build failed'}
Get-Item -LiteralPath $output | Select-Object FullName,Length
