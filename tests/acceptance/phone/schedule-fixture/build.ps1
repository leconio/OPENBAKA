param(
  [Parameter(Mandatory)] [string] $SdkDir,
  [Parameter(Mandatory)] [string] $OutDir,
  [string] $FixtureDir = $PSScriptRoot,
  [string] $ApkName = 'schedule-test.apk'
)
$ErrorActionPreference = 'Stop'

function Invoke-BuildTool($Tool, [string[]] $Arguments) {
  & $Tool @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Fixture build failed at $Tool" }
}

$sdk = (Resolve-Path -LiteralPath $SdkDir).Path
$toolsDir = Get-ChildItem -LiteralPath (Join-Path $sdk 'build-tools') -Directory |
  Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } |
  Sort-Object { [version] $_.Name } -Descending | Select-Object -First 1
$platformDir = Get-ChildItem -LiteralPath (Join-Path $sdk 'platforms') -Directory |
  Where-Object { $_.Name -match '^android-\d+$' } |
  Sort-Object { [int] $_.Name.Substring(8) } -Descending | Select-Object -First 1
if (-not $toolsDir -or -not $platformDir) { throw 'Install an Android SDK platform and build tools first.' }

$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir)
if (Test-Path -LiteralPath $out) { throw 'Use a fresh output directory for the disposable fixture.' }
$classes = Join-Path $out 'classes'
$dex = Join-Path $out 'dex'
$null = New-Item -ItemType Directory -Path $classes, $dex
$androidJar = Join-Path $platformDir.FullName 'android.jar'
$aapt = Join-Path $toolsDir.FullName 'aapt.exe'
$unsigned = Join-Path $out 'unsigned.apk'
$aligned = Join-Path $out 'aligned.apk'
$key = Join-Path $out 'fixture.jks'
$apk = Join-Path $out $ApkName

Invoke-BuildTool 'javac' @('--release', '8', '-classpath', $androidJar, '-d', $classes, (Join-Path $FixtureDir 'MainActivity.java'))
$classFiles = Get-ChildItem -LiteralPath $classes -Recurse -Filter '*.class' -File | ForEach-Object FullName
Invoke-BuildTool (Join-Path $toolsDir.FullName 'd8.bat') (@('--lib', $androidJar, '--min-api', '23', '--output', $dex) + $classFiles)
Invoke-BuildTool $aapt @('package', '-f', '-M', (Join-Path $FixtureDir 'AndroidManifest.xml'), '-I', $androidJar, '--min-sdk-version', '23', '--target-sdk-version', '32', '-F', $unsigned)
Push-Location -LiteralPath $dex
try { Invoke-BuildTool $aapt @('add', $unsigned, 'classes.dex') }
finally { Pop-Location }
Invoke-BuildTool (Join-Path $toolsDir.FullName 'zipalign.exe') @('-p', '4', $unsigned, $aligned)
Invoke-BuildTool 'keytool' @('-genkeypair', '-keystore', $key, '-storepass', 'android', '-keypass', 'android', '-alias', 'fixture', '-dname', 'CN=OPENBAKA Test Fixture', '-keyalg', 'RSA', '-validity', '365', '-noprompt')
Invoke-BuildTool (Join-Path $toolsDir.FullName 'apksigner.bat') @('sign', '--ks', $key, '--ks-pass', 'pass:android', '--ks-key-alias', 'fixture', '--out', $apk, $aligned)
Invoke-BuildTool (Join-Path $toolsDir.FullName 'apksigner.bat') @('verify', $apk)
$apk
