param(
    [Parameter(Mandatory)][string]$Installer,
    [string]$PreviousInstaller
)

$ErrorActionPreference = 'Stop'
$appId = 'io.github.leconio.openbaka'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$data = Join-Path $env:APPDATA 'OPENBAKA/host'
$desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'OPENBAKA.lnk'
$start = Join-Path ([Environment]::GetFolderPath('Programs')) 'OPENBAKA.lnk'
$shell = New-Object -ComObject WScript.Shell
$propertyShell = New-Object -ComObject Shell.Application

function Get-AppRegistration {
    @(Get-ItemProperty -Path "$key/*" -ErrorAction SilentlyContinue | Where-Object DisplayName -eq 'OPENBAKA')
}
function Invoke-Installer([string]$Path) {
    $file = (Resolve-Path -LiteralPath $Path).Path
    $process = Start-Process -FilePath $file -ArgumentList '/S' -PassThru -Wait -WindowStyle Hidden
    if ($process.ExitCode -ne 0) { throw "Installer exited with $($process.ExitCode)" }
}
function Assert-Link([string]$Link, [string]$Exe) {
    if (!(Test-Path -LiteralPath $Link)) { throw "Missing shortcut $Link" }
    $shortcut = $shell.CreateShortcut($Link)
    if ($shortcut.TargetPath -ne $Exe -or ($shortcut.IconLocation -split ',')[0] -ne $Exe) {
        throw "Incorrect target or icon on $Link"
    }
    $item = $propertyShell.Namespace((Split-Path -Parent $Link)).ParseName((Split-Path -Leaf $Link))
    if ($item.ExtendedProperty('System.AppUserModel.ID') -ne $appId) {
        throw "Incorrect AppUserModelID on $Link"
    }
}

if ((Get-AppRegistration).Count -or (Test-Path -LiteralPath $data) -or
    (Test-Path -LiteralPath $desktop) -or (Test-Path -LiteralPath $start)) {
    throw 'Run installer acceptance from a disposable Windows account with no existing OPENBAKA data or shortcuts.'
}

Invoke-Installer $(if ($PreviousInstaller) { $PreviousInstaller } else { $Installer })
$initial = @(Get-AppRegistration)
if ($initial.Count -ne 1) { throw 'Initial install did not register exactly one application' }
$version = [System.Diagnostics.FileVersionInfo]::GetVersionInfo((Resolve-Path -LiteralPath $Installer).Path)
$stateFile = Join-Path $data 'state.json'
New-Item -ItemType Directory -Force -Path $data | Out-Null
Set-Content -Encoding utf8 -NoNewline -LiteralPath $stateFile -Value '{"tasks":[],"draft":"upgrade fixture"}'
$before = (Get-FileHash -LiteralPath $stateFile).Hash
foreach ($link in @($desktop, $start)) {
    if (!(Test-Path -LiteralPath $link)) { throw "Initial install did not create $link" }
    $shortcut = $shell.CreateShortcut($link)
    $shortcut.TargetPath = Join-Path $env:TEMP 'obsolete-kakabaka/OPENBAKA.exe'
    $shortcut.IconLocation = "$($shortcut.TargetPath),0"
    $shortcut.Save()
}

Invoke-Installer $Installer
$current = @(Get-AppRegistration)
if ($current.Count -ne 1 -or $current[0].Publisher -ne 'OPENBAKA contributors' -or
    !$version.FileVersion.StartsWith($current[0].DisplayVersion)) {
    throw 'Installed product registration does not match the installer metadata'
}
$exe = Join-Path $current[0].InstallLocation 'OPENBAKA.exe'
if (!(Test-Path -LiteralPath $exe)) { throw 'Installed executable is missing' }
Assert-Link $desktop $exe
Assert-Link $start $exe
if ((Get-FileHash -LiteralPath $stateFile).Hash -ne $before) { throw 'Upgrade changed user data' }

$uninstaller = Join-Path $current[0].InstallLocation 'Uninstall OPENBAKA.exe'
Invoke-Installer $uninstaller
if ((Get-AppRegistration).Count -or (Test-Path -LiteralPath $desktop) -or (Test-Path -LiteralPath $start)) {
    throw 'Uninstall did not remove registration and shortcuts'
}
if ((Get-FileHash -LiteralPath $stateFile).Hash -ne $before) { throw 'Uninstall changed user data' }
[pscustomobject]@{
    status = 'passed'
    installedVersion = $current[0].DisplayVersion
    previousVersion = $initial[0].DisplayVersion
    publisher = $current[0].Publisher
    appUserModelId = $appId
    shortcutsRefreshed = $true
    dataPreserved = $true
} | ConvertTo-Json
