$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop') { throw 'Run connect.ps1 with Windows PowerShell (powershell.exe).' }
if ($args.Count -lt 2) { throw 'Expected a connection program and the remote command from hc.' }

. "$PSScriptRoot\connection-job.ps1"
$quoted = foreach ($argument in $args[1..($args.Count - 1)]) {
    if ($argument -match '^[^\s"]+$') {
        $argument
    } else {
        '"' + ($argument -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
    }
}
$start = [Diagnostics.ProcessStartInfo]::new($args[0], ($quoted -join ' '))
$start.UseShellExecute = $false
$child = [Diagnostics.Process]::Start($start)
$child.WaitForExit()
exit $child.ExitCode
