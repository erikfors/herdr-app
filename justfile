set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

default:
    @just --list

check: test

build:
    cargo build --locked

test:
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/ci.ps1

# Run `just test` before every push from this clone (all its worktrees).
hooks:
    git config core.hooksPath scripts/hooks

docs-generate: build
    bun scripts/docs.ts generate

docs-check: build
    bun test scripts/docs.test.ts
    bun scripts/docs.ts check

install:
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-windows.ps1
