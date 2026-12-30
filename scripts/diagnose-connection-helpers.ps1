# Diagnoses what is left running when herdr-core gives up on an SSH connection on Windows
# (#75). It runs copies of the herdr-core in -Core (for example
# "$env:LOCALAPPDATA\Programs\herdr-core") in a scratch profile with disposable sessions,
# the real ssh.exe with a scratch config, and a ProxyCommand that waits and never connects
# anywhere. Nothing reaches a running core, the user's SSH config or the network.
#
#   wrapper   a machine reached through a PowerShell wrapper around ssh drops; the core
#             retries while ssh hangs, then the machine answers again
#   job       the same, with scripts\connection-job.ps1 dot-sourced at the wrapper's top
#   launcher  scripts\connect.ps1 runs the unmodified wrapper in a job
#   direct    `hc machine add` straight through ssh.exe, repeated while ssh hangs
#
# It reports what the timed-out attempts left running, whether the machine recovered and
# how long a server stop took, then ends everything it started. Exit code 0 when the job
# wrapper keeps at most one connection running, the machines recover and cleanup leaves
# nothing running.
param(
    [Parameter(Mandatory)][string]$Core,
    [ValidateRange(2, 8)][int]$Retries = 4
)
$ErrorActionPreference = 'Stop'
foreach ($name in [Environment]::GetEnvironmentVariables().Keys) {
    if ($name -match '^(HC_|HERDR_|XDG_)') { Remove-Item "Env:$name" }
}
$Core = [IO.Path]::GetFullPath($Core)
$job = Join-Path $PSScriptRoot 'connection-job.ps1'
$ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$run = [guid]::NewGuid().ToString('N').Substring(0, 8)
$scratch = Join-Path $env:LOCALAPPDATA "Temp\hcd\$run"
$home_ = Join-Path $scratch 'home'
New-Item -ItemType Directory -Force "$home_\AppData\Roaming", "$home_\AppData\Local" | Out-Null
$version = (& (Join-Path $Core 'hc.exe') --version).Trim()
$env:USERPROFILE = $home_; $env:APPDATA = "$home_\AppData\Roaming"; $env:LOCALAPPDATA = "$home_\AppData\Local"
$env:XDG_STATE_HOME = "$home_\state"; $env:XDG_CONFIG_HOME = "$home_\config"
$script:failed = @()

function Expect($ok, $what) {
    if ($ok) { Write-Host "  ok: $what" } else { Write-Host "  FAILED: $what" -ForegroundColor Red; $script:failed += $what }
}

function Invoke-Hc($s, [string[]]$arguments, [int]$seconds = 60) {
    $quoted = $arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }
    $psi = New-Object Diagnostics.ProcessStartInfo $s.Hc, ($quoted -join ' ')
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $p = [Diagnostics.Process]::Start($psi)
    $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
    $done = $p.WaitForExit($seconds * 1000)
    [pscustomobject]@{ Done = $done; Process = $p; Clock = $clock; Text = $(if ($done) { ($out.Result + $err.Result).Trim() }) }
}

# Everything a scenario starts runs from, or names, its own folder.
function Get-Mine($root) {
    $forward = $root -replace '\\', '/'
    @(Get-CimInstance Win32_Process | Where-Object {
        ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, 'OrdinalIgnoreCase')) -or
        ($_.CommandLine -and ($_.CommandLine.Contains($root) -or $_.CommandLine.Contains($forward)))
    })
}

function Get-Helpers($s) {
    $mine = Get-Mine $s.Root
    [pscustomobject]@{
        Ssh = @($mine | Where-Object { $_.Name -eq 'ssh.exe' }).Count
        Proxies = @($mine | Where-Object { $_.CommandLine -match 'proxy\.ps1' }).Count
    }
}

function Stop-Leftovers($root) {
    $mine = Get-Mine $root
    foreach ($p in $mine) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    $mine.Count
}

