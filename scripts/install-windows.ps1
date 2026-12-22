# Builds this checkout and installs it for the current Windows user.

# The source a checkout builds: its commit, its branch (none when detached), and
# whether uncommitted changes go into the build.
function Get-HerdrSourceBuild($Repo) {
    $revision = git -C $Repo rev-parse HEAD
    if ($LASTEXITCODE) { throw "Cannot read the revision of $Repo (git exit $LASTEXITCODE)." }
    $branch = git -C $Repo symbolic-ref --short -q HEAD
    $changes = git -C $Repo status --porcelain
    if ($LASTEXITCODE) { throw "Cannot read the status of $Repo (git exit $LASTEXITCODE)." }
    [pscustomobject]@{ revision = $revision; branch = $branch; dirty = [bool]$changes }
}

# The build an install folder records, or $null when it was installed before
# revisions were recorded or the record is unreadable.
function Read-HerdrBuild($Folder) {
    try { $build = Get-Content -LiteralPath (Join-Path $Folder 'herdr-app.build.json') -Raw -ErrorAction Stop | ConvertFrom-Json }
    catch { return $null }
    if ($build.revision -match '^[0-9a-f]{40,64}$') { $build } else { $null }
}

function Format-HerdrBuild($Build) {
    if (-not $Build) { return 'revision unknown' }
    $notes = @($Build.branch) + @(if ($Build.dirty) { 'uncommitted changes' }) | Where-Object { $_ }
    if ($notes) { "$($Build.revision) ($($notes -join ', '))" } else { $Build.revision }
}

# Every file in a folder with its content hash, or $null when the folder is
# missing. Another install replacing the folder changes it. .NET hashes here:
# Get-FileHash fails to load in Windows PowerShell started from PowerShell 7.
function Get-HerdrFingerprint($Folder) {
    if (-not (Test-Path -LiteralPath $Folder)) { return $null }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        (Get-ChildItem -LiteralPath $Folder -Recurse -File -Force | Sort-Object FullName | ForEach-Object {
            $stream = [IO.File]::OpenRead($_.FullName)
            try { $_.FullName.Substring($Folder.Length) + ' ' + [BitConverter]::ToString($sha.ComputeHash($stream)) }
            finally { $stream.Dispose() }
        }) -join "`n"
    } finally {
        $sha.Dispose()
    }
}

# What an install folder holds now, and the builds still running from folders
# that earlier installs moved aside because a running Herdr held them.
function Get-HerdrInstall($Destination) {
    $Destination = [IO.Path]::GetFullPath($Destination)
    $moved = @(Get-ChildItem -LiteralPath (Split-Path $Destination) -Directory -Filter "$(Split-Path $Destination -Leaf).old*" -ErrorAction SilentlyContinue)
    [pscustomobject]@{
        Build = Read-HerdrBuild $Destination
        Fingerprint = Get-HerdrFingerprint $Destination
        Running = @($moved | Where-Object { Test-HerdrRunning (Join-Path $_.FullName 'herdr-app.exe') } | ForEach-Object { Read-HerdrBuild $_.FullName })
    }
}

# Windows keeps a running program's file from being opened for writing, wherever
# its folder has moved since. Process paths can't tell: they keep the folder name
# a process started from.
function Test-HerdrRunning($Binary) {
    if (-not (Test-Path -LiteralPath $Binary)) { return $false }
    try { [IO.File]::Open($Binary, 'Open', 'ReadWrite', 'ReadWrite').Dispose(); $false }
    catch [IO.IOException] { $true }
}

# Commits in $Want with changes $Have lacks, as "<hash> <subject>" lines. A
# change $Have has under another commit, cherry-picked or squashed, is not missing.
function Get-HerdrMissingChanges($Repo, $Have, $Want) {
    $tree = git -C $Repo rev-parse "$Have^{tree}"
    $merged = @(git -C $Repo merge-tree --write-tree $Have $Want)
    if ($LASTEXITCODE -eq 0 -and $merged[0] -eq $tree) { return }
    foreach ($line in git -C $Repo log --no-merges --format='%H %h %s' "$Have..$Want") {
        $commit, $short, $subject = $line -split ' ', 3
        $applied = @(git -C $Repo merge-tree --write-tree --merge-base "$commit^" $Have $commit)
        if ($LASTEXITCODE -ne 0 -or $applied[0] -ne $tree) { "$short $subject" }
    }
}

# What installing $New over $Old adds and may drop, and why that list may be incomplete.
function Compare-HerdrBuilds($Repo, $Old, $New) {
    $result = [pscustomobject]@{ Adds = @(); Drops = @(); Unverified = @(); Diverged = $false }
    if (-not $Old) {
        $result.Unverified = @('It has no readable revision record, so changes it has and this build lacks cannot be listed.')
    } elseif (-not (git -C $Repo rev-parse -q --verify "$($Old.revision)^{commit}")) {
        $result.Unverified = @('Its revision is not in this repository, so changes it has and this build lacks cannot be listed.')
    } else {
        if ($Old.dirty) { $result.Unverified = @('It was built with uncommitted changes, which cannot be compared.') }
        $result.Adds = @(Get-HerdrMissingChanges $Repo $Old.revision $New.revision)
        $result.Drops = @(Get-HerdrMissingChanges $Repo $New.revision $Old.revision)
        git -C $Repo merge-base --is-ancestor $Old.revision $New.revision
        $result.Diverged = $LASTEXITCODE -ne 0
    }
    if ($New.dirty) { $result.Adds += 'uncommitted changes in this checkout' }
    $result
}

