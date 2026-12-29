# The whole check, run locally: what `just test` runs and what a branch must
# pass before its pull request merges. Hosted CI is off (see ci.yml).
#
# One build, then every test group in parallel, each in its own scratch
# folder, with a summary at the end. Logs stay in target/ci/.
#
#   just test     build what changed, then run everything
#
# Needs cargo (Rust 1.95), Bun 1.4.4, PowerShell 7 and Git for Windows.
# The screenshot harness (tests/shot_pixels.rs) opens a real window, so it is
# never run here; run it by hand with `cargo test --test shot_pixels`.
param(
    # A group that runs this long is stuck; it is stopped and fails.
    [int]$TimeoutSeconds = 600
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
Set-Location $repo
$started = Get-Date
# Run from a Git hook, Git's repository variables are set; tests that make
# their own repositories would then commit into this one.
foreach ($name in (& git rev-parse --local-env-vars)) { Remove-Item "env:$name" -ErrorAction SilentlyContinue }

function Fail($message) {
    Write-Host "ci: $message" -ForegroundColor Red
    if ($script:scratch) { Remove-Item -Recurse -Force $script:scratch -ErrorAction SilentlyContinue }
    exit 1
}

# Prerequisites. Tests that need `sh` skip without it, so a missing `sh` is
# an error here rather than a quietly smaller run.
. "$PSScriptRoot\windows-env.ps1"
if (-not (Get-Command sh -ErrorAction SilentlyContinue)) {
    $gitSh = Join-Path $env:ProgramFiles 'Git\bin'
    if (Test-Path (Join-Path $gitSh 'sh.exe')) { $env:PATH = "$env:PATH;$gitSh" }
}
foreach ($tool in 'bun', 'git', 'sh', 'pwsh', 'just') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Fail "$tool is not on PATH" }
}
$bunVersion = (& bun --version).Trim()
if ($bunVersion -ne '1.4.4') { Write-Host "ci: Bun $bunVersion, the tests expect 1.4.4" -ForegroundColor Yellow }

& bun scripts/check-fixture-parent.js
if ($LASTEXITCODE) { exit 1 }

$commit = (& git rev-parse --short HEAD).Trim()
$dirty = [bool](& git status --porcelain)
$logs = Join-Path $repo 'target\ci'
New-Item -ItemType Directory -Force $logs | Out-Null
Get-ChildItem $logs -Filter '*.log' | Remove-Item -Force

# Short scratch roots: Git dependency tests nest deep checkouts and Windows
# paths stop at 260 characters unless Git is told otherwise. Not under %TMP%,
# which may itself be a deep scratch folder.
$tempRoot = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Temp' } else { [IO.Path]::GetTempPath() }
$scratch = Join-Path $tempRoot "hci\$PID"
# Folders a killed run left behind.
Get-ChildItem (Join-Path $tempRoot 'hci') -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-1) } |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $scratch | Out-Null
$gitConfigs = [int]$env:GIT_CONFIG_COUNT
Set-Item "env:GIT_CONFIG_KEY_$gitConfigs" 'core.longpaths'
Set-Item "env:GIT_CONFIG_VALUE_$gitConfigs" 'true'
$env:GIT_CONFIG_COUNT = $gitConfigs + 1
$env:RUST_BACKTRACE = '0'
# Nothing here may open a window on the real setup.
$env:HERDR_APP_HOME = Join-Path $scratch 'app-home'

# Build once, before anything runs: the test groups then share no build lock.
$build = Join-Path $logs 'build.log'
$tests = @()
Write-Host "ci: building tests ($commit$(if ($dirty) { ', uncommitted changes' }))"
$cargoArgs = @('test', '--locked', '-p', 'herdr-app', '-p', 'herdr-shell', '--no-run', '--message-format=json-render-diagnostics')
$buildStart = Get-Date
# Cargo's progress goes to stderr, which Windows PowerShell turns into errors.
$ErrorActionPreference = 'Continue'
$json = & cargo @cargoArgs 2> $build
$ErrorActionPreference = 'Stop'
if ($LASTEXITCODE -ne 0) {
    Get-Content $build -Tail 30
    Fail "build failed, see $build"
}
$buildSeconds = ((Get-Date) - $buildStart).TotalSeconds
$app = $null
foreach ($line in $json) {
    if (-not $line.StartsWith('{')) { continue }
    $message = $line | ConvertFrom-Json
    if ($message.reason -ne 'compiler-artifact' -or -not $message.executable) { continue }
    $name = $message.target.name
    if (-not $message.profile.test) {
        if ($name -eq 'herdr-app' -and $message.target.kind -contains 'bin') { $app = $message.executable }
        continue
    }
    if ($name -eq 'shot_pixels') { continue }
    $tests += [pscustomobject]@{
        Name = if ($message.target.kind -contains 'test') { "tests/$name" } else { "$name (unit)" }
        Exe = $message.executable
        Dir = Split-Path $message.manifest_path -Parent
    }
}
if (-not $app -or -not (Test-Path -LiteralPath $app -PathType Leaf)) { Fail 'the build did not produce herdr-app.exe' }
if ($tests.Count -lt 6) { Fail "expected at least 6 test binaries, the build listed $($tests.Count)" }

