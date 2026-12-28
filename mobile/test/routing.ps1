param([switch]$AlertsOnly)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($args.Count) { throw 'This check creates its own emulator, service and workspaces. No arguments accepted.' }
if (!$env:ANDROID_HOME) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
if (!$env:JAVA_HOME) { $env:JAVA_HOME = "$env:ProgramFiles\Android\Android Studio\jbr" }
$sdk = $env:ANDROID_HOME
$manager = "$sdk\cmdline-tools\latest\bin\avdmanager.bat"
$adb = "$sdk\platform-tools\adb.exe"
Push-Location "$PSScriptRoot\..\android"
try { .\gradlew.bat -q assembleDebug } finally { Pop-Location }
$name = 'HerdrRouting_' + [guid]::NewGuid().ToString('N')
$port = if ($AlertsOnly) { 5588 } else { 5586 }
$serial = "emulator-$port"
if ((& $adb devices) -match "^$serial\s" -or (Get-NetTCPConnection -State Listen -LocalPort $port,($port+1) -ErrorAction SilentlyContinue)) {
    throw "Emulator port $port is in use."
}
$env:ANDROID_AVD_HOME = [IO.Directory]::CreateTempSubdirectory('herdr-avd-').FullName
$owned = $false
try {
    'no' | & $manager create avd -n $name -k 'system-images;android-36.1;google_apis_playstore;x86_64' -d pixel_6
    $emulator = Start-Process "$sdk\emulator\emulator.exe" -ArgumentList "-avd $name -port $port -memory 4096 -no-window -no-audio -no-snapshot -gpu swiftshader_indirect" -PassThru -WindowStyle Hidden
    $deadline = (Get-Date).AddMinutes(5)
    while ($true) {
        if ($emulator.HasExited -or (Get-Date) -gt $deadline) { throw 'Dedicated emulator failed to boot.' }
        Start-Sleep 2
        if (!((& $adb devices) -match "^$serial\s+")) { continue }
        if ((& $adb -s $serial emu avd name)[0].Trim() -ne $name) { throw 'Wrong AVD.' }
        $owned = $true
        if (!((& $adb devices) -match "^$serial\s+device$")) { continue }
        try { $ready = & $adb -s $serial shell getprop sys.boot_completed } catch { continue }
        if ($ready -eq '1') { break }
    }
    & $adb -s $serial install "$PSScriptRoot\..\android\app\build\outputs\apk\debug\app-debug.apk"
    & $adb -s $serial shell settings put system screen_off_timeout 600000
    if (!$AlertsOnly) { node "$PSScriptRoot\routing.mjs" $serial $name }
    node "$PSScriptRoot\alerts.mjs" $serial $name
    Write-Host 'Fixtures: recorded synthetic Autopilot event sequences.'
    node --test --test-name-pattern Autopilot "$PSScriptRoot\desktop.test.mjs" "$PSScriptRoot\delivery.test.mjs"
} finally {
    if ($owned -and (& $adb -s $serial emu avd name)[0].Trim() -eq $name) { & $adb -s $serial emu kill }
    if ($emulator -and !$emulator.WaitForExit(30000)) { throw "Still running: $name" }
    if (Test-Path "$env:ANDROID_AVD_HOME\$name.ini") { & $manager delete avd -n $name }
    [IO.Directory]::Delete($env:ANDROID_AVD_HOME)
}
