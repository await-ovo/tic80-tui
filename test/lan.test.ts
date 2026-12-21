import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { describe, expect, it } from '@rstest/core'
import {
  DEFAULT_LAN_PORT,
  type LanHost,
  type RemoteCart,
  createLanHost,
  openRemoteCart,
  parseLanTarget,
} from '../src/lan.js'
import { type Cart, type Pixels, openCart } from '../src/runtime.js'

function makeFrame(fill: number, width = 4, height = 4): Pixels {
  return { width, height, rgba: Buffer.alloc(width * height * 4, fill) }
}

function makeMockCart(initial: Pixels) {
  let current = initial
  const gamepads = new Uint8Array(4)
  const cart: Cart = {
    get frame() {
      return current
    },
    meta: { title: 'Mock LAN Cart' },
    done: new Promise<Error | undefined>(() => {}),
    setGamepad(value: number, port = 0) {
      if (port >= 0 && port < 4) gamepads[port] = value & 255
    },
    setKeys() {},
    get muted() {
      return true
    },
    setMuted() {},
    pause() {},
    close() {},
  }
  return {
    cart,
    gamepads,
    setFrame(next: Pixels) {
      current = next
    },
  }
}

function makeTicCart(code: string) {
  const buf = Buffer.from(code)
  return Buffer.concat([Buffer.from([17, 0, 0, 0, 5, buf.length, 0, 0]), buf])
}

describe('parseLanTarget', () => {
  it('parses host, host:port, tcp:// prefix, and IPv6 addresses', () => {
    expect(parseLanTarget('192.168.1.42')).toEqual({
      host: '192.168.1.42',
      port: DEFAULT_LAN_PORT,
    })
    expect(parseLanTarget('192.168.1.42:5000')).toEqual({
      host: '192.168.1.42',
      port: 5000,
    })
    expect(parseLanTarget('tcp://localhost:4880')).toEqual({
      host: 'localhost',
      port: 4880,
    })
    expect(parseLanTarget('[::1]:4900')).toEqual({
      host: '::1',
      port: 4900,
    })
  })

  it('rejects empty hosts and invalid ports', () => {
    expect(() => parseLanTarget('')).toThrow()
    expect(() => parseLanTarget('192.168.1.1:99999')).toThrow()
    expect(() => parseLanTarget('192.168.1.1:abc')).toThrow()
  })
})

