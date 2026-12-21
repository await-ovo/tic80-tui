import { type Server, type Socket, connect, createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import type { Cart, CartMetadata, Pixels } from './runtime.js'

export const DEFAULT_LAN_PORT = 4880

const PROTOCOL_VERSION = 1
const HEADER_BYTES = 5
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024
const MAX_SOCKET_BACKLOG = 256 * 1024

const MSG_HELLO = 1
const MSG_FRAME = 2
const MSG_INPUT = 3
const MSG_STATUS = 4
const MSG_BYE = 5

interface HelloPayload {
  version: number
  slot: number
  title: string
  author?: string
  players: number
  paused: boolean
}

interface StatusPayload {
  players: number
  paused: boolean
}

function encodePacket(type: number, payload: Buffer = Buffer.alloc(0)) {
  const buf = Buffer.allocUnsafe(HEADER_BYTES + payload.length)
  buf[0] = type
  buf.writeUInt32LE(payload.length, 1)
  if (payload.length > 0) payload.copy(buf, HEADER_BYTES)
  return buf
}

function encodeJson(type: number, value: unknown) {
  return encodePacket(type, Buffer.from(JSON.stringify(value), 'utf8'))
}

function encodeFrame(pixels: Pixels) {
  const compressed = deflateRawSync(pixels.rgba, { level: 1 })
  const payload = Buffer.allocUnsafe(4 + compressed.length)
  payload.writeUInt16LE(pixels.width, 0)
  payload.writeUInt16LE(pixels.height, 2)
  compressed.copy(payload, 4)
  return encodePacket(MSG_FRAME, payload)
}

function decodeFrame(payload: Buffer): Pixels {
  if (payload.length < 4) throw new Error('Invalid LAN frame packet')
  const width = payload.readUInt16LE(0)
  const height = payload.readUInt16LE(2)
  if (width === 0 || height === 0 || width > 256 || height > 144) {
    throw new Error(`Invalid LAN frame dimensions: ${width}x${height}`)
  }
  const expectedBytes = width * height * 4
  const rgba = inflateRawSync(payload.subarray(4), {
    maxOutputLength: expectedBytes,
  })
  if (rgba.length !== expectedBytes) {
    throw new Error('Corrupted LAN frame payload')
  }
  return { width, height, rgba }
}

function createPacketReader(
  onPacket: (type: number, payload: Buffer) => void,
  onError: (err: Error) => void,
) {
  let pending: Buffer = Buffer.alloc(0)
  return (chunk: Buffer) => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])
    while (pending.length >= HEADER_BYTES) {
      const type = pending[0]
      const length = pending.readUInt32LE(1)
      if (length > MAX_PAYLOAD_BYTES) {
        onError(new Error('LAN packet exceeds maximum size'))
        return
      }
      const total = HEADER_BYTES + length
      if (pending.length < total) return
      const payload = pending.subarray(HEADER_BYTES, total)
      pending =
        pending.length === total ? Buffer.alloc(0) : pending.subarray(total)
      try {
        onPacket(type, payload)
      } catch (err) {
        onError(err instanceof Error ? err : new Error(String(err)))
        return
      }
    }
  }
}

function isPrivateIpv4(addr: string) {
  if (addr.startsWith('192.168.') || addr.startsWith('10.')) return true
  if (addr.startsWith('172.')) {
    const second = Number(addr.split('.')[1])
    return second >= 16 && second <= 31
  }
  return false
}

/** Return non-loopback IPv4 LAN addresses, preferring private RFC1918 subnets. */
export function getLanAddresses(): string[] {
  const nets = networkInterfaces()
  const preferred: string[] = []
  const others: string[] = []
  for (const entries of Object.values(nets)) {
    if (!entries) continue
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue
      if (isPrivateIpv4(info.address)) preferred.push(info.address)
      else others.push(info.address)
    }
  }
  const all = [...preferred, ...others]
  return all.length > 0 ? all : ['127.0.0.1']
}

