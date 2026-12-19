# Builds this checkout and installs it for the current Windows user.
function Install-HerdrAppFiles($Binary, $Icon, $Destination) {
    $ErrorActionPreference = "Stop"
    $Destination = [IO.Path]::GetFullPath($Destination)
    $stage = "$Destination.install-$([guid]::NewGuid().ToString('N'))"
    $backup = "$Destination.old-$([guid]::NewGuid().ToString('N'))"
    $installed = $false
    try {
        New-Item -ItemType Directory -Path $stage -Force | Out-Null
        Copy-Item -LiteralPath $Binary -Destination "$stage\herdr-app.exe"
        Copy-Item -LiteralPath $Icon -Destination "$stage\herdr-app.svg"
        Copy-Item -LiteralPath "$PSScriptRoot\..\distribution\uninstall.ps1" -Destination $stage
        Copy-Item -LiteralPath "$PSScriptRoot\..\distribution\launch-profile.ps1" -Destination $stage
        $shortcutBackups = Join-Path $Destination 'shortcut-backups'
        if (Test-Path -LiteralPath $shortcutBackups) {
            Copy-Item -LiteralPath $shortcutBackups -Destination $stage -Recurse
        }
        # Renaming the folder leaves an already running app alive.
        if (Test-Path -LiteralPath $Destination) {
            Rename-Item -LiteralPath $Destination -NewName (Split-Path $backup -Leaf)
        }
        try {
            Rename-Item -LiteralPath $stage -NewName (Split-Path $Destination -Leaf)
        } catch {
            $installError = $_
            if (Test-Path -LiteralPath $backup) {
                try {
                    Rename-Item -LiteralPath $backup -NewName (Split-Path $Destination -Leaf)
                } catch {
                    throw "Installation failed: $installError. Could not restore the previous build at ${backup}: $_"
                }
            }
            throw $installError
        }
        $installed = $true
    } finally {
        if (Test-Path -LiteralPath $stage) {
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
        if ($installed -and (Test-Path -LiteralPath $backup)) {
            try { Remove-Item -LiteralPath $backup -Recurse -Force }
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

# Dot-sourcing exposes only the file operation for isolated installer tests.
if ($MyInvocation.InvocationName -eq '.') { return }
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\..\distribution\uninstall.ps1"
if ($env:OS -ne "Windows_NT") { throw "This installer requires Windows." }

Push-Location "$PSScriptRoot\.."
try {
    cargo build --release --locked --target-dir target
    if ($LASTEXITCODE) { throw "Herdr build failed (exit $LASTEXITCODE)." }
    $dir = Join-Path $env:LOCALAPPDATA "Programs\herdr-app"
    Install-HerdrAppFiles "target\release\herdr-app.exe" "assets\icons\herdr-ui-icon-clean.svg" $dir
    $version = cargo pkgid --locked -p herdr-app
    if ($LASTEXITCODE) { throw "Could not read Herdr's package version (exit $LASTEXITCODE)." }
} finally {
    Pop-Location
}

Set-HerdrAppShortcuts $dir ([Environment]::GetFolderPath("Desktop")) `
    ([Environment]::GetFolderPath("Programs")) (Join-Path $env:LOCALAPPDATA "HerdrConversations")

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
