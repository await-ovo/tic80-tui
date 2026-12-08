import { createHash, randomUUID } from 'node:crypto'
import {
  access,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import envPaths from 'env-paths'
import type { Pixels } from './runtime.js'
import { decodeGifFirstFrame, fetchBuffer } from './utils.js'

const paths = envPaths('tic80-tui', { suffix: '' })

export const libraryDir = process.env.TIC80_LIBRARY ?? join(paths.data, 'carts')
export const coverCacheDir = join(paths.cache, 'covers')

export interface CartEntry {
  name: string
  filename: string
  hash: string
  id: number
  lang?: string
}
export interface Directory {
  folders: { name: string }[]
  files: CartEntry[]
}
const host = 'https://tic80.com'
const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024

const get = (url: URL) =>
  fetchBuffer(url, {
    timeoutMs: 45_000,
    retries: 3,
    maxBytes: MAX_DOWNLOAD_BYTES,
  })
export async function directory(path = ''): Promise<Directory> {
  const url = new URL('/json', host)
  url.search = new URLSearchParams({ fn: 'dir', path }).toString()
  const result = JSON.parse((await get(url)).toString()) as Directory
  if (!Array.isArray(result.files) || !Array.isArray(result.folders))
    throw new Error('Invalid catalog response')
  return result
}
const digest = (data: Buffer) => createHash('md5').update(data).digest('hex')
async function store(name: string, data: Buffer) {
  const id = digest(data)
  const target = join(libraryDir, `${id}--${basename(name)}`)
  await mkdir(libraryDir, { recursive: true })
  const tmp = join(libraryDir, `${randomUUID()}.tmp`)
  try {
    await writeFile(tmp, data)
    await rename(tmp, target)
  } finally {
    await rm(tmp, { force: true })
  }
  return { id, path: target }
}
export async function download(entry: CartEntry) {
  if (
    !/^[0-9a-f]{32}$/.test(entry.hash) ||
    !entry.filename.endsWith('.tic') ||
    basename(entry.filename) !== entry.filename
  )
    throw new Error('Invalid catalog entry')
  const cached = join(libraryDir, `${entry.hash}--${entry.filename}`)
  try {
    if (digest(await readFile(cached)) === entry.hash) return cached
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const url = new URL(
    `/cart/${entry.hash}/${encodeURIComponent(entry.filename)}`,
    host,
  )
  const bytes = await get(url)
  if (digest(bytes) !== entry.hash) throw new Error('Cartridge hash mismatch')
  return (await store(entry.filename, bytes)).path
}
export async function addCart(path: string) {
  if (!path.toLowerCase().endsWith('.tic'))
    throw new Error('Expected a .tic file')
  return store(basename(path), await readFile(path))
}
export async function listCarts() {
  await mkdir(libraryDir, { recursive: true })
  return (await readdir(libraryDir))
    .filter((name) => /^[0-9a-f]{32}--/.test(name))
    .map((name) => ({
      id: name.slice(0, 32),
      name: name.slice(34),
      path: join(libraryDir, name),
    }))
}
export async function resolveCart(ref: string) {
  try {
    await access(ref)
    return resolve(ref)
  } catch {}
  const matches = (await listCarts()).filter((entry) =>
    entry.id.startsWith(ref),
  )
  if (!ref || new Set(matches.map((entry) => entry.id)).size !== 1)
    throw new Error(`Supply a file path or unique library ID: ${ref}`)
  return matches[0].path
}
export async function removeCart(id: string) {
  if (!/^[a-f0-9]{1,32}$/.test(id)) throw new Error('Expected a library ID')
  const matches = (await listCarts()).filter((entry) => entry.id.startsWith(id))
  if (new Set(matches.map((entry) => entry.id)).size !== 1)
    throw new Error('Expected one matching library ID')
  for (const entry of matches) await rm(entry.path)
  return matches
}

const coverMemory = new Map<string, Pixels | null>()

/** Fetch and decode a cartridge's cover.gif preview, caching bytes on disk. */
export async function fetchCover(hash: string): Promise<Pixels | undefined> {
  if (!/^[0-9a-f]{32}$/.test(hash)) return undefined
  if (coverMemory.has(hash)) return coverMemory.get(hash) ?? undefined

  const cachedPath = join(coverCacheDir, `${hash}.gif`)
  try {
    const raw = await readFile(cachedPath)
    const decoded = decodeGifFirstFrame(raw)
    if (decoded) {
      coverMemory.set(hash, decoded)
      return decoded
    }
  } catch {}

  try {
    const url = new URL(`/cart/${hash}/cover.gif`, host)
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!response.ok) {
      coverMemory.set(hash, null)
      return undefined
    }
    const raw = Buffer.from(await response.arrayBuffer())
    const decoded = decodeGifFirstFrame(raw)
    if (!decoded) {
      coverMemory.set(hash, null)
      return undefined
    }
    await mkdir(coverCacheDir, { recursive: true })
    await writeFile(cachedPath, raw).catch(() => {})
    coverMemory.set(hash, decoded)
    return decoded
  } catch {
    return undefined
  }
}
