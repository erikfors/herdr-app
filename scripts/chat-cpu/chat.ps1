#requires -Version 7.0
param([string]$Token, [string]$State, [int]$Lines)
$ErrorActionPreference = 'Stop'

function Report-State($Word) {
    [Console]::Write("`e]7501;app=trial:state=$Word`e\")
}

function Wait-Signal($Name) {
    $signal = [Threading.EventWaitHandle]::OpenExisting("$Token-$Name")
    if (!$signal.WaitOne(180000)) { throw "Missing $Name" }
    $signal.Dispose()
}

Report-State idle
[Console]::WriteLine("ready $Token")
Wait-Signal active
Report-State $State
if ($Lines) {
    Wait-Signal stream
    $clock = [Diagnostics.Stopwatch]::StartNew()
    for ($i = 1; $i -le $Lines; $i++) {
        [Threading.Thread]::Sleep([Math]::Max(0, [int](100 * $i - $clock.ElapsedMilliseconds)))
        [Console]::WriteLine("reply $Token $i")
    }
    $written = [Threading.EventWaitHandle]::OpenExisting("$Token-written")
    $null = $written.Set()
    $written.Dispose()
    Wait-Signal finish
    Report-State idle
}
Wait-Signal close
