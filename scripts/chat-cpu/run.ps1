#requires -Version 7.0
param(
    [string]$App = "$PSScriptRoot\..\..\target\release\herdr-app.exe",
    [switch]$SecondMonitor,
    [string[]]$ExcludeProcess = @(),
    [ValidateSet('Smoke', 'Measure', 'Profile')][string]$Mode = 'Smoke',
    [ValidateRange(1, 100)][int]$FirstRound = 1,
    [ValidateSet('one', 'classic', 'current')][string]$StartAt = 'one',
    [ValidateRange(1, 100)][int]$Rounds = 5,
    [ValidateRange(20, 60)][int]$Seconds = 24
)
$ErrorActionPreference = 'Stop'
$app = (Resolve-Path $App).Path
$core = (Get-Command hc.exe).Source
$shell = (Get-Process -Id $PID).Path
$fixture = "$PSScriptRoot\chat.ps1"
$badgeBase = '1de72cade985bb4652f151de820dd7c911244a99'
$modPath = 'mods/erik-conversations/main.js'
$old = (git -C $PSScriptRoot show "${badgeBase}:defaults/$modPath") -join "`n"
$signal = '(?s)function signal\(.*?(?=function attention\()'
if ($LASTEXITCODE -or $old -notmatch $signal) { throw 'Missing pre-#88 signal()' }
$classic = $Matches[0]
$results = (New-Item -ItemType Directory -Path "$PSScriptRoot\..\..\target\cpu-$([guid]::NewGuid().ToString('N'))").FullName
Write-Host "Evidence in $results"
if ($Mode -ne 'Measure') { $Rounds = 1 }
$duration = if ($Mode -eq 'Smoke') { 3 } else { $Seconds }
$load = [Diagnostics.PerformanceCounter]::new('Processor','% Processor Time','_Total')
$queue = [Diagnostics.PerformanceCounter]::new('System','Processor Queue Length')
$excluded = @('cargo','rustc','rustdoc','link','cl','zig','just','msbuild','ninja','bun','vstest.console') + $ExcludeProcess
if ($SecondMonitor) { . "$PSScriptRoot\display.ps1" }

function Invoke-Json($Exe, [string[]]$Arguments) {
    # A Windows GUI executable needs a pipeline for PowerShell to wait for its reply.
    $text = & $Exe @Arguments | Out-String
    if ($LASTEXITCODE) { throw "$Exe $Arguments failed: $text" }
    $text | ConvertFrom-Json
}

function Wait-For($Condition, $Check) {
    for ($i = 0; $i -lt 60; $i++) {
        if ($window.HasExited) { throw "Window exited before $Condition" }
        if (& $Check) { return }
        Start-Sleep -Milliseconds 200
    }
    throw "Timed out waiting for $Condition"
}

function Get-TrialTree {
    $all = Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId
    $roles = @{ $window.Id = 'window'; ([int]$server.pid) = 'core' }
    do {
        $added = $false
        foreach ($p in $all) {
            $parent = $roles[[int]$p.ParentProcessId]
            $id = [int]$p.ProcessId
            if (!$parent -or $roles.ContainsKey($id)) { continue }
            $roles[$id] = if ($p.Name -in 'hc.exe','herdr-core.exe') { 'core' } else { 'jobs' }
            $added = $true
        }
    } while ($added)
    $roles
}

function Assert-Quiet {
    $busy = Get-Process -Name $excluded -ErrorAction SilentlyContinue
    if ($busy) { throw "Discard sample. Competing processes: $($busy.ProcessName -join ', ')" }
    # The trial itself uses PowerShell, so exclude the connection diagnostics by script name.
    $filter = "(Name='pwsh.exe' OR Name='powershell.exe') AND " +
        "(CommandLine LIKE '%diagnose-connection-helpers.ps1%' OR CommandLine LIKE '%connection-job.ps1%')"
    if (Get-CimInstance Win32_Process -Filter $filter -Property ProcessId) {
        throw 'Discard sample. Connection diagnostic running'
    }
}

