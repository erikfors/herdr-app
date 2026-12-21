$ErrorActionPreference = 'Stop'
$preflight = Join-Path $PSScriptRoot 'preflight.ps1'

function Assert($Condition, $Message) {
    if (-not $Condition) { throw $Message }
}

# Fictional commits in disposable repositories, never the user's Git identity or hooks.
function Git {
    $ErrorActionPreference = 'Continue'
    $output = & git.exe -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false @args
    if ($LASTEXITCODE) { throw "git $args failed (exit $LASTEXITCODE)" }
    $output
}

function Add-Commit($Repo, $Lines, $Message) {
    Set-Content -LiteralPath "$Repo\notes.txt" -Value $Lines
    Git -C $Repo commit -q --no-verify -am $Message
    Git -C $Repo rev-parse HEAD
}

function Invoke-Preflight($HeadRef, $During, [string[]]$Extra = @()) {
    Remove-Item -Path "$record\*" -ErrorAction SilentlyContinue
    $env:FIXTURE_DURING = $During
    $ErrorActionPreference = 'Continue'
    Push-Location -LiteralPath $user
    try {
        $text = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $preflight -Head $HeadRef @Extra 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        Pop-Location
        Remove-Item Env:FIXTURE_DURING -ErrorAction SilentlyContinue
    }
    $work = [regex]::Match($text, 'preflight: testing .* in (.+?)\r?\n').Groups[1].Value
    Assert (-not ($work -and (Test-Path -LiteralPath $work))) "The disposable worktree '$work' was left behind: $text"
    [pscustomobject]@{ Exit = $code; Text = $text }
}

