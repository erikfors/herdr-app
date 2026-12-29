param([string]$Binary = "$PSScriptRoot\..\target\debug\herdr-app.exe", [switch]$SecondMonitor)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$app = (Resolve-Path -LiteralPath $Binary).Path
$core = (Get-Command hc.exe -CommandType Application).Source
$session = 'doc' + [guid]::NewGuid().ToString('N').Substring(0, 16)
$trial = Join-Path ([IO.Path]::GetTempPath()) $session
$work = Join-Path $trial 'Work'
$appHome = Join-Path $trial 'app'
if ($SecondMonitor) { . "$PSScriptRoot\chat-cpu\display.ps1" }

Add-Type @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;

public class DocumentWindow {
    [StructLayout(LayoutKind.Sequential)]
    struct GuiThreadInfo {
        public int size, flags;
        public IntPtr active, focus, capture, menuOwner, moveSize, caret;
        public int left, top, right, bottom;
    }
    delegate bool EnumProc(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll", SetLastError=true)] static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, EnumProc callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, [Out] int[] rect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, [Out] int[] rect);
    [DllImport("user32.dll")] static extern int MapWindowPoints(IntPtr from, IntPtr to, [In, Out] int[] points, int count);
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    public IntPtr Focus;
    public int Width;
    public Dictionary<IntPtr, string> Children = new Dictionary<IntPtr, string>();

    public DocumentWindow(IntPtr parent, int expectedPid) {
        uint thread = GetWindowThreadProcessId(parent, out int pid);
        if (thread == 0 || pid != expectedPid) throw new Exception("Lost the trial window");
        var info = new GuiThreadInfo { size = Marshal.SizeOf<GuiThreadInfo>() };
        if (!GetGUIThreadInfo(thread, ref info)) throw new Win32Exception();
        Focus = info.focus;

        var context = SetThreadDpiAwarenessContext((IntPtr)(-4));
        if (context == IntPtr.Zero) throw new Win32Exception();
        try {
            var rect = new int[4];
            if (!GetClientRect(parent, rect)) throw new Exception("Cannot measure the trial window");
            Width = rect[2];
            EnumChildWindows(parent, (child, _) => {
                if (IsWindowVisible(child) && GetWindowRect(child, rect)) {
                    MapWindowPoints(IntPtr.Zero, parent, rect, 2);
                    Children.Add(child, string.Join(",", rect));
                }
                return true;
            }, IntPtr.Zero);
        } finally {
            SetThreadDpiAwarenessContext(context);
        }
    }
}
'@

function Invoke-App {
    $body = & $app @args | Out-String
    if ($LASTEXITCODE -ne 0) { throw "herdr-app $args failed. $body" }
    $body | ConvertFrom-Json
}

function Wait-For($description, [scriptblock]$probe) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($proc.HasExited) { throw "Trial window exited while waiting for $description" }
        $result = & $probe
        if ($result) { return $result }
        Start-Sleep -Milliseconds 150
    } while ($timer.Elapsed.TotalSeconds -lt 40)
    throw "Timed out waiting for $description"
}

function Wait-Document($name, [switch]$Hidden, [switch]$Overlay, [int]$LeftOf, $Replacing, $Tab) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        Start-Sleep -Milliseconds 150
        $state = Invoke-App status
        $doc = $state.document
        if ($state.errors.Count) { throw ($state.errors -join "`n") }
        if ($doc.error) { throw $doc.error }
        $window = [DocumentWindow]::new($hwnd, $proc.Id)
        $children = $window.Children
        $visible = @($children.Keys | Where-Object { $_ -notin $baseline.Children.Keys })
        if (!$name) {
            if ($state.tab -eq $Tab -and !$doc -and !$visible.Count) { return }
            continue
        }
        if (!$doc -and $state.tab -eq $chat.tab -and !$visible.Count) { continue }
        if ($state.space -ne $chat.space -or $state.tab -ne $chat.tab -or $state.focused_pane -ne $pane -or
            $doc.tab -ne $chat.tab -or $doc.terminal -ne $chat.terminal -or
            $doc.path -ne (Join-Path $work $name)) { throw "Wrong chat or document. $($state | ConvertTo-Json -Depth 4)" }
        if (!$doc.ready -or $doc.visible -ne (!$Hidden) -or ($state.overlays -contains 'help') -ne $Overlay.IsPresent) { continue }
        if ($Hidden) {
            if (!$doc.bounds -and !$visible.Count) { return }
            continue
        }
        $left, $top, $right, $bottom = $doc.bounds
        if ($left -le 0 -or $left -ge $right -or $top -ge $bottom -or $right -lt $window.Width * 0.9) { continue }
        if ($LeftOf -and $left -ge $LeftOf) { continue }
        if ($Replacing -and ($visible | Where-Object { $_ -in $Replacing.Handles })) { continue }
        $matching = @($visible | Where-Object { $children[$_] -eq ($doc.bounds -join ',') })
        if (!$matching.Count) { continue }
        Write-Host "$name in $($doc.tab)/$($doc.terminal), native child bounds [$($doc.bounds -join ',')]"
        return [pscustomobject]@{ Bounds = $doc.bounds; Handles = $matching; Focus = $window.Focus; Pane = $state.focused_pane }
    } while ($timer.Elapsed.TotalSeconds -lt 25)
    throw "Expected $name (hidden=$Hidden, overlay=$Overlay). Visible children [$($children.Values -join '; ')]. $($state | ConvertTo-Json -Depth 4)"
}

