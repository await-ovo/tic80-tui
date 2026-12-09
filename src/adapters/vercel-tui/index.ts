import {
  type Frame,
  type Key,
  type Rect,
  type TerminalOutput,
  createImage,
  drawImage,
  updateImage,
} from 'tui'
import type { Cart, Pixels } from '../../runtime.js'
import { fitRect } from '../../utils.js'
import { inlineImages, supportsInline, supportsKittyOverride } from './iterm.js'

// TIC-80 default 1P controls: Arrows (D-pad) + Z/X/A/S (A/B/X/Y).
const gamepadMap = new Map(
  ['up', 'down', 'left', 'right', 'z', 'x', 'a', 's'].map((key, i) => [
    key,
    1 << i,
  ]),
)

// Map Vercel TUI `key.base` names to libretro `RETROK_*` keycodes for TIC-80 `key()` / `keyp()`.
const retroKeyMap = new Map<string, number>([
  ['backspace', 8],
  ['tab', 9],
  ['enter', 13],
  ['newline', 13],
  ['space', 32],
  ['-', 45],
  ['=', 61],
  ['[', 91],
  [']', 93],
  ['\\', 92],
  [';', 59],
  ["'", 39],
  ['`', 96],
  [',', 44],
  ['.', 46],
  ['/', 47],
  ['delete', 127],
  ['up', 273],
  ['down', 274],
  ['right', 275],
  ['left', 276],
  ['insert', 277],
  ['home', 278],
  ['end', 279],
  ['pageup', 280],
  ['pagedown', 281],
  ['shift', 304],
  ['ctrl', 306],
  ['alt', 308],
])
for (let c = 48; c <= 57; c++) retroKeyMap.set(String.fromCharCode(c), c)
for (let c = 97; c <= 122; c++) retroKeyMap.set(String.fromCharCode(c), c)
for (let f = 1; f <= 12; f++) retroKeyMap.set(`f${f}`, 281 + f)

export interface Display {
  place(rect: Rect, image: Pixels): void
}

export interface TuiAdapterOptions {
  display?: Display
  blocks?: boolean
  renderer?: 'auto' | 'image' | 'iterm' | 'blocks'
  stream?: NodeJS.WriteStream
}

function heldMask(frame: Frame) {
  let mask = 0
  for (const [key, bit] of gamepadMap) if (frame.held(key)) mask |= bit
  return mask
}

function heldRetroKeys(frame: Frame, extra?: number) {
  const codes: number[] = []
  if (extra !== undefined) codes.push(extra)
  for (const [key, code] of retroKeyMap) {
    if (frame.held(key) && code !== extra) codes.push(code)
  }
  return codes
}

/** The host owns runApp, the viewport, and any keys the adapter doesn't consume. */
export function createTuiAdapter(cart: Cart, options: TuiAdapterOptions = {}) {
  const renderer = options.renderer ?? (options.blocks ? 'blocks' : 'auto')
  const useBlocks = renderer === 'blocks'
  const autoInline =
    !options.display && !useBlocks && (renderer === 'iterm' || supportsInline())
      ? inlineImages(options.stream ?? process.stdout)
      : undefined
  const display = options.display ?? autoInline

  let last: Pixels | undefined
  let image: ReturnType<typeof createImage> | undefined
  let paused = false
  let lastKey: string | undefined
  let lastKeyAt = 0

  return {
    /** Pass to `runApp({ output: player.output })` to enable automatic OSC 1337 support. */
    get output(): TerminalOutput | undefined {
      return autoInline?.output
    },
    get usesInline() {
      return Boolean(display)
    },
    get paused() {
      return paused
    },
    /** Most recent non-gamepad keyboard key (auto-expires after 400ms). */
    get lastKey() {
      if (lastKey && performance.now() - lastKeyAt > 400) {
        lastKey = undefined
      }
      return lastKey
    },
    handleKey(key: Key, frame: Frame) {
      if (paused || key.ctrl || key.alt) return false
      const bit = gamepadMap.get(key.base)
      const retroKey = retroKeyMap.get(key.base)
      if (!bit && retroKey === undefined) return false
      // Latch short taps that finish between two presentation frames.
      if (bit) cart.setGamepad(heldMask(frame) | bit)
      if (retroKey !== undefined) {
        cart.setKeys(heldRetroKeys(frame, retroKey))
        if (!bit) {
          lastKey = key.base
          lastKeyAt = performance.now()
        }
      }
      return true
    },
    draw(frame: Frame, area: Rect) {
      if (!paused) {
        cart.setGamepad(heldMask(frame))
        cart.setKeys(heldRetroKeys(frame))
      }
      const pixels = cart.frame
      const rect = fitRect(area, pixels, frame)
      if (!rect) return
      if (display) {
        display.place(rect, pixels)
        return
      }
      if (last !== pixels) {
        if (image) {
          updateImage(image, pixels.rgba, pixels.width, pixels.height)
        } else {
          image = createImage(pixels.rgba, pixels.width, pixels.height)
        }
        last = pixels
      }
      const useKitty = !useBlocks && (frame.graphics || supportsKittyOverride())
      drawImage(
        useKitty !== frame.graphics ? { ...frame, graphics: useKitty } : frame,
        rect,
        image!,
      )
    },
    pause(value: boolean) {
      paused = value
      if (paused) lastKey = undefined
      cart.pause(value)
    },
    close() {
      cart.close()
    },
  }
}
