param(
    [Parameter(Mandatory)][ValidateSet('Check', 'Request', 'Apply')][string] $Mode,
    [Parameter(Mandatory)][string] $Program
)

$ErrorActionPreference = 'Stop'
$Program = [IO.Path]::GetFullPath($Program)
if ([IO.Path]::GetFileName($Program) -ne 'kaka-p2p.exe' -or ![IO.File]::Exists($Program)) {
    throw 'Missing phone mirroring program'
}

$policy = New-Object -ComObject HNetCfg.FwPolicy2
$profiles = @(1, 2, 4)
$rulePrefix = 'OPENBAKA Phone Mirror TCP '
$hash = [Security.Cryptography.SHA256]::Create()
try {
    $pathHash = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Program.ToUpperInvariant()))).Replace('-', '')
} finally {
    $hash.Dispose()
}
$ruleName = $rulePrefix + $pathHash.Substring(0, 16)

function Get-AllowStatus {
    $enabledProfiles = @($profiles | Where-Object { ($policy.CurrentProfileTypes -band $_) -and $policy.FirewallEnabled($_) })
    if (!$enabledProfiles.Count) { return 'off' }
    if (@($enabledProfiles | Where-Object { $policy.BlockAllInboundTraffic($_) }).Count) { return 'policy' }
    $matching = @($policy.Rules | Where-Object {
        $_.Enabled -and $_.Direction -eq 1 -and $_.Protocol -in @(6, 256) -and
        $_.ApplicationName -and [Environment]::ExpandEnvironmentVariables($_.ApplicationName) -eq $Program
    })
    foreach ($profile in $enabledProfiles) {
        $active = @($matching | Where-Object { $_.Profiles -band $profile })
        if (@($active | Where-Object { $_.Action -eq 0 }).Count) { return 'blocked' }
        $wideAllow = @($active | Where-Object {
            $_.Action -eq 1 -and (!$_.LocalPorts -or $_.LocalPorts -eq '*') -and
            (!$_.RemotePorts -or $_.RemotePorts -eq '*') -and
            $_.RemoteAddresses -eq '*' -and $_.LocalAddresses -eq '*' -and
            $_.InterfaceTypes -eq 'All' -and !$_.ServiceName -and !$_.Interfaces
        })
        if (!$wideAllow.Count) {
            if ($policy.LocalPolicyModifyState -ne 0) { return 'policy' }
            if ($policy.DefaultInboundAction($profile) -ne 1) { return 'required' }
        }
    }
    return 'allowed'
}

$status = Get-AllowStatus
if ($Mode -eq 'Check' -or $status -ne 'required') {
    $status
    return
}

if ($Mode -eq 'Request') {
    # Launch only this fixed script for the app's own native binary.
    $command = "& '" + $PSCommandPath.Replace("'", "''") + "' -Mode Apply -Program '" + $Program.Replace("'", "''") + "'"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
    try {
        $child = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded)
    } catch {
        if ($_.Exception.NativeErrorCode -eq 1223) { 'canceled'; return }
        throw
    }
    if ($child.ExitCode -ne 0) { throw 'Firewall rule was not applied' }
    Get-AllowStatus
    return
}

$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Firewall authorization is required'
}

$rule = $policy.Rules | Where-Object Name -eq $ruleName | Select-Object -First 1
if ($rule) {
    if ($rule.ApplicationName -ne $Program -or $rule.Action -ne 1 -or $rule.Protocol -ne 6 -or $rule.Direction -ne 1) {
        throw 'Existing firewall rule belongs to a different configuration'
    }
    $rule.Profiles = $rule.Profiles -bor $policy.CurrentProfileTypes
    $rule.Enabled = $true
} else {
    $rule = New-Object -ComObject HNetCfg.FWRule
    $rule.Name = $ruleName
    $rule.Description = 'Allows incoming TCP for OPENBAKA phone mirror links.'
    $rule.ApplicationName = $Program
    $rule.Protocol = 6
    $rule.Direction = 1
    $rule.Action = 1
    $rule.Profiles = $policy.CurrentProfileTypes
    $rule.InterfaceTypes = 'All'
    $rule.Enabled = $true
    $policy.Rules.Add($rule)
}
Get-AllowStatus
