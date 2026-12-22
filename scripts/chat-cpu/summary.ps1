#requires -Version 7.0
param([Parameter(Mandatory)][string[]]$Results)
$ErrorActionPreference = 'Stop'
$trials = foreach ($dir in $Results) {
    Get-ChildItem "$dir\*\result.json" | ForEach-Object { Get-Content -Raw $_ | ConvertFrom-Json }
}
if (!$trials -or ($trials.mode | Select-Object -Unique) -ne 'Measure') { throw 'Expected a measurement directory' }
if (@($trials | ForEach-Object { [string]$_.placement } | Select-Object -Unique).Count -ne 1) {
    throw 'Mixed window placements'
}
foreach ($key in 'exeHash','coreHash','shippedMain') {
    if (@($trials.$key | Select-Object -Unique).Count -ne 1) { throw "Mixed $key" }
}
foreach ($side in 'current','classic') {
    $versions = ($trials | Where-Object side -eq $side).trialMain
    if (@($versions | Select-Object -Unique).Count -ne 1) { throw "Missing or mixed $side mod" }
}
foreach ($round in $trials.samples | Group-Object round) {
    $cases = $round.Group | ForEach-Object { "$($_.side)/$($_.case)" } | Sort-Object
    if (($cases -join ',') -ne 'classic/badges,classic/idle5,current/badges,current/idle1,current/idle5,current/stream') {
        throw "Incomplete round $($round.Name)"
    }
}
foreach ($group in $trials.samples | Group-Object side,case) {
    foreach ($role in 'window','core','jobs') {
        $rates = @($group.Group | ForEach-Object {
            $ms = ($_.cpu | Where-Object role -eq $role | Measure-Object ms -Sum).Sum
            if ($null -eq $ms) { throw "Missing $role CPU" }
            $ms / $_.elapsed
        } | Sort-Object)
        $n = $rates.Count
        $median = ($rates[$n -shr 1] + $rates[($n-1) -shr 1]) / 2
        [pscustomobject]@{
            case=$group.Name; role=$role; n=$n; median=[math]::Round($median, 2)
            min=[math]::Round($rates[0], 2); max=[math]::Round($rates[-1], 2)
        }
    }
}
