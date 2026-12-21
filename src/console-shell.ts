import {
  type Frame,
  type Rect,
  type StyleInput,
  center,
  paint,
  text,
} from 'tui'

export interface ConsoleShellState {
  title: string
  fps: number
  muted: boolean
  hasAudio: boolean
  paused: boolean
  lastKey?: string
  badge?: string
}

type HexColor = `#${string}`

interface ButtonPalette {
  H: HexColor
  M: HexColor
  S: HexColor
  L: HexColor
}

const SHELL_BG_HEX: HexColor = '#d4d4d8'

// Classic retro handheld plastic shell palette (GameBoy DMG / Pocket inspired)
const SHELL_BODY: StyleInput = { fg: '#334155', bg: SHELL_BG_HEX }
const SHELL_HI: StyleInput = { fg: '#f8fafc', bg: SHELL_BG_HEX, bold: true }
const SHELL_SHADE: StyleInput = { fg: '#71717a', bg: SHELL_BG_HEX }
const SHELL_DROP: StyleInput = { fg: '#3f3f46', bg: '#52525b' }

// Dark recessed screen lens bezel
const LENS_BG: StyleInput = { fg: '#94a3b8', bg: '#27272a' }
const LENS_BORDER: StyleInput = { fg: '#52525b', bg: '#27272a' }
const LENS_SUB: StyleInput = { fg: '#a1a1aa', bg: '#27272a' }
const LENS_LOGO: StyleInput = {
  fg: '#312e81',
  bg: SHELL_BG_HEX,
  bold: true,
  italic: true,
}

const LED_ON: StyleInput = { fg: '#4ade80', bg: '#27272a', bold: true }
const LED_PAUSE: StyleInput = { fg: '#facc15', bg: '#27272a', bold: true }

// Pixel-art D-pad & TIC-80 Y/X/B/A palettes (H=highlight, M=mid, S=shadow, L=glyph)
const DPAD_PAL_IDLE: ButtonPalette = {
  H: '#52525b',
  M: '#27272a',
  S: '#18181b',
  L: '#a1a1aa',
}
const DPAD_PAL_ACTIVE: ButtonPalette = {
  H: '#e0f2fe',
  M: '#38bdf8',
  S: '#0284c7',
  L: '#0c4a6e',
}

const BTN_PAL_Y: ButtonPalette = {
  H: '#ff9e64',
  M: '#e66c49',
  S: '#9e3828',
  L: '#752424',
}
const BTN_PAL_X: ButtonPalette = {
  H: '#73b3ff',
  M: '#3b82f6',
  S: '#1d4ed8',
  L: '#1e3a8a',
}
const BTN_PAL_B: ButtonPalette = {
  H: '#f45d7b',
  M: '#c93456',
  S: '#7d1935',
  L: '#581326',
}
const BTN_PAL_A: ButtonPalette = {
  H: '#63e28c',
  M: '#2cb65d',
  S: '#17753a',
  L: '#124e2b',
}

function litPalette(pal: ButtonPalette): ButtonPalette {
  return { H: '#ffffff', M: pal.H, S: pal.M, L: pal.L }
}

const PILL_IDLE: StyleInput = { fg: '#f4f4f5', bg: '#52525b', bold: true }
const PILL_ON: StyleInput = { fg: '#bbf7d0', bg: '#52525b', bold: true }
const PILL_NET: StyleInput = { fg: '#0c4a6e', bg: '#7dd3fc', bold: true }
const PILL_KBD: StyleInput = { fg: '#ffffff', bg: '#18181b', bold: true }
const LEGEND: StyleInput = { fg: '#52525b', bg: SHELL_BG_HEX, bold: true }
const SPEAKER: StyleInput = { fg: '#71717a', bg: SHELL_BG_HEX, bold: true }

// Compact 4x4 pixel glyphs embedded inside 7x6 octagonal beveled pixel buttons
const GLYPHS = {
  up: ['..L..', '.LLL.', 'LLLLL', '.....'],
  down: ['.....', 'LLLLL', '.LLL.', '..L..'],
  left: ['..L..', '.LL..', '.LL..', '..L..'],
  right: ['..L..', '..LL.', '..LL.', '..L..'],
  S: ['..LLL', '.LL..', '...LL', '.LLL.'],
  A: ['..LL.', '.L..L', '.LLLL', '.L..L'],
  X: ['.L..L', '..LL.', '..LL.', '.L..L'],
  Z: ['.LLLL', '...L.', '..L..', '.LLLL'],
} as const

