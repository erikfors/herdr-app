# Checks that the desktop launcher and its SSH entry (distribution\launch-profile.ps1
# -Connect) open one named herdr-core session the same way in either order: the same
# core, layout document, terminal IDs, config and core binary, from the profile's
# existing state. A plain client that starts the session first (a phone running
# `hc connect --session`) gets a core of its own; both entries must refuse it out loud
# and leave its folder alone. An unrelated session must keep its own core.
#
# Opt-in: it runs copies of the herdr-core in -Core (for example
# "$env:LOCALAPPDATA\Programs\herdr-core") in a scratch Windows profile with disposable
# session names, so it never reaches a running core. Exit code 0 when everything holds.
param(
    [Parameter(Mandatory)][string]$Core,
    [string]$Launcher
)
$ErrorActionPreference = 'Stop'
if (-not $Launcher) { $Launcher = Join-Path $PSScriptRoot '..\distribution\launch-profile.ps1' }
$Core = [IO.Path]::GetFullPath($Core)
$version = & (Join-Path $Core 'hc.exe') --version
if ($LASTEXITCODE -or $version -notmatch '^hc ') { throw "No herdr-core in $Core" }
$Launcher = (Resolve-Path $Launcher).Path
$run = [guid]::NewGuid().ToString('N').Substring(0, 8)
$scratch = Join-Path $env:LOCALAPPDATA "Temp\hcs\$run"
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$script:failed = @()

function Expect($ok, $what) {
    if ($ok) { Write-Host "  ok: $what" } else { Write-Host "  FAILED: $what" -ForegroundColor Red; $script:failed += $what }
}

function Start-Client($exe, $arguments, $environment) {
    $psi = New-Object Diagnostics.ProcessStartInfo $exe, $arguments
    $psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $psi.EnvironmentVariables.Clear()
    foreach ($kv in $environment.GetEnumerator()) { $psi.EnvironmentVariables[$kv.Key] = [string]$kv.Value }
    [pscustomobject]@{ Process = [Diagnostics.Process]::Start($psi); Next = 0 }
}

function Invoke-Rpc($client, $method, $params = @{}) {
    $request = @{ jsonrpc = '2.0'; id = $client.Next++; method = $method; params = $params } | ConvertTo-Json -Compress -Depth 10
    $client.Process.StandardInput.WriteLine($request)
    $reply = $client.Process.StandardOutput.ReadLineAsync()
    if (-not $reply.Wait(30000)) { throw "$method did not answer" }
    if ($null -eq $reply.Result) { throw "$method got no reply: $($client.Process.StandardError.ReadToEnd())" }
    $reply = $reply.Result | ConvertFrom-Json
    if ($reply.error) { throw "$method failed: $($reply.error | ConvertTo-Json -Compress)" }
    $reply.result
}

function Close-Client($client) {
    $client.Process.StandardInput.Close()
    [void]$client.Process.WaitForExit(10000)
}

function Get-View($client) {
    $core = (Invoke-Rpc $client 'hello').core.id
    $doc = Invoke-Rpc $client 'doc.get' @{ name = 'herdr-app' }
    $terminals = @((Invoke-Rpc $client 'terminal.list').terminals | ForEach-Object { $_.address }) -join ','
    "core $core, layout v$($doc.version) $($doc.value | ConvertTo-Json -Compress -Depth 10), terminals [$terminals]"
}

# Which config.toml the core read: a terminal without a command runs its configured shell.
function Get-ConfigUsed($client) {
    $terminal = Invoke-Rpc $client 'terminal.run' @{}
    $got = Invoke-Rpc $client 'terminal.get' @{ terminal = $terminal.address }
    $null = Invoke-Rpc $client 'terminal.kill' @{ terminal = $terminal.address }
    $argv = (@($got.argv) + @($got.terminal.argv)) -join ' '
    if ($argv -match 'profile-config') { 'profile' } elseif ($argv -match 'default-config') { 'default' } else { "unknown: $argv" }
}

function Get-Servers($root) {
    Get-CimInstance Win32_Process | Where-Object {
        $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, 'OrdinalIgnoreCase') -and $_.CommandLine -match ' serve'
    }
}

function Stop-Leftovers($root) {
    foreach ($p in Get-CimInstance Win32_Process) {
        if (($p.ExecutablePath -and $p.ExecutablePath.StartsWith($root, 'OrdinalIgnoreCase')) -or ($p.CommandLine -and $p.CommandLine.Contains($root))) {
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        }
    }
}

function Stop-Session($m, $client) {
    $null = Invoke-Rpc $client 'server.stop'
    Close-Client $client
    $deadline = (Get-Date).AddSeconds(15)
    while (@(Get-Servers $m.Root).Count) {
        if ((Get-Date) -gt $deadline) { throw 'The session core did not stop' }
        Start-Sleep -Milliseconds 100
    }
}

