<h1 align="center">
  <img src="https://raw.githubusercontent.com/await-ovo/tic80-tui/main/assets/logo.png" width="451" alt="tic80-tui" />
</h1>

<p align="center">
  住进你终端里的 <a href="https://tic80.com"><strong>TIC-80</strong></a> 游戏机，基于 <a href="https://github.com/vercel-labs/tui">Vercel TUI</a>。
</p>

<p align="center">
  <a href="https://github.com/await-ovo/tic80-tui/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/await-ovo/tic80-tui/ci.yml?branch=main&style=flat-square&label=CI&logo=githubactions&logoColor=white" alt="CI" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20.11-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 20.11" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-0ea5e9?style=flat-square" alt="支持平台: macOS | Linux" />
  <img src="https://img.shields.io/badge/UI-Vercel%20TUI-000000?style=flat-square&logo=vercel&logoColor=white" alt="基于 Vercel TUI" />
  <img src="https://img.shields.io/badge/license-MIT-38bdf8?style=flat-square" alt="MIT 开源协议" />
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

---

https://github.com/user-attachments/assets/06dafb83-7fa8-4db1-bca3-91fdef5d8c01

## 核心特性

- 🎮 **内置终端游戏大厅** — 带高清封面预览和即时搜索，逛遍 1,500+ 官方 TIC-80 游戏。
- 🕹️ **终端里的复古掌机** — 原生像素渲染（Kitty / OSC 1337）、立体声、手柄与全键盘，自带可切换掌机外壳。
- 🧩 **可嵌入 Vercel TUI** — 将实时运行的游戏主机像组件一样嵌进任意 [Vercel TUI](https://github.com/vercel-labs/tui) 布局。

## 工作原理

```text
                 键盘与手柄输入
       ┌────────────────────────────────┐
       │                                ▼
┌──────────────┐                ┌───────────────┐
│    终端画面   │                │  TIC-80 核心   │ ◀── .tic 游戏卡带
│ (Vercel TUI) │ ◀── 游戏画面 ── │  (独立 C 进程) │
└──────────────┘                └───────┬───────┘
                                        │ 立体声音频
                                        ▼
                                   原生声卡输出 (miniaudio)
```

- **游戏引擎**：一个极简的独立 C 进程加载 `.tic` 卡带并运行上游 TIC-80 核心，持续输出画面帧与立体声音频。
- **控制与渲染**：Node 将终端按键实时下发给核心，同时把最新画面交给 Vercel TUI，按终端能力以 Kitty 图形协议、OSC 1337 内联图片或半块字符绘制出来。

## 快速开始

### 独立二进制安装（无需 Node.js）

```sh
curl -fsSL https://raw.githubusercontent.com/await-ovo/tic80-tui/main/install.sh | sh
tic80-tui browse
```

如果不习惯用安装脚本，也可以直接去 [GitHub Releases](https://github.com/await-ovo/tic80-tui/releases) 下载对应平台（macOS / Linux，`arm64` / `x64`）的 `.tar.gz` 压缩包，解压后直接运行 `./tic80-tui`。

### 或使用 `npx` 免安装体验（Node.js >= 20.11）

```sh
npx tic80-tui browse
```

在游戏大厅中按 `←` / `→`（或 `Tab`）切换分类，按 `/` 搜索游戏，按 `Enter` 下载并立即开玩（已下载游戏会自动保存在本地库中）。

### 按键说明

| 按键 | 功能 |
| --- | --- |
| `↑` `↓` `←` `→` | 十字键（D-pad） |
| `Z` / `X` / `A` / `S` | 手柄 A / B / X / Y 键 |
| 字母、数字、`Enter`、`Space`、`F1–F12` | 透传至 TIC-80 `key()` / `keyp()` |
| `Esc` | 暂停菜单（`Esc` 继续 · `S` 开启/关闭局域网 2P–4P 联机 · `Y` 复制加入命令 · `C` 切换掌机外壳 · `M` 静音 · `Q` 退出） |

> 支持 1P–4P 手柄（游戏内随时开启局域网联机）与全键盘输入；需要鼠标输入的卡带暂不支持。

## 终端图形协议支持

| 终端 | 默认渲染模式 | 说明 |
| --- | --- | --- |
| **Ghostty / Kitty / Rex** | Kitty 图形协议（原生像素） | 由 Vercel TUI `drawImage` 驱动（已自动识别 Rex 的 `libghostty` 内核） |
| **iTerm2 / WezTerm** | OSC 1337 内联图片（原生像素） | 直连会话自动启用（`tmux` / `screen` 除外） |
| **VS Code / Cursor (xterm.js)** | OSC 1337 内联图片（原生像素） | 需在编辑器设置中开启 `terminal.integrated.enableImages`（否则可传 `--renderer blocks`） |
| **其他终端 / tmux** | Unicode 半块字符（`▀`） | 全终端通用兜底；也可通过 `--renderer blocks` 强制开启 |

内置原生立体声音频开箱即用，无需安装任何外部播放器（可通过 `--mute` 关闭声音）。

## 嵌入到 Vercel TUI 应用

`createTuiAdapter(cart)` 可将游戏画面绘制在调用方指定的任意 `Rect` 中，轻松与侧边栏、实时监控图表或自定义 TUI 界面组合：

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

直接体验带实时 FPS 曲线、音频电平条与复古掌机的分屏嵌入 Demo：

```sh
node examples/embedded.mjs           # 自动运行本地库中的第一个卡带
node examples/embedded.mjs <id|path> # 或指定短 ID / 本地 .tic 路径
```

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `tic80-tui` | 打开交互式 Arcade 游戏大厅（支持 `--mute`、`--fps <1-60>`、`--renderer <auto\|image\|iterm\|blocks>`） |
| `tic80-tui browse` | 打开官方精选目录并支持实时封面预览 |
| `tic80-tui play <file-or-id>` | 运行本地 `.tic` 文件或本地库中的唯一 ID 前缀 |
| `tic80-tui join <host>` | 加入局域网中的 2P–4P 联机房间（如 `192.168.1.42`） |
| `tic80-tui add <file>` | 导入本地卡带到卡带库并输出 ID |
| `tic80-tui list [--path]` | 列出本地已保存的卡带（加 `-p` / `--path` 显示完整路径） |
| `tic80-tui remove <id>` | 从本地库删除指定卡带 |
| `tic80-tui doctor` | 体检当前环境的 runner、音频、终端图形协议、输入与本地库状态 |

## 参与贡献

想从源码构建、运行测试、查看高级环境变量或提交 PR？请查看 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 致谢

`tic80-tui` 离不开以下优秀的开源项目与社区创作者：

- [**TIC-80**](https://github.com/nesbox/TIC-80)（Vadim Grigoruk 与社区贡献者）— 极富创造力的幻想主机与社区卡带生态。
- [**libretro / RetroArch**](https://github.com/libretro/libretro-common) — 稳定的 libretro ABI（`libretro.h`）与跨平台预编译核心构建服务。
- [**Vercel TUI**](https://github.com/vercel-labs/tui)（Vercel Labs）— 现代 TypeScript 终端 UI 框架、Kitty 图形协议渲染与长按按键追踪能力。
- [**miniaudio**](https://github.com/mackron/miniaudio)（David Reid）— 单头文件 C 音频库，提供零外部依赖的原生立体声播放。
- **社区游戏作者** — 所有在 [tic80.com](https://tic80.com/) 分享免费 `.tic` 作品的创作者们。

## 开源协议

[MIT](./LICENSE) — 上游依赖与核心许可声明详见 [NOTICE](./NOTICE)。社区卡带遵循原作者各自的许可协议，仅在用户主动选择时从官方目录下载。
