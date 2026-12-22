Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TrialWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
}
'@

$screens = [Windows.Forms.Screen]::AllScreens
if ($screens.Count -ne 2) { throw 'Expected exactly two displays' }
$second = $screens | Where-Object { !$_.Primary }
$area = $second.WorkingArea
if ($area.Width -lt 1320 -or $area.Height -lt 860) { throw 'Not enough room on the second monitor' }

# GPUI hashes the full zero-padded MONITORINFOEXW device name in big-endian byte order.
$dns = [guid]'6ba7b810-9dad-11d1-80b4-00c04fd430c8'
$name = [Text.Encoding]::BigEndianUnicode.GetBytes($second.DeviceName.PadRight(32, [char]0))
$id = [Security.Cryptography.SHA1]::HashData([byte[]]($dns.ToByteArray($true) + $name))
$id[6] = ($id[6] -band 15) -bor 80
$id[8] = ($id[8] -band 63) -bor 128
$place = @{
    state = 'windowed'
    display = [guid]::new([byte[]]$id[0..15], $true).ToString()
    bounds = @(($area.X + ($area.Width - 1280) / 2), ($area.Y + ($area.Height - 820) / 2), 1280, 820)
}

function Get-Placement {
    $handle = $window.MainWindowHandle
    $owner = [uint32]0
    $null = [TrialWindow]::GetWindowThreadProcessId($handle, [ref]$owner)
    if ($owner -ne $window.Id) { throw 'Lost the trial window' }
    $rect = [TrialWindow+Rect]::new()
    if (![TrialWindow]::GetWindowRect($handle, [ref]$rect)) { throw 'Cannot read trial window bounds' }
    $bounds = [Drawing.Rectangle]::FromLTRB($rect.left, $rect.top, $rect.right, $rect.bottom)
    $screen = [Windows.Forms.Screen]::FromHandle($handle)
    $dpi = [TrialWindow]::GetDpiForWindow($handle)
    if ($screen.DeviceName -ne $second.DeviceName -or !$area.Contains($bounds) -or $dpi -ne 96) {
        throw "Unexpected trial placement: $($screen.DeviceName) $bounds at $dpi DPI"
    }
    "$($screen.DeviceName) $bounds at $dpi DPI"
}

function Assert-Placement {
    if ((Get-Placement) -ne $placement) { throw 'Trial window moved' }
}
