$ErrorActionPreference = "Stop"
. "$PSScriptRoot\install-windows.ps1"

function Assert($Condition, $Message) {
    if (-not $Condition) { throw $Message }
}

# Fictional commits in a disposable repository, never the user's Git identity or hooks.
function Invoke-FixtureGit {
    & git.exe -C $repo -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false @args
    if ($LASTEXITCODE) { throw "git $args failed (exit $LASTEXITCODE)" }
}

function Add-FixtureCommit($File, $Text, $Message) {
    Set-Content -LiteralPath (Join-Path $repo $File) -Value $Text
    Invoke-FixtureGit add -A
    Invoke-FixtureGit commit -q --no-verify -m $Message
    Invoke-FixtureGit rev-parse HEAD
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) "herdr-install-test-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $tmp | Out-Null
$windows = @()
try {
    $repo = Join-Path $tmp "source"
    New-Item -ItemType Directory -Path $repo | Out-Null
    Invoke-FixtureGit init -q -b master
    Set-Content -LiteralPath "$repo\base.txt" -Value "base"
    New-Item -ItemType Directory -Path "$repo\assets\icons" | Out-Null
    Set-Content -LiteralPath "$repo\assets\icons\herdr-ui-icon-clean.svg" -Value "fixture icon"
    Invoke-FixtureGit add -A
    Invoke-FixtureGit commit -q --no-verify -m "base"
    $base = Invoke-FixtureGit rev-parse HEAD
    $source = Get-HerdrSourceBuild $repo
    Assert ($source.revision -eq $base -and $source.branch -eq "master" -and $source.dirty -eq $false) "Clean source misread: $($source | ConvertTo-Json -Compress)"
    Set-Content -LiteralPath "$repo\base.txt" -Value "edited"
    Invoke-FixtureGit switch -q --detach
    $edited = Get-HerdrSourceBuild $repo
    Assert ($edited.revision -eq $base -and $null -eq $edited.branch -and $edited.dirty -eq $true) "Detached, edited source misread: $($edited | ConvertTo-Json -Compress)"
    Invoke-FixtureGit checkout -q master -- base.txt
    Invoke-FixtureGit switch -q master

    $binary = Join-Path $tmp "build.exe"
    $icon = Join-Path $tmp "icon.svg"
    $destination = Join-Path $tmp "Programs\herdr-app"
    Set-Content -LiteralPath $binary -Value "first build"
    Set-Content -LiteralPath $icon -Value "icon"
    Install-HerdrAppFiles $binary $icon $destination $source (Get-HerdrInstall $destination)
    Assert ((Get-Content "$destination\herdr-app.exe") -eq "first build") "First install lost the binary"
    Assert ((Get-Content "$destination\herdr-app.svg") -eq "icon") "First install lost the icon"
    Assert (Test-Path "$destination\uninstall.ps1") "First install lost the uninstaller"
    Assert (Test-Path "$destination\launch-profile.ps1") "First install lost the profile launcher"
    $record = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes("$destination\herdr-app.build.json"))
    Assert ($record -ceq "{`"revision`":`"$base`",`"branch`":`"master`",`"dirty`":false}") "First install recorded its source as: $record"

    $desktop = Join-Path $tmp "Desktop"
    $programs = Join-Path $tmp "Start menu"
    $profile = Join-Path $tmp "Fictional profile"
    New-Item -ItemType Directory -Path $desktop, $programs, "$profile\app" -Force | Out-Null
    Set-HerdrAppShortcuts $destination $desktop $programs $profile
    $shell = New-Object -ComObject WScript.Shell
    foreach ($shortcut in @("$desktop\Herdr Conversations.lnk", "$programs\Herdr.lnk")) {
        $link = $shell.CreateShortcut($shortcut)
        Assert ($link.Arguments.Contains("$destination\launch-profile.ps1")) "Shortcut lost the stable installed launcher"
        Assert ($link.Arguments.Contains($profile)) "Shortcut lost the existing profile"
        Assert (-not $link.Arguments.Contains("target\debug")) "Shortcut points at a development build"
    }
    $homes = & $link.TargetPath -NoProfile -NonInteractive -Command {
        param($launcher, $root)
        function Start-Process($FilePath, $WorkingDirectory) {
            "$env:COPILOT_HOME|$env:COPILOT_AGENT_SESSION_ID|$env:COPILOT_SKILLS_DIRS|$env:SKILL_CHAR_BUDGET"
        }
        $env:COPILOT_AGENT_SESSION_ID = 'trial'
        $env:COPILOT_SKILLS_DIRS = 'trial-skills'
        $env:SKILL_CHAR_BUDGET = '500'
        $env:COPILOT_HOME = Join-Path $root 'custom-home'
        & $launcher -ProfileRoot $root -Session erik-conversations
        $env:COPILOT_HOME = Join-Path $env:USERPROFILE '.copilot-factory'
        & $launcher -ProfileRoot $root -Session other
        & $launcher -ProfileRoot $root -Session erik-conversations
    } -Args "$destination\launch-profile.ps1",$profile
    Assert ($homes.Count -eq 3) "Expected three profile launches"
    Assert ($homes[0] -eq "$profile\custom-home|trial|trial-skills|500") "Custom Copilot profile changed"
    Assert ($homes[1] -eq "$env:USERPROFILE\.copilot-factory|trial|trial-skills|500") "Other session lost its Factory profile"
    Assert ($homes[2] -eq '|||') "Herdr Conversations inherited the Factory profile"

    $oldShortcut = "$desktop\Herdr Conversations.lnk"
    $old = $shell.CreateShortcut($oldShortcut)
    $old.TargetPath = "$tmp\old-build.exe"
    $old.Arguments = ""
    $old.Save()
    Set-HerdrAppShortcuts $destination $desktop $programs $profile
    Assert ((Get-ChildItem "$destination\shortcut-backups" -Filter '*.lnk').Count -eq 1) "Old shortcut was not backed up"

    Set-Content -LiteralPath $binary -Value "new build"
    Install-HerdrAppFiles $binary $icon $destination $source (Get-HerdrInstall $destination)
    Assert ((Get-Content "$destination\herdr-app.exe") -eq "new build") "Replacement kept the old binary"
    Assert ((Get-ChildItem (Split-Path $destination)).Count -eq 1) "Replacement left temporary files"
    Assert ((Get-ChildItem "$destination\shortcut-backups" -Filter '*.lnk').Count -eq 1) "Reinstall lost shortcut backups"
    Set-HerdrAppShortcuts $destination $desktop $programs $profile
    Assert ((Get-ChildItem "$destination\shortcut-backups" -Filter '*.lnk').Count -eq 1) "Unchanged shortcut was backed up again"

    # Stop a replacement right after it moved the previous build aside, as Ctrl+C would.
    $claimed = Join-Path $tmp 'claimed'
    $stopped = [PowerShell]::Create()
    [void]$stopped.AddScript({
        param($installer, $binary, $icon, $destination, $source, $claimed)
        . $installer
        function Rename-Item($LiteralPath, $NewName) {
            Microsoft.PowerShell.Management\Rename-Item -LiteralPath $LiteralPath -NewName $NewName
            if ($NewName -like '*.old-*') { Set-Content -LiteralPath $claimed -Value 'claimed'; Start-Sleep -Seconds 60 }
        }
        Install-HerdrAppFiles $binary $icon $destination $source (Get-HerdrInstall $destination)
    }).AddArgument("$PSScriptRoot\install-windows.ps1").AddArgument($binary).AddArgument($icon).AddArgument($destination).AddArgument($source).AddArgument($claimed)
    $run = $stopped.BeginInvoke()
    $deadline = (Get-Date).AddSeconds(30)
    while (-not (Test-Path -LiteralPath $claimed)) {
        Assert ((Get-Date) -lt $deadline) "The replacement never moved the previous build aside"
        Start-Sleep -Milliseconds 20
    }
    $stopped.Stop()
    $stop = $null
    try { $stopped.EndInvoke($run) } catch { $stop = $_.Exception.InnerException }
    $stopped.Dispose()
    Assert ($stop -is [System.Management.Automation.PipelineStoppedException]) "The replacement was not stopped: $stop"
    Assert ((Test-Path -LiteralPath "$destination\herdr-app.exe") -and (Get-Content "$destination\herdr-app.exe") -eq "new build") "A stopped replacement lost the previous build"
    Assert ((Get-ChildItem (Split-Path $destination)).Count -eq 1) "A stopped replacement left temporary files"

    $shared = Add-FixtureCommit shared.txt "shared" "shared work"
    Invoke-FixtureGit switch -q -c chat
    $chat = Add-FixtureCommit chat.txt "unread badges" "chat: unread badges"
    Invoke-FixtureGit switch -q -c docs master
    $docs = Add-FixtureCommit docs.txt "preview pane" "docs: preview pane"
    Invoke-FixtureGit switch -q -c picked
    Invoke-FixtureGit cherry-pick $chat | Out-Null
    $picked = Invoke-FixtureGit rev-parse HEAD
    Invoke-FixtureGit switch -q -c feature master
    Add-FixtureCommit feature.txt "part one" "feature: part one" | Out-Null
    $feature = Add-FixtureCommit feature.txt @("part one", "part two") "feature: part two"
    Invoke-FixtureGit switch -q -c squashed master
    Invoke-FixtureGit merge -q --squash feature | Out-Null
    Invoke-FixtureGit commit -q --no-verify -m "feature (#1)"
    $later = Add-FixtureCommit later.txt "later" "later work"
    $noRecord = 'It has no readable revision record, so changes it has and this build lacks cannot be listed.'
    function Get-Change($Revision) { Invoke-FixtureGit log -1 --format='%h %s' $Revision }
    function Get-Build($Revision, $Dirty = $false) { [pscustomobject]@{ revision = $Revision; branch = $null; dirty = $Dirty } }
    function Assert-Comparison($Old, $New, $Adds, $Drops, $Unverified, $Diverged, $Case) {
        $expected = [pscustomobject]@{ Adds = @($Adds); Drops = @($Drops); Unverified = @($Unverified); Diverged = $Diverged } | ConvertTo-Json -Compress
        $actual = Compare-HerdrBuilds $repo $Old $New | ConvertTo-Json -Compress
        Assert ($actual -ceq $expected) "$Case compared as $actual, expected $expected"
    }
    Assert-Comparison (Get-Build $shared) (Get-Build $chat) (Get-Change $chat) @() @() $false "An upgrade"
    Assert-Comparison (Get-Build $chat) (Get-Build $docs) (Get-Change $docs) (Get-Change $chat) @() $true "Docs over chat"
    Assert-Comparison (Get-Build $docs) (Get-Build $chat) (Get-Change $chat) (Get-Change $docs) @() $true "Chat over docs"
    Assert-Comparison (Get-Build $chat) (Get-Build $picked) (Get-Change $docs) @() @() $true "A cherry-picked chat change"
    Assert-Comparison (Get-Build $feature) (Get-Build $later) (Get-Change $later) @() @() $true "A squashed feature"
    Assert-Comparison $null (Get-Build $chat) @() @() $noRecord $false "A build with no record"
    Assert-Comparison (Get-Build ('0' * 40)) (Get-Build $chat) @() @() 'Its revision is not in this repository, so changes it has and this build lacks cannot be listed.' $false "An unknown revision"
    Assert-Comparison (Get-Build $shared $true) (Get-Build $chat) (Get-Change $chat) @() 'It was built with uncommitted changes, which cannot be compared.' $false "A build with uncommitted changes"
    Assert-Comparison (Get-Build $chat) (Get-Build $chat $true) 'uncommitted changes in this checkout' @() @() $false "Uncommitted changes over their commit"

    function Read-Host { $answer }
    foreach ($answer in "y", "Y", "yes", "YES", "Yes") { Assert (Confirm-HerdrInstall) "The question refused '$answer'" }
    foreach ($answer in $null, "", "n", "no", "yep", " y", "yes please") { Assert (-not (Confirm-HerdrInstall)) "The question accepted '$answer'" }
    Remove-Item Function:Read-Host

    $listed = @(Write-HerdrChanges "This build may drop" @(1..22 | ForEach-Object { "change $_" }) 6>&1 | ForEach-Object { "$($_.MessageData)" })
    Assert (($listed -join "`n") -ceq ((@("  This build may drop 22 changes:") + @(1..20 | ForEach-Object { "    change $_" }) + @("    and 2 more")) -join "`n")) "A long change list printed: $($listed -join ' | ')"

    $flow = Join-Path $tmp "flow"
    $installTo = Join-Path $flow "Programs\herdr-app"
    $flowDesktop = Join-Path $flow "Desktop"
    $flowPrograms = Join-Path $flow "Start menu"
    New-Item -ItemType Directory -Path $flowDesktop, $flowPrograms | Out-Null
    $built = {
        param($Source)
        $path = Join-Path $flow "build-$($Source.revision).exe"
        Set-Content -LiteralPath $path -Value "built from $($Source.revision)"
        $path
    }
    $mustNotAsk = { throw "The install asked before a safe replacement" }
    function Invoke-Install($Confirm, $Build = $built) {
        $lines = @()
        $warnings = @()
        $result = Install-HerdrApp $repo $installTo $flowDesktop $flowPrograms $profile $Build $Confirm 6>&1 3>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.InformationRecord]) { $lines += "$($_.MessageData)" }
            elseif ($_ -is [System.Management.Automation.WarningRecord]) { $warnings += $_.Message }
            else { $_ }
        }
        [pscustomobject]@{ Result = $result; Report = $lines -join "`n"; Warnings = $warnings -join "`n" }
    }
    function Get-Shortcuts { (Get-ChildItem $flowDesktop, $flowPrograms -Filter *.lnk | ForEach-Object { $_.Name + ' ' + [Convert]::ToBase64String([IO.File]::ReadAllBytes($_.FullName)) }) -join ',' }
    # A shortcut an install would rewrite, so leaving it alone is observable.
    function Set-EarlierShortcut {
        $link = (New-Object -ComObject WScript.Shell).CreateShortcut("$flowPrograms\Herdr.lnk")
        $link.TargetPath = "$flow\an earlier build.exe"
        $link.Save()
        Get-Shortcuts
    }
    function Assert-Installed($Revision, $Case) {
        Assert ((Get-Content "$installTo\herdr-app.exe") -eq "built from $Revision") "$Case left the wrong build installed"
        Assert ((Read-HerdrBuild $installTo).revision -eq $Revision) "$Case left the wrong revision recorded"
        Assert ((Get-ChildItem (Split-Path $installTo)).Count -eq 1) "$Case left temporary files"
    }

    Invoke-FixtureGit switch -q master
    $run = Invoke-Install $mustNotAsk
    Assert ($run.Result -is [bool] -and $run.Result) "A first install did not finish"
    Assert ($run.Report -ceq "Installing $shared (master).") "A first install reported: $($run.Report)"
    Assert-Installed $shared "A first install"

    Invoke-FixtureGit switch -q chat
    $run = Invoke-Install $mustNotAsk
    Assert ($run.Result -is [bool] -and $run.Result) "An upgrade did not finish"
    Assert ($run.Report -ceq (@("Installing $chat (chat).", "Installed now: $shared (master).", "  This build adds 1 change:", "    $(Get-Change $chat)") -join "`n")) "An upgrade reported: $($run.Report)"
    Assert-Installed $chat "An upgrade"

    $shortcuts = Set-EarlierShortcut
    Invoke-FixtureGit switch -q docs
    $run = Invoke-Install { $false }
    Assert ($run.Result -is [bool] -and -not $run.Result) "A declined install reported success"
    Assert ($run.Report -ceq (@("Installing $docs (docs).", "Installed now: $chat (chat).", "  This build adds 1 change:", "    $(Get-Change $docs)",
        "  This build may drop 1 change:", "    $(Get-Change $chat)", "Cancelled. The installed build and its shortcuts are unchanged.") -join "`n")) "A divergent install reported: $($run.Report)"
    Assert-Installed $chat "A declined install"
    Assert ((Get-Shortcuts) -ceq $shortcuts) "A declined install changed the shortcuts"
    $run = Invoke-Install { $true }
    Assert ($run.Result -is [bool] -and $run.Result) "An accepted install did not finish"
    Assert-Installed $docs "An accepted install"

    $shortcuts = Set-EarlierShortcut
    Invoke-FixtureGit switch -q chat
    $concurrent = {
        param($Source)
        $other = [pscustomobject]@{ revision = $shared; branch = "master"; dirty = $false }
        Install-HerdrAppFiles (& $built $other) $icon $installTo $other (Get-HerdrInstall $installTo)
        & $built $Source
    }
    $errorText = $null
    try { Invoke-Install { $true } $concurrent | Out-Null } catch { $errorText = $_.ToString() }
    Assert ($errorText -ceq "Another install replaced $installTo after this one compared it. Nothing was changed; run the install again to compare against that build.") "A concurrent replacement was not caught: $errorText"
    Assert-Installed $shared "A concurrent replacement"
    Assert ((Get-Shortcuts) -ceq $shortcuts) "A concurrent replacement changed the shortcuts"

    # Another install swaps the folder in the instant before this one moves it aside.
    $docsBuild = [pscustomobject]@{ revision = $docs; branch = "docs"; dirty = $false }
    $script:race = { Install-HerdrAppFiles (& $built $docsBuild) $icon $installTo $docsBuild (Get-HerdrInstall $installTo) }
    function Rename-Item($LiteralPath, $NewName) {
        if ($NewName -like '*.old-*' -and $script:race) { $race = $script:race; $script:race = $null; & $race }
        Microsoft.PowerShell.Management\Rename-Item -LiteralPath $LiteralPath -NewName $NewName
    }
    $errorText = $null
    try { Install-HerdrAppFiles (& $built $source) $icon $installTo $source (Get-HerdrInstall $installTo) }
    catch { $errorText = $_.ToString() }
    Remove-Item Function:Rename-Item
    Assert ($errorText -like "Another install replaced *") "A replacement racing the move aside was not caught: $errorText"
    Assert-Installed $docs "A replacement racing the move aside"

    Remove-Item -LiteralPath "$installTo\herdr-app.build.json"
    $shortcuts = Set-EarlierShortcut
    $run = Invoke-Install { $false }
    Assert ($run.Result -is [bool] -and -not $run.Result) "A declined install over a build with no record reported success"
    Assert ($run.Report -ceq (@("Installing $chat (chat).", "Installed now: revision unknown.", "  $noRecord", "Cancelled. The installed build and its shortcuts are unchanged.") -join "`n")) "An install over a build with no record reported: $($run.Report)"
    Assert ((Get-Content "$installTo\herdr-app.exe") -eq "built from $docs" -and -not (Test-Path "$installTo\herdr-app.build.json")) "A declined install changed a build with no record"
    Assert ((Get-Shortcuts) -ceq $shortcuts) "A declined install over a build with no record changed the shortcuts"
    $run = Invoke-Install { $true }
    Assert-Installed $chat "An accepted install over a build with no record"

    Invoke-FixtureGit switch -q feature
    $run = Invoke-Install { $true }
    Invoke-FixtureGit switch -q squashed
    $run = Invoke-Install $mustNotAsk
    Assert ($run.Report -ceq (@("Installing $later (squashed).", "Installed now: $feature (feature).", "  This build adds 1 change:", "    $(Get-Change $later)",
        "  It is not an ancestor of this build, but this build has all of its changes.") -join "`n")) "An install over a squashed feature reported: $($run.Report)"
    Assert-Installed $later "An install over a squashed feature"

    # A copy of ping stands in for an open window: a process running the installed file.
    $pinger = Join-Path $flow "pinger.exe"
    Copy-Item -LiteralPath "$env:SystemRoot\System32\PING.EXE" -Destination $pinger
    function Start-Window {
        $script:windows += Start-Process -FilePath "$installTo\herdr-app.exe" -ArgumentList "-n", "60", "127.0.0.1" -WindowStyle Hidden -PassThru
        $script:windows[-1]
    }
    Install-HerdrAppFiles $pinger $icon $installTo $source (Get-HerdrInstall $installTo)
    Set-Content -LiteralPath "$installTo\herdr-app.build.json" -Value '{"revision":"not a revision"}'
    $window = Start-Window
    Invoke-FixtureGit switch -q chat
    $run = Invoke-Install { $true }
    Assert ($run.Report -ceq (@("Installing $chat (chat).", "Installed now: revision unknown.", "  $noRecord",
        "Still running until you quit and reopen Herdr: revision unknown.") -join "`n")) "An install under a window with no record reported: $($run.Report)"
    Assert ((Read-HerdrBuild $installTo).revision -eq $chat) "The installed file does not record the new build"
    $kept = @(Get-ChildItem (Split-Path $installTo) -Directory -Filter "herdr-app.old-*")
    Assert ($kept.Count -eq 1 -and (Test-Path "$($kept[0].FullName)\herdr-app.exe") -and $run.Warnings -ceq "Previous build remains at $($kept[0].FullName). Remove it after quitting Herdr.") "The running build's folder was not kept whole: $($run.Warnings)"

    Invoke-FixtureGit switch -q docs
    $run = Invoke-Install { $false }
    Assert ($run.Report -ceq (@("Installing $docs (docs).", "Installed now: $chat (chat).", "  This build adds 1 change:", "    $(Get-Change $docs)",
        "  This build may drop 1 change:", "    $(Get-Change $chat)", "Still running from an earlier install: revision unknown.", "  $noRecord",
        "Cancelled. The installed build and its shortcuts are unchanged.") -join "`n")) "An install beside a window running a replaced build reported: $($run.Report)"

    $window.Kill()
    $window.WaitForExit()
    Remove-Item -LiteralPath "$($kept[0].FullName)\herdr-app.exe"
    $chatBuild = [pscustomobject]@{ revision = $chat; branch = "chat"; dirty = $false }
    Install-HerdrAppFiles $pinger $icon $installTo $chatBuild (Get-HerdrInstall $installTo)
    $window = Start-Window
    $run = Invoke-Install { $true }
    Assert ($run.Report -ceq (@("Installing $docs (docs).", "Installed now: $chat (chat).", "  This build adds 1 change:", "    $(Get-Change $docs)",
        "  This build may drop 1 change:", "    $(Get-Change $chat)",
        "Still running until you quit and reopen Herdr: $chat (chat).") -join "`n")) "An install under a window running a recorded build reported: $($run.Report)"
    Assert ((Read-HerdrBuild $installTo).revision -eq $docs) "The installed file does not record the new build"

    # Fail the promotion, then the rollback too, using real moves otherwise.
    function Rename-Item {
        param($LiteralPath, $NewName)
        $script:moves++
        if ($script:failMoves -contains $script:moves) { throw "injected move failure $script:moves" }
        Microsoft.PowerShell.Management\Rename-Item -LiteralPath $LiteralPath -NewName $NewName
    }
    foreach ($failures in @(@(2), @(2, 3))) {
        $script:moves = 0
        $script:failMoves = $failures
        $errorText = $null
        try { Install-HerdrAppFiles $binary $icon $destination $source (Get-HerdrInstall $destination) }
        catch { $errorText = $_.ToString() }
        Assert ($null -ne $errorText) "Failed installation reported success"
        if ($failures.Count -eq 1) {
            Assert ((Get-Content "$destination\herdr-app.exe") -eq "new build") "Rollback lost the previous build"
        } else {
            $backup = Get-ChildItem (Split-Path $destination) -Directory -Filter "herdr-app.old-*"
            Assert ($backup.Count -eq 1) "Failed rollback lost the backup"
            Assert ($errorText.Contains($backup.FullName)) "Failed rollback did not report the backup path"
            Assert ((Get-Content "$($backup.FullName)\herdr-app.exe") -eq "new build") "Failed rollback damaged the backup"
        }
        Assert (-not (Get-ChildItem (Split-Path $destination) -Directory -Filter "herdr-app.install-*")) "Failed install left staging files"
    }
    Write-Host "Installer revision record, comparison, cancellation, concurrent replacement, running build, file replacement and rollback checks passed."
} finally {
    foreach ($window in $windows) { if (-not $window.HasExited) { $window.Kill(); $window.WaitForExit() } }
    Remove-Item Function:Rename-Item -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $tmp -Recurse -Force
}
