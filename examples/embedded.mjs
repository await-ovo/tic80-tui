import { basename } from 'node:path'
import {
  canShowConsoleShell,
  createAudioMeter,
  createTuiAdapter,
  drawConsoleShell,
  listCarts,
  openCart,
  resolveCart,
  supportsKittyOverride,
} from 'tic80-tui'
import {
  drawBox,
  drawHelp,
  drawMeter,
  drawSparkline,
  inset,
  runApp,
  split,
  text,
} from 'tui'

const cartPath = process.argv[2]
  ? await resolveCart(process.argv[2])
  : (await listCarts())[0]?.path
if (!cartPath) {
  console.error(
    'No local cartridges found. Pass a .tic path or run `tic80-tui browse` first.',
  )
  process.exit(1)
}

const meter = createAudioMeter()
const cart = await openCart(cartPath, {
  audio: true,
  onAudio: (pcm) => meter.push(pcm),
})
const player = createTuiAdapter(cart)

const cartName =
  cart.meta.title ||
  basename(cartPath)
    .replace(/^[0-9a-f]{32}--/, '')
    .replace(/\.tic$/i, '')
const cartAuthor = cart.meta.author
const fpsHistory = []

const app = runApp({
  fps: 30,
  heldKeys: true,
  output: player.output,
  keys(key, frame) {
    if (key.base === 'escape') {
      app.stop()
      return true
    }
    if (key.ctrl && key.base === 'p') {
      player.pause(!player.paused)
      return true
    }
    if (key.ctrl && key.base === 'm') {
      cart.setMuted(!cart.muted)
      if (cart.muted) meter.reset()
      return true
    }
    return player.handleKey(key, frame)
  },
  view(frame) {
    if (frame.fps > 0) {
      fpsHistory.push(frame.fps)
      if (fpsHistory.length > 48) fpsHistory.shift()
    }

    const paused = player.paused
    const borderStyle = frame.styles.style(frame.theme.border)
    const titleStyle = frame.styles.style(frame.theme.primary)
    const mutedStyle = frame.theme.muted

    const [body, footer] = split(frame.rect, 'rows', [-1, 1])
    const showSidebar = body.columns >= 90 && body.rows >= 22
    const [sidebar, stage] = showSidebar
      ? split(body, 'columns', [30, -1], 1)
      : [undefined, body]

    if (sidebar) {
      const [infoRect, telemetryRect] = split(
        sidebar,
        'rows',
        [cartAuthor ? 8 : 7, -1],
        0,
      )

      const info = inset(
        drawBox(frame.cells, infoRect, {
          border: 'rounded',
          style: borderStyle,
          title: ' EMBEDDED HOST ',
          titleStyle,
        }),
        [0, 1],
      )
      const rendererLabel = player.usesInline
        ? 'OSC 1337'
        : frame.graphics || supportsKittyOverride()
          ? 'Kitty'
          : 'Half-Blocks'
      let row = info.y
      text(frame, info.x, row, 'Cart', mutedStyle, info)
      text(frame, info.x + 8, row++, cartName, frame.theme.heading, info)
      if (cartAuthor) {
        text(frame, info.x, row, 'Author', mutedStyle, info)
        text(frame, info.x + 8, row++, cartAuthor, undefined, info)
      }
      text(frame, info.x, row, 'State', mutedStyle, info)
      text(
        frame,
        info.x + 8,
        row++,
        paused ? '❚❚ PAUSED' : '● RUNNING',
        paused ? frame.theme.destructive : frame.theme.success,
        info,
      )
      text(frame, info.x, row, 'Video', mutedStyle, info)
      text(
        frame,
        info.x + 8,
        row++,
        `${cart.frame.width}x${cart.frame.height} ${rendererLabel}`,
        undefined,
        info,
      )
      text(frame, info.x, row, 'Audio', mutedStyle, info)
      text(
        frame,
        info.x + 8,
        row,
        cart.muted ? 'Muted' : '44.1kHz Native',
        cart.muted ? mutedStyle : frame.theme.success,
        info,
      )

      const tele = inset(
        drawBox(frame.cells, telemetryRect, {
          border: 'rounded',
          style: borderStyle,
          title: ' LIVE TELEMETRY ',
          titleStyle,
        }),
        [0, 1],
      )
      text(
        frame,
        tele.x,
        tele.y,
        `Render  ${String(Math.round(frame.fps)).padStart(2, ' ')} fps`,
        mutedStyle,
        tele,
      )
      if (tele.rows >= 4 && tele.columns > 0) {
        drawSparkline(
          frame,
          { x: tele.x, y: tele.y + 1, columns: tele.columns, rows: 3 },
          fpsHistory.length ? fpsHistory : [0],
          { min: 0, max: 60, style: frame.theme.primary },
        )
      }
      if (tele.rows >= 7 && tele.columns > 0) {
        text(frame, tele.x, tele.y + 5, 'Audio Level', mutedStyle, tele)
        drawMeter(
          frame,
          { x: tele.x, y: tele.y + 6, columns: tele.columns, rows: 1 },
          paused || cart.muted ? 0 : meter.level,
          { style: frame.theme.success, track: frame.theme.muted },
        )
      }
    }

    const screenRect = canShowConsoleShell(stage)
      ? drawConsoleShell(frame, stage, {
          title: cartName,
          fps: frame.fps,
          muted: cart.muted,
          hasAudio: true,
          paused,
          lastKey: player.lastKey,
        })
      : stage

    if (!paused) {
      player.draw(frame, screenRect)
    } else {
      const msg = 'PAUSED  —  Ctrl+P to resume'
      const cx =
        screenRect.x +
        Math.max(0, Math.floor((screenRect.columns - msg.length) / 2))
      const cy = screenRect.y + Math.floor(screenRect.rows / 2)
      text(frame, cx, cy, msg, frame.theme.heading, screenRect)
    }

    drawHelp(frame, footer, [
      { keys: ['Arrows'], action: 'dpad', description: 'move' },
      { keys: ['Z=A X=B A=X S=Y'], action: 'buttons', description: 'buttons' },
      {
        keys: ['Ctrl+P'],
        action: 'pause',
        description: paused ? 'resume' : 'pause',
      },
      {
        keys: ['Ctrl+M'],
        action: 'mute',
        description: cart.muted ? 'unmute' : 'mute',
      },
      { keys: ['Esc'], action: 'quit', description: 'quit' },
    ])
  },
})

try {
  const error = await Promise.race([
    app.done().then(() => undefined),
    cart.done,
  ])
  if (error) throw error
} finally {
  app.stop()
  player.close()
}
