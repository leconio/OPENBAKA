param([switch]$Release)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
if (-not $env:KAKA_DEV_PS1 -or -not (Test-Path -LiteralPath $env:KAKA_DEV_PS1)) {
    throw 'Set KAKA_DEV_PS1 to the script that runs the remote macOS packaging host, or use npm run package:win / package:mac directly.'
}
$dev = (Resolve-Path -LiteralPath $env:KAKA_DEV_PS1).Path
$previousShell = $env:npm_config_script_shell
$env:npm_config_script_shell = 'cmd.exe'
Push-Location -LiteralPath $project
try {
    $macCommand = if ($Release) { 'release' } else { 'package' }
    $packArgs = @('run', 'package:verified')
    if ($Release) { $packArgs += '--', '--release' }
    & npm.cmd @packArgs
    if ($LASTEXITCODE) { throw "Windows package verification failed ($LASTEXITCODE)" }
    $manifest = Get-Content -LiteralPath 'dist/build-manifest.json' -Raw | ConvertFrom-Json
    & $dev $macCommand -Project $project -Target macos -AppendArgs @('--expect-build', $manifest.sourceSnapshotId)
    if ($LASTEXITCODE) { throw "macOS package verification failed ($LASTEXITCODE)" }
} finally {
    Pop-Location
    $env:npm_config_script_shell = $previousShell
}
