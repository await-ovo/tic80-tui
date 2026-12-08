import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import { GifReader } from 'omggif'
import type { Frame, Rect } from 'tui'
import type { Pixels } from './runtime.js'

/** Strip directory, 32-char MD5 cache prefix, and optional `.tic` suffix. */
export function cleanCartName(nameOrPath: string) {
  return basename(nameOrPath)
    .replace(/^[0-9a-f]{32}--/, '')
    .replace(/\.tic$/i, '')
}

/** Replace the user's home directory prefix with `~` for display. */
export function prettyPath(path: string) {
  const home = homedir()
  return path.startsWith(home) ? `~${path.slice(home.length)}` : path
}

/** Guard interactive TUI commands against non-TTY or dumb terminals. */
export function requireInteractiveTerminal(command: string) {
  if (
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    process.env.TERM === 'dumb'
  ) {
    throw new Error(
      `${command} requires an interactive terminal with cursor addressing`,
    )
  }
}

/** Fit an image aspect-preserving and centered inside a terminal cell rect. */
export function fitRect(
  area: Rect,
  pixels: Pick<Pixels, 'width' | 'height'>,
  frame: Frame,
): Rect | undefined {
  const cell = frame.cellSize ?? { width: 1, height: 2 }
  const scale = Math.min(
    (area.columns * cell.width) / pixels.width,
    (area.rows * cell.height) / pixels.height,
  )
  const columns = Math.floor((pixels.width * scale) / cell.width)
  const rows = Math.floor((pixels.height * scale) / cell.height)
  if (columns < 1 || rows < 1) return undefined
  return {
    columns,
    rows,
    x: area.x + Math.floor((area.columns - columns) / 2),
    y: area.y + Math.floor((area.rows - rows) / 2),
  }
}

/** Check whether `ffplay` is available on PATH. */
export function hasFfplay() {
  return new Promise<boolean>((resolve) => {
    execFile('ffplay', ['-version'], { timeout: 3000 }, (err) => resolve(!err))
  })
}

/** Fetch binary content with timeout, retries, and optional byte limit. */
export async function fetchBuffer(
  url: URL | string,
  options: { timeoutMs?: number; retries?: number; maxBytes?: number } = {},
): Promise<Buffer> {
  const { timeoutMs = 45_000, retries = 3, maxBytes } = options
  let lastError: unknown
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`)
      }
      if (maxBytes !== undefined) {
        const len = Number(response.headers.get('content-length'))
        if (Number.isFinite(len) && len > maxBytes) {
          throw new Error('Response exceeds maximum allowed size')
        }
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      if (maxBytes !== undefined && bytes.length > maxBytes) {
        throw new Error('Response exceeds maximum allowed size')
      }
      return bytes
    } catch (err) {
      lastError = err
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, attempt * 500))
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Request failed: ${String(url)}`)
}

/** Decode the first frame of a GIF87a/GIF89a buffer to packed RGBA via omggif. */
export function decodeGifFirstFrame(bytes: Buffer): Pixels | undefined {
  try {
    const reader = new GifReader(bytes)
    if (reader.numFrames() < 1 || reader.width === 0 || reader.height === 0) {
      return undefined
    }
    const rgba = Buffer.alloc(reader.width * reader.height * 4)
    reader.decodeAndBlitFrameRGBA(0, rgba)
    return { width: reader.width, height: reader.height, rgba }
  } catch {
    return undefined
  }
}