# Tests that measure real time (two timings compared, or a deadline in
# milliseconds): they only mean something on a quiet machine, so they run
# after the parallel groups, alone.
$alone = @{ 'herdr_shell (unit)' = @(
    'tests::template::a_templated_panel_against_the_chain_it_replaces',
    'tests::template::what_automatic_templating_of_the_safe_helpers_would_buy',
    'engine::quickjs::standard::connect::tests::dns_resolution_is_bounded_by_the_shared_deadline',
    'engine::quickjs::standard::connect::tests::dns_resolution_consumes_the_same_deadline_as_connect',
    'engine::quickjs::standard::connect::tests::concurrent_dns_work_uses_a_small_fixed_worker_pool',
    'engine::quickjs::standard::connect::tests::queued_dns_work_observes_its_own_deadline',
    'engine::quickjs::sandbox::tests::the_interrupt_handler_stops_an_infinite_loop',
    'engine::quickjs::sandbox::tests::an_interrupt_cannot_be_swallowed_by_a_catch_block',
    'engine::quickjs::sandbox::tests::detached_host_executions_receive_independent_budgets',
    'process::tests::windows_timeout_terminates_the_job',
    'process::tests::windows_cancellation_terminates_the_job',
    'tests::benchmark::describing_a_panel_stays_inside_the_frame_budget',
    'tests::benchmark::materializing_a_snapshot_stays_inside_the_frame_budget',
    'tests::benchmark::one_recorded_call_is_priced_stage_by_stage',
    'tests::structure::one_row_against_the_panel_that_holds_it',
    'tests::structure::the_fill_path_against_the_rebuild_it_would_replace'
); 'herdr-app (unit)' = @(
    'hc::tests::calls_after_disconnect_fail_without_waiting_for_a_reply',
    'mods::lifecycle_tests::final_close_stops_waiting_at_its_deadline',
    'mods::lifecycle_tests::close_interrupts_a_synchronous_loop_at_the_shared_deadline'
) }

# Every group: a name, a program, its arguments and folder.
$powershell = (Get-Command powershell.exe).Source
$env:HERDR_CI_APP = $app
$groups = @(
    foreach ($test in $tests) {
        $skips = @($alone[$test.Name] | Where-Object { $_ } | ForEach-Object { '--skip', $_ })
        @{ Name = $test.Name; File = $test.Exe; Args = $skips; Dir = $test.Dir }
    }
    # Bun's 5 s per-test default is too tight with every group running at once.
    @{ Name = 'scripts'; File = (Get-Command bun).Source; Args = @('run', 'test:scripts', '--timeout', '30000'); Dir = $repo }
    @{ Name = 'docs'; File = $powershell; Dir = $repo; Args = @('-NoProfile', '-Command',
        'bun test scripts/docs.test.ts; if ($LASTEXITCODE) { exit $LASTEXITCODE }; bun scripts/docs.ts check $env:HERDR_CI_APP; exit $LASTEXITCODE') }
    @{ Name = 'installer'; File = $powershell; Dir = $repo; Args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        '& ./scripts/test-install-windows.ps1; & ./scripts/test-uninstall-windows.ps1') }
    @{ Name = 'preflight'; File = $powershell; Dir = $repo; Args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/test-preflight.ps1') }
)
$afterwards = @(
    $appTests = @($tests | Where-Object Name -eq 'herdr-app (unit)')
    if ($appTests.Count -ne 1) { Fail 'expected one herdr-app test binary for WebView2' }
    $documents = @(
        'window::document_view::tests::hidden_document_renders_sandboxed_html_svg_and_pdf',
        'window::tests::background_images_wait_for_the_requesting_chat',
        'window::tests::document_open_replies_to_the_cli_in_a_hidden_window'
    )
    @{ Name = 'WebView2 Documents'; File = $appTests[0].Exe; Dir = $repo
       Args = $documents + @('--ignored', '--exact', '--test-threads=1'); Expected = $documents.Count }
    foreach ($test in $tests) {
        if ($alone[$test.Name]) {
            @{ Name = "$($test.Name -replace ' \(unit\)', '') timing"; File = $test.Exe; Dir = $test.Dir
               Args = @($alone[$test.Name]) + @('--exact', '--test-threads=1'); Expected = @($alone[$test.Name]).Count }
        }
    }
)