describe('LAN multiplayer', () => {
  it('streams frames to remote players and routes 2P gamepad input to the real TIC-80 core', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'tic80-lan-test-'))
    const file = join(temp, 'coop.tic')
    // TIC-80 2P A-button (Z) is btn(12) (port 1, bit 4 -> mask 16).
    const code = [
      '-- title: LAN 2P Probe',
      '-- author: test-suite',
      'local p2_hit = 0',
      'function TIC()',
      '  if btn(12) then p2_hit = 1 end',
      '  cls(p2_hit == 1 and 6 or 1)',
      'end',
    ].join('\n')
    await writeFile(file, makeTicCart(code))

    let cart: Cart | undefined
    let lanHost: LanHost | undefined
    const guests: RemoteCart[] = []

    try {
      cart = await openCart(file, {
        runner: resolve(
          'prebuilt',
          `${process.platform}-${process.arch}`,
          'runner',
        ),
        saveDirectory: temp,
      })
      lanHost = await createLanHost(cart, {
        host: '127.0.0.1',
        port: 0,
        fps: 60,
      })

      const target = `127.0.0.1:${lanHost.port}`
      const p2 = await openRemoteCart(target)
      guests.push(p2)

      expect(p2.slot).toBe(1)
      expect(p2.roleLabel).toBe('2P')
      expect(p2.meta).toEqual({ title: 'LAN 2P Probe', author: 'test-suite' })
      expect(lanHost.players).toBe(2)

      const initialHostPixel = cart.frame.rgba.subarray(0, 4).toString('hex')
      const initialGuestPixel = p2.frame.rgba.subarray(0, 4).toString('hex')
      expect(initialGuestPixel).toBe(initialHostPixel)

      // 2P presses Z (bit 4 -> mask 16), which maps to TIC-80 btn(12)
      p2.setGamepad(16)
      await expect
        .poll(() => cart!.frame.rgba.subarray(0, 4).toString('hex'))
        .not.toBe(initialHostPixel)
      const updatedHostPixel = cart.frame.rgba.subarray(0, 4).toString('hex')

      // Updated frame is compressed and streamed back to 2P
      await expect
        .poll(() => p2.frame.rgba.subarray(0, 4).toString('hex'))
        .toBe(updatedHostPixel)
      p2.setGamepad(0)

      // Fill remaining 3P, 4P slots and verify 5th client becomes a spectator
      const p3 = await openRemoteCart(target)
      const p4 = await openRemoteCart(target)
      const spec = await openRemoteCart(target)
      guests.push(p3, p4, spec)

      expect(p3.roleLabel).toBe('3P')
      expect(p4.roleLabel).toBe('4P')
      expect(spec.roleLabel).toBe('SPEC')
      expect(lanHost.players).toBe(4)
      expect(lanHost.spectators).toBe(1)

      // Pause syncs to remote clients
      lanHost.setPaused(true)
      await expect.poll(() => p2.hostPaused).toBe(true)
      lanHost.setPaused(false)
      await expect.poll(() => p2.hostPaused).toBe(false)

      // Closing the host disconnects guests cleanly without error
      lanHost.close()
      await expect(p2.done).resolves.toBeUndefined()
    } finally {
      for (const g of guests) g.close()
      lanHost?.close()
      cart?.close()
      await rm(temp, { recursive: true, force: true })
    }
  })

  it('rejects oversized compressed frame payloads via maxOutputLength', async () => {
    const server = createServer((socket) => {
      const encode = (type: number, payload: Buffer) => {
        const buf = Buffer.allocUnsafe(5 + payload.length)
        buf[0] = type
        buf.writeUInt32LE(payload.length, 1)
        payload.copy(buf, 5)
        return buf
      }
      const hello = Buffer.from(
        JSON.stringify({
          version: 1,
          slot: 1,
          title: 'Bomb Test',
          players: 2,
          paused: false,
        }),
      )
      // Claim 1x1 (4 bytes RGBA) while compressing 1 MiB of zeros
      const bomb = deflateRawSync(Buffer.alloc(1024 * 1024))
      const framePayload = Buffer.allocUnsafe(4 + bomb.length)
      framePayload.writeUInt16LE(1, 0)
      framePayload.writeUInt16LE(1, 2)
      bomb.copy(framePayload, 4)

      socket.write(encode(1, hello))
      socket.write(encode(2, framePayload))
    })

    await new Promise<void>((resolveListen) =>
      server.listen(0, '127.0.0.1', resolveListen),
    )
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      await expect(
        openRemoteCart(`127.0.0.1:${port}`, { timeoutMs: 3000 }),
      ).rejects.toThrow()
    } finally {
      server.close()
    }
  })

  it('resends held remote gamepad input after the host resumes from pause', async () => {
    const mock = makeMockCart(makeFrame(1))
    const lanHost = await createLanHost(mock.cart, {
      host: '127.0.0.1',
      port: 0,
      fps: 60,
    })
    let guest: RemoteCart | undefined
    try {
      guest = await openRemoteCart(`127.0.0.1:${lanHost.port}`)
      // 2P holds Right (bit 3 -> mask 8)
      guest.setGamepad(8)
      await expect.poll(() => mock.gamepads[1]).toBe(8)

      // Host pauses: 2P input is cleared on the host while guest still holds Right
      lanHost.setPaused(true)
      expect(mock.gamepads[1]).toBe(0)
      await expect.poll(() => guest!.hostPaused).toBe(true)

      // Host resumes: guest automatically resends held mask without releasing
      lanHost.setPaused(false)
      await expect.poll(() => guest!.hostPaused).toBe(false)
      await expect.poll(() => mock.gamepads[1]).toBe(8)
    } finally {
      guest?.close()
      lanHost.close()
    }
  })

  it('ignores late remote input packets arriving after lanHost.close()', async () => {
    const mock = makeMockCart(makeFrame(1))
    const lanHost = await createLanHost(mock.cart, {
      host: '127.0.0.1',
      port: 0,
      fps: 60,
    })
    const raw = connect({ host: '127.0.0.1', port: lanHost.port })
    try {
      await expect.poll(() => lanHost.players).toBe(2)

      // Send valid 2P input before close
      const inputPkt = (mask: number) => {
        const buf = Buffer.allocUnsafe(6)
        buf[0] = 3 // MSG_INPUT
        buf.writeUInt32LE(1, 1)
        buf[5] = mask
        return buf
      }
      raw.write(inputPkt(16))
      await expect.poll(() => mock.gamepads[1]).toBe(16)

      // Close host (clears port 1 and half-closes socket); immediately send late input
      lanHost.close()
      expect(mock.gamepads[1]).toBe(0)
      if (!raw.destroyed && raw.writable) {
        raw.write(inputPkt(8))
      }
      await setTimeout(40)
      expect(mock.gamepads[1]).toBe(0)
    } finally {
      raw.destroy()
      lanHost.close()
    }
  })

  it('catches up a backpressured slow client to the latest static frame once it drains', async () => {
    const mock = makeMockCart(makeFrame(1, 240, 136))
    const lanHost = await createLanHost(mock.cart, {
      host: '127.0.0.1',
      port: 0,
      fps: 60,
      maxSocketBacklog: 1,
    })
    const slowSocket = connect({ host: '127.0.0.1', port: lanHost.port })
    let latestDecodedMarker = -1
    let pending: Buffer = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])
      while (pending.length >= 5) {
        const type = pending[0]
        const len = pending.readUInt32LE(1)
        if (pending.length < 5 + len) return
        const payload = pending.subarray(5, 5 + len)
        pending = pending.subarray(5 + len)
        if (type === 2 && payload.length >= 4) {
          const rgba = inflateRawSync(payload.subarray(4))
          latestDecodedMarker = rgba[0]
        }
      }
    }

    try {
      await expect.poll(() => lanHost.players).toBe(2)
      // Pause reading on the client so TCP receive/send buffers fill up and
      // trigger real backpressure on the host socket.
      slowSocket.pause()

      for (let i = 0; i < 40; i++) {
        const noisy = randomBytes(240 * 136 * 4)
        noisy[0] = i
        mock.setFrame({ width: 240, height: 136, rgba: noisy })
        await setTimeout(18)
      }

      // Transition to a final static frame (marker = 99) and stop updating
      const finalStatic = makeFrame(99, 240, 136)
      mock.setFrame(finalStatic)

      // Resume reading on the slow client: once backlog drains, the host must
      // still deliver the latest static frame even though cart.frame never changes again.
      slowSocket.on('data', onData)
      slowSocket.resume()

      await expect.poll(() => latestDecodedMarker, { timeout: 5000 }).toBe(99)
    } finally {
      slowSocket.destroy()
      lanHost.close()
    }
  })
})
