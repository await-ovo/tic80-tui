import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { describe, expect, it } from '@rstest/core'
import { openCart, parseCartMetadata } from '../src/runtime.js'

function makeTicCart(code: string) {
  const buf = Buffer.from(code)
  return Buffer.concat([Buffer.from([17, 0, 0, 0, 5, buf.length, 0, 0]), buf])
}

describe('parseCartMetadata', () => {
  it('parses Lua, JavaScript, and Python header tags', () => {
    const lua = parseCartMetadata(
      makeTicCart(
        [
          '-- title: Star Runner',
          '-- author: Jane',
          '-- desc: Fast arcade',
          '-- script: lua',
          '-- input: gamepad',
        ].join('\n'),
      ),
    )
    expect(lua).toEqual({
      title: 'Star Runner',
      author: 'Jane',
      desc: 'Fast arcade',
      script: 'lua',
      input: 'gamepad',
    })

    const js = parseCartMetadata(
      makeTicCart('// title: JS Cart\n// script: js\n'),
    )
    expect(js).toEqual({ title: 'JS Cart', script: 'js' })

    const py = parseCartMetadata(
      makeTicCart('# title: Py Cart\n# author: Guido\n'),
    )
    expect(py).toEqual({ title: 'Py Cart', author: 'Guido' })
  })

  it('handles empty or truncated cartridge buffers safely', () => {
    expect(parseCartMetadata(Buffer.alloc(0))).toEqual({})
    expect(parseCartMetadata(Buffer.from([5, 200, 0, 0, 1, 2]))).toEqual({})
  })
})

it('delivers a short button tap to a real cart and restores its persistent memory', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'tic80-test-'))
  const file = join(temp, 'probe.tic')
  const code = Buffer.from(
    'function TIC() if btnp(4) then pmem(0,1) end cls(pmem(0)+1) end',
  )
  // A default palette chunk and a Lua code chunk form the entire test cartridge.
  await writeFile(
    file,
    Buffer.concat([Buffer.from([17, 0, 0, 0, 5, code.length, 0, 0]), code]),
  )
  const opts = {
    runner: resolve(
      'prebuilt',
      `${process.platform}-${process.arch}`,
      'runner',
    ),
    saveDirectory: temp,
  }
  let cart
  try {
    cart = await openCart(file, opts)
    const initial = cart.frame.rgba.subarray(0, 4).toString('hex')
    cart.setGamepad(16)
    cart.setGamepad(0)
    await expect
      .poll(() => cart!.frame.rgba.subarray(0, 4).toString('hex'))
      .not.toBe(initial)
    const after = cart.frame.rgba.subarray(0, 4).toString('hex')
    cart.close()
    cart = await openCart(file, opts)
    await setTimeout(40)
    expect(cart.frame.rgba.subarray(0, 4).toString('hex')).toBe(after)
  } finally {
    cart?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

it('forwards keyboard keys (Enter) and parses cartridge metadata', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'tic80-kbd-test-'))
  const file = join(temp, 'kbd.tic')
  const code = Buffer.from(
    [
      '-- title: Keyboard Probe',
      '-- author: test-suite',
      '-- input: keyboard',
      'local hit=0',
      'function TIC() if keyp(50) then hit=1 end cls(hit+1) end',
    ].join('\n'),
  )
  await writeFile(
    file,
    Buffer.concat([Buffer.from([17, 0, 0, 0, 5, code.length, 0, 0]), code]),
  )
  const opts = {
    runner: resolve(
      'prebuilt',
      `${process.platform}-${process.arch}`,
      'runner',
    ),
    saveDirectory: temp,
  }
  let cart
  try {
    cart = await openCart(file, opts)
    expect(cart.meta).toEqual({
      title: 'Keyboard Probe',
      author: 'test-suite',
      input: 'keyboard',
    })
    const initial = cart.frame.rgba.subarray(0, 4).toString('hex')
    // RETROK_RETURN = 13 -> TIC-80 key(50)
    cart.setKeys([13])
    cart.setKeys([])
    await expect
      .poll(() => cart!.frame.rgba.subarray(0, 4).toString('hex'))
      .not.toBe(initial)
  } finally {
    cart?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

it('streams stereo PCM via onAudio, toggles mute, and pauses cleanly', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'tic80-audio-test-'))
  const file = join(temp, 'audio.tic')
  await writeFile(
    file,
    makeTicCart('local t=0\nfunction TIC() t=t+1 cls(t%16) end'),
  )
  const audioChunks: Buffer[] = []
  let cart
  try {
    cart = await openCart(file, {
      runner: resolve(
        'prebuilt',
        `${process.platform}-${process.arch}`,
        'runner',
      ),
      saveDirectory: temp,
      onAudio: (pcm) => audioChunks.push(pcm),
    })
    expect(cart.muted).toBe(true)
    cart.setMuted(false)
    expect(cart.muted).toBe(false)

    await expect.poll(() => audioChunks.length).toBeGreaterThan(0)
    expect(audioChunks[0].length).toBeGreaterThan(0)

    cart.pause(true)
    // Allow at most one in-flight tick to finish before verifying frames stay frozen
    await setTimeout(25)
    const frozen = Buffer.from(cart.frame.rgba)
    await setTimeout(60)
    expect(cart.frame.rgba.equals(frozen)).toBe(true)

    cart.pause(false)
    await expect.poll(() => cart!.frame.rgba.equals(frozen)).toBe(false)
  } finally {
    cart?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

it('throws a clear error when the native runner binary is missing', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'tic80-missing-runner-'))
  const file = join(temp, 'empty.tic')
  await writeFile(file, makeTicCart('function TIC() cls(0) end'))
  try {
    await expect(
      openCart(file, {
        runner: join(temp, 'nonexistent-runner'),
        saveDirectory: temp,
      }),
    ).rejects.toThrow('Missing TIC-80 runner')
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
