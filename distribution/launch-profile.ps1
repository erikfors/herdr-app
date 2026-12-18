param(
    [Parameter(Mandatory)][string]$ProfileRoot,
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Session
)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($ProfileRoot)
if (-not (Test-Path -LiteralPath (Join-Path $root 'app') -PathType Container)) {
    throw "The Herdr profile is missing: $root"
}
$env:HERDR_APP_HOME = Join-Path $root 'app'
$env:XDG_STATE_HOME = Join-Path $root 'state'
$env:XDG_CONFIG_HOME = Join-Path $root 'config'
$env:HERDR_CORE_DIRS = Join-Path $root 'core'
$env:Path = "$env:HERDR_CORE_DIRS;$env:Path"
$env:HC_SESSION = $Session
foreach ($name in @('HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'HC_SCOPE')) {
    Remove-Item "Env:$name" -ErrorAction SilentlyContinue
}
$env:HERDR_APP_NO_UPDATE = '1'
Start-Process -FilePath (Join-Path $PSScriptRoot 'herdr-app.exe') -WorkingDirectory $env:USERPROFILE
