import {
  type StyleInput,
  center,
  drawBox,
  drawHelp,
  inset,
  runApp,
  split,
  text,
} from 'tui'
import { createTuiAdapter } from './adapters/vercel-tui/index.js'
import {
  isXtermJs,
  supportsKittyOverride,
} from './adapters/vercel-tui/iterm.js'
import { canShowConsoleShell, drawConsoleShell } from './console-shell.js'
import { openCart } from './runtime.js'
import { cleanCartName, requireInteractiveTerminal } from './utils.js'

export type RendererMode = 'auto' | 'image' | 'iterm' | 'blocks'

export interface PlayOptions {
  mute?: boolean
  renderer?: RendererMode
  fps?: number
}

export async function playCart(path: string, options: PlayOptions = {}) {
  requireInteractiveTerminal('play')
  const renderer = options.renderer ?? 'auto'
  const fps = options.fps ?? 30
  if (!Number.isFinite(fps) || fps < 1 || fps > 60) {
    throw new Error('fps must be a number between 1 and 60')
  }

  const audioEnabled = !options.mute
  let showShell = true
  const cart = await openCart(path, { audio: audioEnabled })
  const title = cart.meta.title || cleanCartName(path)
  const author = cart.meta.author
  const mouseUnsupported = (cart.meta.input ?? '')
    .toLowerCase()
    .includes('mouse')
  const player = createTuiAdapter(cart, { renderer })

  try {
    const app = runApp({
      fps,
      heldKeys: true,
      output: player.output,
      keys(key, frame) {
        if (key.base === 'escape') {
          player.pause(!player.paused)
          return true
        }
        if (player.paused) {
          if (key.base === 'm' && audioEnabled) {
            cart.setMuted(!cart.muted)
            return true
          }
          if (key.base === 'c') {
            showShell = !showShell
            return true
          }
          if (key.base === 'q') {
            app.stop()
            return true
          }
          return false
        }
        return player.handleKey(key, frame)
      },
      view(frame) {
        const [stage, footer] = split(frame.rect, 'rows', [-1, 1])
        const paused = player.paused

        const screenRect =
          showShell && canShowConsoleShell(stage)
            ? drawConsoleShell(frame, stage, {
                title,
                fps: frame.fps,
                muted: cart.muted,
                hasAudio: audioEnabled,
                paused,
                lastKey: player.lastKey,
              })
            : stage

        if (!paused) {
          player.draw(frame, screenRect)
        } else {
          const borderStyle = frame.styles.style(frame.theme.border)
          const titleStyle = frame.styles.style(frame.theme.primary)
          const keyBadge: StyleInput = {
            fg: '#000000',
            bg: '#38bdf8',
            bold: true,
          }
          const quitBadge: StyleInput = {
            fg: '#000000',
            bg: '#f87171',
            bold: true,
          }
          const boxW = Math.min(screenRect.columns - 2, 42)
          const boxH = Math.min(screenRect.rows - 2, author ? 12 : 11)
          if (boxW >= 24 && boxH >= 8) {
            const modal = center(screenRect, boxW, boxH)
            const inner = inset(
              drawBox(frame.cells, modal, {
                border: 'rounded',
                style: borderStyle,
                title: ' ❚❚ PAUSED ',
                titleStyle,
              }),
              [1, 2],
            )
            let y = inner.y
            const clippedTitle =
              title.length > inner.columns
                ? `${title.slice(0, inner.columns - 1)}…`
                : title
            text(
              frame,
              inner.x +
                Math.max(
                  0,
                  Math.floor((inner.columns - clippedTitle.length) / 2),
                ),
              y++,
              clippedTitle,
              frame.theme.heading,
              inner,
            )
            const actionRows = audioEnabled ? 4 : 3
            const showAuthor = Boolean(author) && inner.rows >= actionRows + 3
            if (showAuthor && author) {
              const by = `by ${author}`
              text(
                frame,
                inner.x +
                  Math.max(0, Math.floor((inner.columns - by.length) / 2)),
                y++,
                by,
                frame.theme.muted,
                inner,
              )
            }
            if (inner.rows - (y - inner.y) > actionRows) y++
            text(frame, inner.x, y, ' Esc ', keyBadge, inner)
            text(frame, inner.x + 7, y++, 'Resume game', undefined, inner)
            text(frame, inner.x, y, '  C  ', keyBadge, inner)
            text(
              frame,
              inner.x + 7,
              y++,
              showShell ? 'Hide console shell' : 'Show console shell',
              undefined,
              inner,
            )
            if (audioEnabled) {
              text(frame, inner.x, y, '  M  ', keyBadge, inner)
              text(
                frame,
                inner.x + 7,
                y++,
                cart.muted ? 'Unmute audio' : 'Mute audio',
                undefined,
                inner,
              )
            }
            text(frame, inner.x, y, '  Q  ', quitBadge, inner)
            text(frame, inner.x + 7, y, 'Leave game', undefined, inner)
          } else {
            text(
              frame,
              screenRect.x + 1,
              screenRect.y + 1,
              'PAUSED — Esc resume, Q leave',
              frame.theme.heading,
              screenRect,
            )
          }
        }

        const status = paused
          ? '❚❚ PAUSED'
          : `▶ ${title}${mouseUnsupported ? ' (mouse unsupported)' : ''}`
        const statusCols = Math.min(
          Math.floor(footer.columns * 0.45),
          status.length + 2,
        )
        const [leftBar, rightBar] = split(footer, 'columns', [statusCols, -1])
        text(
          frame,
          leftBar.x,
          leftBar.y,
          status,
          paused ? frame.theme.destructive : frame.theme.heading,
          leftBar,
        )
        drawHelp(
          frame,
          rightBar,
          paused
            ? [
                { keys: ['Esc'], action: 'resume', description: 'resume' },
                ...(audioEnabled
                  ? [
                      {
                        keys: ['M'],
                        action: 'mute',
                        description: cart.muted ? 'unmute' : 'mute',
                      },
                    ]
                  : []),
                { keys: ['Q'], action: 'quit', description: 'leave' },
              ]
            : [
                { keys: ['Arrows'], action: 'dpad', description: 'move' },
                {
                  keys: ['Z=A X=B A=X S=Y'],
                  action: 'pad',
                  description: 'buttons',
                },
                { keys: ['Esc'], action: 'pause', description: 'pause' },
              ],
        )
      },
    })
    if (
      renderer === 'image' &&
      !player.usesInline &&
      !app.frame.graphics &&
      !supportsKittyOverride()
    ) {
      app.stop()
      const hint = isXtermJs()
        ? ' In VS Code / Cursor (xterm.js), enable terminal.integrated.enableImages and use --renderer iterm.'
        : ''
      throw new Error(
        `This terminal has no detected image protocol. Use --renderer auto, iterm, or blocks.${hint}`,
      )
    }
    const result = await Promise.race([
      app.done().then(() => undefined),
      cart.done,
    ])
    app.stop()
    if (result) throw result
  } finally {
    player.close()
  }
}
