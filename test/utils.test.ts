import { homedir } from 'node:os'
import { describe, expect, it } from '@rstest/core'
import type { Frame } from 'tui'
import { createAudioMeter } from '../src/audio.js'
import {
  cleanCartName,
  decodeGifFirstFrame,
  fitRect,
  prettyPath,
} from '../src/utils.js'

describe('utils', () => {
  it('cleans cartridge filenames and strips MD5 cache prefixes', () => {
    const hash = '0123456789abcdef0123456789abcdef'
    expect(cleanCartName(`/tmp/carts/${hash}--celeste.tic`)).toBe('celeste')
    expect(cleanCartName('MyGame.TIC')).toBe('MyGame')
    expect(cleanCartName('plain-name')).toBe('plain-name')
    expect(cleanCartName('short--game.tic')).toBe('short--game')
  })

  it('shortens home directory paths with tilde', () => {
    const home = homedir()
    expect(prettyPath(`${home}/games/test.tic`)).toBe('~/games/test.tic')
    expect(prettyPath('/var/tmp/test.tic')).toBe('/var/tmp/test.tic')
  })

  it('fits and centers aspect-preserving rects inside terminal cells', () => {
    const frame = { cellSize: { width: 8, height: 16 } } as Frame
    const rect = fitRect(
      { x: 10, y: 5, columns: 80, rows: 30 },
      { width: 240, height: 136 },
      frame,
    )
    expect(rect).toBeDefined()
    expect(rect!.columns).toBeLessThanOrEqual(80)
    expect(rect!.rows).toBeLessThanOrEqual(30)
    expect(rect!.x).toBeGreaterThanOrEqual(10)
    expect(rect!.y).toBeGreaterThanOrEqual(5)
    // Centered horizontally within [10, 90)
    expect(rect!.x - 10).toBe(Math.floor((80 - rect!.columns) / 2))

    // Too small to fit even 1x1 cell
    expect(
      fitRect(
        { x: 0, y: 0, columns: 0, rows: 10 },
        { width: 240, height: 136 },
        frame,
      ),
    ).toBeUndefined()
  })

  it('returns undefined when decoding invalid or empty GIF buffers', () => {
    expect(decodeGifFirstFrame(Buffer.alloc(0))).toBeUndefined()
    expect(decodeGifFirstFrame(Buffer.from('not a gif'))).toBeUndefined()
  })
})

describe('createAudioMeter', () => {
  it('computes smoothed RMS level, clamps to 1, decays on silence, and resets', () => {
    const meter = createAudioMeter()
    expect(meter.level).toBe(0)

    // Silent buffer keeps level at 0
    const silence = Buffer.alloc(64)
    meter.push(silence)
    expect(meter.level).toBe(0)

    // Full-scale square wave clamps at 1
    const loud = Buffer.alloc(64)
    for (let i = 0; i < 32; i++) loud.writeInt16LE(32767, i * 2)
    meter.push(loud)
    expect(meter.level).toBe(1)

    // Subsequent silence decays by 0.65
    meter.push(silence)
    expect(meter.level).toBeCloseTo(0.65, 5)

    meter.reset()
    expect(meter.level).toBe(0)
  })
})
