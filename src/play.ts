import {
  type Frame,
  type Rect,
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
import {
  DEFAULT_LAN_PORT,
  type LanHost,
  type RemoteCart,
  createLanHost,
  openRemoteCart,
} from './lan.js'
import { type Cart, openCart } from './runtime.js'
import { cleanCartName, requireInteractiveTerminal } from './utils.js'

export type RendererMode = 'auto' | 'image' | 'iterm' | 'blocks'

export interface PlayOptions {
  mute?: boolean
  renderer?: RendererMode
  fps?: number
}

export interface JoinOptions {
  renderer?: RendererMode
  fps?: number
}

interface SessionConfig {
  cart: Cart
  title: string
  author?: string
  audioEnabled: boolean
  renderer: RendererMode
  fps: number
  mouseUnsupported?: boolean
  remoteCart?: RemoteCart
}

async function startLanWithFallback(
  cart: Cart,
  title: string,
  fps: number,
): Promise<LanHost> {
  try {
    return await createLanHost(cart, { port: DEFAULT_LAN_PORT, title, fps })
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
      return createLanHost(cart, { port: 0, title, fps })
    }
    throw err
  }
}

export interface PauseModalState {
  title: string
  author?: string
  statusLine?: string
  statusError?: boolean
  showShell: boolean
  audioEnabled: boolean
  muted: boolean
  canShare: boolean
  sharing: boolean
  players: number
  isRemote: boolean
}

export function drawPauseModal(
  frame: Frame,
  screenRect: Rect,
  state: PauseModalState,
) {
  const {
    title,
    author,
    statusLine,
    statusError,
    showShell,
    audioEnabled,
    muted,
    canShare,
    sharing,
    players,
    isRemote,
  } = state
  const borderStyle = frame.styles.style(frame.theme.border)
  const titleStyle = frame.styles.style(frame.theme.primary)
  const keyBadge: StyleInput = {
    fg: '#000000',
    bg: '#38bdf8',
    bold: true,
  }
  const shareBadge: StyleInput = {
    fg: '#000000',
    bg: '#4ade80',
    bold: true,
  }
  const quitBadge: StyleInput = {
    fg: '#000000',
    bg: '#f87171',
    bold: true,
  }
  const actionRows =
    3 + (audioEnabled ? 1 : 0) + (canShare ? 1 : 0) + (sharing ? 1 : 0)
  const extraRows = (author ? 1 : 0) + (statusLine ? 1 : 0)
  const idealInnerRows = 1 + extraRows + 1 + actionRows
  const boxW = Math.min(
    screenRect.columns,
    Math.max(42, statusLine ? statusLine.length + 6 : 42),
  )
  const useVerticalPad = screenRect.rows >= idealInnerRows + 4
  const vPad = useVerticalPad ? 1 : 0
  const boxH = Math.min(screenRect.rows, idealInnerRows + 2 + vPad * 2)
  if (boxW >= 24 && boxH >= actionRows + 3) {
    const modal = center(screenRect, boxW, boxH)
    const inner = inset(
      drawBox(frame.cells, modal, {
        border: 'rounded',
        style: borderStyle,
        title: ' ❚❚ PAUSED ',
        titleStyle,
      }),
      [vPad, 2],
    )
    let y = inner.y
    const clippedTitle =
      title.length > inner.columns
        ? `${title.slice(0, inner.columns - 1)}…`
        : title
    text(
      frame,
      inner.x +
        Math.max(0, Math.floor((inner.columns - clippedTitle.length) / 2)),
      y++,
      clippedTitle,
      frame.theme.heading,
      inner,
    )
    // Prioritize statusLine (join command / notice) ahead of author & spacer.
    const reserveForStatus = statusLine ? 1 : 0
    if (
      author &&
      inner.rows - (y - inner.y) >= actionRows + reserveForStatus + 1
    ) {
      const by = `by ${author}`
      text(
        frame,
        inner.x + Math.max(0, Math.floor((inner.columns - by.length) / 2)),
        y++,
        by,
        frame.theme.muted,
        inner,
      )
    }
    if (statusLine && inner.rows - (y - inner.y) >= actionRows + 1) {
      const clipped =
        statusLine.length > inner.columns
          ? `${statusLine.slice(0, inner.columns - 1)}…`
          : statusLine
      text(
        frame,
        inner.x + Math.max(0, Math.floor((inner.columns - clipped.length) / 2)),
        y++,
        clipped,
        statusError ? frame.theme.destructive : frame.theme.primary,
        inner,
      )
    }
    if (inner.rows - (y - inner.y) > actionRows) y++
    text(frame, inner.x, y, ' Esc ', keyBadge, inner)
    text(frame, inner.x + 7, y++, 'Resume game', undefined, inner)
    if (canShare) {
      text(frame, inner.x, y, '  S  ', sharing ? shareBadge : keyBadge, inner)
      text(
        frame,
        inner.x + 7,
        y++,
        sharing ? `Stop LAN sharing (${players}/4P)` : 'Share for 2P-4P (LAN)',
        undefined,
        inner,
      )
    }
    if (sharing) {
      text(frame, inner.x, y, '  Y  ', shareBadge, inner)
      text(frame, inner.x + 7, y++, 'Copy join command', undefined, inner)
    }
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
        muted ? 'Unmute audio' : 'Mute audio',
        undefined,
        inner,
      )
    }
    text(frame, inner.x, y, '  Q  ', quitBadge, inner)
    text(
      frame,
      inner.x + 7,
      y,
      isRemote ? 'Disconnect' : 'Leave game',
      undefined,
      inner,
    )
  } else {
    text(
      frame,
      screenRect.x + 1,
      screenRect.y + 1,
      statusLine
        ? `PAUSED — ${statusLine}`
        : 'PAUSED — Esc resume, S share, Q leave',
      frame.theme.heading,
      screenRect,
    )
  }
}

