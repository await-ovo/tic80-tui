// Build a self-contained standalone binary bundle (`release/tic80-tui-<target>.tar.gz`)
// containing the Bun-compiled `tic80-tui` CLI alongside the native C `runner`
// and `tic80_libretro.{dylib,so}`.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pc from 'picocolors'

const { cyan, dim, green } = pc

const root = fileURLToPath(new URL('../', import.meta.url))
const target = process.env.TIC80_TARGET || `${process.platform}-${process.arch}`
const supportedTargets = new Set([
  'darwin-arm64',
  'darwin-x64',
  'linux-x64',
  'linux-arm64',
])

if (!supportedTargets.has(target)) {
  throw new Error(`Unsupported standalone target: ${target}`)
}

const isMac = target.startsWith('darwin-')
const coreLib = `tic80_libretro.${isMac ? 'dylib' : 'so'}`
const prebuiltDir = join(root, 'prebuilt', target)
const runnerSrc = join(prebuiltDir, 'runner')
const coreLibSrc = join(prebuiltDir, coreLib)

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

const releaseDir = join(root, 'release')
const stageDir = join(releaseDir, target)
const binOut = join(stageDir, 'tic80-tui')
const archiveName = `tic80-tui-${target}.tar.gz`
const archivePath = join(releaseDir, archiveName)

await rm(stageDir, { recursive: true, force: true })
await mkdir(stageDir, { recursive: true })

const bunBin = process.env.BUN || 'bun'
console.log(
  `${cyan('▸')} Compiling standalone binary (${target}, v${pkg.version})...`,
)

try {
  execFileSync(
    bunBin,
    [
      'build',
      join(root, 'src/cli.ts'),
      '--compile',
      '--minify',
      '--define',
      `__TIC80_TUI_VERSION__=${JSON.stringify(pkg.version)}`,
      '--outfile',
      binOut,
    ],
    { cwd: root, stdio: 'inherit' },
  )
} catch (err) {
  if (
    err &&
    typeof err === 'object' &&
    'code' in err &&
    err.code === 'ENOENT'
  ) {
    throw new Error(
      `Could not find "${bunBin}". Install Bun (https://bun.sh) or set BUN=/path/to/bun.`,
    )
  }
  throw err
}

await copyFile(runnerSrc, join(stageDir, 'runner'))
await copyFile(coreLibSrc, join(stageDir, coreLib))
await copyFile(join(root, 'LICENSE'), join(stageDir, 'LICENSE'))
await copyFile(join(root, 'NOTICE'), join(stageDir, 'NOTICE'))
await chmod(binOut, 0o755)
await chmod(join(stageDir, 'runner'), 0o755)

console.log(`${cyan('▸')} Packaging ${dim(archiveName)}...`)
execFileSync('tar', ['-czf', archivePath, '-C', stageDir, '.'], {
  cwd: root,
  stdio: 'inherit',
})

const sha256 = createHash('sha256')
  .update(await readFile(archivePath))
  .digest('hex')
await writeFile(`${archivePath}.sha256`, `${sha256}  ${archiveName}\n`, 'utf8')

console.log(`${green('✔')} Standalone archive ready: ${dim(archivePath)}`)
console.log(`${cyan('●')} SHA256: ${dim(sha256)}`)
