import { describe, expect, it } from '@rstest/core'
import { type Frame, type Key, createTestApp } from 'tui'
import { createTuiAdapter } from '../src/adapters/vercel-tui/index.js'
import {
  inlineImages,
  isXtermJs,
  supportsInline,
  supportsKittyOverride,
} from '../src/adapters/vercel-tui/iterm.js'
import { canShowConsoleShell, drawConsoleShell } from '../src/console-shell.js'
import { drawPauseModal } from '../src/play.js'
import type { Cart, Pixels } from '../src/runtime.js'
import { decodeGifFirstFrame } from '../src/utils.js'

function mockCart(overrides: Partial<Cart> = {}): Cart {
  const pixels = Buffer.from([
    255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255,
  ])
  return {
    frame: { rgba: pixels, width: 2, height: 2 },
    meta: {},
    muted: true,
    done: new Promise(() => {}),
    setGamepad() {},
    setKeys() {},
    setMuted() {},
    pause() {},
    close() {},
    ...overrides,
  }
}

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
      muted: true,
      done: new Promise(() => {}),
      setGamepad: (value) => inputs.push(value),
      setKeys: (codes) => keyBatches.push([...codes]),
      setMuted() {},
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

  it('tracks pause state, lastKey, and ignores ctrl/alt chords', () => {
    const pauseCalls: boolean[] = []
    const cart = mockCart({ pause: (v) => pauseCalls.push(v) })
    const player = createTuiAdapter(cart, { renderer: 'blocks' })
    const handled: boolean[] = []

    const ui = createTestApp({
      columns: 20,
      rows: 8,
      heldKeys: true,
      view(frame: Frame) {
        player.draw(frame, { x: 0, y: 0, columns: 20, rows: 8 })
      },
      keys(key: Key, frame: Frame) {
        const ok = player.handleKey(key, frame)
        handled.push(ok)
        return ok
      },
    })

    // Gamepad key does not populate lastKey
    ui.press('z')
    expect(player.lastKey).toBeUndefined()

    // Non-gamepad keyboard key sets lastKey
    ui.press('enter')
    expect(player.lastKey).toBe('enter')

    // Ctrl+P is ignored by adapter so host app can handle shortcuts
    ui.press('ctrl+p')
    expect(handled.at(-1)).toBe(false)

    // Pausing clears lastKey and blocks further handleKey forwarding
    player.pause(true)
    expect(player.paused).toBe(true)
    expect(player.lastKey).toBeUndefined()
    expect(pauseCalls).toEqual([true])

    ui.press('space')
    expect(handled.at(-1)).toBe(false)
    expect(player.lastKey).toBeUndefined()

    player.pause(false)
    expect(player.paused).toBe(false)
    expect(pauseCalls).toEqual([true, false])
  })

  it('emits OSC 1337 inline images, deduplicates frames, respects backpressure, and clamps erase', () => {
    const writes: string[] = []
    const fakeStream = {
      columns: 40,
      rows: 20,
      isTTY: true,
      writableNeedDrain: false,
      on() {
        return this
      },
      off() {
        return this
      },
      write(chunk: string | Uint8Array) {
        writes.push(
          typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
        )
        return true
      },
    } as unknown as NodeJS.WriteStream

    const inline = inlineImages(fakeStream)
    const img1: Pixels = {
      width: 2,
      height: 2,
      rgba: Buffer.alloc(16, 255),
    }
    const img2: Pixels = {
      width: 2,
      height: 2,
      rgba: Buffer.alloc(16, 128),
    }

    // Pass-through when nothing placed
    inline.output.write('hello')
    expect(writes).toEqual(['hello'])
    writes.length = 0

    // First placement emits cell diff + OSC 1337 PNG sequence
    inline.place({ x: 2, y: 3, columns: 10, rows: 5 }, img1)
    inline.output.write('frame1')
    expect(writes[0]).toBe('frame1')
    expect(writes[1]).toContain(
      '\x1b[4;3H\x1b]1337;File=inline=1;preserveAspectRatio=0;width=10;height=5:',
    )
    writes.length = 0

    // Same rect + same image reference skips re-emitting PNG
    inline.place({ x: 2, y: 3, columns: 10, rows: 5 }, img1)
    inline.output.write('frame2')
    expect(writes).toEqual(['frame2'])
    writes.length = 0

    // Backpressure drops redundant frame update at same rect
    ;(
      fakeStream as unknown as { writableNeedDrain: boolean }
    ).writableNeedDrain = true
    inline.place({ x: 2, y: 3, columns: 10, rows: 5 }, img2)
    inline.output.write('frame3')
    expect(writes).toEqual(['frame3'])
    writes.length = 0
    ;(
      fakeStream as unknown as { writableNeedDrain: boolean }
    ).writableNeedDrain = false

    // Moving rect after terminal shrink clamps erase bounds to current stream size
    ;(fakeStream as unknown as { columns: number }).columns = 6
    ;(fakeStream as unknown as { rows: number }).rows = 5
    inline.place({ x: 0, y: 0, columns: 4, rows: 2 }, img2)
    inline.output.write('frame4')
    // Previous rect was x=2, y=3, cols=10, rows=5; clamped to cols=4 (6-2), rows=2 (y=3,4)
    expect(writes[0]).toBe('\x1b7\x1b[0m\x1b[4;3H\x1b[4X\x1b[5;3H\x1b[4X\x1b8')
    expect(writes[1]).toBe('frame4')
    expect(writes[2]).toContain('\x1b]1337;File=inline=1')
  })

  it('checks console shell minimum dimensions and renders shell chrome with inner screen rect', () => {
    expect(canShowConsoleShell({ x: 0, y: 0, columns: 57, rows: 24 })).toBe(
      false,
    )
    expect(canShowConsoleShell({ x: 0, y: 0, columns: 58, rows: 23 })).toBe(
      false,
    )
    expect(canShowConsoleShell({ x: 0, y: 0, columns: 58, rows: 24 })).toBe(
      true,
    )

    let screenRect:
      | { x: number; y: number; columns: number; rows: number }
      | undefined
    const ui = createTestApp({
      columns: 80,
      rows: 30,
      view(frame: Frame) {
        screenRect = drawConsoleShell(
          frame,
          { x: 0, y: 0, columns: 80, rows: 30 },
          {
            title: 'Celeste',
            fps: 60,
            muted: false,
            hasAudio: true,
            paused: false,
            lastKey: 'enter',
          },
        )
      },
    })

    const output = ui.screen().join('\n')
    expect(output).toContain('TIC-80')
    expect(output).toContain('POCKET')
    expect(output).toContain('Celeste')
    expect(output).toContain('Esc:MENU')
    expect(output).toContain('♪ ON')
    expect(output).toContain('⌨ ENTER')
    expect(screenRect).toBeDefined()
    expect(screenRect!.columns).toBeGreaterThanOrEqual(16)
    expect(screenRect!.rows).toBeGreaterThanOrEqual(4)
  })

  it('shows the LAN join command in the pause modal across 120x40, 80x28, 80x25, and 80x24 terminals', () => {
    const joinCmd = 'tic80-tui join 192.168.1.42'
    const sizes: Array<[number, number]> = [
      [120, 40],
      [80, 28],
      [80, 25],
      [80, 24],
    ]
    for (const [columns, rows] of sizes) {
      const ui = createTestApp({
        columns,
        rows,
        view(frame: Frame) {
          const stage = { x: 0, y: 0, columns, rows: rows - 1 }
          const screenRect = canShowConsoleShell(stage)
            ? drawConsoleShell(frame, stage, {
                title: 'RED vs GREEN SOCCER',
                fps: 30,
                muted: false,
                hasAudio: true,
                paused: true,
                badge: 'LAN 192.168.1.42 · 1/4P',
              })
            : stage
          drawPauseModal(frame, screenRect, {
            title: 'RED vs GREEN SOCCER',
            author: 'indie-dev',
            statusLine: joinCmd,
            showShell: true,
            audioEnabled: true,
            muted: false,
            canShare: true,
            sharing: true,
            players: 1,
            isRemote: false,
          })
        },
      })
      const output = ui.screen().join('\n')
      expect(output).toContain(joinCmd)
    }
  })
})
