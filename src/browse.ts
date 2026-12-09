import {
  type Frame,
  type Image,
  type Rect,
  type StyleInput,
  createImage,
  drawBox,
  drawHelp,
  drawImage,
  inset,
  runApp,
  split,
  text,
  updateImage,
} from 'tui'
import {
  inlineImages,
  isXtermJs,
  supportsInline,
  supportsKittyOverride,
} from './adapters/vercel-tui/iterm.js'
import {
  type CartEntry,
  directory,
  download,
  fetchCover,
  listCarts,
} from './carts.js'
import { type PlayOptions, playCart } from './play.js'
import type { Pixels } from './runtime.js'
import { cleanCartName, fitRect, requireInteractiveTerminal } from './utils.js'

interface CategoryDef {
  id: string
  label: string
  remotePath?: string
}

const CATEGORIES: CategoryDef[] = [
  { id: 'featured', label: 'Featured', remotePath: '' },
  { id: 'games', label: 'Games', remotePath: 'Play/Games' },
  { id: 'demos', label: 'Demos', remotePath: 'Play/Demoscene' },
  { id: 'tech', label: 'Tech', remotePath: 'Play/Tech' },
  { id: 'music', label: 'Music', remotePath: 'Play/Music' },
  { id: 'tools', label: 'Tools', remotePath: 'Play/Tools' },
  { id: 'library', label: 'Library' },
]

interface BrowseItem {
  name: string
  hash: string
  lang?: string
  localPath?: string
  remote?: CartEntry
}

interface SessionState {
  tabIndex: number
  selected: number
  scroll: number
  query: string
}

export interface BrowserOptions {
  initialTab?: 'featured' | 'library'
  playOptions?: PlayOptions
}

export async function runArcadeBrowser(options: BrowserOptions = {}) {
  requireInteractiveTerminal('browse')

  const playOptions = options.playOptions ?? {}
  const renderer = playOptions.renderer ?? 'auto'
  const categoryCache = new Map<string, BrowseItem[]>()

  let localList = await listCarts()
  const initialIndex =
    options.initialTab === 'library' && localList.length > 0
      ? CATEGORIES.length - 1
      : 0

  const state: SessionState = {
    tabIndex: initialIndex,
    selected: 0,
    scroll: 0,
    query: '',
  }

  while (true) {
    localList = await listCarts()
    const localByHash = new Map(
      localList.map((entry) => [entry.id, entry.path]),
    )
    categoryCache.set(
      'library',
      localList.map((entry) => ({
        name: cleanCartName(entry.name),
        hash: entry.id,
        localPath: entry.path,
      })),
    )

    const picked = await runBrowserView(
      state,
      categoryCache,
      localByHash,
      renderer,
    )
    if (!picked) return

    const filePath = picked.localPath
      ? picked.localPath
      : await download(picked.remote!)
    await playCart(filePath, playOptions)
  }
}

