<h1 align="center">
  <img src="https://raw.githubusercontent.com/await-ovo/tic80-tui/main/assets/logo.png" width="451" alt="tic80-tui" />
</h1>

<p align="center">
  A <a href="https://tic80.com"><strong>TIC-80</strong></a> game console that lives in your terminal. Built with <a href="https://github.com/vercel-labs/tui">Vercel TUI</a>.
</p>

<p align="center">
  <a href="https://github.com/await-ovo/tic80-tui/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/await-ovo/tic80-tui/ci.yml?branch=main&style=flat-square&label=CI&logo=githubactions&logoColor=white" alt="CI" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20.11-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 20.11" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-0ea5e9?style=flat-square" alt="Platforms: macOS | Linux" />
  <img src="https://img.shields.io/badge/UI-Vercel%20TUI-000000?style=flat-square&logo=vercel&logoColor=white" alt="Powered by Vercel TUI" />
  <img src="https://img.shields.io/badge/license-MIT-38bdf8?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

---

https://github.com/user-attachments/assets/06dafb83-7fa8-4db1-bca3-91fdef5d8c01


## Features

- 🎮 **Built-in Arcade Browser** — Browse & search 1,500+ official TIC-80 games with live cover previews.
- 🕹️ **Retro Handheld in Your Terminal** — Native pixel graphics (Kitty / OSC 1337), stereo audio, gamepad & full keyboard, wrapped in a toggleable handheld shell.
- 🧩 **Embeddable Vercel TUI Component** — Drop a live TIC-80 console into any `Rect` of your own Vercel TUI app.

## How it works

```text
             keyboard & gamepad input
       ┌──────────────────────────────────┐
       │                                  ▼
┌──────────────┐                  ┌───────────────┐
│   Terminal   │                  │  TIC-80 Core  │ ◀── .tic cartridge
│ (Vercel TUI) │ ◀── RGBA video ──│ (C subprocess)│
└──────────────┘                  └───────┬───────┘
                                          │ stereo audio
                                          ▼
                                    native speaker (miniaudio)
```

- **Game engine**: A tiny isolated C host loads your `.tic` cartridge into the upstream TIC-80 libretro core and produces video frames + stereo audio.
- **Controls & display**: Node forwards your terminal key presses to the core and hands the latest video frame to Vercel TUI, which draws it using Kitty graphics, OSC 1337 inline images, or Unicode half blocks.

## Quick start

### Standalone binary (no Node.js required)

```sh
curl -fsSL https://raw.githubusercontent.com/await-ovo/tic80-tui/main/install.sh | sh
tic80-tui browse
```

