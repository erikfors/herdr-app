#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ProfileRoot,
    [string]$StorePathGuard
)
$ErrorActionPreference = 'Stop'
function Assert-OutsideGit([string]$Path) {
    if (-not [IO.Path]::IsPathFullyQualified($Path)) { throw 'Use an absolute fictional profile path.' }
    $cursor = [IO.Path]::GetFullPath($Path)
    while ($cursor) {
        try { $attributes = [IO.File]::GetAttributes($cursor) }
        catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
            $cursor = [IO.Path]::GetDirectoryName($cursor)
            continue
        }
        if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Store paths cannot contain links.' }
        if (($attributes -band [IO.FileAttributes]::Directory) -and
            (Test-Path -LiteralPath (Join-Path $cursor '.git'))) {
            throw 'Fictional stores must be outside Git, even when ignored.'
        }
        $cursor = [IO.Path]::GetDirectoryName($cursor)
    }
}
Assert-OutsideGit $ProfileRoot
$before = (git status --porcelain) -join "`n"
$oldHome = $env:HERDR_APP_HOME
try {
    $env:HERDR_APP_HOME = [IO.Path]::Combine($ProfileRoot, 'app-home')
    $env:HERDR_PROFILE_PROOF_MODE = 'resolve'
    $resolved = & cargo test --locked -p herdr-app --bin herdr-app launch_profile_shared_restart_proof -- --ignored --nocapture 2>&1
    if ($LASTEXITCODE) { throw "Resolver proof failed: $resolved" }
    $match = [regex]::Match(($resolved -join "`n"), 'PROFILE_STORE_PATH=([^\r\n]+)')
    if (-not $match.Success) { throw 'Real app_dir did not report a store path.' }
    $path = $match.Groups[1].Value
    Assert-OutsideGit $path
    if ($StorePathGuard) { & $StorePathGuard -Path $path }
    if (Test-Path -LiteralPath $path) { throw 'Choose a fresh owned fictional profile; no existing store is opened.' }
    $env:HERDR_PROFILE_VERIFIED_PATH = $path
    $payload = & node scripts\launch-profile-payload.js
    if ($LASTEXITCODE) { throw 'JS profile payload failed.' }
    $env:HERDR_PROFILE_PROOF_PAYLOAD = "$payload"
    foreach ($mode in @('seed', 'write')) {
        Assert-OutsideGit $path
        if ($StorePathGuard) { & $StorePathGuard -Path $path }
        $env:HERDR_PROFILE_PROOF_MODE = $mode
        & cargo test --locked -p herdr-app --bin herdr-app launch_profile_shared_restart_proof -- --ignored --nocapture
        if ($LASTEXITCODE) { throw "Real shared writer failed ($mode)." }
    }
    Assert-OutsideGit $path
    if ($StorePathGuard) { & $StorePathGuard -Path $path }
    $env:HERDR_PROFILE_PROOF_MODE = 'read'
    $reopened = & cargo test --locked -p herdr-app --bin herdr-app launch_profile_shared_restart_proof -- --ignored --nocapture 2>&1
    if ($LASTEXITCODE) { throw "Fresh-process shared read failed: $reopened" }
    $actual = [regex]::Match(($reopened -join "`n"), 'PROFILE_PAYLOAD=([^\r\n]+)')
    if (-not $actual.Success) { throw 'Fresh-process reader did not report the payload.' }
    $actual.Groups[1].Value | & node scripts\launch-profile-payload.js --verify
    if ($LASTEXITCODE) { throw 'Reopened profile operations failed.' }
    $after = (git status --porcelain) -join "`n"
    if ($before -cne $after) { throw 'Git state changed during persistence proof.' }
    Write-Output 'Real app_dir/shared writer restart proof passed; Git state unchanged.'
} finally {
    $env:HERDR_APP_HOME = $oldHome
    Remove-Item Env:\HERDR_PROFILE_PROOF_MODE, Env:\HERDR_PROFILE_VERIFIED_PATH, Env:\HERDR_PROFILE_PROOF_PAYLOAD -ErrorAction SilentlyContinue
}
