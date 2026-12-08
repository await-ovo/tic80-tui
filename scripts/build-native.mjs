// Build the native TIC-80 libretro host binary (`prebuilt/<os>-<arch>/runner`).
// Automatically skips when up to date, and reuses the cached libretro library
// when only `native/runner.c` changes.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import pc from 'picocolors'

const { cyan, dim, green } = pc

async function downloadBuffer(url, retries = 3) {
  let lastError
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(300_000),
      })
      if (!response.ok)
        throw new Error(`HTTP ${response.status} ${response.statusText}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (err) {
      lastError = err
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000))
      }
    }
  }
  throw new Error(
    `Failed to download ${url}: ${lastError?.message ?? lastError}`,
  )
}

async function mtimeOrZero(path) {
  try {
    return (await stat(path)).mtimeMs
  } catch {
    return 0
  }
}

const root = fileURLToPath(new URL('../', import.meta.url))
const platform =
  process.env.TIC80_TARGET || `${process.platform}-${process.arch}`
const platforms = {
  'darwin-arm64': 'apple/osx/arm64',
  'darwin-x64': 'apple/osx/x86_64',
  'linux-x64': 'linux/x86_64',
  'linux-arm64': 'linux/aarch64',
}
if (!platforms[platform])
  throw new Error(`No bundled native host target for ${platform}`)
const mac = platform.startsWith('darwin-')
const targetArch = platform.split('-')[1]
const library = `tic80_libretro.${mac ? 'dylib' : 'so'}`
const parent = join(root, 'prebuilt')
const dest = join(parent, platform)
const runnerDest = join(dest, 'runner')
const libDest = join(dest, library)
const runnerSrc = join(root, 'native/runner.c')
const headerSrc = join(root, 'native/vendor/libretro.h')
const audioHeaderSrc = join(root, 'native/vendor/miniaudio.h')

await mkdir(parent, { recursive: true })
const localCore = process.env.TIC80_CORE
const expectedSha256 = process.env.TIC80_CORE_SHA256?.trim().toLowerCase()
const forceRebuild = Boolean(
  localCore || expectedSha256 || process.env.TIC80_FORCE_BUILD,
)

const [runnerMtime, libMtime, srcMtime, headerMtime, audioHeaderMtime] =
  await Promise.all([
    mtimeOrZero(runnerDest),
    mtimeOrZero(libDest),
    mtimeOrZero(runnerSrc),
    mtimeOrZero(headerSrc),
    mtimeOrZero(audioHeaderSrc),
  ])

if (
  !forceRebuild &&
  runnerMtime > 0 &&
  libMtime > 0 &&
  runnerMtime >= Math.max(srcMtime, headerMtime, audioHeaderMtime)
) {
  console.log(`${green('✔')} Native runner up to date: ${dim(dest)}`)
  process.exit(0)
}

const temp = await mkdtemp(join(parent, '.build-'))
try {
  const corePath = join(temp, library)
  const coreSource = localCore || (libMtime > 0 ? libDest : undefined)
  if (coreSource) {
    await copyFile(coreSource, corePath)
  } else {
    const url = `https://buildbot.libretro.com/nightly/${platforms[platform]}/latest/${library}.zip`
    console.log(`${cyan('▸')} Downloading ${dim(url)}`)
    const zipBytes = await downloadBuffer(url)
    const archive = unzipSync(zipBytes, {
      filter: (file) => basename(file.name) === library,
    })
    const bytes = Object.values(archive)[0]
    if (!bytes) throw new Error(`Archive is missing ${library}`)
    await writeFile(corePath, bytes)
  }
  const actualSha256 = createHash('sha256')
    .update(await readFile(corePath))
    .digest('hex')
  if (expectedSha256 && actualSha256 !== expectedSha256) {
    throw new Error(
      `TIC-80 core SHA256 mismatch: expected ${expectedSha256}, got ${actualSha256}`,
    )
  }
  console.log(`${cyan('●')} Core SHA256: ${dim(actualSha256)}`)
  console.log(`${cyan('▸')} Compiling native host (${platform})...`)
  const archFlags = mac
    ? ['-arch', targetArch === 'x64' ? 'x86_64' : 'arm64']
    : []
  const linkage = mac
    ? [
        `./${library}`,
        '-Wl,-rpath,@loader_path',
        '-framework',
        'CoreAudio',
        '-framework',
        'AudioToolbox',
        '-framework',
        'CoreFoundation',
      ]
    : ['-L.', `-l:${library}`, '-Wl,-rpath,$ORIGIN', '-lpthread', '-lm', '-ldl']
  execFileSync(
    process.env.CC || 'cc',
    [
      '-O2',
      '-Wall',
      '-Wextra',
      ...archFlags,
      runnerSrc,
      ...linkage,
      '-o',
      'runner',
    ],
    { cwd: temp, stdio: 'inherit' },
  )
  await mkdir(dest, { recursive: true })
  await rename(corePath, libDest)
  await rename(join(temp, 'runner'), runnerDest)
  console.log(`${green('✔')} Native runner ready: ${dim(dest)}`)
} finally {
  await rm(temp, { recursive: true, force: true })
}