Prefer manual installation? Grab a prebuilt `.tar.gz` archive (macOS & Linux, `arm64`/`x64`) from [GitHub Releases](https://github.com/await-ovo/tic80-tui/releases), extract it, and run `./tic80-tui`.

### Or run directly with `npx` (Node.js >= 20.11)

```sh
npx tic80-tui browse
```

Use `←` / `→` (or `Tab`) to switch categories, `/` to search, and `Enter` to download and play. Downloaded games stay in your local library.

### Controls

| Key | Action |
| --- | --- |
| `↑` `↓` `←` `→` | D-pad |
| `Z` / `X` / `A` / `S` | Gamepad A / B / X / Y |
| Letters, digits, `Enter`, `Space`, `F1–F12` | Forwarded to TIC-80 `key()` / `keyp()` |
| `Esc` | Pause menu (`Esc` resume · `S` share 2P–4P LAN · `Y` copy join command · `C` toggle console shell · `M` mute · `Q` leave) |

> Supports 1P–4P gamepad (with in-game LAN sharing) and full keyboard input. Cartridges requiring mouse input are not yet supported.

## Terminal graphics support

| Terminal | Default mode | Notes |
| --- | --- | --- |
| **Ghostty / Kitty / Rex** | Kitty graphics protocol (native pixels) | Driven by Vercel TUI `drawImage` (automatic `libghostty` detection for Rex) |
| **iTerm2 / WezTerm** | OSC 1337 inline images (native pixels) | Automatic on direct sessions (outside `tmux`/`screen`) |
| **VS Code / Cursor (xterm.js)** | OSC 1337 inline images (native pixels) | Enable `terminal.integrated.enableImages` in settings (or pass `--renderer blocks`) |
| **Other terminals / tmux** | Unicode half blocks (`▀`) | Works everywhere; force with `--renderer blocks` |

Built-in stereo audio works out of the box with zero external dependencies (pass `--mute` for silent playback).

## Embed in a Vercel TUI app

`createTuiAdapter(cart)` renders into any caller-owned `Rect`, so you can place a live TIC-80 console alongside sidebars, live telemetry, or custom TUI chrome:

```ts
import { runApp, text } from 'tui'
import { createTuiAdapter, openCart } from 'tic80-tui'

const cart = await openCart('./game.tic')
const player = createTuiAdapter(cart)

const app = runApp({
  fps: 30,
  heldKeys: true,
  output: player.output,
  keys(key, frame) {
    if (key.base === 'escape') { app.stop(); return true }
    return player.handleKey(key, frame)
  },
  view(frame) {
    player.draw(frame, { ...frame.rect, rows: frame.rect.rows - 1 })
    text(frame, 0, frame.rect.rows - 1, 'Esc to return')
  },
})

try {
  const error = await Promise.race([app.done().then(() => undefined), cart.done])
  if (error) throw error
} finally {
  app.stop()
  player.close()
}
```

Try the split-pane live telemetry + retro handheld console demo:

```sh
node examples/embedded.mjs           # auto-picks first saved cartridge
node examples/embedded.mjs <id|path> # or pass a library ID prefix / .tic path
```

## Commands

| Command | Purpose |
| --- | --- |
| `tic80-tui` | Open the interactive Arcade browser (`--mute`, `--fps <1-60>`, `--renderer <auto\|image\|iterm\|blocks>`) |
| `tic80-tui browse` | Open the Arcade browser on the Featured catalog with live cover previews |
| `tic80-tui play <file-or-id>` | Play a local `.tic` file or unique local library ID prefix |
| `tic80-tui join <host>` | Join a 2P–4P LAN session shared from another terminal (e.g. `192.168.1.42`) |
| `tic80-tui add <file>` | Import a local cartridge and print its ID |
| `tic80-tui list [--path]` | List saved cartridge IDs and names (`-p` / `--path` prints full paths) |
| `tic80-tui remove <id>` | Remove library copies of a cartridge |
| `tic80-tui doctor` | Check runner, audio, display protocol, input, and library health |

## Contributing

Want to build from source, run tests, check environment variables, or open a PR? See [CONTRIBUTING.md](./CONTRIBUTING.md).

## Credits

`tic80-tui` stands on the shoulders of these awesome open-source projects:

- [**TIC-80**](https://github.com/nesbox/TIC-80) by Vadim Grigoruk & contributors — The fantasy computer and vibrant community cartridge ecosystem.
- [**libretro / RetroArch**](https://github.com/libretro/libretro-common) — Stable libretro ABI (`libretro.h`) and precompiled TIC-80 core builds.
- [**Vercel TUI**](https://github.com/vercel-labs/tui) by Vercel Labs — Fast TypeScript terminal UI framework, Kitty graphics rendering, and held-key tracking.
- [**miniaudio**](https://github.com/mackron/miniaudio) by David Reid — Single-header C audio playback library powering zero-dependency native sound.
- **Community cartridge authors** — Every creator publishing free `.tic` games on [tic80.com](https://tic80.com/).

## License

[MIT](./LICENSE) — see [NOTICE](./NOTICE) for upstream license attributions. Cartridges retain their authors' licenses and are downloaded from the official catalog at the user's request.
