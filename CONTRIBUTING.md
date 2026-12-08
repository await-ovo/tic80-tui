# Contributing to tic80-tui

Thank you for your interest in contributing!

## Prerequisites

- macOS or Linux (`arm64` / `x64`)
- Node.js `>= 20.11` and `pnpm`
- A C compiler (`cc`) for building the native libretro host

## Development workflow

```sh
pnpm install
pnpm run build        # builds both JS (Rslib) and native C runner (incremental)
pnpm run lint:check
pnpm run check
pnpm test
```

If you edit `native/runner.c`, running `pnpm run build` (or `pnpm run build:native`) automatically detects the change and recompiles against the cached core offline.

## Pull requests

- Keep changes focused and run `pnpm run lint:check`, `pnpm run check`, `pnpm run build`, and `pnpm test` before opening a PR.
- Add or update unit tests in `test/` for behavior changes.

## Environment variables (advanced / CI)

- `TIC80_CORE`: Path to a local `tic80_libretro.{dylib,so}` for offline/reproducible builds.
- `TIC80_CORE_SHA256`: Optional SHA-256 checksum enforced by `build:native`.
- `TIC80_TARGET`: Override build target in `scripts/build-native.mjs` (e.g. `darwin-x64` cross-compile on Apple Silicon).
- `TIC80_FORCE_BUILD`: Set to `1` to force recompiling the native runner even if up to date.
- `TIC80_RUNNER`: Path to an already-built native `runner` executable.
- `TIC80_LIBRARY`: Override the local cartridge library directory.
- `TIC80_SAVE_DIR`: Override the persistent cartridge memory (`pmem`) save directory.
