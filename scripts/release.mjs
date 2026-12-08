// Interactive release helper: bump version, verify, commit, tag, and push to trigger CI release.
// Usage:
//   pnpm run release                # interactive version prompt
//   pnpm run release -- patch       # bump patch (or minor / major / current / X.Y.Z)
//   pnpm run release -- --dry-run   # preview steps without modifying git or files
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import pc from 'picocolors'

const { bold, cyan, dim, green, red, yellow } = pc
const root = fileURLToPath(new URL('../', import.meta.url))
const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url))

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const argVersion = args.find((a) => !a.startsWith('-'))

function run(cmd, cmdArgs, opts = {}) {
  return execFileSync(cmd, cmdArgs, {
    cwd: root,
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
  })
}

function bump(current, kind) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(current)
  if (!match) throw new Error(`Invalid current version: ${current}`)
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (kind === 'major') return `${major + 1}.0.0`
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  if (kind === 'patch') return `${major}.${minor}.${patch + 1}`
  if (kind === 'current') return current
  if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(kind)) return kind
  throw new Error(`Invalid version or bump type: ${kind}`)
}

function tagExists(tag) {
  try {
    run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], {
      capture: true,
    })
    return true
  } catch {
    return false
  }
}

// 1. Check git working tree
const status = run('git', ['status', '--porcelain'], { capture: true }).trim()
if (status && !dryRun) {
  console.error(
    `${red('✖')} Working tree is not clean. Commit or stash changes before releasing.`,
  )
  process.exit(1)
}

const rawPkg = await readFile(pkgPath, 'utf8')
const pkg = JSON.parse(rawPkg)
const current = pkg.version
const currentTagExists = tagExists(`v${current}`)

let nextVersion
if (argVersion) {
  nextVersion = bump(current, argVersion)
} else {
  const choices = [
    ...(!currentTagExists
      ? [
          {
            label: 'current',
            version: current,
            hint: 'first tag for this version',
          },
        ]
      : []),
    { label: 'patch', version: bump(current, 'patch') },
    { label: 'minor', version: bump(current, 'minor') },
    { label: 'major', version: bump(current, 'major') },
  ]
  console.log(
    `\n${bold('Release tic80-tui')} ${dim(`(current: v${current})`)}\n`,
  )
  choices.forEach((c, i) => {
    const extra = c.hint ? ` ${dim(`— ${c.hint}`)}` : ''
    console.log(
      `  ${cyan(String(i + 1))}) ${c.label.padEnd(7)} ${bold(`v${c.version}`)}${extra}`,
    )
  })
  console.log(`  ${dim('Or type a custom semver (e.g. 0.2.0-beta.1)')}\n`)

  const rl = createInterface({ input: stdin, output: stdout })
  try {
    const answer = (
      await rl.question(`Select version [1-${choices.length}] (default 1): `)
    ).trim()
    if (!answer) {
      nextVersion = choices[0].version
    } else if (/^\d+$/.test(answer)) {
      const idx = Number(answer) - 1
      if (idx < 0 || idx >= choices.length) {
        throw new Error(`Choice out of range: ${answer}`)
      }
      nextVersion = choices[idx].version
    } else {
      nextVersion = bump(current, answer)
    }
  } finally {
    rl.close()
  }
}

const tag = `v${nextVersion}`
if (tagExists(tag)) {
  console.error(`${red('✖')} Tag ${bold(tag)} already exists.`)
  process.exit(1)
}

console.log(
  `\n${dryRun ? yellow('[dry-run] ') : ''}Preparing release ${cyan(tag)}...\n`,
)

// 2. Run checks & tests
run('pnpm', ['run', 'lint:check'])
run('pnpm', ['run', 'check'])
run('pnpm', ['test'])

if (dryRun) {
  console.log(
    `\n${green('✔')} Dry run passed. Would release ${cyan(tag)} and push to origin.`,
  )
  process.exit(0)
}

// 3. Update package.json & commit if version changed
if (nextVersion !== current) {
  const updated = rawPkg.replace(
    `"version": "${current}"`,
    `"version": "${nextVersion}"`,
  )
  await writeFile(pkgPath, updated)
  run('git', ['add', 'package.json'])
  run('git', ['commit', '-m', `chore: release ${tag}`])
}

// 4. Create annotated tag and push
run('git', ['tag', '-a', tag, '-m', tag])
run('git', ['push', 'origin', 'HEAD', '--follow-tags'])

console.log(`\n${green('✔')} Pushed ${cyan(tag)} to origin!`)
console.log(
  `${dim('→ Track multi-platform build, npm OIDC publish & GitHub Release:')}`,
)
console.log(
  `  ${cyan('https://github.com/await-ovo/tic80-tui/actions/workflows/release.yml')}\n`,
)
