import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { access, mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'
import envPaths from 'env-paths'

export interface Pixels {
  width: number
  height: number
  rgba: Buffer
}
export interface CartMetadata {
  title?: string
  author?: string
  desc?: string
  script?: string
  input?: string
}
export interface PlayerOptions {
  runner?: string
  saveDirectory?: string
  /** Enable built-in native stereo audio playback via miniaudio. */
  audio?: boolean
  onAudio?: (stereoPcm: Buffer) => void
}

const MAX_PLAYERS = 4
const MAX_KEYS = 4
const TICK_PACKET_SIZE = MAX_PLAYERS + 1 + MAX_KEYS * 2

/** Extract standard TIC-80 header tags (`-- title:`, `-- author:`, `-- input:`, etc.). */
export function parseCartMetadata(bytes: Buffer): CartMetadata {
  const meta: CartMetadata = {}
  const chunks: Buffer[] = []
  let i = 0
  while (i + 4 <= bytes.length) {
    const ctype = bytes[i] & 0x1f
    let size = bytes[i + 1] | (bytes[i + 2] << 8)
    if (
      size === 0 &&
      (ctype === 5 || ctype === 1 || ctype === 2 || ctype === 4)
    )
      size = 65536
    const end = i + 4 + size
    if (end > bytes.length) break
    if (ctype === 5) chunks.push(bytes.subarray(i + 4, end))
    i = end
  }
  const tagPattern =
    /^\s*(?:--|\/\/|#)\s*(title|author|desc|script|input)\s*:\s*(.+?)\s*$/i
  for (const chunk of chunks) {
    const lines = chunk
      .toString('utf8', 0, Math.min(chunk.length, 4096))
      .split(/\r?\n/, 40)
    for (const line of lines) {
      const match = tagPattern.exec(line)
      if (!match) continue
      const key = match[1].toLowerCase() as keyof CartMetadata
      if (!meta[key]) meta[key] = match[2]
    }
  }
  return meta
}

function encodeTick(gamepads: Uint8Array, keys: number[], muted = false) {
  const buf = Buffer.alloc(TICK_PACKET_SIZE)
  for (let p = 0; p < MAX_PLAYERS; p++) {
    buf[p] = (gamepads[p] ?? 0) & 255
  }
  const count = Math.min(keys.length, MAX_KEYS)
  buf[MAX_PLAYERS] = count | (muted ? 0x80 : 0)
  for (let i = 0; i < count; i++) {
    buf.writeUInt16LE(keys[i] & 0xffff, MAX_PLAYERS + 1 + i * 2)
  }
  return buf
}
const localRunner = join(
  import.meta.dirname,
  '../prebuilt',
  `${process.platform}-${process.arch}`,
  'runner',
)

/**
 * Resolve the platform-specific native runner binary:
 * 1. Standalone binary sibling (`<realpath(execPath)>/runner` + libretro core)
 * 2. Installed optional platform package (`@tic80-tui/<platform>-<arch>`)
 * 3. Local checkout / `tic80-tui setup` build (`prebuilt/<platform>-<arch>/runner`)
 */
export function resolveDefaultRunner(execPath = process.execPath) {
  try {
    const execDir = dirname(realpathSync(execPath))
    const siblingRunner = join(execDir, 'runner')
    const coreLib = join(
      execDir,
      `tic80_libretro.${process.platform === 'darwin' ? 'dylib' : 'so'}`,
    )
    if (existsSync(siblingRunner) && existsSync(coreLib)) return siblingRunner
  } catch {
    // Ignore and fall back to package / local checkout resolution.
  }
  const pkgName = `@tic80-tui/${process.platform}-${process.arch}`
  try {
    const req = createRequire(import.meta.url)
    const pkgPath = req.resolve(`${pkgName}/package.json`)
    return join(dirname(pkgPath), 'runner')
  } catch {
    return localRunner
  }
}

export const defaultRunner = resolveDefaultRunner()

/** Runs one cart per process. The binary protocol permits exactly one tick in flight. */
export async function openCart(path: string, options: PlayerOptions = {}) {
  const runner = options.runner ?? process.env.TIC80_RUNNER ?? defaultRunner
  const bytes = await readFile(path)
  const meta = parseCartMetadata(bytes)
  const saves =
    options.saveDirectory ??
    process.env.TIC80_SAVE_DIR ??
    `${envPaths('tic80-tui', { suffix: '' }).data}/saves`
  await mkdir(saves, { recursive: true })
  const save = join(
    saves,
    `${createHash('sha256').update(bytes).digest('hex')}.sav`,
  )
  await access(runner).catch(() => {
    throw new Error(
      `Missing TIC-80 runner for ${process.platform}-${process.arch}. Reinstall tic80-tui or run \`pnpm run build\` in a source checkout.`,
    )
  })
  const audioMode =
    options.audio && options.onAudio
      ? 'both'
      : options.audio
        ? 'speaker'
        : options.onAudio
          ? 'pipe'
          : 'mute'
  const child = spawn(runner, [path, audioMode, save], {
    stdio: ['pipe', 'pipe', 'pipe', options.onAudio ? 'pipe' : 'ignore'],
  })
  const input = child.stdin!
  const output = child.stdout!
  let diagnostics = ''
  let latest: Pixels | undefined
  const mask = new Uint8Array(MAX_PLAYERS)
  const pressed = new Uint8Array(MAX_PLAYERS)
  const tickPads = new Uint8Array(MAX_PLAYERS)
  let paused = false
  let muted = !options.audio
  let closed = false
  let heldKeys = new Set<number>()
  const tappedKeys = new Set<number>()
  let pending = Buffer.alloc(0)
  let timer: NodeJS.Timeout | undefined
  let deadline = performance.now()
  let closing = false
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
    clearTimeout(timer)
    finish(error)
    child.kill()
  }
  input.on('error', (err) => terminate(err))
  child.once('error', (err) => terminate(err))
  child.once('close', (code) =>
    terminate(
      code ? new Error(diagnostics || `TIC-80 exited: ${code}`) : undefined,
    ),
  )
  child.stderr!.on('data', (chunk) => {
    diagnostics = (diagnostics + chunk.toString()).slice(-2000)
  })
  if (options.onAudio) (child.stdio[3] as Readable).on('data', options.onAudio)

  function schedule() {
    if (closed || closing || paused || timer) return
    const now = performance.now()
    deadline = Math.max(now - 16, deadline) + 1000 / 60
    timer = setTimeout(
      () => {
        timer = undefined
        inFlight = true
        const keys: number[] = []
        for (const k of tappedKeys) {
          if (keys.length < MAX_KEYS) keys.push(k)
        }
        for (const k of heldKeys) {
          if (keys.length < MAX_KEYS && !tappedKeys.has(k)) keys.push(k)
        }
        for (let p = 0; p < MAX_PLAYERS; p++) {
          tickPads[p] = mask[p] | pressed[p]
          pressed[p] = 0
        }
        input.write(encodeTick(tickPads, keys, muted))
        tappedKeys.clear()
      },
      Math.max(0, deadline - now),
    )
  }
  let inFlight = true
  output.on('data', (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk])
    if (pending.length < 4) return
    const width = pending.readUInt16LE(0)
    const height = pending.readUInt16LE(2)
    const size = 4 + width * height * 4
    if (width > 256 || height > 144 || pending.length > size) {
      terminate(new Error('Invalid frame from runner'))
      return
    }
    if (pending.length !== size) return
    if (width && height) {
      const rgba = pending.subarray(4)
      if (
        !latest ||
        latest.width !== width ||
        latest.height !== height ||
        !latest.rgba.equals(rgba)
      )
        latest = { width, height, rgba }
    }
    pending = Buffer.alloc(0)
    inFlight = false
    if (latest) ready()
    schedule()
  })
  input.write(encodeTick(new Uint8Array(MAX_PLAYERS), [], muted))
  const startup = setTimeout(
    () => terminate(new Error('Timed out waiting for the first frame')),
    15000,
  )
  try {
    await Promise.race([
      first,
      done.then((error) => {
        throw error ?? new Error('Cart exited before first frame')
      }),
    ])
  } finally {
    clearTimeout(startup)
  }

  return {
    get frame() {
      return latest!
    },
    meta,
    done,
    setGamepad(value: number, port = 0) {
      if (port < 0 || port >= MAX_PLAYERS) return
      const next = value & 255
      pressed[port] |= next & ~mask[port]
      mask[port] = next
    },
    setKeys(codes: Iterable<number>) {
      const next = new Set<number>()
      for (const code of codes) {
        if (code > 0 && code <= 0xffff) {
          next.add(code)
          if (!heldKeys.has(code)) tappedKeys.add(code)
        }
      }
      heldKeys = next
    },
    get muted() {
      return muted
    },
    setMuted(value: boolean) {
      muted = value
    },
    pause(value: boolean) {
      if (paused === value) return
      paused = value
      mask.fill(0)
      pressed.fill(0)
      heldKeys.clear()
      tappedKeys.clear()
      if (value && timer) {
        clearTimeout(timer)
        timer = undefined
      }
      if (!value && !inFlight) {
        deadline = performance.now()
        schedule()
      }
    },
    close() {
      if (closed || closing) return
      closing = true
      clearTimeout(timer)
      input.end()
      const limit = setTimeout(
        () => terminate(new Error('Runner did not stop')),
        1500,
      )
      limit.unref()
      void done.then(() => clearTimeout(limit))
    },
  }
}
export type Cart = Awaited<ReturnType<typeof openCart>>