function Measure-Case($Name) {
    $roles = Get-TrialTree
    foreach ($job in $jobs) {
        if ($roles[$job] -ne 'jobs') { throw "Missing terminal process $job" }
    }
    if ($Mode -eq 'Smoke') {
        if ($Name -eq 'stream') { $null = $events.stream.Set() }
        Start-Sleep -Seconds $duration
        return @{ case=$Name }
    }
    $processes = Get-Process -Id @($roles.Keys)
    Assert-Quiet
    Start-Sleep -Seconds 3
    $null = $load.NextValue()
    Start-Sleep -Seconds 3
    $ambient = $load.NextValue()
    Assert-Quiet
    if ($ambient -gt 12 -or $queue.NextValue() -gt 0) { throw "Discard sample. Host busy before sample ($ambient%)" }
    if ($SecondMonitor) { Assert-Placement }
    $before = @{}
    foreach ($p in $processes) { $before[$p.Id] = $p.TotalProcessorTime.Ticks }
    $start = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $clock = [Diagnostics.Stopwatch]::StartNew()
    if ($Name -eq 'stream') { $null = $events.stream.Set() }
    $loads = while ($clock.Elapsed.TotalSeconds -lt $duration) {
        Start-Sleep -Milliseconds 1000
        Assert-Quiet
        if ($SecondMonitor) { Assert-Placement }
        if ($queue.NextValue() -gt 1) { throw 'Discard sample. Processor queue busy' }
        $load.NextValue()
    }
    $elapsed = $clock.Elapsed.TotalSeconds
    $end = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($Name -eq 'stream' -and !$events.written.WaitOne(0)) { throw 'Incomplete stream during sample' }
    $cpu = foreach ($p in $processes) {
        $p.Refresh()
        if ($p.HasExited) { throw "PID $($p.Id) exited" }
        [ordered]@{ role=$roles[$p.Id]; name=$p.ProcessName; pid=$p.Id
            ms=($p.TotalProcessorTime.Ticks - $before[$p.Id]) / 10000 }
    }
    if (Compare-Object @($roles.Keys) @((Get-TrialTree).Keys)) { throw 'Process tree changed' }
    $busy = $loads | Measure-Object -Average -Maximum
    if ($busy.Average -gt 12 -or $busy.Maximum -gt 15) { throw "Discard sample. Host CPU: $loads" }
    $record = [ordered]@{ case=$Name; side=$side; round=$round; startMs=$start; endMs=$end; elapsed=$elapsed }
    if ($Mode -eq 'Measure') { $record.cpu = $cpu }
    $record.hostPercent = $loads
    $record.ambientPercent = $ambient
    $record
}

function Read-Probe {
    # The window atomically replaces shared.json while the reader polls it.
    $file = [IO.File]::Open("$homeDir\shared.json", 'Open', 'Read', 'ReadWrite, Delete')
    $reader = [IO.StreamReader]::new($file)
    try { ($reader.ReadToEnd() | ConvertFrom-Json).trial } finally { $reader.Dispose() }
}

function Confirm-Window($Name, $States, $Lines) {
    Wait-For $Name {
        $tabs = (Invoke-Json $app ls).spaces.tabs
        $chats = @($tabs | Where-Object name -like 'Chat *' | Sort-Object name)
        $tabs.Count -eq ($count + 1) -and $chats.Count -eq $count -and $chats[-1].active -and
            ($chats.terminals.status -join ',') -eq ($States -join ',') -and
            @($chats.terminals | Where-Object app -eq trial).Count -eq $count
    }
    $status = Invoke-Json $app status
    if ($status.layout -ne 'erik-conversations' -or $status.errors -or $status.overlays) {
        throw "Unexpected window: $($status | ConvertTo-Json -Depth 5)"
    }
    $null = Invoke-Json $app @('do',"erik-conversations.probe-$Name")
    Wait-For "window rows for $Name" {
        $read = Read-Probe
        $read.name -eq $Name -and $read.side -eq $side
    }
    $read = Read-Probe
    $expected = @("ready $token") + @(for ($i = 1; $i -le $Lines; $i++) { "reply $token $i" })
    if (($read.rows -join '|') -ne ($expected -join '|')) { throw "Wrong terminal rows in $Name" }
    & $app shot "$dir\$Name.png" | Out-Null
    if ($LASTEXITCODE) { throw "Window shot failed for $Name" }
    @{ status=$status; tabs=(Invoke-Json $app ls).spaces.tabs; probe=$read } |
        ConvertTo-Json -Depth 9 | Set-Content "$dir\$Name.json"
}

