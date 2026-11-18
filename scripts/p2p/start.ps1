param([switch]$Open)
$ErrorActionPreference='Stop'
$taskRoot=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$binary=Join-Path $taskRoot 'artifacts\p2p-host\windows-amd64\kaka-p2p.exe'
if(-not (Test-Path -LiteralPath $binary)){& (Join-Path $PSScriptRoot 'build-host.ps1')}
$config=Join-Path $taskRoot '.kaka\p2p\host-config.json'
if(-not (Test-Path -LiteralPath $config)){throw 'Create a private broker configuration or open phone sharing in OPENBAKA.'}
$runtimePath=Join-Path $taskRoot '.kaka\p2p\runtime.json'
if(Test-Path -LiteralPath $runtimePath){
 $existing=Get-Content -LiteralPath $runtimePath | ConvertFrom-Json
 $owned=Get-Process -Id $existing.pid -ErrorAction SilentlyContinue
 if($owned -and $owned.Path -eq $binary){
  if($Open){Start-Process -FilePath 'chrome.exe' -ArgumentList $existing.url -WindowStyle Hidden}
  [pscustomobject]@{pid=$owned.Id;owner=('http://'+$existing.listen);authorization='private runtime receipt';cloud=$existing.broker;reused=$true} | ConvertTo-Json
  return
 }
}
$out=Join-Path $taskRoot 'artifacts\p2p-evidence'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$paths=Get-Content -LiteralPath $config | ConvertFrom-Json
if(-not $paths.adbPath -or -not $paths.scrcpyServerPath){throw 'Set adbPath and scrcpyServerPath in the ignored host configuration first.'}
$args=@('--config',('"'+$config+'"'),'--adb',('"'+$paths.adbPath+'"'),'--scrcpy-server',('"'+$paths.scrcpyServerPath+'"'))
$process=Start-Process -FilePath $binary -ArgumentList $args -WorkingDirectory $taskRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $out 'host.stdout.log') -RedirectStandardError (Join-Path $out 'host.stderr.log')
Start-Sleep -Milliseconds 800
if($process.HasExited){throw 'P2P host exited; inspect the experiment logs.'}
if($Open){$receipt=Get-Content -LiteralPath (Join-Path $taskRoot '.kaka\p2p\runtime.json') | ConvertFrom-Json;Start-Process -FilePath 'chrome.exe' -ArgumentList $receipt.url -WindowStyle Hidden}
[pscustomobject]@{pid=$process.Id;owner='http://127.0.0.1:17461';authorization='private runtime receipt';cloud=$paths.broker} | ConvertTo-Json