type GlyphKey = keyof typeof GLYPHS

const CLUSTER_PX_W = 21
const CLUSTER_PX_H = 14 // 14 half-block pixels = 7 terminal rows

const CONTROLS_ROWS = 8
const MIN_SHELL_COLUMNS = 58
const MIN_SHELL_ROWS = 24

function makeButtonSprite(glyphKey: GlyphKey, pressed: boolean): string[] {
  const g = GLYPHS[glyphKey]
  if (pressed) {
    return [
      '.......',
      '.HHHHH.',
      ...g.map((row) => `H${row.replaceAll('.', 'M')}H`),
    ]
  }
  return [
    '.HHHHH.',
    ...g.map((row) => `H${row.replaceAll('.', 'M')}H`),
    '.SSSSS.',
  ]
}

function createPixelCanvas(width: number, height: number) {
  return Array.from({ length: height }, () =>
    Array<HexColor | undefined>(width).fill(undefined),
  )
}

function blitSprite(
  canvas: Array<Array<HexColor | undefined>>,
  x: number,
  y: number,
  sprite: string[],
  pal: ButtonPalette,
) {
  for (let r = 0; r < sprite.length; r++) {
    const row = canvas[y + r]
    if (!row) continue
    const line = sprite[r]
    for (let c = 0; c < line.length; c++) {
      const ch = line[c]
      if (ch === '.') continue
      row[x + c] = pal[ch as keyof ButtonPalette]
    }
  }
}

function drawPixelCanvas(
  frame: Frame,
  originX: number,
  originY: number,
  canvas: Array<Array<HexColor | undefined>>,
  bgFallback: HexColor,
  clip: Rect,
) {
  const height = canvas.length
  const width = canvas[0]?.length ?? 0
  for (let py = 0; py < height; py += 2) {
    const topRow = canvas[py]
    const botRow = canvas[py + 1]
    const rowY = originY + (py >> 1)
    for (let px = 0; px < width; px++) {
      const top = topRow?.[px]
      const bot = botRow?.[px]
      if (top === undefined && bot === undefined) continue
      const fg = top ?? bgFallback
      const bg = bot ?? bgFallback
      if (fg === bg) {
        text(frame, originX + px, rowY, ' ', { bg }, clip)
      } else {
        text(frame, originX + px, rowY, '▀', { fg, bg }, clip)
      }
    }
  }
}

function gapWidthForBadge(bodyCols: number) {
  return bodyCols >= 64
}

export function canShowConsoleShell(area: Rect) {
  return area.columns >= MIN_SHELL_COLUMNS && area.rows >= MIN_SHELL_ROWS
}

/**
 * Draw a tactile classic light-gray handheld console shell with pixel-art
 * D-pad & TIC-80 Y/X/B/A buttons, recessed dark glass lens, battery LED, and
 * speaker grille, returning the inner screen Rect for the TIC-80 viewport.
 */