async function runPlaySession(config: SessionConfig) {
  const {
    cart,
    title,
    author,
    audioEnabled,
    renderer,
    fps,
    mouseUnsupported,
    remoteCart,
  } = config
  const canShare = !remoteCart
  let showShell = true
  let lanHost: LanHost | undefined
  let lanBusy = false
  let lanNotice: string | undefined
  let noticeTimer: NodeJS.Timeout | undefined
  let sessionClosed = false

  const player = createTuiAdapter(cart, { renderer })

  function flashNotice(message: string) {
    lanNotice = message
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => {
      lanNotice = undefined
    }, 2500)
    noticeTimer.unref()
  }

  function formatJoinCommand(host: LanHost) {
    const ip = host.addresses[0]
    const addr = host.port === DEFAULT_LAN_PORT ? ip : `${ip}:${host.port}`
    return `tic80-tui join ${addr}`
  }

  function toggleShare() {
    if (!canShare || lanBusy) return
    if (lanHost) {
      lanHost.close()
      lanHost = undefined
      flashNotice('LAN sharing stopped')
      return
    }
    lanBusy = true
    lanNotice = 'Starting LAN...'
    void startLanWithFallback(cart, title, fps)
      .then((host) => {
        if (sessionClosed) {
          host.close()
          return
        }
        lanHost = host
        host.setPaused(player.paused)
        lanNotice = undefined
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err)
        flashNotice(`LAN failed: ${msg}`)
      })
      .finally(() => {
        lanBusy = false
      })
  }

  try {
    const app = runApp({
      fps,
      heldKeys: true,
      output: player.output,
      keys(key, frame) {
        if (key.base === 'escape') {
          const nextPaused = !player.paused
          player.pause(nextPaused)
          lanHost?.setPaused(nextPaused)
          return true
        }
        if (player.paused) {
          if (key.base === 's' && canShare) {
            toggleShare()
            return true
          }
          if (key.base === 'y' && lanHost) {
            const cmd = formatJoinCommand(lanHost)
            frame.copy(cmd)
            flashNotice('Copied join command!')
            return true
          }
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
        const hostAddr = lanHost
          ? lanHost.port === DEFAULT_LAN_PORT
            ? lanHost.addresses[0]
            : `${lanHost.addresses[0]}:${lanHost.port}`
          : undefined
        const badge = lanHost
          ? `LAN ${hostAddr} · ${lanHost.players}/4P`
          : remoteCart
            ? `${remoteCart.roleLabel} · ${remoteCart.players}/4P LAN`
            : undefined

        const screenRect =
          showShell && canShowConsoleShell(stage)
            ? drawConsoleShell(frame, stage, {
                title,
                fps: frame.fps,
                muted: cart.muted,
                hasAudio: audioEnabled,
                paused: paused || Boolean(remoteCart?.hostPaused),
                lastKey: player.lastKey,
                badge,
              })
            : stage

        if (!paused) {
          player.draw(frame, screenRect)
        } else {
          const joinCmd = lanHost ? formatJoinCommand(lanHost) : undefined
          drawPauseModal(frame, screenRect, {
            title,
            author,
            statusLine: lanNotice ?? joinCmd,
            statusError: lanNotice?.startsWith('LAN failed'),
            showShell,
            audioEnabled,
            muted: cart.muted,
            canShare,
            sharing: Boolean(lanHost),
            players: lanHost?.players ?? 1,
            isRemote: Boolean(remoteCart),
          })
        }

        const status = paused
          ? '❚❚ PAUSED'
          : remoteCart?.hostPaused
            ? `❚❚ HOST PAUSED (${remoteCart.roleLabel})`
            : lanHost
              ? `▶ ${title} · LAN ${hostAddr} (${lanHost.players}/4P)`
              : remoteCart
                ? `▶ ${title} · ${remoteCart.roleLabel} (${remoteCart.players}/4P)`
                : `▶ ${title}${mouseUnsupported ? ' (mouse unsupported)' : ''}`
        const statusCols = Math.min(
          Math.floor(footer.columns * 0.52),
          status.length + 2,
        )
        const [leftBar, rightBar] = split(footer, 'columns', [statusCols, -1])
        text(
          frame,
          leftBar.x,
          leftBar.y,
          status,
          paused || remoteCart?.hostPaused
            ? frame.theme.destructive
            : frame.theme.heading,
          leftBar,
        )
        drawHelp(
          frame,
          rightBar,
          paused
            ? [
                { keys: ['Esc'], action: 'resume', description: 'resume' },
                ...(canShare
                  ? [
                      {
                        keys: ['S'],
                        action: 'share',
                        description: lanHost ? 'stop LAN' : 'share LAN',
                      },
                    ]
                  : []),
                ...(lanHost
                  ? [{ keys: ['Y'], action: 'copy', description: 'copy join' }]
                  : []),
                ...(audioEnabled
                  ? [
                      {
                        keys: ['M'],
                        action: 'mute',
                        description: cart.muted ? 'unmute' : 'mute',
                      },
                    ]
                  : []),
                {
                  keys: ['Q'],
                  action: 'quit',
                  description: remoteCart ? 'disconnect' : 'leave',
                },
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
    sessionClosed = true
    clearTimeout(noticeTimer)
    lanHost?.close()
    player.close()
  }
}

export async function playCart(path: string, options: PlayOptions = {}) {
  requireInteractiveTerminal('play')
  const renderer = options.renderer ?? 'auto'
  const fps = options.fps ?? 30
  if (!Number.isFinite(fps) || fps < 1 || fps > 60) {
    throw new Error('fps must be a number between 1 and 60')
  }

  const audioEnabled = !options.mute
  const cart = await openCart(path, { audio: audioEnabled })
  const title = cart.meta.title || cleanCartName(path)
  const author = cart.meta.author
  const mouseUnsupported = (cart.meta.input ?? '')
    .toLowerCase()
    .includes('mouse')

  await runPlaySession({
    cart,
    title,
    author,
    audioEnabled,
    renderer,
    fps,
    mouseUnsupported,
  })
}

export async function joinLanGame(target: string, options: JoinOptions = {}) {
  requireInteractiveTerminal('join')
  const renderer = options.renderer ?? 'auto'
  const fps = options.fps ?? 30
  if (!Number.isFinite(fps) || fps < 1 || fps > 60) {
    throw new Error('fps must be a number between 1 and 60')
  }

  const remoteCart = await openRemoteCart(target)
  const title = remoteCart.meta.title || remoteCart.address
  await runPlaySession({
    cart: remoteCart,
    title,
    author: remoteCart.meta.author,
    audioEnabled: false,
    renderer,
    fps,
    remoteCart,
  })
}