# The core starts a terminal with its own environment.
$terminal = {
    param($Binary, $WindowPid)
    $ErrorActionPreference = 'Stop'
    $env:HERDR_APP_HOME = Join-Path $PSScriptRoot 'app'
    if (!$env:HC_TERMINAL_ID) { throw 'The trial terminal has no address' }
    Set-Content -LiteralPath "$PSScriptRoot\address" -Value $env:HC_TERMINAL_ID
    $deadline = [DateTime]::UtcNow.AddMinutes(4)
    foreach ($step in 'open', 'reload', 'diagram', 'pdf') {
        while (!(Test-Path -LiteralPath "$PSScriptRoot\$step.request")) {
            if ([DateTime]::UtcNow -ge $deadline) { throw "No request for $step" }
            Start-Sleep -Milliseconds 100
        }
        $body = switch ($step) {
            'pdf' { & $Binary do document.open --terminal $env:HC_TERMINAL_ID --path report.pdf | Out-String }
            'diagram' { & $Binary do document.open --terminal $env:HC_TERMINAL_ID --path diagram.svg | Out-String }
            default { & $Binary do document.open --terminal $env:HC_TERMINAL_ID --path prototype.html --interactive true | Out-String }
        }
        @{ code = $LASTEXITCODE; body = $body } | ConvertTo-Json | Set-Content -LiteralPath "$PSScriptRoot\reply.tmp"
        [IO.File]::Move("$PSScriptRoot\reply.tmp", "$PSScriptRoot\$step.reply")
    }
    Wait-Process -Id $WindowPid -Timeout 90
}

function Open-Document($step) {
    New-Item -ItemType File -Path "$trial\$step.request" | Out-Null
    $reply = Wait-For "$step from the trial terminal" {
        if (Test-Path -LiteralPath "$trial\$step.reply") { Get-Content -Raw -LiteralPath "$trial\$step.reply" | ConvertFrom-Json }
    }
    if ($reply.code -ne 0) { throw "document.open failed. $($reply.body)" }
    $accepted = $reply.body | ConvertFrom-Json
    if ($accepted.PSObject.Properties['error'] -or $accepted.terminal -ne $chat.terminal -or $accepted.tab -ne $chat.tab) {
        throw "Unexpected reply. $($reply.body)"
    }
    if ($step -eq 'open' -and ($accepted.queued -ne $true -or $accepted.visible -ne $false)) {
        throw "Expected a queued preview. $($reply.body)"
    }
}

function Assert-Rejected($target, $path, $reason) {
    $body = & $app do document.open --terminal $target --path $path | Out-String
    if ($LASTEXITCODE -ne 1 -or ($body | ConvertFrom-Json).error -notmatch $reason) {
        throw "Expected rejection for $target, $path ($reason). $body"
    }
}

function Stop-Trial {
    try {
        if (!$proc.HasExited -and $env:HERDR_APP_HOME -eq $appHome) {
            $null = & $app do app.quit | Out-String
        }
    } finally {
        try {
            if (!$proc.WaitForExit(10000)) { $proc.Kill(); $proc.WaitForExit() }
        } finally {
            $proc.Dispose()
            if ($env:HC_SESSION -ne $session -or $env:XDG_STATE_HOME -ne "$trial\state" -or $env:HC_SOCKET) {
                throw "Lost the trial core environment for $session"
            }
            $null = & $core server stop | Out-String
            if ($LASTEXITCODE) { throw "Failed to stop the trial core $session" }
        }
    }
}

