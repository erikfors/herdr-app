# Tests a reviewed head merged into the live target branch, the tree a merge
# would land. The pre-push hook tests a branch head alone; once a sibling change
# lands, that result no longer covers the combination.
#
#   just preflight <head> [target]
#
# Fetches the target without updating any local ref, checks out the merge in a
# disposable worktree outside the checkout, runs `just test` there and reports
# base, head, tree and the check summary. The result counts only if neither ref
# moved meanwhile. It never approves, merges or pushes.
param(
    [Parameter(Mandatory = $true)][string]$Head,
    [string]$Target = 'master',
    [string]$Remote = 'origin'
)
$ErrorActionPreference = 'Stop'

function Git {
    # Git writes notes to stderr, which Windows PowerShell can turn into errors.
    $ErrorActionPreference = 'Continue'
    $output = & git.exe @args
    if ($LASTEXITCODE) { throw "git $args failed (exit $LASTEXITCODE)" }
    $output
}

function Get-Commit([string]$Rev) {
    $ErrorActionPreference = 'Continue'
    & git.exe rev-parse --verify --quiet --end-of-options "$Rev^{commit}"
}

$repo = Git rev-parse --show-toplevel
$headCommit = Get-Commit $Head
if (-not $headCommit) { throw "Cannot find the commit $Head." }

# A killed run leaves its locked worktree behind. It may hold work, so only name it.
foreach ($entry in (Git worktree list --porcelain) -join "`n" -split "`n`n") {
    if ($entry -notmatch '(?m)^locked herdr preflight (\d+)$') { continue }
    if (Get-Process -Id $Matches[1] -ErrorAction SilentlyContinue) { continue }
    $null = $entry -match '(?m)^worktree (.+)$'
    Write-Host "preflight: left $($Matches[1]) from a preflight that stopped. Check it, then remove it with git worktree unlock `"$($Matches[1])`" and git worktree remove `"$($Matches[1])`"."
}

# ci.ps1 refuses a checkout inside another repository, and deep paths break Git tests.
$tempRoot = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Temp' } else { [IO.Path]::GetTempPath() }
$id = [guid]::NewGuid().ToString('N').Substring(0, 8)
$work = Join-Path $tempRoot "hpf\$id"
$created = $false
try {
    Git worktree add --quiet --detach --no-checkout --lock --reason "herdr preflight $PID" $work $headCommit
    $created = $true
    # FETCH_HEAD belongs to the disposable worktree, so the caller's refs stay as they were.
    Git -C $work fetch --quiet --no-tags --no-recurse-submodules --no-auto-maintenance --refmap= $Remote "refs/heads/$Target"
    $base = Git -C $work rev-parse --verify 'FETCH_HEAD^{commit}'
    Write-Host "preflight: testing $Head $headCommit merged into $Remote/$Target $base in $work"

    $ErrorActionPreference = 'Continue'
    $merged = @(& git.exe merge-tree --write-tree --name-only --no-messages $base $headCommit)
    $status = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($status -gt 1 -or -not $merged) { throw "git merge-tree failed (exit $status)" }
    if ($status -eq 1) {
        $files = $merged | Select-Object -Skip 1 | Where-Object { $_ } | Sort-Object -Unique
        Write-Host "preflight: conflict in $($files -join ', '). Nothing was tested."
        exit 1
    }
    $tree = $merged[0]
    $merge = Git -c user.name=preflight -c user.email=preflight@example.invalid commit-tree --no-gpg-sign `
        -p $base -p $headCommit -m "preflight: $Head into $Remote/$Target" $tree
    Git -C $work reset --quiet --hard $merge
    $ErrorActionPreference = 'Continue'
    $modules = @(& git.exe -C $work config --file .gitmodules --get-regexp '^submodule\..*\.path$')
    $ErrorActionPreference = 'Stop'
    foreach ($module in $modules) {
        $key, $path = $module -split ' ', 2
        $name = $key.Substring(10, $key.Length - 15)
        $local = Join-Path $repo $path
        $source = @()
        if (Test-Path -LiteralPath (Join-Path $local '.git')) {
            $source = '-c', 'protocol.file.allow=always', '-c', "submodule.$name.url=$local"
        }
        Git -C $work @source submodule update --init --quiet -- $path
    }

    Push-Location -LiteralPath $work
    try {
        $lines = @(& cmd.exe /d /c 'just test 2>&1' | ForEach-Object { Write-Host $_; $_ })
        $checkExit = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    $logs = Join-Path $repo ('target\preflight\{0}-{1}-{2}' -f $base.Substring(0, 12), $headCommit.Substring(0, 12), $id)
    New-Item -ItemType Directory -Force $logs | Out-Null
    Set-Content -LiteralPath (Join-Path $logs 'output.log') -Value $lines
    if (Test-Path -LiteralPath "$work\target\ci") { Copy-Item -Recurse "$work\target\ci\*" $logs }
} finally {
    if ($created) {
        $ErrorActionPreference = 'Continue'
        & git.exe worktree remove --force --force $work
        if ($LASTEXITCODE) { Write-Warning "preflight: remove $work with: git worktree remove --force --force $work" }
        $ErrorActionPreference = 'Stop'
    } elseif (Test-Path -LiteralPath $work) {
        Write-Host "preflight: left $work as it was, because this run did not create it"
    }
}

$liveBase = Git ls-remote $Remote "refs/heads/$Target" | ForEach-Object {
    $commit, $ref = $_ -split "`t"
    if ($ref -eq "refs/heads/$Target") { $commit }
}
$liveHead = Get-Commit $Head
$moved = @(
    if ($liveBase -ne $base) { "$Remote/$Target is now $(if ($liveBase) { $liveBase } else { 'gone' })" }
    if ($liveHead -ne $headCommit) { "$Head is now $(if ($liveHead) { $liveHead } else { 'gone' })" }
)
$summary = $lines | Where-Object { $_ -match '^ci: ' } | Select-Object -Last 1
if (-not $summary) { $summary = $lines | Where-Object { $_.Trim() } | Select-Object -Last 1 }
Write-Host "preflight: base  $Remote/$Target $base"
Write-Host "preflight: head  $Head $headCommit"
Write-Host "preflight: tree  $tree"
Write-Host "preflight: check $summary (exit $checkExit)"
Write-Host "preflight: logs  $logs"
if ($moved) {
    Write-Host "preflight: stale, $($moved -join ' and '). Run it again."
    exit 1
}
if ($checkExit) {
    Write-Host 'preflight: failed'
    exit 1
}
Write-Host 'preflight: passed'