$script:index = 0
function Start-Groups($groups) {
    foreach ($group in $groups) {
        $safe = $group.Name -replace '[\\/]', '-'
        $tmp = Join-Path $scratch ($script:index++)
        New-Item -ItemType Directory -Force $tmp | Out-Null
        $env:TMP = $tmp; $env:TEMP = $tmp
        $log = Join-Path $logs "$safe.log"
        $options = @{
            FilePath = $group.File; WorkingDirectory = $group.Dir; NoNewWindow = $true; PassThru = $true
            RedirectStandardOutput = $log; RedirectStandardError = "$log.err"
        }
        if ($group.Args.Count) { $options.ArgumentList = $group.Args | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } } }
        $process = Start-Process @options
        $null = $process.Handle # keeps the exit code readable on Windows PowerShell
        [pscustomobject]@{ Name = $group.Name; Process = $process; Log = $log; Start = Get-Date; Seconds = 0; Result = '' }
    }
}

# Each phase gets the whole limit: a slow parallel phase must not starve
# the groups that run alone after it.
function Wait-Groups($runs) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    foreach ($run in $runs) {
        $left = [math]::Max(0, ($deadline - (Get-Date)).TotalMilliseconds)
        if (-not $run.Process.WaitForExit([int]$left)) {
            # taskkill complains on stderr if the process exits meanwhile.
            $ErrorActionPreference = 'Continue'
            & taskkill.exe /T /F /PID $run.Process.Id 2>&1 | Out-Null
            $ErrorActionPreference = 'Stop'
            $run.Result = "stuck, stopped after ${TimeoutSeconds}s"
        }
    }
}

Write-Host "ci: running $($groups.Count) groups in parallel, then $($afterwards.Count) alone"
$running = @(Start-Groups $groups)
Wait-Groups $running
foreach ($group in $afterwards) {
    $run = @(Start-Groups @($group))
    Wait-Groups $run
    $run[0] | Add-Member Expected $group.Expected
    $running += $run
}

# Summary. Counts come from the runners' own totals.
$failed = 0
foreach ($run in $running) {
    $run.Process.WaitForExit()
    $run.Seconds = ($run.Process.ExitTime - $run.Start).TotalSeconds
    Add-Content $run.Log (Get-Content "$($run.Log).err" -Raw -ErrorAction SilentlyContinue)
    Remove-Item "$($run.Log).err" -ErrorAction SilentlyContinue
    $text = [string](Get-Content $run.Log -Raw)
    $counts = ''
    $sum = 0, 0, 0
    $rust = [regex]::Matches($text, 'test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored')
    if ($rust.Count) {
        $sum = 0, 0, 0
        foreach ($m in $rust) { for ($i = 0; $i -lt 3; $i++) { $sum[$i] += [int]$m.Groups[$i + 1].Value } }
        $counts = "$($sum[0]) passed, $($sum[1]) failed, $($sum[2]) ignored"
    } else {
        $pass = [regex]::Matches($text, '(?m)^\s*(\d+) pass\r?$') | ForEach-Object { [int]$_.Groups[1].Value } | Measure-Object -Sum
        $fail = [regex]::Matches($text, '(?m)^\s*(\d+) fail\r?$') | ForEach-Object { [int]$_.Groups[1].Value } | Measure-Object -Sum
        $skip = [regex]::Matches($text, '(?m)^\s*(\d+) skip\r?$') | ForEach-Object { [int]$_.Groups[1].Value } | Measure-Object -Sum
        if ($pass.Count) { $counts = "$($pass.Sum) passed, $($fail.Sum) failed, $($skip.Sum) skipped" }
    }
    if (-not $run.Result) { $run.Result = if ($run.Process.ExitCode -eq 0) { 'ok' } else { "failed (exit $($run.Process.ExitCode))" } }
    # A renamed test would otherwise drop out of the alone phase unnoticed.
    if ($run.Result -eq 'ok' -and $run.PSObject.Properties['Expected'] -and $sum[0] -ne $run.Expected) {
        $run.Result = "ran $($sum[0]) of $($run.Expected)"
    }
    if ($run.Result -ne 'ok') { $failed++ }
    $color = if ($run.Result -eq 'ok') { 'Green' } else { 'Red' }
    Write-Host ("  {0,-30} {1,-26} {2,6:n0}s  {3}" -f $run.Name, $run.Result, $run.Seconds, $counts) -ForegroundColor $color
}
Write-Host "  not run: tests/shot_pixels (opens a real window)"

$total = ((Get-Date) - $started).TotalSeconds
Write-Host ("ci: {0} on {1}{2}, build {3:n0}s, total {4:n0}s, logs in target\ci{5}" -f `
    $(if ($failed) { "$failed of $($running.Count) groups failed" } else { "all $($running.Count) groups passed" }),
    $commit, $(if ($dirty) { ' with uncommitted changes' } else { '' }), $buildSeconds, $total,
    $(if ($env:RUST_TEST_THREADS) { ", RUST_TEST_THREADS=$env:RUST_TEST_THREADS" }))
Remove-Item -Recurse -Force $scratch -ErrorAction SilentlyContinue
if ($failed) { exit 1 }
exit 0