# A core copy, a ProxyCommand that logs and waits, an ssh config that uses it, and a
# connection wrapper that reaches a disposable machine core or hangs in ssh.
function New-Scenario($name) {
    $root = Join-Path $scratch $name
    New-Item -ItemType Directory -Force "$root\core" | Out-Null
    Copy-Item -Recurse "$Core\*" "$root\core"
    $s = [pscustomobject]@{ Name = $name; Root = $root; Hc = "$root\core\hc.exe"; Session = "diag-$run-$name"; Machine = "diag-$run-$name-machine" }
    Set-Content -Encoding ascii "$root\proxy.ps1" @"
Add-Content '$root\proxies.log' ('{0:o}' -f (Get-Date))
Start-Sleep -Seconds 900
"@
    $forward = $root -replace '\\', '/'
    Set-Content -Encoding ascii "$root\ssh_config" @"
Host fictional-proxy
  HostName fictional-proxy.invalid
  ProxyCommand $($powershell -replace '\\', '/') -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $forward/proxy.ps1
  BatchMode yes
  UserKnownHostsFile $forward/known_hosts
  GlobalKnownHostsFile $forward/known_hosts_global
  IdentitiesOnly yes
  IdentityFile $forward/no-key
"@
    Set-Content -Encoding ascii "$root\mode.txt" 'ok'
    Set-Content -Encoding ascii "$root\wrapper.ps1" @"
param([switch]`$Job, [Parameter(ValueFromRemainingArguments)]`$RemoteLine)
if (`$Job) { . '$job' }
if ((Get-Content '$root\mode.txt') -eq 'ok') { `$file = '$($s.Hc)'; `$arguments = 'connect --session $($s.Machine)' }
else { `$file = '$ssh'; `$arguments = '-F "$root\ssh_config" fictional-proxy' }
`$psi = New-Object Diagnostics.ProcessStartInfo `$file, `$arguments
`$psi.UseShellExecute = `$false
`$child = [Diagnostics.Process]::Start(`$psi)
`$child.WaitForExit()
exit `$child.ExitCode
"@
    $s
}

function Get-Attempts($s) { @(Get-Content "$($s.Root)\proxies.log" -ErrorAction SilentlyContinue | ForEach-Object { [datetime]$_ }) }

function Complete-Scenario($s) {
    $env:HC_SESSION = $s.Machine
    $null = Invoke-Hc $s @('server', 'stop', '--json') 30
    Start-Sleep -Seconds 1
    $ended = Stop-Leftovers $s.Root
    Start-Sleep -Seconds 1
    Write-Host "  cleanup ended $ended processes this scenario had left"
    Expect ((Get-Mine $s.Root).Count -eq 0) 'nothing this scenario started is left running'
}

function Test-Retries($name, [switch]$WithJob) {
    Write-Host "${name}:"
    $s = New-Scenario $name
    try {
        # The machine's core starts outside the wrapper, so the wrapper only talks to it.
        $env:HC_SESSION = $s.Machine
        $null = Invoke-Hc $s @('machine', 'ls', '--json')
        $machineCore = @(Get-Mine $s.Root | Where-Object { $_.CommandLine -match ' serve' })[0].ProcessId
        $env:HC_SESSION = $s.Session
        $via = "$powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$($s.Root)\wrapper.ps1`""
        if ($name -eq 'launcher') {
            $pwsh = (Get-Command pwsh.exe -CommandType Application | Select-Object -First 1).Source
            $via = "`"$pwsh`" -NoProfile -NonInteractive -File `"$PSScriptRoot\connect.ps1`" $via"
        } elseif ($WithJob) { $via += ' -Job' }
        $add = Invoke-Hc $s @('machine', 'add', '--via', $via, '--name', 'fic', '--json')
        Expect ($add.Done -and $add.Process.ExitCode -eq 0) 'the machine is added through the wrapper'
        Set-Content -Encoding ascii "$($s.Root)\mode.txt" 'hang'
        Get-Mine $s.Root | Where-Object { $_.Name -eq 'hc.exe' -and $_.CommandLine -match "connect --session $($s.Machine)" } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
        $peak = 0
        $deadline = (Get-Date).AddMinutes(6)
        while ((Get-Attempts $s).Count -lt $Retries -or (Get-Date) -lt (Get-Attempts $s)[$Retries - 1].AddSeconds(21)) {
            if ((Get-Date) -gt $deadline) { throw "the core made $((Get-Attempts $s).Count) attempts in 6 minutes" }
            $peak = [Math]::Max($peak, (Get-Helpers $s).Ssh)
            Start-Sleep -Milliseconds 1500
        }
        $attempts = Get-Attempts $s
        $gaps = for ($i = 1; $i -lt $attempts.Count; $i++) { '{0:n1}' -f ($attempts[$i] - $attempts[$i - 1]).TotalSeconds }
        $left = Get-Helpers $s
        Write-Host "  the core tried $($attempts.Count) times while ssh hung, $($gaps -join ', ') s apart; at most $peak ssh ran at once"
        Write-Host "  after $Retries attempts timed out: $($left.Ssh) ssh and $($left.Proxies) proxies running"
        if ($WithJob) {
            Expect ($peak -le 1) 'at most one ssh runs at a time'
            Expect ($left.Ssh -le 1 -and $left.Proxies -le 1) 'timed-out attempts leave nothing behind'
        }

        Set-Content -Encoding ascii "$($s.Root)\mode.txt" 'ok'
        $deadline = (Get-Date).AddSeconds(120)
        do {
            Start-Sleep -Seconds 2
            $probe = Invoke-Hc $s @('exec', '--on', 'fic', '--json', '--timeout', '10', '--', 'cmd.exe', '/d', '/c', 'echo recovered') 30
        } while ($probe.Text -notmatch 'cmVjb3ZlcmVk' -and (Get-Date) -lt $deadline)
        Expect ($probe.Text -match 'cmVjb3ZlcmVk') 'the machine recovers once it answers again'
        $after = Get-Helpers $s
        Write-Host "  after recovery: $($after.Ssh) ssh and $($after.Proxies) proxies running"
        $survived = [bool](Get-Process -Id $machineCore -ErrorAction SilentlyContinue)
        Write-Host "  the machine's own core, started outside the wrapper, still runs: $survived"
        if ($WithJob) {
            Expect ($after.Ssh -eq 0 -and $after.Proxies -eq 0) 'nothing from the failed attempts runs after recovery'
            Expect $survived "processes outside the wrapper's tree keep running"
        }

        $null = Invoke-Hc $s @('machine', 'rm', 'fic', '--json')
        Stop-DesktopCore $s -MustFinish:$WithJob
    } catch {
        Expect $false "the $name run finished: $_"
    } finally {
        Complete-Scenario $s
    }
}

