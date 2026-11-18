param([switch]$Apply,[switch]$Undo,[switch]$Check)
$ErrorActionPreference='Stop'
$taskRoot=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$receipt=Join-Path $taskRoot 'artifacts\p2p-evidence\firewall-rollback.json'
$programs=@((Join-Path $taskRoot 'artifacts\p2p-host\windows-amd64\kaka-p2p.exe'))
foreach($program in $programs){if(-not (Test-Path -LiteralPath $program)){throw 'Prototype binary missing'};if(-not ([IO.Path]::GetFullPath($program).StartsWith($taskRoot+'\',[StringComparison]::OrdinalIgnoreCase))){throw 'Program escapes prototype workspace'}}
$ruleSpecs=@(@{name='OPENBAKA-P2P-Lab-Host-UDP';program=$programs[0];protocol='UDP'},@{name='OPENBAKA-P2P-Lab-Host-TCP';program=$programs[0];protocol='TCP'})
if($Check){
 if($Apply -or $Undo){throw 'Check only reads the effective firewall rules.'}
 $effective=Get-NetFirewallRule -PolicyStore ActiveStore -Direction Inbound -Enabled True
 $blocks=@($effective | Where-Object Action -eq Block | Get-NetFirewallApplicationFilter | Where-Object {$programs -contains $_.Program})
 $matches=0
 foreach($spec in $ruleSpecs){
  $rule=$effective | Where-Object {$_.Name -eq $spec.name -and $_.Action -eq 'Allow' -and $_.Profile -eq 'Any'}
  $program=$rule | Get-NetFirewallApplicationFilter | Select-Object -ExpandProperty Program
  $protocol=$rule | Get-NetFirewallPortFilter | Select-Object -ExpandProperty Protocol
  if($program -eq $spec.program -and $protocol -eq $spec.protocol){$matches++}
 }
 [pscustomobject]@{ready=($matches -eq $ruleSpecs.Count -and $blocks.Count -eq 0)} | ConvertTo-Json -Compress
 return
}
if($Undo){
 $saved=Get-Content -LiteralPath $receipt | ConvertFrom-Json
 if($saved.workspace -ne $taskRoot){throw 'Rollback receipt belongs to a different workspace'}
 foreach($name in $saved.createdRules){Remove-NetFirewallRule -Name $name -ErrorAction SilentlyContinue}
 foreach($name in $saved.disabledBlockRules){Enable-NetFirewallRule -Name $name}
 'Restored only prototype firewall changes';return
}
$blocked=@(Get-NetFirewallApplicationFilter | Where-Object {$programs -contains $_.Program} | Get-NetFirewallRule | Where-Object {$_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' -and $_.Enabled -eq 'True'})
if(-not $Apply){[pscustomobject]@{workspace=$taskRoot;disableBlockRuleIds=@($blocked.Name);allowRules=$ruleSpecs;profiles='Public,Private,Domain';apply=$false} | ConvertTo-Json -Depth 5;return}
if(Test-Path -LiteralPath $receipt){throw 'A rollback receipt already exists; review or undo before applying again'}
$saved=[ordered]@{at=(Get-Date).ToUniversalTime().ToString('o');workspace=$taskRoot;disabledBlockRules=@();createdRules=@()}
foreach($rule in $blocked){$saved.disabledBlockRules+=($rule.Name)}
foreach($spec in $ruleSpecs){if(Get-NetFirewallRule -Name $spec.name -ErrorAction SilentlyContinue){throw 'Prototype rule name is already occupied'}}
$saved | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $receipt -Encoding utf8
try{
 foreach($rule in $blocked){Disable-NetFirewallRule -Name $rule.Name}
 foreach($spec in $ruleSpecs){New-NetFirewallRule -Name $spec.name -DisplayName $spec.name -Group 'OPENBAKA P2P lab' -Direction Inbound -Action Allow -Program $spec.program -Protocol $spec.protocol -Profile Any -EdgeTraversalPolicy Allow | Out-Null;$saved.createdRules+=($spec.name);$saved | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $receipt -Encoding utf8}
}catch{& $PSCommandPath -Undo;throw}
[pscustomobject]@{createdRules=$saved.createdRules;disabledBlockRules=$saved.disabledBlockRules.Count;rollback='.\scripts\p2p\firewall.ps1 -Undo'} | ConvertTo-Json
