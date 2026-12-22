$ErrorActionPreference = 'Stop'
if ($env:HERDR_BUILD_ENV) {
    $defaults = Get-Content -LiteralPath $env:HERDR_BUILD_ENV -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($defaults.Path) { $env:PATH = (@($env:PATH) + $defaults.Path) -join ';' }
    foreach ($name in 'CARGO_HOME', 'ZIG_GLOBAL_CACHE_DIR') {
        if ($defaults.$name -and -not (Test-Path "env:$name")) { Set-Item "env:$name" $defaults.$name }
    }
}
if (-not $env:LIBCLANG_PATH -and -not $env:LLVM_CONFIG_PATH) {
    $clang = Get-Command libclang.dll -ErrorAction SilentlyContinue
    if ($clang) { $env:LIBCLANG_PATH = $clang.Source }
    elseif ($env:HERDR_BUILD_ENV) { $env:LIBCLANG_PATH = $defaults.LIBCLANG_PATH }
}

# Git hooks prepend usr\bin. Its link.exe creates hard links, not MSVC binaries.
foreach ($bin in $env:PATH -split ';' -match '[/\\]usr[/\\]bin[/\\]?$') {
    if (Test-Path -LiteralPath "$bin\link.exe") {
        $env:PATH = (@($env:PATH -split ';' -ne $bin) + $bin) -join ';'
    }
}

$rustc = if ($env:RUSTC) { $env:RUSTC } else { 'rustc' }
$zig = if ($env:ZIG) { $env:ZIG } else { 'zig' }
foreach ($tool in 'cargo', $rustc, $zig) {
    if (-not (Get-Command $tool -CommandType Application -ErrorAction SilentlyContinue)) {
        throw "Cannot find $tool. Check PATH and HERDR_BUILD_ENV."
    }
}
if ($env:LIBCLANG_PATH -and -not (Test-Path -LiteralPath $env:LIBCLANG_PATH)) {
    throw "LIBCLANG_PATH does not exist: $env:LIBCLANG_PATH"
}
