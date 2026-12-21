set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command"]

default:
    @just --list

check: test

build:
    . ./scripts/windows-env.ps1; cargo build --locked; exit $LASTEXITCODE

release:
    . ./scripts/windows-env.ps1; cargo build --release --locked; exit $LASTEXITCODE

test:
    ./scripts/run-check.ps1 powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/ci.ps1; exit $LASTEXITCODE

# Run `just test` on a head merged into the live target branch, in a disposable worktree.
preflight head target="master":
    ./scripts/preflight.ps1 -Head '{{head}}' -Target '{{target}}'; exit $LASTEXITCODE

# Run `just test` before every push from this clone (all its worktrees).
hooks:
    git config core.hooksPath scripts/hooks

docs-generate: build
    bun scripts/docs.ts generate

docs-check: build
    bun test scripts/docs.test.ts
    bun scripts/docs.ts check

install:
    . ./scripts/windows-env.ps1; ./scripts/install-windows.ps1
