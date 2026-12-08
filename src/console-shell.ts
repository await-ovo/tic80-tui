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
}

// Classic retro handheld plastic shell palette (GameBoy DMG / Pocket inspired)
const SHELL_BODY: StyleInput = { fg: '#334155', bg: '#d4d4d8' }
const SHELL_HI: StyleInput = { fg: '#f8fafc', bg: '#d4d4d8', bold: true }
const SHELL_SHADE: StyleInput = { fg: '#71717a', bg: '#d4d4d8' }
const SHELL_DROP: StyleInput = { fg: '#3f3f46', bg: '#52525b' }

// Dark recessed screen lens bezel
const LENS_BG: StyleInput = { fg: '#94a3b8', bg: '#27272a' }
const LENS_BORDER: StyleInput = { fg: '#52525b', bg: '#27272a' }
const LENS_SUB: StyleInput = { fg: '#a1a1aa', bg: '#27272a' }
const LENS_LOGO: StyleInput = {
  fg: '#312e81',
  bg: '#d4d4d8',
  bold: true,
  italic: true,
}

const LED_ON: StyleInput = { fg: '#4ade80', bg: '#27272a', bold: true }
const LED_PAUSE: StyleInput = { fg: '#facc15', bg: '#27272a', bold: true }

// Tactile dark D-pad with balanced 1:1 visual proportions (4 cols x 1 row per arm)
const DPAD_IDLE: StyleInput = { fg: '#e4e4e7', bg: '#27272a', bold: true }
const DPAD_CENTER: StyleInput = { fg: '#71717a', bg: '#27272a' }
const DPAD_ACTIVE: StyleInput = { fg: '#000000', bg: '#38bdf8', bold: true }

// Round button caps rendered via left/right semicircles `◖` `◗` on light shell
const ROUND_IDLE_CAP: StyleInput = { fg: '#f4f4f5', bg: '#27272a', bold: true }
const ROUND_IDLE_EDGE: StyleInput = { fg: '#27272a', bg: '#d4d4d8' }
const ROUND_A_CAP: StyleInput = { fg: '#ffffff', bg: '#16a34a', bold: true }
const ROUND_A_EDGE: StyleInput = { fg: '#16a34a', bg: '#d4d4d8' }
const ROUND_B_CAP: StyleInput = { fg: '#ffffff', bg: '#e11d48', bold: true }
const ROUND_B_EDGE: StyleInput = { fg: '#e11d48', bg: '#d4d4d8' }
const ROUND_X_CAP: StyleInput = { fg: '#ffffff', bg: '#2563eb', bold: true }
const ROUND_X_EDGE: StyleInput = { fg: '#2563eb', bg: '#d4d4d8' }
const ROUND_Y_CAP: StyleInput = { fg: '#000000', bg: '#facc15', bold: true }
const ROUND_Y_EDGE: StyleInput = { fg: '#facc15', bg: '#d4d4d8' }

const PILL_IDLE: StyleInput = { fg: '#f4f4f5', bg: '#52525b', bold: true }
const PILL_ON: StyleInput = { fg: '#bbf7d0', bg: '#52525b', bold: true }
const PILL_KBD: StyleInput = { fg: '#ffffff', bg: '#18181b', bold: true }
const LEGEND: StyleInput = { fg: '#52525b', bg: '#d4d4d8', bold: true }
const SPEAKER: StyleInput = { fg: '#71717a', bg: '#d4d4d8', bold: true }

const CONTROLS_ROWS = 8
const MIN_SHELL_COLUMNS = 58
const MIN_SHELL_ROWS = 24

export function canShowConsoleShell(area: Rect) {
  return area.columns >= MIN_SHELL_COLUMNS && area.rows >= MIN_SHELL_ROWS
}

/**
 * Draw a tactile classic light-gray handheld console shell (with shoulder buttons,
 * 3D bevels, recessed dark glass lens, battery LED, D-pad, colored buttons, and
 * speaker grille) and return the inner screen Rect for the TIC-80 viewport.
 */
