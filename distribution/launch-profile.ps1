param(
    [Parameter(Mandatory)][string]$ProfileRoot,
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Session,
    # Speak the core protocol on stdin and stdout instead of opening the window. SSH
    # clients run this, so the session starts with this profile from either side.
    [switch]$Connect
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
if ($Session -eq 'erik-conversations' -and $env:COPILOT_HOME -and
    $env:COPILOT_HOME.TrimEnd('\') -eq (Join-Path $env:USERPROFILE '.copilot-factory')) {
    foreach ($name in @('COPILOT_HOME', 'COPILOT_AGENT_SESSION_ID', 'COPILOT_SKILLS_DIRS', 'SKILL_CHAR_BUDGET')) {
        Remove-Item "Env:$name" -ErrorAction SilentlyContinue
    }
}

function Stop-Launch($kind, $message, $hint) {
    if ($Connect) {
        [Console]::Error.WriteLine((@{ error = @{ kind = $kind; message = $message; hint = $hint } } | ConvertTo-Json -Compress))
    } elseif ([Console]::IsErrorRedirected) {
        [Console]::Error.WriteLine("$message $hint")
    } else {
        $null = (New-Object -ComObject WScript.Shell).Popup("$message`n`n$hint", 0, 'Herdr', 0x30)
    }
    exit 1
}

function Get-Output($program, $arguments) {
    $psi = New-Object Diagnostics.ProcessStartInfo $program, $arguments
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $p = [Diagnostics.Process]::Start($psi)
    $out = $p.StandardOutput.ReadToEndAsync()
    $null = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit(10000)) { $p.Kill(); return }
    if ($p.ExitCode -eq 0) { $out.Result }
}

# The core the app would run: settings.json's `core`, else this profile's core folder.
# A profile whose core runs in WSL has no Windows core here.
$choices = try { Get-Content -Raw -LiteralPath (Join-Path $env:HERDR_APP_HOME 'settings.json') | ConvertFrom-Json } catch { $null }
$candidates = @()
if (-not "$($choices.wsl)".Trim()) {
    if ($choices.core) { $candidates += "$($choices.core)" -replace '^~/', "$env:USERPROFILE\" }
    $candidates += (Join-Path $env:HERDR_CORE_DIRS 'herdr-core.exe'), (Join-Path $env:HERDR_CORE_DIRS 'hc.exe')
}
$core = $candidates | Where-Object { (Test-Path -LiteralPath $_ -PathType Leaf) -and ((Get-Output $_ '--version') -match '^hc ') } | Select-Object -First 1

# A client without this profile, such as a phone running `hc connect --session`, starts the
# session from herdr-core's default folders, with its own state and config. Never join it.
if ($core) {
    $status = Get-Output $core 'server status --json'
    $running = if ($status) { ($status | ConvertFrom-Json).core.id }
    $identity = Join-Path $env:XDG_STATE_HOME "herdr-core\$Session\core.json"
    $mine = if (Test-Path -LiteralPath $identity) { (Get-Content -Raw -LiteralPath $identity | ConvertFrom-Json).id }
    if ($running -and $running -ne $mine) {
        Stop-Launch 'profile_mismatch' "The $Session core was started without this Herdr profile, so it has its own state and config." "Stop it (hc server stop, with HC_SESSION=$Session), then open Herdr or connect again."
    }
}

if ($Connect) {
    if (-not $core) {
        Stop-Launch 'not_installed' "This Herdr profile has no Windows herdr-core." "Put one in $env:HERDR_CORE_DIRS."
    }
    $psi = New-Object Diagnostics.ProcessStartInfo $core, 'connect'
    $psi.UseShellExecute = $false
    $client = [Diagnostics.Process]::Start($psi)
    $client.WaitForExit()
    exit $client.ExitCode
}
Start-Process -FilePath (Join-Path $PSScriptRoot 'herdr-app.exe') -WorkingDirectory $env:USERPROFILE
