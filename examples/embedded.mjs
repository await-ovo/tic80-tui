import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import {
  canShowConsoleShell,
  createTuiAdapter,
  drawConsoleShell,
  inlineImages,
  listCarts,
  openCart,
  resolveCart,
  supportsInline,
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

let cartPath
if (process.argv[2]) {
  cartPath = await resolveCart(process.argv[2])
} else {
  const saved = await listCarts()
  if (saved.length === 0) {
    console.error(
      'No local cartridges found. Pass a .tic path or run `tic80-tui browse` first.',
    )
    process.exit(1)
  }
  cartPath = saved[0].path
}

let audioLevel = 0
let muted = false
let audioProc = spawn(
  'ffplay',
  [
    '-nodisp',
    '-autoexit',
    '-loglevel',
    'error',
    '-f',
    's16le',
    '-ar',
    '44100',
    '-ch_layout',
    'stereo',
    '-i',
    'pipe:0',
  ],
  { stdio: ['pipe', 'ignore', 'ignore'] },
)
const stopAudio = () => {
  audioProc?.kill()
  audioProc = undefined
}
audioProc.on('error', stopAudio)
audioProc.stdin?.on('error', stopAudio)

const cart = await openCart(cartPath, {
  onAudio(pcm) {
    let sum = 0
    const samples = Math.min(pcm.length >> 1, 256)
    for (let i = 0; i < samples; i++) {
      const v = pcm.readInt16LE(i * 2) / 32768
      sum += v * v
    }
    const rms = samples > 0 ? Math.sqrt(sum / samples) : 0
    audioLevel = Math.min(1, Math.max(audioLevel * 0.65, rms * 2.8))

    if (
      !muted &&
      audioProc?.stdin &&
      !audioProc.stdin.destroyed &&
      !audioProc.stdin.writableNeedDrain
    ) {
      audioProc.stdin.write(pcm)
    }
  },
})

const cartName =
  cart.meta.title ||
  basename(cartPath)
    .replace(/^[0-9a-f]{32}--/, '')
    .replace(/\.tic$/i, '')
const cartAuthor = cart.meta.author

const inline = supportsInline() ? inlineImages(process.stdout) : undefined
const player = createTuiAdapter(cart, { display: inline })
const PAD_KEYS = new Set(['up', 'down', 'left', 'right', 'z', 'x', 'a', 's'])
let paused = false
let lastExtraKey
let lastExtraKeyAt = 0
const fpsHistory = []

const app = runApp({
  fps: 30,
  heldKeys: true,
  output: inline?.output,
  keys(key, frame) {
    if (key.ctrl && key.base === 'p') {
      paused = !paused
      player.pause(paused)
      return true
    }
    if (key.ctrl && key.base === 'm') {
      muted = !muted
      return true
    }
    if (key.base === 'escape') {
      app.stop()
      return true
    }
    if (!paused) {
      const handled = player.handleKey(key, frame)
      if (handled && !PAD_KEYS.has(key.base)) {
        lastExtraKey = key.base
        lastExtraKeyAt = performance.now()
      }
      return handled
    }
    return false
  },
  view(frame) {
    inline?.begin()
    if (frame.fps > 0) {
      fpsHistory.push(frame.fps)
      if (fpsHistory.length > 48) fpsHistory.shift()
    }
    if (paused || muted) audioLevel *= 0.8
    if (lastExtraKey && performance.now() - lastExtraKeyAt > 400) {
      lastExtraKey = undefined
    }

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
      const rendererLabel = inline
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
        !audioProc ? 'Unavailable' : muted ? 'Muted' : '44.1kHz Stereo',
        muted || !audioProc ? mutedStyle : frame.theme.success,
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
          muted || paused ? 0 : audioLevel,
          { style: frame.theme.success, track: frame.theme.muted },
        )
      }
    }

    // Right side: full solid handheld console component
    const screenRect = canShowConsoleShell(stage)
      ? drawConsoleShell(frame, stage, {
          title: cartName,
          fps: frame.fps,
          muted,
          hasAudio: Boolean(audioProc),
          paused,
          lastKey: lastExtraKey,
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
        description: muted ? 'unmute' : 'mute',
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
  stopAudio()
}