async function runBrowserView(
  state: SessionState,
  categoryCache: Map<string, BrowseItem[]>,
  localByHash: Map<string, string>,
  renderer: NonNullable<PlayOptions['renderer']>,
): Promise<BrowseItem | undefined> {
  const useInline =
    renderer === 'iterm' || (renderer !== 'blocks' && supportsInline())
  const inline = useInline ? inlineImages(process.stdout) : undefined

  let searching = false
  let loadingCategory = false
  let categoryError: string | undefined
  let loadingCoverHash: string | undefined
  let activeCoverHash: string | undefined
  let activeCoverPixels: Pixels | undefined
  let tuiImage: Image | undefined
  let tuiImageSource: Pixels | undefined
  let coverTimer: NodeJS.Timeout | undefined
  let chosen: BrowseItem | undefined
  let listRows = 12
  let requestRedraw = () => {}

  const currentCategory = () => CATEGORIES[state.tabIndex]

  function getFilteredItems(): BrowseItem[] {
    const items = categoryCache.get(currentCategory().id) ?? []
    const q = state.query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        (item.lang?.toLowerCase().includes(q) ?? false),
    )
  }

  function clampSelection(items: BrowseItem[]) {
    if (items.length === 0) {
      state.selected = 0
      state.scroll = 0
      return
    }
    state.selected = Math.max(0, Math.min(state.selected, items.length - 1))
    if (state.selected < state.scroll) {
      state.scroll = state.selected
    } else if (state.selected >= state.scroll + listRows) {
      state.scroll = state.selected - listRows + 1
    }
  }

  function scheduleCoverFetch(item: BrowseItem | undefined) {
    clearTimeout(coverTimer)
    if (!item) {
      activeCoverHash = undefined
      activeCoverPixels = undefined
      loadingCoverHash = undefined
      return
    }
    if (activeCoverHash === item.hash) return
    const targetHash = item.hash
    loadingCoverHash = targetHash
    activeCoverPixels = undefined
    coverTimer = setTimeout(() => {
      void fetchCover(targetHash).then((pixels) => {
        if (loadingCoverHash !== targetHash) return
        loadingCoverHash = undefined
        activeCoverHash = targetHash
        activeCoverPixels = pixels
        requestRedraw()
      })
    }, 80)
  }

  async function ensureCategoryLoaded(force = false) {
    const cat = currentCategory()
    if (!force && categoryCache.has(cat.id)) {
      categoryError = undefined
      loadingCategory = false
      const items = getFilteredItems()
      clampSelection(items)
      scheduleCoverFetch(items[state.selected])
      requestRedraw()
      return
    }
    if (cat.remotePath === undefined) return
    const targetId = cat.id
    loadingCategory = true
    categoryError = undefined
    requestRedraw()
    try {
      const page = await directory(cat.remotePath)
      const mapped: BrowseItem[] = page.files.map((file) => ({
        name: cleanCartName(file.name),
        hash: file.hash,
        lang: file.lang,
        localPath: localByHash.get(file.hash),
        remote: file,
      }))
      categoryCache.set(targetId, mapped)
      if (currentCategory().id !== targetId) return
      loadingCategory = false
      const items = getFilteredItems()
      clampSelection(items)
      scheduleCoverFetch(items[state.selected])
      requestRedraw()
    } catch (err) {
      if (currentCategory().id !== targetId) return
      loadingCategory = false
      categoryError =
        err instanceof Error ? err.message : 'Failed to load catalog'
      requestRedraw()
    }
  }

  function switchTab(delta: number) {
    state.tabIndex =
      (state.tabIndex + delta + CATEGORIES.length) % CATEGORIES.length
    state.selected = 0
    state.scroll = 0
    activeCoverHash = undefined
    activeCoverPixels = undefined
    void ensureCategoryLoaded()
  }

  function moveSelection(delta: number) {
    const items = getFilteredItems()
    if (items.length === 0) return
    state.selected = Math.max(
      0,
      Math.min(items.length - 1, state.selected + delta),
    )
    clampSelection(items)
    scheduleCoverFetch(items[state.selected])
  }

  const app = runApp({
    output: inline?.output,
    keys(key) {
      if (searching) {
        if (key.base === 'escape') {
          searching = false
          state.query = ''
          const items = getFilteredItems()
          clampSelection(items)
          scheduleCoverFetch(items[state.selected])
          return true
        }
        if (key.base === 'enter') {
          searching = false
          return true
        }
        if (key.base === 'backspace') {
          state.query = state.query.slice(0, -1)
          const items = getFilteredItems()
          clampSelection(items)
          scheduleCoverFetch(items[state.selected])
          return true
        }
        if (key.name === 'char' && key.text && !key.ctrl && !key.alt) {
          state.query += key.text
          const items = getFilteredItems()
          clampSelection(items)
          scheduleCoverFetch(items[state.selected])
          return true
        }
        return true
      }

      if (key.base === 'q' || key.base === 'escape') {
        app.stop()
        return true
      }
      if (key.base === '/') {
        searching = true
        return true
      }
      if (key.base === 'left' || (key.base === 'tab' && key.shift)) {
        switchTab(-1)
        return true
      }
      if (key.base === 'right' || key.base === 'tab') {
        switchTab(1)
        return true
      }
      if (key.base === 'up' || key.base === 'k') {
        moveSelection(-1)
        return true
      }
      if (key.base === 'down' || key.base === 'j') {
        moveSelection(1)
        return true
      }
      if (key.base === 'pageup') {
        moveSelection(-Math.max(1, listRows - 1))
        return true
      }
      if (key.base === 'pagedown') {
        moveSelection(Math.max(1, listRows - 1))
        return true
      }
      if (key.base === 'home') {
        moveSelection(-100000)
        return true
      }
      if (key.base === 'end') {
        moveSelection(100000)
        return true
      }
      if (key.base === 'r' && categoryError) {
        void ensureCategoryLoaded(true)
        return true
      }
      if (key.base === 'enter') {
        const items = getFilteredItems()
        const picked = items[state.selected]
        if (picked) {
          chosen = picked
          app.stop()
        }
        return true
      }
      return false
    },
    view(frame) {
      requestRedraw = frame.redraw
      inline?.begin()

      const borderStyle = frame.styles.style(frame.theme.border)
      const titleStyle = frame.styles.style(frame.theme.primary)
      const mutedStyle = frame.theme.muted
      const activeTabStyle: StyleInput = {
        fg: '#000000',
        bg: '#38bdf8',
        bold: true,
      }
      const selectedRowStyle: StyleInput = {
        fg: '#000000',
        bg: '#e2e8f0',
        bold: true,
      }

      const [header, body, footer] = split(frame.rect, 'rows', [3, -1, 1])

      // Top bar: category tabs + search indicator
      const headerInner = inset(
        drawBox(frame.cells, header, {
          border: 'rounded',
          style: borderStyle,
          title: ' TIC-80 ARCADE ',
          titleStyle,
        }),
        [0, 1],
      )
      let tabX = headerInner.x
      for (let i = 0; i < CATEGORIES.length; i++) {
        const label = ` ${CATEGORIES[i].label} `
        if (tabX + label.length > headerInner.x + headerInner.columns) break
        text(
          frame,
          tabX,
          headerInner.y,
          label,
          i === state.tabIndex ? activeTabStyle : mutedStyle,
          headerInner,
        )
        tabX += label.length + 1
      }
      const searchLabel = searching
        ? ` / ${state.query}▌`
        : state.query
          ? ` / ${state.query} `
          : ' / search '
      const searchX = headerInner.x + headerInner.columns - searchLabel.length
      if (searchX > tabX) {
        text(
          frame,
          searchX,
          headerInner.y,
          searchLabel,
          searching ? frame.theme.primary : mutedStyle,
          headerInner,
        )
      }

      // Main two-column split: list on left, cover preview + metadata on right
      const showPreview = body.columns >= 64
      const [listPane, previewPane] = showPreview
        ? split(
            body,
            'columns',
            [{ percent: 42, min: 28, max: 48 }, { grow: 1 }],
            1,
          )
        : [body, undefined]

      const items = getFilteredItems()
      const listInner = inset(
        drawBox(frame.cells, listPane, {
          border: 'rounded',
          style: borderStyle,
          title: ` ${currentCategory().label} (${items.length}) `,
          titleStyle,
        }),
        [0, 1],
      )
      listRows = Math.max(1, listInner.rows)
      clampSelection(items)

      if (loadingCategory) {
        text(
          frame,
          listInner.x,
          listInner.y,
          'Loading catalog...',
          mutedStyle,
          listInner,
        )
      } else if (categoryError) {
        text(
          frame,
          listInner.x,
          listInner.y,
          `Error: ${categoryError}`,
          frame.theme.destructive,
          listInner,
        )
        text(
          frame,
          listInner.x,
          listInner.y + 2,
          'Press r to retry',
          mutedStyle,
          listInner,
        )
      } else if (items.length === 0) {
        text(
          frame,
          listInner.x,
          listInner.y,
          state.query
            ? 'No matching cartridges'
            : currentCategory().id === 'library'
              ? 'No local cartridges yet. Switch to Featured or Games!'
              : 'Empty category',
          mutedStyle,
          listInner,
        )
      } else {
        for (let row = 0; row < listRows; row++) {
          const idx = state.scroll + row
          if (idx >= items.length) break
          const item = items[idx]
          const isSelected = idx === state.selected
          const cached = Boolean(item.localPath || localByHash.has(item.hash))
          const badge = cached ? ' ★' : ''
          const maxNameCols = Math.max(4, listInner.columns - 3 - badge.length)
          const clipped =
            item.name.length > maxNameCols
              ? `${item.name.slice(0, maxNameCols - 1)}…`
              : item.name
          const prefix = isSelected ? '▸ ' : '  '
          const line =
            (prefix + clipped).padEnd(listInner.columns - badge.length, ' ') +
            badge
          text(
            frame,
            listInner.x,
            listInner.y + row,
            line,
            isSelected ? selectedRowStyle : undefined,
            listInner,
          )
          if (cached && !isSelected) {
            text(
              frame,
              listInner.x + listInner.columns - 1,
              listInner.y + row,
              '★',
              frame.theme.success,
              listInner,
            )
          }
        }
      }

      // Right pane: cover image preview + cartridge details
      if (previewPane) {
        const selectedItem = items[state.selected]
        const previewInner = inset(
          drawBox(frame.cells, previewPane, {
            border: 'rounded',
            style: borderStyle,
            title: selectedItem
              ? ` ${selectedItem.name.slice(0, Math.max(10, previewPane.columns - 6))} `
              : ' Preview ',
            titleStyle,
          }),
          [0, 1],
        )

        if (!selectedItem) {
          text(
            frame,
            previewInner.x,
            previewInner.y,
            'Select a cartridge to preview',
            mutedStyle,
            previewInner,
          )
        } else {
          const xtermHint = isXtermJs() && useInline
          const infoRows = xtermHint ? 5 : 4
          const artArea: Rect = {
            x: previewInner.x,
            y: previewInner.y,
            columns: previewInner.columns,
            rows: Math.max(0, previewInner.rows - infoRows),
          }

          if (artArea.rows >= 2 && artArea.columns >= 8) {
            if (activeCoverPixels && activeCoverHash === selectedItem.hash) {
              const imgRect = fitRect(artArea, activeCoverPixels, frame)
              if (imgRect) {
                if (inline) {
                  inline.place(imgRect, activeCoverPixels)
                } else {
                  if (tuiImageSource !== activeCoverPixels) {
                    if (tuiImage) {
                      updateImage(
                        tuiImage,
                        activeCoverPixels.rgba,
                        activeCoverPixels.width,
                        activeCoverPixels.height,
                      )
                    } else {
                      tuiImage = createImage(
                        activeCoverPixels.rgba,
                        activeCoverPixels.width,
                        activeCoverPixels.height,
                      )
                    }
                    tuiImageSource = activeCoverPixels
                  }
                  const useKitty =
                    renderer !== 'blocks' &&
                    (frame.graphics || supportsKittyOverride())
                  drawImage(
                    useKitty !== frame.graphics
                      ? { ...frame, graphics: useKitty }
                      : frame,
                    imgRect,
                    tuiImage!,
                  )
                }
              }
            } else {
              const statusMsg =
                loadingCoverHash === selectedItem.hash
                  ? 'Loading cover...'
                  : 'No cover preview'
              const cx =
                artArea.x +
                Math.max(
                  0,
                  Math.floor((artArea.columns - statusMsg.length) / 2),
                )
              const cy = artArea.y + Math.floor(artArea.rows / 2)
              text(frame, cx, cy, statusMsg, mutedStyle, artArea)
            }
          }

          // Details footer inside preview pane
          const metaY =
            previewInner.y + Math.max(0, previewInner.rows - infoRows)
          const cached = Boolean(
            selectedItem.localPath || localByHash.has(selectedItem.hash),
          )
          text(
            frame,
            previewInner.x,
            metaY + 1,
            'Title',
            mutedStyle,
            previewInner,
          )
          text(
            frame,
            previewInner.x + 8,
            metaY + 1,
            selectedItem.name,
            frame.theme.heading,
            previewInner,
          )
          text(
            frame,
            previewInner.x,
            metaY + 2,
            'Status',
            mutedStyle,
            previewInner,
          )
          text(
            frame,
            previewInner.x + 8,
            metaY + 2,
            cached ? '● Cached locally' : '○ Download on play',
            cached ? frame.theme.success : mutedStyle,
            previewInner,
          )
          const extra = [
            selectedItem.lang ? `Lang: ${selectedItem.lang}` : undefined,
            `ID: ${selectedItem.hash.slice(0, 8)}`,
          ]
            .filter(Boolean)
            .join('   ')
          text(
            frame,
            previewInner.x,
            metaY + 3,
            extra,
            mutedStyle,
            previewInner,
          )
          if (xtermHint) {
            text(
              frame,
              previewInner.x,
              metaY + 4,
              'Blank? Enable terminal.integrated.enableImages or --renderer blocks',
              mutedStyle,
              previewInner,
            )
          }
        }
      }

      // Bottom shortcut bar
      drawHelp(
        frame,
        footer,
        searching
          ? [
              { keys: ['Type'], action: 'filter', description: 'filter' },
              { keys: ['Enter'], action: 'apply', description: 'apply' },
              { keys: ['Esc'], action: 'clear', description: 'clear' },
            ]
          : [
              { keys: ['↑↓'], action: 'move', description: 'move' },
              {
                keys: ['←→', 'Tab'],
                action: 'category',
                description: 'category',
              },
              { keys: ['/'], action: 'search', description: 'search' },
              { keys: ['Enter'], action: 'play', description: 'play' },
              { keys: ['q'], action: 'quit', description: 'quit' },
            ],
      )
    },
  })

  // Kick off initial category & cover fetch
  void ensureCategoryLoaded()

  try {
    await app.done()
  } finally {
    clearTimeout(coverTimer)
  }
  return chosen
}
