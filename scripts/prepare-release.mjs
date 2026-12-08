// Stage per-platform npm packages under `npm/` from `prebuilt/<os>-<arch>/`.
// Flags:
//   --strict           Fail if any of the 4 release targets is missing.
//   --inject-optional  Write `optionalDependencies` into root package.json for publishing.
import {
  access,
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
const strict = process.argv.includes('--strict')
const injectOptional = process.argv.includes('--inject-optional')

const TARGETS = [
  { os: 'darwin', cpu: 'arm64', lib: 'tic80_libretro.dylib' },
  { os: 'darwin', cpu: 'x64', lib: 'tic80_libretro.dylib' },
  { os: 'linux', cpu: 'x64', lib: 'tic80_libretro.so' },
  { os: 'linux', cpu: 'arm64', lib: 'tic80_libretro.so' },
]

const rootPkgPath = join(root, 'package.json')
const rootPkg = JSON.parse(await readFile(rootPkgPath, 'utf8'))
const outRoot = join(root, 'npm')
await rm(outRoot, { recursive: true, force: true })
await mkdir(outRoot, { recursive: true })

const optionalDeps = {}

for (const target of TARGETS) {
  const slug = `${target.os}-${target.cpu}`
  const pkgName = `@${rootPkg.name}/${slug}`
  const srcDir = join(root, 'prebuilt', slug)
  const runnerSrc = join(srcDir, 'runner')
  const libSrc = join(srcDir, target.lib)

  const ready = await Promise.all([access(runnerSrc), access(libSrc)]).then(
    () => true,
    () => false,
  )
  if (!ready) {
    if (strict) {
      throw new Error(`Missing prebuilt binaries for ${slug} in ${srcDir}`)
    }
    console.log(`${dim('○')} Skipping ${pkgName} (not built locally)`)
    continue
  }

  const pkgDir = join(outRoot, pkgName)
  await mkdir(pkgDir, { recursive: true })
  await copyFile(runnerSrc, join(pkgDir, 'runner'))
  await chmod(join(pkgDir, 'runner'), 0o755)
  await copyFile(libSrc, join(pkgDir, target.lib))
  await copyFile(join(root, 'LICENSE'), join(pkgDir, 'LICENSE'))
  await copyFile(join(root, 'NOTICE'), join(pkgDir, 'NOTICE'))
  await copyFile(
    join(root, 'native/vendor/TIC-80-LICENSE'),
    join(pkgDir, 'TIC-80-LICENSE'),
  )

  const subPkg = {
    name: pkgName,
    version: rootPkg.version,
    description: `Prebuilt TIC-80 native runner for ${slug}`,
    license: rootPkg.license,
    os: [target.os],
    cpu: [target.cpu],
    files: ['runner', target.lib, 'LICENSE', 'NOTICE', 'TIC-80-LICENSE'],
    ...(rootPkg.repository ? { repository: rootPkg.repository } : {}),
    ...(rootPkg.homepage ? { homepage: rootPkg.homepage } : {}),
  }
  await writeFile(
    join(pkgDir, 'package.json'),
    `${JSON.stringify(subPkg, null, 2)}\n`,
  )
  optionalDeps[pkgName] = rootPkg.version
  console.log(`${green('✔')} Staged ${cyan(pkgName)}@${rootPkg.version}`)
}

if (injectOptional) {
  const nextPkg = {
    ...rootPkg,
    files: (rootPkg.files ?? []).filter((f) => f !== 'prebuilt'),
    optionalDependencies: optionalDeps,
  }
  await writeFile(rootPkgPath, `${JSON.stringify(nextPkg, null, 2)}\n`)
  console.log(
    `${green('✔')} Injected ${Object.keys(optionalDeps).length} optionalDependencies into package.json`,
  )
}