export function drawConsoleShell(
  frame: Frame,
  area: Rect,
  state: ConsoleShellState,
): Rect {
  const cell = frame.cellSize ?? { width: 1, height: 2 }
  // Reserve 1 top rim + 1 lens footer row + CONTROLS_ROWS + 1 bottom shadow
  const maxScreenRows = Math.max(8, area.rows - CONTROLS_ROWS - 3)
  const idealScreenCols = Math.round(
    (maxScreenRows * cell.height * 240) / (136 * cell.width),
  )
  // Keep handheld proportions snug so dark terminal space frames the physical shell
  const maxBodyW = Math.min(area.columns - 4, 86)
  const bodyW = Math.max(
    MIN_SHELL_COLUMNS - 2,
    Math.min(maxBodyW, idealScreenCols + 10),
  )
  const screenCols = Math.max(32, bodyW - 10)
  const fittedScreenRows = Math.min(
    maxScreenRows,
    Math.max(
      8,
      Math.round((screenCols * cell.width * 136) / (240 * cell.height)),
    ),
  )
  const lensH = fittedScreenRows + 1
  const bodyH = Math.min(area.rows, lensH + CONTROLS_ROWS + 2)
  const body = center(area, bodyW, bodyH)

  // 1. Solid light-gray molded console shell with 3D highlight & drop shadow
  paint(frame, body, SHELL_BODY)

  // Top highlight rim
  text(
    frame,
    body.x,
    body.y,
    `╭${'─'.repeat(body.columns - 2)}╮`,
    SHELL_HI,
    body,
  )
  // Left highlight edge + right shadow edge
  for (let y = body.y + 1; y < body.y + body.rows - 1; y++) {
    text(frame, body.x, y, '│', SHELL_HI, body)
    text(frame, body.x + body.columns - 1, y, '┃', SHELL_SHADE, body)
  }
  // Bottom chamfered shadow rim (classic curved corner feel)
  text(
    frame,
    body.x,
    body.y + body.rows - 1,
    `╰${'━'.repeat(body.columns - 3)}┛`,
    SHELL_DROP,
    body,
  )

  // 2. Slim recessed dark glass screen lens
  const lens: Rect = {
    x: body.x + 3,
    y: body.y + 1,
    columns: body.columns - 6,
    rows: Math.max(6, body.rows - CONTROLS_ROWS - 2),
  }
  paint(frame, lens, LENS_BG)

  // Bottom rim inside lens: subtle power LED + cartridge title + fps
  const lensFootY = lens.y + lens.rows - 1
  text(
    frame,
    lens.x + 2,
    lensFootY,
    '●',
    state.paused ? LED_PAUSE : LED_ON,
    lens,
  )
  const maxTitle = Math.max(8, lens.columns - 16)
  const shortTitle =
    state.title.length > maxTitle
      ? `${state.title.slice(0, maxTitle - 1)}…`
      : state.title
  text(frame, lens.x + 4, lensFootY, shortTitle, LENS_SUB, lens)
  if (state.fps > 0) {
    const fpsStr = `${Math.round(state.fps)}fps`
    text(
      frame,
      lens.x + lens.columns - fpsStr.length - 2,
      lensFootY,
      fpsStr,
      LENS_BORDER,
      lens,
    )
  }

  // Embossed console brand right below the screen lens (like "Nintendo GAME BOY")
  const brandY = lens.y + lens.rows
  text(frame, lens.x + 1, brandY, 'TIC-80', LENS_LOGO, body)
  text(frame, lens.x + 8, brandY, 'POCKET', LEGEND, body)
  if (state.badge && gapWidthForBadge(body.columns)) {
    const badgeStr = ` ${state.badge} `
    const badgeX = lens.x + lens.columns - badgeStr.length
    if (badgeX > lens.x + 15) {
      text(frame, badgeX, brandY, badgeStr, PILL_NET, body)
    }
  }

  // 3. Compact pixel-art lower control deck rendered with half-block (`▀`) sprites
  const deckY = brandY + 1
  const sideInset = body.columns >= 68 ? 4 : 2
  const dpadX = body.x + sideInset
  const abxyX = body.x + body.columns - sideInset - CLUSTER_PX_W
  const isDown = (k: string) => !state.paused && frame.held(k)

  // Left: 21x14px (21 cols x 7 rows) D-pad diamond
  const dpadCanvas = createPixelCanvas(CLUSTER_PX_W, CLUSTER_PX_H)
  const dpadButtons: Array<{
    key: string
    glyph: GlyphKey
    x: number
    y: number
  }> = [
    { key: 'up', glyph: 'up', x: 7, y: 0 },
    { key: 'left', glyph: 'left', x: 0, y: 4 },
    { key: 'right', glyph: 'right', x: 14, y: 4 },
    { key: 'down', glyph: 'down', x: 7, y: 8 },
  ]
  for (const b of dpadButtons) {
    const active = isDown(b.key)
    blitSprite(
      dpadCanvas,
      b.x,
      b.y,
      makeButtonSprite(b.glyph, active),
      active ? DPAD_PAL_ACTIVE : DPAD_PAL_IDLE,
    )
  }
  drawPixelCanvas(frame, dpadX, deckY, dpadCanvas, SHELL_BG_HEX, body)

  // Right: 21x14px TIC-80 colored S / A / X / Z keyboard-mapped diamond
  const abxyCanvas = createPixelCanvas(CLUSTER_PX_W, CLUSTER_PX_H)
  const abxyButtons: Array<{
    key: string
    glyph: GlyphKey
    pal: ButtonPalette
    x: number
    y: number
  }> = [
    { key: 's', glyph: 'S', pal: BTN_PAL_Y, x: 7, y: 0 },
    { key: 'a', glyph: 'A', pal: BTN_PAL_X, x: 0, y: 4 },
    { key: 'x', glyph: 'X', pal: BTN_PAL_B, x: 14, y: 4 },
    { key: 'z', glyph: 'Z', pal: BTN_PAL_A, x: 7, y: 8 },
  ]
  for (const b of abxyButtons) {
    const active = isDown(b.key)
    blitSprite(
      abxyCanvas,
      b.x,
      b.y,
      makeButtonSprite(b.glyph, active),
      active ? litPalette(b.pal) : b.pal,
    )
  }
  drawPixelCanvas(frame, abxyX, deckY, abxyCanvas, SHELL_BG_HEX, body)

  // Bottom-center rubber MENU / AUDIO pill buttons + live keyboard indicator
  const gapLeft = dpadX + CLUSTER_PX_W
  const gapWidth = abxyX - gapLeft
  const midX = body.x + Math.floor(body.columns / 2)
  const menuStr = ' Esc:MENU '
  const audioStr = !state.hasAudio
    ? ' ♪ -- '
    : state.muted
      ? ' ♪ OFF '
      : ' ♪ ON '
  const audioStyle = state.hasAudio && !state.muted ? PILL_ON : PILL_IDLE

  if (gapWidth >= menuStr.length + audioStr.length + 1) {
    const totalW = menuStr.length + 1 + audioStr.length
    const startX = midX - Math.floor(totalW / 2)
    text(frame, startX, deckY + 5, menuStr, PILL_IDLE, body)
    text(
      frame,
      startX + menuStr.length + 1,
      deckY + 5,
      audioStr,
      audioStyle,
      body,
    )
  } else if (gapWidth >= menuStr.length) {
    text(
      frame,
      midX - Math.floor(menuStr.length / 2),
      deckY + 4,
      menuStr,
      PILL_IDLE,
      body,
    )
    text(
      frame,
      midX - Math.floor(audioStr.length / 2),
      deckY + 6,
      audioStr,
      audioStyle,
      body,
    )
  } else {
    // Narrow shell fallback: place MENU / AUDIO pills on the right of the brand bar
    const rightEnd = lens.x + lens.columns
    text(frame, rightEnd - audioStr.length, brandY, audioStr, audioStyle, body)
    text(
      frame,
      rightEnd - audioStr.length - 1 - menuStr.length,
      brandY,
      menuStr,
      PILL_IDLE,
      body,
    )
  }

  if (state.lastKey) {
    const kStr = ` ⌨ ${state.lastKey.toUpperCase().slice(0, 8)} `
    if (gapWidth >= kStr.length) {
      text(
        frame,
        midX - Math.floor(kStr.length / 2),
        deckY + 2,
        kStr,
        PILL_KBD,
        body,
      )
    } else if (gapWidth >= 10) {
      const compactKey = ` ⌨ ${state.lastKey.toUpperCase().slice(0, 5)} `
      text(
        frame,
        midX - Math.floor(compactKey.length / 2),
        deckY + 2,
        compactKey,
        PILL_KBD,
        body,
      )
    }
  }

  // Bottom-right diagonal speaker grille slots in the open corner under X
  if (body.columns >= 64) {
    text(frame, abxyX + 15, deckY + 6, '╱╱╱╱╱╱', SPEAKER, body)
  }

  return {
    x: lens.x + 2,
    y: lens.y,
    columns: Math.max(16, lens.columns - 4),
    rows: Math.max(4, lens.rows - 1),
  }
}
