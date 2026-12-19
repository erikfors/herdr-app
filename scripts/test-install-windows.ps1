$ErrorActionPreference = "Stop"
. "$PSScriptRoot\install-windows.ps1"

function Assert($Condition, $Message) {
    if (-not $Condition) { throw $Message }
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) "herdr-install-test-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
    $binary = Join-Path $tmp "build.exe"
    $icon = Join-Path $tmp "icon.svg"
    $destination = Join-Path $tmp "Programs\herdr-app"
    Set-Content -LiteralPath $binary -Value "first build"
    Set-Content -LiteralPath $icon -Value "icon"
    Install-HerdrAppFiles $binary $icon $destination
    Assert ((Get-Content "$destination\herdr-app.exe") -eq "first build") "First install lost the binary"
    Assert ((Get-Content "$destination\herdr-app.svg") -eq "icon") "First install lost the icon"
    Assert (Test-Path "$destination\uninstall.ps1") "First install lost the uninstaller"
    Assert (Test-Path "$destination\launch-profile.ps1") "First install lost the profile launcher"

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
    $oldShortcut = "$desktop\Herdr Conversations.lnk"
    $old = $shell.CreateShortcut($oldShortcut)
    $old.TargetPath = "$tmp\old-build.exe"
    $old.Arguments = ""
    $old.Save()
    Set-HerdrAppShortcuts $destination $desktop $programs $profile
    Assert ((Get-ChildItem "$destination\shortcut-backups" -Filter '*.lnk').Count -eq 1) "Old shortcut was not backed up"

    Set-Content -LiteralPath $binary -Value "new build"
    Install-HerdrAppFiles $binary $icon $destination
    Assert ((Get-Content "$destination\herdr-app.exe") -eq "new build") "Replacement kept the old binary"
    Assert ((Get-ChildItem (Split-Path $destination)).Count -eq 1) "Replacement left temporary files"
    Assert ((Get-ChildItem "$destination\shortcut-backups" -Filter '*.lnk').Count -eq 1) "Reinstall lost shortcut backups"
    Set-HerdrAppShortcuts $destination $desktop $programs $profile
    Assert ((Get-ChildItem "$destination\shortcut-backups" -Filter '*.lnk').Count -eq 1) "Unchanged shortcut was backed up again"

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
        try { Install-HerdrAppFiles $binary $icon $destination }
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
    Write-Host "Installer file replacement and rollback checks passed."
} finally {
    Remove-Item Function:Rename-Item -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $tmp -Recurse -Force
}