function Invoke-Trial([string]$Side, [int]$Count) {
    $dir = (New-Item -Type Directory "$results\$round-$side-$count-$attempt").FullName
    $token = 'cpu' + [guid]::NewGuid().ToString('N').Substring(0,16)
    $scratch = (New-Item -Type Directory "$env:TEMP\$token").FullName
    Write-Host "$round $side $count in $scratch"
    $env:HC_SESSION = $env:HERDR_APP_ID = $token
    $env:HOME = $env:USERPROFILE = $scratch
    $env:XDG_CONFIG_HOME = "$scratch\config"
    $env:XDG_STATE_HOME = "$scratch\state"
    $env:HERDR_APP_HOME = $homeDir = (New-Item -Type Directory "$scratch\app").FullName
    $env:HERDR_CORE_DIRS = Split-Path $core
    $env:HERDR_APP_NO_SOUND = $env:POWERSHELL_TELEMETRY_OPTOUT = '1'
    Set-Content "$homeDir\shared.json" '{"frame.welcomed":true}'
    if ($SecondMonitor) { $place | ConvertTo-Json | Set-Content "$homeDir\window.json" }
    @{core=$core} | ConvertTo-Json | Set-Content "$homeDir\settings.json"
    $config = New-Item -Type Directory "$env:XDG_CONFIG_HOME\herdr-core"
    Set-Content "$config\config.toml" 'shell = ["cmd.exe", "/d", "/q"]'
    $events = @{}
    foreach ($name in 'active','stream','written','finish','close') {
        $events[$name] = [Threading.EventWaitHandle]::new($false, 'ManualReset', "$token-$name")
    }
    $server = $window = $null
    try {
        $fresh = Invoke-Json $core @('server','start','--json')
        if ($fresh.live -or $fresh.finished -or !$fresh.pid) { throw 'Expected a fresh server' }
        $server = $fresh
        $info = [Diagnostics.ProcessStartInfo]::new($app)
        $info.WorkingDirectory = $scratch
        $info.UseShellExecute = $false
        $info.RedirectStandardError = $true
        $window = [Diagnostics.Process]::Start($info)
        $stderr = $window.StandardError.ReadToEndAsync()
        Wait-For 'scratch socket' { Test-Path "$homeDir\herdr-app.sock" }
        if ($SecondMonitor) {
            Wait-For 'owned window' { $window.Refresh(); $window.MainWindowHandle -ne 0 }
            $placement = Get-Placement
            Write-Host "Verified $placement"
        }
        $main = "$homeDir\$modPath"
        $source = [IO.File]::ReadAllText($main)
        $shipped = (Get-FileHash $main).Hash
        if ($source -notmatch $signal -or !$Matches[0].Contains('working-cell.svg')) { throw 'Missing SVG signal()' }
        if ($side -eq 'classic') { $source = $source.Replace($Matches[0], $classic) }
        $probe = @'
  command(command, cx) {
    if (command.startsWith("probe-")) {
      const address = panes().find(p => p.tab === spaces().find(s => s.active).tabs.find(t => t.active).id).terminal;
      const rows = [];
      let page;
      for (let from = 0; !page || from < page.total; from += 128) {
        page = terminalRows(address, from, 128);
        for (const row of page.rows) {
          const line = row.cells.map(c => c.text).join("").trim();
          if (line) rows.push(line);
        }
      }
      return setShared("trial", { side: "SIDE", name: command.slice(6), rows });
    }
'@
        $source = "import { terminalRows } from `"herdr`";`n" + $source.Replace('  command(command, cx) {', $probe.Replace('SIDE',$side))
        [IO.File]::WriteAllText($main, $source)
        & $app check (Split-Path $main) | Out-Null
        if ($LASTEXITCODE) { throw 'Mod check failed' }
        $null = Invoke-Json $app @('do','layout.switch','--name','erik-conversations')
        # tab.new wraps argv in an interactive PowerShell that may load a real profile.
        $run = @('run','--bg','--json','--cwd',$scratch,'--label','herdr.space=trial','--label')
        $null = Invoke-Json $core ($run + @('herdr.tab=base','--',$env:ComSpec,'/d','/q'))
        Wait-For 'base terminal' { (Invoke-Json $app ls).spaces.tabs.name -eq 'Terminal' }
        $lines = if ($count -eq 1) { ($duration - 1) * 10 } else { 0 }
        $states = @(for ($i = 1; $i -le $count; $i++) {
            if ($count -gt 1 -and $i -eq $count) { 'blocked' } else { 'working' }
        })
        foreach ($i in 1..$count) {
            $argv = @($shell,'-NoProfile','-NonInteractive','-File',$fixture,$token,$states[$i-1],"$lines")
            $null = Invoke-Json $core ($run + @("herdr.tab=chat$i",'--') + $argv)
        }
        Wait-For 'chat adoption' { (Invoke-Json $app ls).spaces.tabs.Count -eq ($count + 1) }
        foreach ($i in 1..$count) {
            $null = Invoke-Json $app @('do','tab.rename','--id',"chat$i",'--name',"Chat $i")
        }
        $null = Invoke-Json $app @('do','tab.select','--id',"chat$count")
        $idle = @('idle') * $count
        Confirm-Window ready $idle 0
        $jobs = foreach ($terminal in (Invoke-Json $app ls).spaces.tabs.terminals) {
            [int](Invoke-Json $core @('get',$terminal.terminal,'--json')).pid
        }
        $samples = @(Measure-Case "idle$count")
        Confirm-Window idle $idle 0
        $null = $events.active.Set()
        Confirm-Window active $states 0
        $case = if ($count -eq 1) { 'stream' } else { 'badges' }
        $samples += Measure-Case $case
        Confirm-Window $case $states $lines
        if ($lines) {
            $null = $events.finish.Set()
            Confirm-Window finish $idle $lines
        }
        $result = @{ mode=$Mode; session=$token; coreVersion=$server.version; app=$app; exeHash=(Get-FileHash $app).Hash
            coreHash=(Get-FileHash $core).Hash; shippedMain=$shipped; trialMain=(Get-FileHash $main).Hash
            side=$side; samples=$samples }
        if ($SecondMonitor) {
            Assert-Placement
            $result.placement = $placement
        }
    } finally {
        if ($window -and !$window.HasExited) {
            & $app do app.quit | Out-Null
            if (!$window.WaitForExit(5000)) { $window.Kill() }
        }
        if ($server.pid) {
            $current = Invoke-Json $core @('server','status','--json')
            if ($current.pid -ne $server.pid) { throw 'Scratch server identity changed' }
            $null = Invoke-Json $core @('server','stop','--json')
        }
        foreach ($e in $events.Values) { $e.Dispose() }
        if ($window) { $stderr.GetAwaiter().GetResult() | Set-Content "$dir\stderr.log" }
    }
    $trace = @(Select-String -Path "$dir\stderr.log" -Pattern 'cpu91 (\d+) (\w+)')
    if (($Mode -eq 'Profile') -ne ($trace.Count -gt 0)) { throw 'Unexpected or missing paint trace' }
    if ($Mode -eq 'Profile') {
        foreach ($sample in $samples) {
            $sample.counts = @{}
            foreach ($line in $trace) {
                $time = [long]$line.Matches[0].Groups[1].Value
                if ($time -ge $sample.startMs -and $time -lt $sample.endMs) {
                    $sample.counts[$line.Matches[0].Groups[2].Value]++
                }
            }
        }
    }
    $result | ConvertTo-Json -Depth 8 | Set-Content "$dir\result.json"
    Write-Host "Verified $dir"
}

$variables = '^(HC_|HERDR_|HOME$|USERPROFILE$|XDG_CONFIG_HOME$|XDG_STATE_HOME$|POWERSHELL_TELEMETRY_OPTOUT$)'
$restore = Get-ChildItem Env: | Where-Object Name -Match $variables
try {
    Get-ChildItem Env: | Where-Object Name -Match '^(HC_|HERDR_)' | ForEach-Object { Remove-Item "Env:$($_.Name)" }
    for ($round = $FirstRound; $round -lt $FirstRound + $Rounds; $round++) {
        $order = if ($round % 2) { 'classic','current' } else { 'current','classic' }
        foreach ($trial in 'one',$order[0],$order[1]) {
            if ($StartAt -ne 'one' -and $trial -ne $StartAt) { continue }
            $StartAt = 'one'
            for ($attempt = 1; $attempt -le 3; $attempt++) {
                if ($Mode -ne 'Smoke') { Assert-Quiet }
                try {
                    if ($trial -eq 'one') { Invoke-Trial current 1 } else { Invoke-Trial $trial 5 }
                    break
                } catch {
                    if ($attempt -eq 3 -or $_.Exception.Message -notlike 'Discard sample.*') { throw }
                    Write-Warning $_.Exception.Message
                    Start-Sleep -Seconds 10
                }
            }
        }
    }
} finally {
    $load.Dispose()
    $queue.Dispose()
    Get-ChildItem Env: | Where-Object Name -Match $variables | ForEach-Object { Remove-Item "Env:$($_.Name)" }
    foreach ($v in $restore) { Set-Item "Env:$($v.Name)" $v.Value }
}
