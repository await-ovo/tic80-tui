# Contributing to tic80-tui

Thank you for your interest in contributing!

## Prerequisites

- macOS or Linux (`arm64` / `x64`)
- Node.js `>= 20.11` and `pnpm`
- A C compiler (`cc`) for building the native libretro host
- Optional: `ffmpeg` (`ffplay`) for audio playback

## Development workflow

```sh
pnpm install
pnpm run build
pnpm run setup
pnpm run lint:check
pnpm run check
pnpm test
```

If you modify `native/runner.c`, rebuild the native host against the cached core without re-downloading:

```sh
TIC80_CORE=prebuilt/$(node -p "process.platform + '-' + process.arch")/tic80_libretro.$(node -p "process.platform === 'darwin' ? 'dylib' : 'so'") pnpm run setup
```

## Pull requests

- Keep changes focused and run `pnpm run lint:check`, `pnpm run check`, `pnpm run build`, and `pnpm test` before opening a PR.
- Add or update unit tests in `test/` for behavior changes.

## Environment variables (advanced / CI)

- `TIC80_CORE`: Path to a local `tic80_libretro.{dylib,so}` for offline/reproducible builds.
- `TIC80_CORE_SHA256`: Optional SHA-256 checksum enforced by `tic80-tui setup`.
- `TIC80_TARGET`: Override build target in `scripts/setup.mjs` (e.g. `darwin-x64` cross-compile on Apple Silicon).
- `TIC80_RUNNER`: Path to an already-built native `runner` executable.
- `TIC80_LIBRARY`: Override the local cartridge library directory.
- `TIC80_SAVE_DIR`: Override the persistent cartridge memory (`pmem`) save directory.