$environment = @{
    HERDR_APP_HOME = $appHome; HERDR_APP_NO_SOUND = '1'; HC_SESSION = $session
    XDG_CONFIG_HOME = "$trial\config"; XDG_STATE_HOME = "$trial\state"
    HC_SOCKET = $null; HC_TERMINAL_ID = $null; HC_TERMINAL_SOCKET = $null; HC_SCOPE = $null
    TEMP = "$trial\temp"; TMP = "$trial\temp"; WEBVIEW2_USER_DATA_FOLDER = $null
}
$original = @{}
$proc = $null
New-Item -ItemType Directory -Path $trial | Out-Null
try {
    New-Item -ItemType Directory -Path $work, $appHome, "$trial\temp", "$trial\config", "$trial\state" | Out-Null
    foreach ($key in $environment.Keys) {
        $original[$key] = [Environment]::GetEnvironmentVariable($key)
        if ($null -eq $environment[$key]) { Remove-Item -LiteralPath "Env:$key" -ErrorAction SilentlyContinue }
        else { Set-Item -LiteralPath "Env:$key" -Value $environment[$key] }
    }
    Set-Content -LiteralPath "$appHome\shared.json" -Value '{"frame.welcomed":true,"layout":"erik-conversations"}'
    @{ core = $core; sounds = @{ enabled = $false }; notifications = 'in_app' } |
        ConvertTo-Json | Set-Content -LiteralPath "$appHome\settings.json"
    if ($SecondMonitor) { $place | ConvertTo-Json | Set-Content -LiteralPath "$appHome\window.json" }
    Set-Content -LiteralPath "$trial\terminal.ps1" -Value $terminal.ToString()
    Set-Content -LiteralPath "$work\prototype.html" -Value @'
<!doctype html><meta charset="utf-8"><style>body{background:#20b299}</style>
<input id="person" value="Fiction"><select id="variant"><option>one<option>two</select>
<button onclick="document.querySelector('output').textContent=person.value+' chose '+variant.value">Try</button>
<output></output>
'@
    Set-Content -LiteralPath "$work\diagram.svg" -Value '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><rect width="300" height="300" fill="red"/></svg>'
    Copy-Item -LiteralPath "$work\diagram.svg" -Destination "$trial\outside.svg"
    $pdf = "%PDF-1.4`n"
    $stream = "0 0 1 rg 0 0 300 300 re f`n"
    $objects = @(
        '<< /Type /Catalog /Pages 2 0 R >>'
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> /Contents 4 0 R >>'
        "<< /Length $($stream.Length) >>`nstream`n${stream}endstream"
    )
    $xref = "xref`n0 5`n0000000000 65535 f `n"
    for ($i = 0; $i -lt $objects.Count; $i++) {
        $xref += "{0:0000000000} 00000 n `n" -f $pdf.Length
        $pdf += "$($i+1) 0 obj`n$($objects[$i])`nendobj`n"
    }
    $pdf += "${xref}trailer`n<< /Root 1 0 R /Size 5 >>`nstartxref`n$($pdf.Length)`n%%EOF`n"
    [IO.File]::WriteAllText("$work\report.pdf", $pdf, [Text.Encoding]::ASCII)

    Write-Host "Documents trial $trial"
    $proc = Start-Process $app -WorkingDirectory $work -PassThru -RedirectStandardError "$trial\stderr.txt" -RedirectStandardOutput "$trial\stdout.txt"
    $hwnd = Wait-For 'the isolated app window' {
        $proc.Refresh()
        if ($proc.MainWindowHandle -ne [IntPtr]::Zero -and (Test-Path -LiteralPath "$appHome\herdr-app.sock")) {
            $null = & $app status | Out-String
            if (!$LASTEXITCODE) { $proc.MainWindowHandle }
        }
    }
    if ($SecondMonitor) {
        $window = $proc
        $placement = Get-Placement
        Write-Host "Verified $placement"
    }
    $argv = @("$PSHOME\pwsh.exe", '-NoProfile', '-NonInteractive', '-File', "$trial\terminal.ps1", $app, "$($proc.Id)") | ConvertTo-Json -Compress
    $chat = Invoke-App do space.new --name Fiction --tab 'Preview trial' --folder $work --argv $argv
    $address = Wait-For 'the trial terminal address' {
        if (Test-Path -LiteralPath "$trial\address") { Get-Content -LiteralPath "$trial\address" }
    }
    if ($address -ne $chat.terminal) { throw "Expected $($chat.terminal), received $address" }
    $otherFolder = New-Item -ItemType Directory -Path "$trial\Other"
    Set-Content -LiteralPath (Join-Path $otherFolder.FullName 'prototype.html') -Value '<title>Wrong folder</title>'
    $other = Invoke-App do space.new --name Other --tab Typing --folder $otherFolder.FullName
    if (!$other.tab -or $other.tab -eq $chat.tab) { throw 'Expected a different chat' }
    $otherPane = Wait-For 'the active chat pane' {
        ((Invoke-App ls).spaces.tabs.terminals | Where-Object terminal -eq $other.terminal).pane
    }
    $pane = Wait-For 'the requesting chat pane' {
        ((Invoke-App ls).spaces.tabs.terminals | Where-Object terminal -eq $chat.terminal).pane
    }
    Assert-Rejected 'wrong' 'report.pdf' 'not a live local chat'
    Assert-Rejected $address 'prototype.html' 'interactive true'
    Assert-Rejected $address '..\outside.svg' 'inside the requesting terminal'
    $baseline = Wait-For "keyboard focus on $($other.terminal) in the trial window" {
        $state = Invoke-App status
        $window = [DocumentWindow]::new($hwnd, $proc.Id)
        if ($state.tab -eq $other.tab -and $state.focused_pane -eq $otherPane -and !$state.overlays.Count -and
            !$state.document -and $window.Focus -eq $hwnd) { $window }
    }
    Open-Document open
    $state = Invoke-App status
    $window = [DocumentWindow]::new($hwnd, $proc.Id)
    if ($state.space -ne $other.space -or $state.tab -ne $other.tab -or $state.focused_pane -ne $otherPane -or
        $state.document -or $window.Focus -ne $baseline.Focus -or
        ($window.Children.Keys | Where-Object { $_ -notin $baseline.Children.Keys })) {
        throw "The background request changed the active chat. $($state | ConvertTo-Json -Depth 4)"
    }
    $null = Invoke-App do tab.select --id $chat.tab
    $first = Wait-Document prototype.html
    if ($first.Focus -ne $baseline.Focus -or $first.Pane -ne $pane) {
        throw "Keyboard focus moved from $pane/$($baseline.Focus) to $($first.Pane)/$($first.Focus)"
    }
    Write-Host "Keyboard focus stayed on $pane, HWND $($first.Focus)"
    $null = Invoke-App do layout.resize --id documents --px 458
    $wide = Wait-Document prototype.html -LeftOf $first.Bounds[0]
    if ($wide.Bounds[2] -ne $first.Bounds[2]) { throw 'Resizing moved the right edge of Documents' }
    $null = Invoke-App do layout.hide --id documents
    Wait-Document prototype.html -Hidden
    $null = Invoke-App do layout.show --id documents
    $null = Wait-Document prototype.html
    $null = Invoke-App do mod.open --name help
    Wait-Document prototype.html -Hidden -Overlay
    $null = Invoke-App do mod.open --name help
    $restored = Wait-Document prototype.html
    Open-Document reload
    $null = Wait-Document prototype.html -Replacing $restored
    Open-Document diagram
    $null = Wait-Document diagram.svg
    Open-Document pdf
    $null = Wait-Document report.pdf
    $null = Invoke-App do tab.select --id $other.tab
    Wait-Document -Tab $other.tab
    $null = Invoke-App do tab.select --id $chat.tab
    Wait-Document -Tab $chat.tab
    Write-Host "Switched to $($other.tab) and back to $($chat.tab). The preview stayed closed with no native child."
    if ($SecondMonitor) {
        Assert-Placement
        Write-Host "Still $placement"
    }
} catch {
    if ($_.Exception.Message -match 'WebView2.*0x800(70002|70003|40154)') {
        throw "UNAVAILABLE: WebView2 runtime. $($_.Exception.Message)"
    }
    throw
} finally {
    try {
        if ($proc) { Stop-Trial }
    } finally {
        foreach ($key in $original.Keys) { Set-Item -LiteralPath "Env:$key" -Value $original[$key] }
        for ($attempt = 0; $attempt -lt 40; $attempt++) {
            try { Remove-Item -LiteralPath $trial -Recurse -Force; break }
            catch { if ($attempt -eq 39) { throw }; Start-Sleep -Milliseconds 250 }
        }
    }
}
Write-Host 'Documents window trial passed. Verify rendered pixels separately with the WebView2 tests.'
