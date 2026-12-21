#!/usr/bin/env node
import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { cac } from 'cac'
import pc from 'picocolors'
import {
  isXtermJs,
  supportsInline,
  supportsKittyOverride,
} from './adapters/vercel-tui/iterm.js'
import { runArcadeBrowser } from './browse.js'
import {
  addCart,
  libraryDir,
  listCarts,
  removeCart,
  resolveCart,
} from './carts.js'
import {
  type PlayOptions,
  type RendererMode,
  joinLanGame,
  playCart,
} from './play.js'
import { defaultRunner } from './runtime.js'
import { cleanCartName, prettyPath } from './utils.js'

declare const __TIC80_TUI_VERSION__: string | undefined

const version =
  typeof __TIC80_TUI_VERSION__ === 'string'
    ? __TIC80_TUI_VERSION__
    : (
        createRequire(import.meta.url)('../package.json') as {
          version: string
        }
      ).version
const { bold, cyan, dim, green, red, yellow } = pc
const RENDERERS = new Set<RendererMode>(['auto', 'image', 'iterm', 'blocks'])

function parsePlayOptions(raw: Record<string, unknown>): PlayOptions {
  const fps = raw.fps === undefined ? 30 : Number(raw.fps)
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) {
    throw new Error('Expected --fps to be an integer between 1 and 60')
  }
  const renderer = String(raw.renderer ?? 'auto') as RendererMode
  if (!RENDERERS.has(renderer)) {
    throw new Error(
      `Invalid --renderer "${renderer}". Choose auto, image, iterm, or blocks.`,
    )
  }
  return { mute: Boolean(raw.mute), fps, renderer }
}

function printCard(
  title: string,
  rows: Array<{ icon: string; label: string; value: string }>,
  footer?: string,
) {
  const labelWidth = Math.max(...rows.map((r) => r.label.length))
  const header = ` ${title} `
  const ruleLen = Math.max(12, 54 - header.length)
  console.log(`${dim('╭─')}${bold(cyan(header))}${dim('─'.repeat(ruleLen))}`)
  for (const row of rows) {
    console.log(
      `${dim('│')} ${row.icon} ${dim(row.label.padEnd(labelWidth))}  ${row.value}`,
    )
  }
  console.log(dim(`╰${'─'.repeat(header.length + ruleLen + 1)}`))
  if (footer) console.log(`  ${footer}`)
}

const cli = cac('tic80-tui')
  .option('--mute', 'Disable audio')
  .option('--fps <n>', 'Terminal render frame rate (1-60)', { default: 30 })
  .option('--renderer <mode>', 'Graphics mode (auto|image|iterm|blocks)', {
    default: 'auto',
  })

let pending: Promise<unknown> | undefined
const run = (fn: () => unknown) => {
  pending = Promise.resolve().then(fn)
}

cli.command('', 'Open the interactive Arcade browser').action((opts) =>
  run(() =>
    runArcadeBrowser({
      initialTab: 'library',
      playOptions: parsePlayOptions(opts),
    }),
  ),
)

cli.command('browse', 'Browse and play official cartridges').action((opts) =>
  run(() =>
    runArcadeBrowser({
      initialTab: 'featured',
      playOptions: parsePlayOptions(opts),
    }),
  ),
)

cli
  .command('play <file-or-id>', 'Start a local cartridge')
  .action((ref: string, opts) =>
    run(async () => playCart(await resolveCart(ref), parsePlayOptions(opts))),
  )

cli
  .command('join <host>', 'Join a LAN multiplayer session (e.g. 192.168.1.42)')
  .action((target: string, opts: Record<string, unknown>) =>
    run(async () => {
      const { renderer, fps } = parsePlayOptions(opts)
      await joinLanGame(target, { renderer, fps })
    }),
  )

cli
  .command('add <file>', 'Copy a cartridge into your library')
  .action((file: string) =>
    run(async () => {
      const added = await addCart(file)
      if (!process.stdout.isTTY) {
        console.log(added.id)
        return
      }
      const shortId = added.id.slice(0, 8)
      console.log(
        `${green('✔')} Imported ${bold(file)}  ${dim(`(id: ${shortId})`)}`,
      )
      console.log(`  ${dim('Play with:')} ${cyan(`tic80-tui play ${shortId}`)}`)
    }),
  )