# A scratch Windows profile: an installed core, a launch profile with its own core and
# config, a different default config, and the launcher as the installer places it.
function New-Machine($name) {
    $root = Join-Path $scratch $name
    $home_ = Join-Path $root 'home'
    $m = [pscustomobject]@{
        Root = $root; Home = $home_; Session = "check-startup-$run-$name"
        Installed = Join-Path $home_ 'AppData\Local\Programs\herdr-core'
        Profile = Join-Path $home_ 'AppData\Local\HerdrConversations'
        Launcher = Join-Path $root 'install\launch-profile.ps1'
    }
    foreach ($dir in "$home_\AppData\Roaming\herdr-core", $m.Installed, "$($m.Profile)\app", "$($m.Profile)\core", "$($m.Profile)\config\herdr-core", "$root\install") {
        New-Item -ItemType Directory -Force $dir | Out-Null
    }
    Copy-Item -Recurse "$Core\*" $m.Installed
    Copy-Item -Recurse "$Core\*" "$($m.Profile)\core"
    Copy-Item $Launcher $m.Launcher
    Set-Content -Encoding ascii "$($m.Profile)\config\herdr-core\config.toml" "shell = ['cmd.exe', '/d', '/k', 'rem $root profile-config']"
    Set-Content -Encoding ascii "$home_\AppData\Roaming\herdr-core\config.toml" "shell = ['cmd.exe', '/d', '/k', 'rem $root default-config']"
    $base = @{}
    foreach ($kv in [Environment]::GetEnvironmentVariables().GetEnumerator()) {
        if ($kv.Key -notmatch '^(HC_|HERDR_|XDG_)') { $base[$kv.Key] = $kv.Value }
    }
    $base.USERPROFILE = $home_; $base.APPDATA = "$home_\AppData\Roaming"; $base.LOCALAPPDATA = "$home_\AppData\Local"
    $base.Remove('HOME')
    $base.Path = "$($m.Installed);" + (($base.Path -split ';' | Where-Object { $_ -and $_ -notmatch 'herdr-core' }) -join ';')
    $m | Add-Member DesktopEnv $base.Clone()
    $base.SSH_CLIENT = '192.0.2.10 50022 22'
    $base.SSH_CONNECTION = '192.0.2.10 50022 192.0.2.20 22'
    $m | Add-Member SshEnv $base
    $m
}

# The real launcher, with its final Start-Process recording the environment the app gets
# instead of opening a window.
function Invoke-Desktop($m) {
    $captured = Join-Path $m.Root 'desktop-env.json'
    Remove-Item $captured -ErrorAction SilentlyContinue
    $driver = Join-Path $m.Root 'desktop.ps1'
    Set-Content -Encoding utf8 $driver @"
function Start-Process { [Environment]::GetEnvironmentVariables() | ConvertTo-Json | Set-Content -Encoding utf8 '$captured' }
& '$($m.Launcher)' -ProfileRoot '$($m.Profile)' -Session '$($m.Session)'
exit `$LASTEXITCODE
"@
    $launch = Start-Client $powershell "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$driver`"" $m.DesktopEnv
    $launch.Process.StandardInput.Close()
    $errors = $launch.Process.StandardError.ReadToEnd()
    $launch.Process.WaitForExit()
    $environment = $null
    if (Test-Path $captured) {
        $environment = @{}
        (Get-Content $captured -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $environment[$_.Name] = $_.Value }
    }
    [pscustomobject]@{ ExitCode = $launch.Process.ExitCode; Errors = $errors.Trim(); Env = $environment }
}

# What the app does with that environment: connect through the core in HERDR_CORE_DIRS.
function Open-Desktop($m) {
    $launch = Invoke-Desktop $m
    if ($launch.ExitCode -or -not $launch.Env) { throw "The launcher refused: $($launch.Errors)" }
    Start-Client (Join-Path $launch.Env.HERDR_CORE_DIRS 'herdr-core.exe') 'connect' $launch.Env
}

function Open-Entry($m) {
    Start-Client $powershell "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$($m.Launcher)`" -ProfileRoot `"$($m.Profile)`" -Session $($m.Session) -Connect" $m.SshEnv
}

function Open-Plain($m, $session = $m.Session) {
    Start-Client (Join-Path $m.Installed 'hc.exe') "connect --session $session" $m.SshEnv
}

# The desktop's existing session: a kept terminal and a saved layout, then a reboot.
function Initialize-Desktop($m) {
    $seed = Open-Desktop $m
    $null = Invoke-Rpc $seed 'hello'
    $sleep = "Start-Sleep 600 # $($m.Root)"
    $terminal = Invoke-Rpc $seed 'terminal.run' @{ argv = @($powershell, '-NoProfile', '-Command', $sleep); keep = $true }
    $null = Invoke-Rpc $seed 'doc.set' @{ name = 'herdr-app'; version = 0; value = @{ spaces = @(@{ name = 'fictional'; terminal = $terminal.address }) } }
    $view = Get-View $seed
    Stop-Session $m $seed
    $view
}