function Get-State {
    [ordered]@{
        refs      = (Git -C $user for-each-ref --format='%(refname) %(objectname)') -join "`n"
        origin    = (Git -C $user ls-remote origin) -join "`n"
        head      = Git -C $user symbolic-ref HEAD
        status    = (Git -C $user status --porcelain) -join "`n"
        notes     = (Get-Content -LiteralPath "$user\notes.txt") -join "`n"
        worktrees = ((Git -C $user worktree list --porcelain) -match '^worktree ') -join "`n"
        hooksPath = Git -C $user config core.hooksPath
        hooks     = (Get-ChildItem -LiteralPath $hooks | ForEach-Object { $_.Name + '=' + [IO.File]::ReadAllText($_.FullName) }) -join "`n"
    }
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) "herdr-preflight-test-$([guid]::NewGuid().ToString('N'))"
$origin = Join-Path $tmp 'origin.git'
$user = Join-Path $tmp 'user'
$other = Join-Path $tmp 'other'
$hooks = Join-Path $tmp 'hooks'
$record = Join-Path $tmp 'tested'
$hookRan = Join-Path $tmp 'hook-ran.txt'
New-Item -ItemType Directory -Path $tmp, $hooks, $record | Out-Null
$env:FIXTURE_RECORD = $record
try {
    Git init -q --bare -b master $origin
    Git clone -q $origin $user 2>$null
    Set-Content -LiteralPath "$user\justfile" -Value @(
        'set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command"]'
        ''
        'test:'
        '    ./check.ps1; exit $LASTEXITCODE'
    )
    Set-Content -LiteralPath "$user\check.ps1" -Value @(
        '$notes = Get-Content notes.txt'
        'Set-Content -LiteralPath (Join-Path $env:FIXTURE_RECORD "$PID.txt") -Value "$(git rev-parse HEAD) $($notes -join '','')"'
        'if ($env:FIXTURE_DURING) { & $env:FIXTURE_DURING }'
        'if ($notes -contains ''fail'') { ''ci: 1 of 1 groups failed''; exit 1 }'
        '"ci: all 1 groups passed on $(git rev-parse --short HEAD)"'
    )
    Set-Content -LiteralPath "$user\.gitignore" -Value '/target/'
    Set-Content -LiteralPath "$user\notes.txt" -Value 'a', 'b', 'c', 'd', 'e'
    Git -C $user add -A
    Git -C $user commit -q --no-verify -m base
    Git -C $user push -q origin master
    $base = Git -C $user rev-parse HEAD
    Git clone -q $origin $other

    Git -C $user switch -q -c feature
    $feature = Add-Commit $user 'a', 'b', 'c', 'd', 'E from feature' 'feature'
    Git -C $user switch -q -c clash master
    Add-Commit $user 'A from clash', 'b', 'c', 'd', 'e' 'clash' | Out-Null
    Git -C $user switch -q -c broken master
    Add-Commit $user 'a', 'b', 'c', 'd', 'fail' 'broken' | Out-Null
    Git -C $user switch -q -c next feature
    $next = Add-Commit $user 'a', 'b', 'c', 'D from next', 'E from feature' 'next'
    Git -C $user switch -q master
    Git -C $user branch -q -D next
    Set-Content -LiteralPath "$user\notes.txt" -Value 'uncommitted'

    # A sibling change lands after the user's last fetch, and another one waits.
    $landed = Add-Commit $other 'A from master', 'b', 'c', 'd', 'e' 'sibling'
    Git -C $other push -q origin master
    $later = Add-Commit $other 'A from master', 'b', 'C from later', 'd', 'e' 'later sibling'

    foreach ($hook in 'pre-push', 'post-merge') {
        Set-Content -LiteralPath "$hooks\$hook" -Value "#!/bin/sh`necho $hook >> '$($hookRan -replace '\\', '/')'"
    }
    Git -C $user config core.hooksPath $hooks

    $gone = Start-Process -FilePath cmd.exe -ArgumentList '/c', 'exit' -WindowStyle Hidden -PassThru
    $gone.WaitForExit()
    Git -C $user worktree add -q --detach --lock --reason "herdr preflight $($gone.Id)" "$tmp\killed" master
    Set-Content -LiteralPath "$tmp\killed\notes.txt" -Value 'work left in a stopped run'
    Set-Content -LiteralPath "$tmp\killed\draft.txt" -Value 'untracked draft'
    Git -C $user worktree add -q --detach --lock --reason "herdr preflight $PID" "$tmp\running" master
    $before = Get-State
    $killed = ($tmp -replace '\\', '/') + '/killed'
    $killedLock = "locked herdr preflight $($gone.Id)"
    Assert ($before.worktrees -split "`n" -contains "worktree $killed") "The fixture did not register the stopped run's worktree: $($before.worktrees)"

    $run = Invoke-Preflight feature
    Assert ($run.Exit -eq 0) "Independent changes to one file did not pass: $($run.Text)"
    Assert ($run.Text -match "preflight: base\s+origin/master $landed") "The preflight did not test the live master ${landed}: $($run.Text)"
    Assert ($run.Text -match "preflight: head\s+feature $feature") "The preflight misreported the head: $($run.Text)"
    Assert ($run.Text -match 'preflight: check ci: all 1 groups passed on [0-9a-f]+ \(exit 0\)') "The preflight lost the check summary: $($run.Text)"
    Assert ($run.Text -match '(?m)^preflight: passed\r?$') "The preflight did not pass: $($run.Text)"
    $tree = [regex]::Match($run.Text, 'preflight: tree\s+([0-9a-f]{40})').Groups[1].Value
    Assert ((Git -C $user show "${tree}:notes.txt") -join ',' -eq 'A from master,b,c,d,E from feature') "The reported tree is not the merge: $(Git -C $user show "${tree}:notes.txt")"
    $tested = @(Get-ChildItem -LiteralPath $record -File | ForEach-Object { Get-Content -LiteralPath $_.FullName })
    Assert ($tested.Count -eq 1 -and $tested[0] -match '^([0-9a-f]{40}) A from master,b,c,d,E from feature$') "The check did not run once on the merged notes: $tested"
    $merge = $Matches[1]
    Assert ((Git -C $user rev-parse "$merge^{tree}") -eq $tree) 'The check ran on another tree than the one reported'
    Assert ((Git -C $user rev-parse "$merge^1") -eq $landed -and (Git -C $user rev-parse "$merge^2") -eq $feature) 'The tested merge has the wrong parents'
    Assert ((Git -C $user rev-parse refs/remotes/origin/master) -eq $base) 'The fetch updated the cached origin/master'
    Assert ($run.Text -match [regex]::Escape("preflight: left $killed from a preflight that stopped")) "The stopped run's worktree was not named: $($run.Text)"
    Assert ($run.Text -notmatch [regex]::Escape(($tmp -replace '\\', '/') + '/running')) "A running preflight's worktree was reported as stopped: $($run.Text)"
    $after = Get-State
    foreach ($key in 'refs', 'origin', 'head', 'status', 'notes', 'worktrees', 'hooksPath', 'hooks') {
        Assert ($after[$key] -eq $before[$key]) "The preflight changed the user's ${key}: '$($before[$key])' became '$($after[$key])'"
    }
    Assert (-not (Test-Path -LiteralPath $hookRan)) "A hook ran: $(Get-Content -LiteralPath $hookRan -ErrorAction SilentlyContinue)"
    'ok: two independent changes to one file merge against the live base and the check runs on that tree'
    Git -C $user worktree remove --force --force "$tmp\running"
    $before = Get-State

    $logs = Join-Path $user 'target\preflight'
    $earlier = @(Get-ChildItem -LiteralPath $logs -Directory | ForEach-Object Name)
    Remove-Item -Path "$record\*" -ErrorAction SilentlyContinue
    $runs = foreach ($n in 1, 2) {
        $options = @{
            FilePath = 'powershell.exe'; WorkingDirectory = $user; NoNewWindow = $true; PassThru = $true
            ArgumentList = '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$preflight`"", '-Head', 'feature'
            RedirectStandardOutput = "$tmp\same-ref-$n.txt"; RedirectStandardError = "$tmp\same-ref-$n.err"
        }
        $process = Start-Process @options
        $null = $process.Handle
        $process
    }
    $runs | ForEach-Object { $_.WaitForExit() }
    $outputs = foreach ($n in 1, 2) { Get-Content -Raw -LiteralPath "$tmp\same-ref-$n.txt" }
    Assert (($runs | Where-Object ExitCode -ne 0).Count -eq 0) "Concurrent runs of one head did not both pass: $outputs"
    $folders = @($outputs | ForEach-Object { [regex]::Match($_, 'preflight: logs\s+(.+?)\r?\n').Groups[1].Value })
    Assert ($folders[0] -and $folders[1] -and $folders[0] -ne $folders[1]) "Concurrent runs of one head shared a log folder: $folders"
    foreach ($folder in $folders) {
        Assert ((Get-Content -Raw -LiteralPath "$folder\output.log") -match 'ci: all 1 groups passed') "A concurrent run lost its log in ${folder}"
    }
    $now = @(Get-ChildItem -LiteralPath $logs -Directory | ForEach-Object Name)
    Assert (@($earlier | Where-Object { $_ -notin $now }).Count -eq 0 -and $now.Count -eq $earlier.Count + 2) "Log folders were replaced: before $earlier, after $now"
    Assert (@(Get-ChildItem -LiteralPath $record -File).Count -eq 2) 'Both concurrent checks should have run'
    Assert ((Get-State).worktrees -eq $before.worktrees) 'A concurrent run left or removed a worktree'
    'ok: concurrent runs of one head keep separate log folders and remove only their own worktrees'

    $run = Invoke-Preflight feature $null '-Target', 'missing'
    Assert ($run.Exit -ne 0 -and $run.Text -match "couldn't find remote ref refs/heads/missing") "A missing target did not fail the fetch: $($run.Text)"
    Assert ((Get-State).worktrees -eq $before.worktrees) "A failed fetch left its worktree: $((Get-State).worktrees)"
    'ok: a failed fetch removes its own worktree and nothing else'

    $run = Invoke-Preflight clash
    Assert ($run.Exit -eq 1 -and $run.Text -match 'preflight: conflict in notes\.txt\. Nothing was tested\.') "A conflict was not reported: $($run.Text)"
    Assert (-not (Get-ChildItem -LiteralPath $record -File)) 'The check ran on a conflicted merge'
    'ok: a conflict stops before the check'

    $run = Invoke-Preflight broken
    Assert ($run.Exit -eq 1 -and $run.Text -match 'preflight: check ci: 1 of 1 groups failed \(exit 1\)') "A failing check was not reported: $($run.Text)"
    Assert ($run.Text -match '(?m)^preflight: failed\r?$') "A failing check did not fail the preflight: $($run.Text)"
    'ok: a failing check fails the preflight'

    Set-Content -LiteralPath "$tmp\land.ps1" -Value "git -C '$other' push -q origin master"
    $run = Invoke-Preflight feature "$tmp\land.ps1"
    Assert ($run.Exit -eq 1 -and $run.Text -match "preflight: stale, origin/master is now $later\. Run it again\.") "A moved base was not rejected: $($run.Text)"
    Assert ($run.Text -match "preflight: base\s+origin/master $landed") "The stale run misreported its base: $($run.Text)"
    Assert ($run.Text -notmatch 'preflight: passed') "A stale result passed: $($run.Text)"
    Assert ((Get-State).origin -eq ($before.origin -replace $landed, $later)) 'Only the sibling push may move the origin'
    'ok: a base that moves during the check makes the result stale'

    Set-Content -LiteralPath "$tmp\amend.ps1" -Value "git -C '$user' update-ref refs/heads/feature $next"
    $run = Invoke-Preflight feature "$tmp\amend.ps1"
    Assert ($run.Exit -eq 1 -and $run.Text -match "preflight: stale, feature is now $next\. Run it again\.") "A moved head was not rejected: $($run.Text)"
    Assert ($run.Text -match "preflight: base\s+origin/master $later") "The preflight did not refetch the live master: $($run.Text)"
    'ok: a head that moves during the check makes the result stale'

    $after = Get-State
    Assert ($after.refs -eq ($before.refs -replace "refs/heads/feature $feature", "refs/heads/feature $next")) "The preflight changed local refs: $($after.refs)"
    foreach ($key in 'head', 'status', 'notes', 'worktrees', 'hooksPath', 'hooks') {
        Assert ($after[$key] -eq $before[$key]) "The preflight changed the user's ${key}: '$($before[$key])' became '$($after[$key])'"
    }
    Assert ($after.origin -eq "$later`tHEAD`n$later`trefs/heads/master") "The preflight pushed: $($after.origin)"
    Assert (-not (Test-Path -LiteralPath $hookRan)) "A hook ran: $(Get-Content -LiteralPath $hookRan -ErrorAction SilentlyContinue)"
    'ok: no push, merge, hook run, ref change or leftover worktree in the user''s clone'
    $kept = (Git -C $user worktree list --porcelain) -join "`n" -split "`n`n" | Where-Object { $_ -match "(?m)^worktree $([regex]::Escape($killed))$" }
    Assert ($kept -match "(?m)^$killedLock$") "The stopped run's worktree lost its lock: $kept"
    Assert ((Get-Content -LiteralPath "$tmp\killed\notes.txt") -eq 'work left in a stopped run' -and (Test-Path -LiteralPath "$tmp\killed\draft.txt")) "The stopped run's worktree lost its changes"
    'ok: a stopped run''s worktree stays locked with its changes after every run'
} finally {
    Remove-Item Env:FIXTURE_RECORD -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
}
