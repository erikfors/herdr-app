set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

default:
    @just --list

check: test

build:
    cargo build --locked

test:
    bun install --frozen-lockfile
    bun run test:scripts
    cargo test --locked -p herdr-app -p herdr-shell

docs-generate: build
    bun scripts/docs.ts generate

api-update:
    cargo test --locked -p herdr-app --test api_lock update_api_baseline -- --ignored --nocapture

api-bless:
    cargo test --locked -p herdr-app --test api_lock bless_api_baseline -- --ignored --nocapture

docs-check: build
    bun test scripts/docs.test.ts
    bun scripts/docs.ts check

install:
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-windows.ps1
