import { PNG } from 'pngjs'
import type { Rect, TerminalOutput } from 'tui'
import type { Pixels } from '../../runtime.js'

const INLINE_TERM_PROGRAMS = new Set(['iTerm.app', 'WezTerm', 'vscode'])

/**
 * Detect terminals that support iTerm2's OSC 1337 inline image protocol.
 * Note: VS Code / Cursor (xterm.js) requires `terminal.integrated.enableImages`
 * to be enabled in editor settings (or pass `--renderer blocks` to fall back).
 */
export function supportsInline(env: NodeJS.ProcessEnv = process.env) {
  return (
    INLINE_TERM_PROGRAMS.has(env.TERM_PROGRAM ?? '') &&
    !env.TMUX &&
    !env.STY &&
    env.TERM !== 'dumb' &&
    !env.TERM?.startsWith('screen')
  )
}

export function isXtermJs(env: NodeJS.ProcessEnv = process.env) {
  return env.TERM_PROGRAM === 'vscode'
}

/**
 * Upstream `tui` 0.3.0 enables Kitty graphics only for `xterm-kitty` and `xterm-ghostty`.
 * Rex runs on libghostty and supports full Kitty graphics with Unicode placeholders while
 * reporting `TERM=xterm-256color` and `TERM_PROGRAM=rex`.
 */
export function supportsKittyOverride(env: NodeJS.ProcessEnv = process.env) {
  return (
    env.TERM_PROGRAM === 'rex' &&
    !env.TMUX &&
    !env.STY &&
    env.TERM !== 'dumb' &&
    !env.TERM?.startsWith('screen')
  )
}

function sameRect(a: Rect | undefined, b: Rect | undefined) {
  return (
    a?.x === b?.x &&
    a?.y === b?.y &&
    a?.columns === b?.columns &&
    a?.rows === b?.rows
  )
}

/** Write the image after TUI's cell diff so a fresh text frame cannot erase it. */
export function inlineImages(stream: NodeJS.WriteStream) {
  type Placement = { rect: Rect; image: Pixels }
  let previous: Placement | undefined
  let next: Placement | undefined
  let hasNext = false
  const cursor = (x: number, y: number) => `\x1b[${y + 1};${x + 1}H`
  const output: TerminalOutput = {
    get columns() {
      return stream.columns
    },
    get rows() {
      return stream.rows
    },
    get isTTY() {
      return stream.isTTY
    },
    on: (event, fn) => stream.on(event, fn),
    off: (event, fn) => stream.off(event, fn),
    write(bytes) {
      if (!hasNext && !previous) return stream.write(bytes)
      const target = hasNext ? next : undefined
      hasNext = false
      next = undefined
      const moved = !sameRect(target?.rect, previous?.rect)
      if (previous && moved) {
        const r = previous.rect
        const maxRows = Math.min(stream.rows, r.y + r.rows)
        const cols = Math.min(r.columns, Math.max(0, stream.columns - r.x))
        if (cols > 0) {
          let erase = ''
          for (let y = Math.max(0, r.y); y < maxRows; y++) {
            erase += `${cursor(r.x, y)}\x1b[${cols}X`
          }
          // Reset SGR inside save/restore so ECH (`\x1b[NX`) erases with the default
          // terminal background instead of leaking the previous frame's trailing color.
          if (erase) stream.write(`\x1b7\x1b[0m${erase}\x1b8`)
        }
      }
      stream.write(bytes)
      if (target && (moved || previous?.image !== target.image)) {
        // Drop redundant frames under backpressure instead of flooding the terminal buffer.
        if (!moved && stream.writableNeedDrain) return
        const { rect, image } = target
        const png = PNG.sync.write(
          { width: image.width, height: image.height, data: image.rgba } as PNG,
          { deflateLevel: 1, filterType: 0 },
        )
        stream.write(
          `\x1b7${cursor(rect.x, rect.y)}\x1b]1337;File=inline=1;preserveAspectRatio=0;width=${rect.columns};height=${rect.rows}:${png.toString('base64')}\x07\x1b8`,
        )
      }
      previous = target
    },
  }
  return {
    output,
    /** Optional frame boundary hook (no longer required for single-viewport callers). */
    begin() {
      hasNext = false
      next = undefined
    },
    place(rect: Rect, image: Pixels) {
      hasNext = true
      next = { rect, image }
    },
  }
}
