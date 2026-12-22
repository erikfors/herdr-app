$ErrorActionPreference = 'Stop'
$command, [string[]]$arguments = $args

if (-not $env:HERDR_CHECK_CPUS) {
    & $command @arguments
    exit $LASTEXITCODE
}

# Set both limits before starting the command, never on the caller's shell.
& pwsh.exe -NoProfile -NonInteractive -Command {
    param($program, $arguments)
    $ErrorActionPreference = 'Stop'
    if ($env:HERDR_CHECK_CPUS -notmatch '^[1-9][0-9]*$') { throw 'HERDR_CHECK_CPUS must be a positive integer.' }
    $remaining = [int]$env:HERDR_CHECK_CPUS
    $process = [Diagnostics.Process]::GetCurrentProcess()
    $available = $process.ProcessorAffinity.ToInt64()
    $mask = 0L
    for ($i = 0; $i -lt 64 -and $remaining; $i++) {
        $bit = 1L -shl $i
        if ($available -band $bit) {
            $mask = $mask -bor $bit
            $remaining--
        }
    }
    if ($remaining) { throw 'HERDR_CHECK_CPUS exceeds the available logical processors.' }
    $process.ProcessorAffinity = [IntPtr]$mask
    $process.PriorityClass = 'BelowNormal'
    # libtest sizes its thread pool from the machine's processor count, not the affinity mask.
    if (-not $env:RUST_TEST_THREADS) { $env:RUST_TEST_THREADS = $env:HERDR_CHECK_CPUS }
    & $program @arguments
    exit $LASTEXITCODE
} -Args $command,$arguments
exit $LASTEXITCODE
