$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'Run connect.ps1 with pwsh.exe (PowerShell 7).' }
if ($args.Count -lt 2) { throw 'Expected a connection program and the remote command from hc.' }

. "$PSScriptRoot\connection-job.ps1"
$start = [Diagnostics.ProcessStartInfo]::new()
$start.UseShellExecute = $false
$start.FileName = $args[0]
foreach ($argument in $args[1..($args.Count - 1)]) {
    $start.ArgumentList.Add($argument)
}
$child = [Diagnostics.Process]::Start($start)
$child.WaitForExit()
exit $child.ExitCode