function Install-HerdrAppFiles($Binary, $Icon, $Destination, $Build, $Compared) {
    $ErrorActionPreference = "Stop"
    $Destination = [IO.Path]::GetFullPath($Destination)
    $stage = "$Destination.install-$([guid]::NewGuid().ToString('N'))"
    $backup = "$Destination.old-$([guid]::NewGuid().ToString('N'))"
    $installed = $false
    $failure = 'it was stopped'
    try {
        New-Item -ItemType Directory -Path $stage -Force | Out-Null
        Copy-Item -LiteralPath $Binary -Destination "$stage\herdr-app.exe"
        Copy-Item -LiteralPath $Icon -Destination "$stage\herdr-app.svg"
        Copy-Item -LiteralPath "$PSScriptRoot\..\distribution\uninstall.ps1" -Destination $stage
        Copy-Item -LiteralPath "$PSScriptRoot\..\distribution\launch-profile.ps1" -Destination $stage
        # `herdr-app --version` reads this; .NET writes it without the BOM Rust's JSON parser rejects.
        [IO.File]::WriteAllText("$stage\herdr-app.build.json", ($Build | ConvertTo-Json -Compress))
        $shortcutBackups = Join-Path $Destination 'shortcut-backups'
        if (Test-Path -LiteralPath $shortcutBackups) {
            Copy-Item -LiteralPath $shortcutBackups -Destination $stage -Recurse
        }
        # Renaming the folder leaves an already running app alive. Checking it
        # only after moving it aside leaves no gap for another install to swap it.
        if (Test-Path -LiteralPath $Destination) {
            Rename-Item -LiteralPath $Destination -NewName (Split-Path $backup -Leaf)
        }
        if ((Get-HerdrFingerprint $backup) -cne $Compared.Fingerprint) {
            throw "Another install replaced $Destination after this one compared it. Nothing was changed; run the install again to compare against that build."
        }
        Rename-Item -LiteralPath $stage -NewName (Split-Path $Destination -Leaf)
        $installed = $true
    } catch {
        $failure = $_
        throw
    } finally {
        # Stopping the install (Ctrl+C) skips the catch but still runs this.
        $restoreError = $null
        if (-not $installed -and (Test-Path -LiteralPath $backup)) {
            try { Rename-Item -LiteralPath $backup -NewName (Split-Path $Destination -Leaf) }
            catch { $restoreError = "Installation failed: $failure. Could not restore the previous build at ${backup}: $_" }
        }
        if (Test-Path -LiteralPath $stage) {
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
        if ($restoreError) { throw $restoreError }
        if ($installed -and (Test-Path -LiteralPath $backup)) {
            # A running Herdr locks its executable. Then the whole folder stays, so
            # its record still names the build that process runs.
            try {
                Get-ChildItem -LiteralPath $backup -Filter 'herdr-app.exe' | Remove-Item -Force
                Remove-Item -LiteralPath $backup -Recurse -Force
            }
            catch { Write-Warning "Previous build remains at $backup. Remove it after quitting Herdr." }
        }
    }
}

function Set-HerdrAppShortcuts($Destination, $Desktop, $Programs, $ProfileRoot) {
    $ErrorActionPreference = "Stop"
    $binary = Join-Path $Destination "herdr-app.exe"
    $profile = Test-Path -LiteralPath (Join-Path $ProfileRoot "app") -PathType Container
    $shell = New-Object -ComObject WScript.Shell
    $desktopName = if ($profile) { "Herdr Conversations.lnk" } else { "Herdr.lnk" }
    foreach ($path in @((Join-Path $Desktop $desktopName), (Join-Path $Programs "Herdr.lnk"))) {
        $link = $shell.CreateShortcut($path)
        $target = $binary
        $arguments = ""
        if ($profile) {
            $target = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
            $launcher = Join-Path $Destination "launch-profile.ps1"
            $arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launcher`" -ProfileRoot `"$ProfileRoot`" -Session erik-conversations"
        }
        if ((Test-Path -LiteralPath $path) -and ($link.TargetPath -ne $target -or $link.Arguments -ne $arguments)) {
            $backups = Join-Path $Destination "shortcut-backups"
            New-Item -ItemType Directory -Path $backups -Force | Out-Null
            $name = [IO.Path]::GetFileNameWithoutExtension($path)
            Copy-Item -LiteralPath $path -Destination (Join-Path $backups "$name.$([guid]::NewGuid().ToString('N')).lnk")
        }
        $link.TargetPath = $target
        $link.Arguments = $arguments
        $link.WorkingDirectory = $env:USERPROFILE
        $link.IconLocation = "$binary,0"
        $link.Description = "Latest installed Herdr with your workspaces and running sessions"
        $link.Save()
    }
}

function Write-HerdrChanges($Title, $Lines) {
    if (-not $Lines) { return }
    Write-Host "  $Title $($Lines.Count) change$(if ($Lines.Count -ne 1) { 's' }):"
    $Lines | Select-Object -First 20 | ForEach-Object { Write-Host "    $_" }
    if ($Lines.Count -gt 20) { Write-Host "    and $($Lines.Count - 20) more" }
}

# Only y or yes, in any letter case, installs; any other answer or none cancels.
function Confirm-HerdrInstall {
    (Read-Host "Install it anyway? [y/N]") -match '^y(es)?$'
}

# The whole install, with the build and the question passed in so tests can run
# it on disposable folders. Returns $false when the person declines.
function Install-HerdrApp($Repo, $Destination, $Desktop, $Programs, $ProfileRoot, $Build, $Confirm) {
    $ErrorActionPreference = "Stop"
    $source = Get-HerdrSourceBuild $Repo
    $before = Get-HerdrInstall $Destination
    Write-Host "Installing $(Format-HerdrBuild $source)."
    # An open window keeps the build it started with, which an earlier install
    # may already have replaced on disk; reopening Herdr drops that build too.
    $baselines = @(
        if ($null -ne $before.Fingerprint) { [pscustomobject]@{ Name = 'Installed now'; Build = $before.Build } }
        foreach ($running in $before.Running) { [pscustomobject]@{ Name = 'Still running from an earlier install'; Build = $running } }
    )
    $ask = $false
    foreach ($baseline in $baselines) {
        $change = Compare-HerdrBuilds $Repo $baseline.Build $source
        Write-Host "$($baseline.Name): $(Format-HerdrBuild $baseline.Build)."
        Write-HerdrChanges 'This build adds' $change.Adds
        Write-HerdrChanges 'This build may drop' $change.Drops
        $change.Unverified | ForEach-Object { Write-Host "  $_" }
        if ($change.Diverged -and -not $change.Drops) { Write-Host '  It is not an ancestor of this build, but this build has all of its changes.' }
        $ask = $ask -or $change.Drops -or $change.Unverified
    }
    if ($ask -and -not (& $Confirm)) {
        Write-Host 'Cancelled. The installed build and its shortcuts are unchanged.'
        return $false
    }
    $binary = & $Build $source
    Install-HerdrAppFiles $binary (Join-Path $Repo 'assets\icons\herdr-ui-icon-clean.svg') $Destination $source $before
    Set-HerdrAppShortcuts $Destination $Desktop $Programs $ProfileRoot
    foreach ($running in (Get-HerdrInstall $Destination).Running) {
        Write-Host "Still running until you quit and reopen Herdr: $(Format-HerdrBuild $running)."
    }
    $true
}

# Dot-sourcing exposes the functions to isolated installer tests without installing.
if ($MyInvocation.InvocationName -eq '.') { return }
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\..\distribution\uninstall.ps1"
if ($env:OS -ne "Windows_NT") { throw "This installer requires Windows." }

$dir = Join-Path $env:LOCALAPPDATA "Programs\herdr-app"
Push-Location "$PSScriptRoot\.."
try {
    $build = {
        cargo build --release --locked --target-dir target | Out-Host
        if ($LASTEXITCODE) { throw "Herdr build failed (exit $LASTEXITCODE)." }
        "target\release\herdr-app.exe"
    }
    $done = Install-HerdrApp (Get-Location).Path $dir ([Environment]::GetFolderPath("Desktop")) `
        ([Environment]::GetFolderPath("Programs")) (Join-Path $env:LOCALAPPDATA "HerdrConversations") `
        $build { Confirm-HerdrInstall }
    if ($done) {
        $version = cargo pkgid --locked -p herdr-app
        if ($LASTEXITCODE) { throw "Could not read Herdr's package version (exit $LASTEXITCODE)." }
    }
} finally {
    Pop-Location
}
if (-not $done) { exit 1 }

# Keep literal %VARIABLES% and the existing registry value type in PATH.
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Environment", $true)
try {
    $raw = [string]$key.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $listed = $raw -split ";" | Where-Object { $_.Trim().TrimEnd("\") -ieq $dir.TrimEnd("\") }
    if (-not $listed) {
        $kind = if ($key.GetValueNames() -contains "Path") { $key.GetValueKind("Path") } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
        $key.SetValue("Path", $(if ($raw) { "$($raw.TrimEnd(';'));$dir" } else { $dir }), $kind)
        [Environment]::SetEnvironmentVariable("HERDR_INSTALLING", "1", "User")
        [Environment]::SetEnvironmentVariable("HERDR_INSTALLING", $null, "User")
    }
} finally {
    $key.Close()
}
if (($env:Path -split ";") -notcontains $dir) { $env:Path += ";$dir" }
Register-HerdrUninstall $dir ($version -replace '^.*#(?:.*@)?', '')
Write-Host "Installed herdr-app. Quit and reopen Herdr to use the new build."