cli
  .command('list', 'List local cartridges')
  .option('-p, --path', 'Show full file paths')
  .action((opts: { path?: boolean }) =>
    run(async () => {
      const carts = await listCarts()
      if (!process.stdout.isTTY) {
        for (const c of carts) {
          console.log(opts.path ? `${c.id}\t${c.path}` : `${c.id} ${c.name}`)
        }
        return
      }
      if (carts.length === 0) {
        console.log(
          `${dim('○')} No local cartridges yet. Run ${cyan('tic80-tui browse')} to explore.`,
        )
        return
      }
      console.log(
        `${bold(cyan('TIC-80 Library'))} ${dim(`(${carts.length} ${carts.length === 1 ? 'cartridge' : 'cartridges'})`)}\n`,
      )
      if (opts.path) {
        for (const c of carts) {
          console.log(
            `  ${cyan(c.id.slice(0, 8))}  ${bold(cleanCartName(c.name))}`,
          )
          console.log(`            ${dim(c.path)}`)
        }
      } else {
        console.log(`  ${dim('ID        NAME')}`)
        for (const c of carts) {
          console.log(
            `  ${cyan(c.id.slice(0, 8))}  ${bold(cleanCartName(c.name))}`,
          )
        }
      }
      console.log(
        `\n  ${dim('Play with:')} ${cyan('tic80-tui play <id>')}   ${dim('Show paths:')} ${cyan('tic80-tui list --path')}`,
      )
    }),
  )

cli.command('remove <id>', 'Remove a library copy').action((id: string) =>
  run(async () => {
    const removed = await removeCart(id)
    if (!process.stdout.isTTY) return
    for (const entry of removed) {
      console.log(
        `${green('✔')} Removed ${bold(cleanCartName(entry.name))}  ${dim(`(${entry.id.slice(0, 8)})`)}`,
      )
    }
  }),
)

cli.command('doctor', 'Report runtime and terminal capabilities').action(() =>
  run(async () => {
    const runner = process.env.TIC80_RUNNER ?? defaultRunner
    const [present, carts] = await Promise.all([
      access(runner).then(
        () => true,
        () => false,
      ),
      listCarts().catch(() => []),
    ])
    const nativeKitty =
      !process.env.TMUX &&
      !process.env.TERM?.startsWith('screen') &&
      (process.env.TERM === 'xterm-kitty' ||
        process.env.TERM === 'xterm-ghostty')
    const hasHiRes = supportsInline() || supportsKittyOverride() || nativeKitty
    const display =
      isXtermJs() && supportsInline()
        ? 'OSC 1337 inline images (vscode; requires terminal.integrated.enableImages)'
        : supportsInline()
          ? `OSC 1337 inline images (${process.env.TERM_PROGRAM})`
          : supportsKittyOverride()
            ? 'Kitty graphics protocol (rex / libghostty)'
            : nativeKitty
              ? `Kitty graphics protocol (${process.env.TERM})`
              : 'Half blocks fallback (use Ghostty / Kitty / Rex / iTerm2 for native pixels)'

    printCard(
      `tic80-tui doctor  v${version}`,
      [
        {
          icon: present ? green('✔') : red('✖'),
          label: 'Runner',
          value: present
            ? prettyPath(runner)
            : red(
                `missing for ${process.platform}-${process.arch} (reinstall or run pnpm run build)`,
              ),
        },
        {
          icon: green('✔'),
          label: 'Audio',
          value: 'Built-in native audio (miniaudio, 44.1 kHz stereo)',
        },
        {
          icon: hasHiRes ? green('✔') : yellow('▲'),
          label: 'Display',
          value: hasHiRes ? display : yellow(display),
        },
        {
          icon: green('✔'),
          label: 'Input',
          value: '1P-4P gamepad + keyboard (held-key tracking)',
        },
        {
          icon: green('✔'),
          label: 'Library',
          value: `${prettyPath(libraryDir)} ${dim(`(${carts.length} saved)`)}`,
        },
      ],
      `${green('✔')} ${dim('ready')}   ${yellow('▲')} ${dim('fallback')}   ${red('✖')} ${dim('missing')}`,
    )
    if (!present) process.exitCode = 1
  }),
)

cli.help()
cli.version(version)

try {
  cli.parse()
  await pending
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err)
  console.error(`${red('✖')} ${bold(msg)}`)
  process.exitCode = 1
}