/** Parse `host`, `host:port`, `[ipv6]:port`, or `tcp://host:port` into host + port. */
export function parseLanTarget(raw: string): { host: string; port: number } {
  const trimmed = raw.trim().replace(/^tcp:\/\//i, '')
  if (!trimmed)
    throw new Error('Expected a LAN host address, e.g. 192.168.1.42:4880')

  let host: string
  let portStr: string | undefined

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']')
    if (closeIdx === -1) throw new Error(`Invalid IPv6 host address: ${raw}`)
    host = trimmed.slice(1, closeIdx)
    const rest = trimmed.slice(closeIdx + 1)
    if (rest.startsWith(':')) portStr = rest.slice(1)
    else if (rest.length > 0) throw new Error(`Invalid host address: ${raw}`)
  } else {
    const lastColon = trimmed.lastIndexOf(':')
    if (lastColon !== -1 && trimmed.indexOf(':') === lastColon) {
      host = trimmed.slice(0, lastColon)
      portStr = trimmed.slice(lastColon + 1)
    } else {
      host = trimmed
    }
  }

  if (!host) throw new Error(`Invalid host address: ${raw}`)
  const port =
    portStr === undefined || portStr === '' ? DEFAULT_LAN_PORT : Number(portStr)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port "${portStr}". Expected 1-65535.`)
  }
  return { host, port }
}

export function formatSlotLabel(slot: number) {
  if (slot >= 0 && slot <= 3) return `${slot + 1}P`
  return 'SPEC'
}

export interface LanHostOptions {
  port?: number
  host?: string
  title?: string
  fps?: number
  /** @internal Override per-socket write backlog threshold (bytes) before dropping frames. */
  maxSocketBacklog?: number
}

export interface LanHost {
  readonly port: number
  readonly addresses: string[]
  readonly players: number
  readonly spectators: number
  setPaused(paused: boolean): void
  close(): void
}

interface ClientPeer {
  socket: Socket
  slot: number // 1..3 for 2P..4P, -1 for spectator
  lastSentFrame?: Pixels
}

/**
 * Expose a local Cart over LAN TCP so up to 3 remote players (2P-4P) and
 * additional spectators can join from other terminals.
 */
export async function createLanHost(
  cart: Cart,
  options: LanHostOptions = {},
): Promise<LanHost> {
  const bindHost = options.host ?? '0.0.0.0'
  const bindPort = options.port ?? DEFAULT_LAN_PORT
  const fps = options.fps ?? 30
  const maxSocketBacklog = options.maxSocketBacklog ?? MAX_SOCKET_BACKLOG
  const title = options.title ?? cart.meta.title ?? 'TIC-80'
  const author = cart.meta.author

  const slots: Array<ClientPeer | undefined> = [undefined, undefined, undefined]
  const peers = new Set<ClientPeer>()
  let paused = false
  let closed = false
  let cachedFrame: Pixels | undefined
  let cachedPacket: Buffer | undefined

  function activePlayerCount() {
    let count = 1 // 1P is always the host
    for (const s of slots) if (s) count++
    return count
  }

  function broadcast(packet: Buffer) {
    for (const peer of peers) {
      if (peer.socket.destroyed || !peer.socket.writable) continue
      peer.socket.write(packet)
    }
  }

  function broadcastStatus() {
    const status: StatusPayload = { players: activePlayerCount(), paused }
    broadcast(encodeJson(MSG_STATUS, status))
  }

  function removePeer(peer: ClientPeer) {
    if (!peers.delete(peer)) return
    if (peer.slot >= 1 && peer.slot <= 3 && slots[peer.slot - 1] === peer) {
      slots[peer.slot - 1] = undefined
      cart.setGamepad(0, peer.slot)
    }
    if (!closed) broadcastStatus()
  }

  const server: Server = createServer((socket) => {
    if (closed) {
      socket.destroy()
      return
    }
    socket.setNoDelay(true)

    let assignedSlot = -1
    for (let i = 0; i < slots.length; i++) {
      if (!slots[i]) {
        assignedSlot = i + 1
        break
      }
    }

    const peer: ClientPeer = { socket, slot: assignedSlot }
    peers.add(peer)
    if (assignedSlot >= 1) slots[assignedSlot - 1] = peer

    const hello: HelloPayload = {
      version: PROTOCOL_VERSION,
      slot: assignedSlot,
      title,
      author,
      players: activePlayerCount(),
      paused,
    }
    socket.write(encodeJson(MSG_HELLO, hello))
    const initialFrame = cart.frame
    if (initialFrame) {
      if (cachedFrame !== initialFrame || !cachedPacket) {
        cachedFrame = initialFrame
        cachedPacket = encodeFrame(initialFrame)
      }
      socket.write(cachedPacket)
      peer.lastSentFrame = initialFrame
    }
    broadcastStatus()

    const feed = createPacketReader(
      (type, payload) => {
        if (closed) return
        if (type === MSG_INPUT && payload.length >= 1) {
          if (peer.slot >= 1 && peer.slot <= 3 && !paused) {
            cart.setGamepad(payload[0], peer.slot)
          }
        } else if (type === MSG_BYE) {
          socket.end()
        }
      },
      () => socket.destroy(),
    )

    socket.on('data', feed)
    socket.on('error', () => removePeer(peer))
    socket.on('close', () => removePeer(peer))
  })

  await new Promise<void>((resolve, reject) => {
    const onErr = (err: Error) => {
      server.off('listening', onListen)
      reject(err)
    }
    const onListen = () => {
      server.off('error', onErr)
      resolve()
    }
    server.once('error', onErr)
    server.once('listening', onListen)
    server.listen(bindPort, bindHost)
  })

  const addressInfo = server.address()
  const actualPort =
    typeof addressInfo === 'object' && addressInfo ? addressInfo.port : bindPort

  const intervalMs = Math.max(16, Math.round(1000 / fps))
  const timer = setInterval(() => {
    if (closed || peers.size === 0) return
    const current = cart.frame
    if (!current) return
    let packet: Buffer | undefined
    for (const peer of peers) {
      if (
        peer.lastSentFrame === current ||
        peer.socket.destroyed ||
        !peer.socket.writable ||
        peer.socket.writableLength > maxSocketBacklog
      ) {
        continue
      }
      if (!packet) {
        if (cachedFrame !== current || !cachedPacket) {
          cachedFrame = current
          cachedPacket = encodeFrame(current)
        }
        packet = cachedPacket
      }
      peer.socket.write(packet)
      peer.lastSentFrame = current
    }
  }, intervalMs)
  timer.unref()

  return {
    port: actualPort,
    addresses: getLanAddresses(),
    get players() {
      return activePlayerCount()
    },
    get spectators() {
      let count = 0
      for (const peer of peers) if (peer.slot === -1) count++
      return count
    },
    setPaused(value: boolean) {
      if (paused === value) return
      paused = value
      if (paused) {
        for (let p = 1; p <= 3; p++) cart.setGamepad(0, p)
      }
      broadcastStatus()
    },
    close() {
      if (closed) return
      closed = true
      clearInterval(timer)
      const bye = encodePacket(MSG_BYE)
      for (const peer of peers) {
        if (peer.slot >= 1 && peer.slot <= 3) cart.setGamepad(0, peer.slot)
        if (!peer.socket.destroyed) peer.socket.end(bye)
      }
      peers.clear()
      slots.fill(undefined)
      server.close()
    },
  }
}

export interface RemoteCartOptions {
  timeoutMs?: number
}

export interface RemoteCart extends Cart {
  readonly slot: number
  readonly roleLabel: string
  readonly players: number
  readonly hostPaused: boolean
  readonly address: string
}

/**
 * Connect to a LAN host as a remote player (2P-4P) or spectator.
 * Implements the same `Cart` interface as `openCart()` so all TUI rendering
 * and controls work identically without running a local native emulator.
 */
export async function openRemoteCart(
  target: string,
  options: RemoteCartOptions = {},
): Promise<RemoteCart> {
  const { host, port } = parseLanTarget(target)
  const address = `${host}:${port}`
  const timeoutMs = options.timeoutMs ?? 10000

  const socket = connect({ host, port })
  socket.setNoDelay(true)

  let latest: Pixels | undefined
  let hello: HelloPayload | undefined
  let players = 1
  let hostPaused = false
  let localPaused = false
  let closed = false
  let cleanBye = false
  let lastMask = 0
  let finish!: (error?: Error) => void
  let ready!: () => void

  const done = new Promise<Error | undefined>((resolve) => {
    finish = resolve
  })
  const first = new Promise<void>((resolve) => {
    ready = resolve
  })

  function terminate(error?: Error) {
    if (closed) return
    closed = true
    finish(error)
    if (!socket.destroyed) socket.destroy()
  }

  function sendInput(mask: number, force = false) {
    if (closed || !hello || hello.slot < 1 || socket.destroyed) return
    const next = mask & 255
    if (!force && next === lastMask) return
    lastMask = next
    socket.write(encodePacket(MSG_INPUT, Buffer.from([next])))
  }

  const feed = createPacketReader(
    (type, payload) => {
      if (type === MSG_HELLO) {
        const parsed = JSON.parse(payload.toString('utf8')) as HelloPayload
        if (parsed.version !== PROTOCOL_VERSION) {
          terminate(
            new Error(`Unsupported LAN protocol version: ${parsed.version}`),
          )
          return
        }
        hello = parsed
        players = parsed.players
        hostPaused = parsed.paused
        if (latest) ready()
      } else if (type === MSG_FRAME) {
        latest = decodeFrame(payload)
        if (hello) ready()
      } else if (type === MSG_STATUS) {
        const status = JSON.parse(payload.toString('utf8')) as StatusPayload
        const wasPaused = hostPaused
        players = status.players
        hostPaused = status.paused
        if (wasPaused && !hostPaused && !localPaused && lastMask !== 0) {
          sendInput(lastMask, true)
        }
      } else if (type === MSG_BYE) {
        cleanBye = true
        terminate(undefined)
      }
    },
    (err) => terminate(err),
  )

  socket.on('data', feed)
  socket.once('error', (err) => terminate(err))
  socket.once('close', () => {
    terminate(
      cleanBye ? undefined : new Error(`Disconnected from LAN host ${address}`),
    )
  })

  const startup = setTimeout(
    () => terminate(new Error(`Timed out connecting to LAN host ${address}`)),
    timeoutMs,
  )
  try {
    await Promise.race([
      first,
      done.then((error) => {
        throw (
          error ?? new Error(`LAN host ${address} closed before first frame`)
        )
      }),
    ])
  } finally {
    clearTimeout(startup)
  }

  const meta: CartMetadata = {
    title: hello!.title,
    ...(hello!.author ? { author: hello!.author } : {}),
  }

  return {
    get frame() {
      return latest!
    },
    meta,
    done,
    get slot() {
      return hello!.slot
    },
    get roleLabel() {
      return formatSlotLabel(hello!.slot)
    },
    get players() {
      return players
    },
    get hostPaused() {
      return hostPaused
    },
    address,
    setGamepad(value: number) {
      sendInput(value)
    },
    setKeys() {
      // Remote players control their assigned gamepad port (2P-4P).
    },
    get muted() {
      return true
    },
    setMuted() {
      // Audio plays on the host in LAN mode.
    },
    pause(value: boolean) {
      localPaused = value
      if (value) sendInput(0)
    },
    close() {
      if (closed) return
      cleanBye = true
      if (!socket.destroyed && socket.writable) {
        socket.end(encodePacket(MSG_BYE))
      }
      terminate(undefined)
    },
  }
}