function Test-Order($name, $first, $second) {
    Write-Host "${name}:"
    $m = New-Machine $name
    try {
        $expected = Initialize-Desktop $m
        Write-Host "  the desktop saved $expected"
        $a = & $first $m
        $b = & $second $m
        $views = @(Get-View $a; Get-View $b)
        $servers = @(Get-Servers $m.Root)
        Close-Client $a; Close-Client $b
        $a = & $first $m; $b = & $second $m
        $views += @(Get-View $a; Get-View $b)
        Expect (@($views | Where-Object { $_ -ne $expected }).Count -eq 0) "both clients see the desktop's core, layout and terminals, before and after reconnecting"
        Expect ($servers.Count -eq 1 -and $servers[0].ExecutablePath -eq "$($m.Profile)\core\herdr-core.exe") "one server, running the profile's core"
        Expect ((Get-ConfigUsed $a) -eq 'profile') "the core reads the profile's config.toml"
        $null = Invoke-Rpc $a 'server.stop'
    } catch {
        Expect $false "the $name run finished: $_"
    } finally {
        Start-Sleep -Seconds 1
        Stop-Leftovers $m.Root
    }
}

function Test-PlainFirst {
    Write-Host 'plain-client-first:'
    $m = New-Machine 'plain'
    try {
        $expected = Initialize-Desktop $m
        Write-Host "  the desktop saved $expected"
        $plain = Open-Plain $m
        $foreign = Get-View $plain
        Write-Host "  a plain client that starts the session sees $foreign"
        Expect (-not $foreign.StartsWith(($expected -split ',')[0])) 'a plain client that starts first gets a core of its own'
        Expect ((Get-ConfigUsed $plain) -eq 'default') "that core reads the default config.toml, not the profile's"

        $launch = Invoke-Desktop $m
        Write-Host "  the desktop launcher said: $($launch.Errors)"
        Expect ($launch.ExitCode -ne 0 -and -not $launch.Env -and $launch.Errors -match $m.Session) 'the desktop launcher refuses that core and does not open the app'
        $entry = Open-Entry $m
        $entry.Process.StandardInput.Close()
        $said = $entry.Process.StandardError.ReadToEnd()
        $entry.Process.WaitForExit()
        Write-Host "  the SSH entry said: $($said.Trim())"
        $kind = try { ($said | ConvertFrom-Json).error.kind } catch { $null }
        Expect ($entry.Process.ExitCode -ne 0 -and $kind -eq 'profile_mismatch') 'the SSH entry refuses that core with an error'

        $defaultState = Join-Path $m.Home "AppData\Local\herdr-core\$($m.Session)"
        $foreignId = (Get-Content -Raw "$defaultState\core.json" | ConvertFrom-Json).id
        Stop-Session $m $plain
        $entry = Open-Entry $m
        $desktop = Open-Desktop $m
        $views = @(Get-View $entry; Get-View $desktop)
        $joined = Open-Plain $m
        $views += Get-View $joined
        Expect (@($views | Where-Object { $_ -ne $expected }).Count -eq 0) "after that core stops, the entry, the desktop and a joining plain client see the desktop's session"
        Expect ((Get-ConfigUsed $entry) -eq 'profile') "the restarted core reads the profile's config.toml"
        $folder = Get-Item -LiteralPath $defaultState -Force
        Expect (-not ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -and (Get-Content -Raw "$defaultState\core.json" | ConvertFrom-Json).id -eq $foreignId) "the plain client's own folder is left as it was"

        $other = Open-Plain $m "$($m.Session)-other"
        $otherView = Get-View $other
        Write-Host "  an unrelated session sees $otherView"
        Expect (-not $otherView.StartsWith(($expected -split ',')[0]) -and $otherView -match 'layout v0 (null)?, terminals \[\]$') 'an unrelated session keeps its own core and state'
        Expect ((Get-ConfigUsed $other) -eq 'default') 'an unrelated session reads the default config.toml'
        $links = @(Get-ChildItem (Join-Path $m.Home 'AppData\Local\herdr-core') -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })
        Expect ($links.Count -eq 0) "nothing links herdr-core's default folders"
        $null = Invoke-Rpc $other 'server.stop'
        $null = Invoke-Rpc $entry 'server.stop'
    } catch {
        Expect $false "the plain-client-first run finished: $_"
    } finally {
        Start-Sleep -Seconds 1
        Stop-Leftovers $m.Root
    }
}

try {
    Test-Order 'desktop-first' ${function:Open-Desktop} ${function:Open-Entry}
    Test-Order 'entry-first' ${function:Open-Entry} ${function:Open-Desktop}
    Test-PlainFirst
} finally {
    Start-Sleep -Seconds 1
    Stop-Leftovers $scratch
    Remove-Item -Recurse -Force $scratch -ErrorAction SilentlyContinue
}
if ($script:failed) {
    Write-Host "check-session-startup: $($script:failed.Count) failed ($version)" -ForegroundColor Red
    exit 1
}
Write-Host "check-session-startup: the desktop and its SSH entry share the session in either order ($version)" -ForegroundColor Green
