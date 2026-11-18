$ErrorActionPreference='Stop'
$taskRoot=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$go=Join-Path $taskRoot 'artifacts\p2p-tools\go\bin\go.exe'
$env:GOCACHE=Join-Path $taskRoot 'artifacts\p2p-tools\go-cache'
$env:GOMODCACHE=Join-Path $taskRoot 'artifacts\p2p-tools\go-mod-cache'
$env:GOENV='off'
$env:GOOS='windows';$env:GOARCH='amd64'
& $go -C (Join-Path $taskRoot 'packages\p2p-host') test -json ./... | Set-Content (Join-Path $taskRoot 'artifacts\p2p-evidence\go-tests.jsonl') -Encoding utf8
if($LASTEXITCODE){throw 'Native tests failed'}
$outputs=@()
try{
 $verify=Join-Path $taskRoot 'artifacts\p2p-host\windows-amd64\kaka-p2p.verify.exe'
 & $go -C (Join-Path $taskRoot 'packages\p2p-host') build -trimpath -o $verify .
 if($LASTEXITCODE){throw 'Frozen Windows rebuild failed'}
 $active=Join-Path $taskRoot 'artifacts\p2p-host\windows-amd64\kaka-p2p.exe'
 if((Get-FileHash -LiteralPath $active).Hash -ne (Get-FileHash -LiteralPath $verify).Hash){throw 'Running Windows binary does not match the frozen rebuild'}
 $outputs+=[pscustomobject]@{target='windows-amd64';bytes=(Get-Item $verify).Length;sha256=(Get-FileHash -LiteralPath $verify).Hash.ToLower();evidence='matches byte-for-byte the native host binary used by device/browser acceptance'}
 foreach($target in @(@('darwin','arm64'),@('darwin','amd64'),@('linux','amd64'))){
  & (Join-Path $PSScriptRoot 'build-host.ps1') -GOOS $target[0] -GOARCH $target[1]
  $file=Join-Path $taskRoot ('artifacts\p2p-host\'+$target[0]+'-'+$target[1]+'\kaka-p2p')
  $outputs+=[pscustomobject]@{target=($target -join '-');bytes=(Get-Item $file).Length;sha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLower();evidence='cross-compilation only; not native runtime acceptance'}
 }
 $source=Get-Content (Join-Path $taskRoot 'artifacts\p2p-evidence\current-source.json') | ConvertFrom-Json
 [pscustomobject]@{at=(Get-Date).ToUniversalTime().ToString('o');sourceSHA256=$source.contentSHA256;go=(& $go version);outputs=$outputs} | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $taskRoot 'artifacts\p2p-evidence\cross-builds.json') -Encoding utf8
}finally{$env:GOOS='windows';$env:GOARCH='amd64'}