export function drawConsoleShell(
  frame: Frame,
  area: Rect,
  state: ConsoleShellState,
): Rect {
  const cell = frame.cellSize ?? { width: 1, height: 2 }
  // Reserve 1 top rim + 2 lens top/bottom rows + CONTROLS_ROWS + 1 bottom shadow
  const maxScreenRows = Math.max(8, area.rows - CONTROLS_ROWS - 5)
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
  const lensH = fittedScreenRows + 2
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

  // 3. Tactile lower control deck on light-gray shell
  const deckY = brandY + 2
  const deckLeft = body.x + 6
  const deckRight = body.x + body.columns - 6
  const isDown = (k: string) => !state.paused && frame.held(k)

  // Left: balanced 1:1 proportion D-pad (each arm is 4 cols x 1 row)
  const upStyle = isDown('up') ? DPAD_ACTIVE : DPAD_IDLE
  const downStyle = isDown('down') ? DPAD_ACTIVE : DPAD_IDLE
  const leftStyle = isDown('left') ? DPAD_ACTIVE : DPAD_IDLE
  const rightStyle = isDown('right') ? DPAD_ACTIVE : DPAD_IDLE
  text(frame, deckLeft + 4, deckY, ' ▲  ', upStyle, body)
  text(frame, deckLeft, deckY + 1, ' ◀  ', leftStyle, body)
  text(frame, deckLeft + 4, deckY + 1, ' ●  ', DPAD_CENTER, body)
  text(frame, deckLeft + 8, deckY + 1, '  ▶ ', rightStyle, body)
  text(frame, deckLeft + 4, deckY + 2, ' ▼  ', downStyle, body)

  // Right: round pill-shaped buttons using `◖ label ◗` in a clean diamond
  const drawRoundBtn = (
    x: number,
    y: number,
    label: string,
    active: boolean,
    activeCap: StyleInput,
    activeEdge: StyleInput,
  ) => {
    const cap = active ? activeCap : ROUND_IDLE_CAP
    const edge = active ? activeEdge : ROUND_IDLE_EDGE
    text(frame, x, y, '◖', edge, body)
    text(frame, x + 1, y, ` ${label} `, cap, body)
    text(frame, x + 4, y, '◗', edge, body)
  }
  const bX = deckRight - 15
  drawRoundBtn(bX + 5, deckY, 'S', isDown('s'), ROUND_Y_CAP, ROUND_Y_EDGE)
  drawRoundBtn(bX, deckY + 1, 'A', isDown('a'), ROUND_X_CAP, ROUND_X_EDGE)
  drawRoundBtn(bX + 10, deckY + 1, 'X', isDown('x'), ROUND_B_CAP, ROUND_B_EDGE)
  drawRoundBtn(bX + 5, deckY + 2, 'Z', isDown('z'), ROUND_A_CAP, ROUND_A_EDGE)

  // Bottom-center rubber MENU / AUDIO pill buttons + live keyboard indicator
  const midX = body.x + Math.floor(body.columns / 2)
  if (body.columns >= 56) {
    const audioStr = !state.hasAudio
      ? ' ♪ -- '
      : state.muted
        ? ' ♪ OFF '
        : ' ♪ ON '
    text(frame, midX - 8, deckY + 3, ' Esc:MENU ', PILL_IDLE, body)
    text(
      frame,
      midX + 3,
      deckY + 3,
      audioStr,
      state.hasAudio && !state.muted ? PILL_ON : PILL_IDLE,
      body,
    )
    if (state.lastKey) {
      const kStr = ` ⌨ ${state.lastKey.toUpperCase().slice(0, 8)} `
      text(
        frame,
        midX - Math.floor(kStr.length / 2),
        deckY + 1,
        kStr,
        PILL_KBD,
        body,
      )
    }
  }

  // Bottom-right diagonal speaker grille slots
  if (body.columns >= 60) {
    text(frame, deckRight - 5, deckY + 4, '╱╱╱╱╱╱', SPEAKER, body)
  }

  return {
    x: lens.x + 2,
    y: lens.y + 1,
    columns: Math.max(16, lens.columns - 4),
    rows: Math.max(4, lens.rows - 2),
  }
}
