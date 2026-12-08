import { describe, expect, it } from '@rstest/core'
import { type Frame, type Key, createTestApp } from 'tui'
import { createTuiAdapter } from '../src/adapters/vercel-tui/index.js'
import {
  isXtermJs,
  supportsInline,
  supportsKittyOverride,
} from '../src/adapters/vercel-tui/iterm.js'
import type { Cart } from '../src/runtime.js'
import { decodeGifFirstFrame } from '../src/utils.js'

describe('embedded player', () => {
  it('draws only in its viewport and maps gamepad and keyboard presses', () => {
    const inputs: number[] = []
    const keyBatches: number[][] = []
    const pixels = Buffer.from([
      255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255,
    ])
    const cart: Cart = {
      frame: { rgba: pixels, width: 2, height: 2 },
      meta: {},
      done: new Promise(() => {}),
      setGamepad: (value) => inputs.push(value),
      setKeys: (codes) => keyBatches.push([...codes]),
      pause() {},
      close() {},
    }
    const player = createTuiAdapter(cart)
    const ui = createTestApp({
      columns: 20,
      rows: 8,
      heldKeys: true,
      view(frame: Frame) {
        player.draw(frame, { x: 5, y: 2, columns: 6, rows: 3 })
      },
      keys(key: Key, frame: Frame) {
        return player.handleKey(key, frame)
      },
    })
    ui.press('right')
    ui.press('enter')
    expect(inputs.some((mask) => (mask & 8) !== 0)).toBe(true)
    expect(keyBatches.some((keys) => keys.includes(13))).toBe(true)
    expect(ui.cell(5, 2).text).toMatch(/[▀█]/)
    expect(ui.cell(4, 2).text.trim()).toBe('')
    expect(ui.cell(11, 2).text.trim()).toBe('')
  })

  it('detects inline image support for iTerm2 and WezTerm and flags xterm.js', () => {
    expect(
      supportsInline({ TERM_PROGRAM: 'iTerm.app', TERM: 'xterm-256color' }),
    ).toBe(true)
    expect(
      supportsInline({ TERM_PROGRAM: 'WezTerm', TERM: 'xterm-256color' }),
    ).toBe(true)
    expect(
      supportsInline({ TERM_PROGRAM: 'iTerm.app', TMUX: '/tmp/tmux' }),
    ).toBe(false)
    expect(
      supportsInline({ TERM_PROGRAM: 'vscode', TERM: 'xterm-256color' }),
    ).toBe(true)
    expect(isXtermJs({ TERM_PROGRAM: 'vscode' })).toBe(true)
    expect(isXtermJs({ TERM_PROGRAM: 'iTerm.app' })).toBe(false)
    expect(
      supportsKittyOverride({ TERM_PROGRAM: 'rex', TERM: 'xterm-256color' }),
    ).toBe(true)
    expect(
      supportsKittyOverride({ TERM_PROGRAM: 'rex', TMUX: '/tmp/tmux' }),
    ).toBe(false)
    expect(supportsKittyOverride({ TERM_PROGRAM: 'iTerm.app' })).toBe(false)
  })

  it('decodes the first frame of a GIF89a image to RGBA pixels', () => {
    // Minimal 2x1 GIF89a: palette [red, blue], LZW codes [clear=4, 0, 1, end=5] (3 bits each -> 0b101_001_000_100 = 0x44, 0x0a)
    const gif = Buffer.from([
      0x47,
      0x49,
      0x46,
      0x38,
      0x39,
      0x61, // GIF89a
      0x02,
      0x00,
      0x01,
      0x00, // 2x1
      0x80,
      0x00,
      0x00, // GCT flag, 2 colors
      0xff,
      0x00,
      0x00, // color 0: red
      0x00,
      0x00,
      0xff, // color 1: blue
      0x2c,
      0x00,
      0x00,
      0x00,
      0x00,
      0x02,
      0x00,
      0x01,
      0x00,
      0x00, // image descriptor
      0x02, // LZW min code size = 2
      0x02,
      0x44,
      0x0a, // LSB-first 3-bit codes: 4 (clear), 0, 1, 5 (end)
      0x00, // block terminator
      0x3b, // trailer
    ])
    const decoded = decodeGifFirstFrame(gif)
    expect(decoded?.width).toBe(2)
    expect(decoded?.height).toBe(1)
    expect([...decoded!.rgba]).toEqual([255, 0, 0, 255, 0, 0, 255, 255])
  })
})