# A stop that waits on leftover helpers finishes once this diagnostic ends them.
function Stop-DesktopCore($s, [switch]$MustFinish) {
    $stop = Invoke-Hc $s @('server', 'stop', '--json') 30
    if ($stop.Done) {
        Write-Host "  server stop took $([int]$stop.Clock.Elapsed.TotalMilliseconds) ms"
    } else {
        $helpers = @(Get-Mine $s.Root | Where-Object { $_.Name -eq 'ssh.exe' -or $_.CommandLine -match 'proxy\.ps1' })
        $helpers | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $finished = $stop.Process.WaitForExit(30000)
        Write-Host "  server stop was still waiting after 30 s; it finished $([int]$clock.Elapsed.TotalMilliseconds) ms after this diagnostic ended $($helpers.Count) ssh and proxy processes ($finished)"
    }
    if ($MustFinish) { Expect $stop.Done 'server stop finishes on its own' }
}

function Test-DirectAdds {
    Write-Host 'direct:'
    $s = New-Scenario 'direct'
    $env:HC_SESSION = $s.Session
    try {
        $via = "$ssh -F `"$($s.Root)\ssh_config`" fictional-proxy"
        foreach ($i in 1..2) {
            $add = Invoke-Hc $s @('machine', 'add', '--via', $via, '--name', 'direct', '--json') 60
            Start-Sleep -Seconds 2
            $left = Get-Helpers $s
            Write-Host "  add $i gave up after $('{0:n1}' -f $add.Clock.Elapsed.TotalSeconds) s; $($left.Ssh) ssh and $($left.Proxies) proxies running"
            Expect ($add.Done -and $add.Process.ExitCode -ne 0) "add $i fails while ssh hangs"
        }
        Stop-DesktopCore $s
    } catch {
        Expect $false "the direct run finished: $_"
    } finally {
        Complete-Scenario $s
    }
}

Write-Host "$version, scratch $scratch"
try {
    Test-Retries 'wrapper'
    Test-Retries 'job' -WithJob
    Test-Retries 'launcher' -WithJob
    Test-DirectAdds
} finally {
    Start-Sleep -Seconds 1
    $null = Stop-Leftovers $scratch
    Remove-Item -Recurse -Force $scratch -ErrorAction SilentlyContinue
}
if ($script:failed) {
    Write-Host "diagnose-connection-helpers: $($script:failed.Count) failed" -ForegroundColor Red
    exit 1
}
Write-Host 'diagnose-connection-helpers: done' -ForegroundColor Green
