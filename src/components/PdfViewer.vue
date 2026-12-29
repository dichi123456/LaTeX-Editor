<script setup lang="ts">
import { inversePoint, visiblePages } from '../utils/pdfViewport'
import { useSyncTexStore } from '../stores/synctex'
import { ref, watch, onMounted, onUnmounted, nextTick, inject } from 'vue'
import { DEFAULT_COMPILE_MODE, useCompileStore } from '../stores/compile'
import type { CompileMode } from '../stores/compile'

const standalone = location.hash === '#pdf'
async function detach() {
  const path = compileStore.activePdfTab?.path
  if (!path) return
  try { syncTex.detached = await window.electronAPI.detachPdf(path, currentPage.value) }
  catch (e) { error.value = '无法打开独立预览。' + String(e) }
}
const compileStore = useCompileStore()
const compileDoc = inject<(mode?: CompileMode) => Promise<void>>('compileDoc', async () => {})

// 编译模式（记住上次选择）— 三种方式始终保留在右侧下拉里；左侧不再放三角
const showCompileMenu = ref(false)
const compileMode = ref<CompileMode>(DEFAULT_COMPILE_MODE)
const MODE_LABELS: Record<CompileMode, string> = {
  auto: '自动编译',
  quick: '快速编译',
  full: '完整编译',
  clean: '从头编译'
}

function runCompile(mode: CompileMode) {
  compileMode.value = mode
  showCompileMenu.value = false
  compileDoc(mode)
}

function compileWithCurrent() {
  if (compileStore.isCompiling) return
  compileDoc(compileMode.value)
}

function toggleCompileMenu() {
  showCompileMenu.value = !showCompileMenu.value
}
function closeCompileMenu(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (!target.closest('.compile-dropdown')) {
    showCompileMenu.value = false
  }
}

// PDF 渲染状态
const containerRef = ref<HTMLElement | null>(null)
const pagesRef = ref<HTMLElement | null>(null)
const currentPage = ref(1)
const totalPages = ref(0)
const scale = ref(1.15)
const fitMode = ref<'width' | 'page' | 'custom'>('width')
const rotation = ref(0)
const loading = ref(false)
const error = ref('')
const hasPdf = ref(false)

// 大纲导航
interface PdfOutlineItem {
  title: string
  page: number | null
  children: PdfOutlineItem[]
}
const outline = ref<PdfOutlineItem[]>([])
const showOutline = ref(false)

// 页码跳转输入
const pageInput = ref<string>('')

let pdfDoc: any = null
let pageCanvases: HTMLCanvasElement[] = []
let pageTextLayers: HTMLElement[] = []
let loadGen = 0
let scrollFrame = 0
const resident = new Set<number>()
const renderedPages = new Map<number, {
  cleanup(): void
  getViewport(params: { scale: number; rotation: number }): { width: number; height: number }
}>()
// 渲染代数：缩放/加载变化时作废未完成任务，避免并发渲染发黑
let renderGen = 0
const renderTasks = new Map<number, any>()
const textRendered = new Set<number>()
let pdfjs: any = null
// 当前已加载的 PDF 路径（用于避免重复加载）
let loadedPath: string | null = null

async function loadPdfjs() {
  if (pdfjs) return pdfjs
  try {
    const pdfjsLib = await import('pdfjs-dist')
    const workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc
    pdfjs = pdfjsLib
    return pdfjs
  } catch (err) {
    console.error('加载 PDF.js 失败:', err)
    error.value = 'PDF.js 加载失败'
    return null
  }
}

async function loadPdf(path: string) {
  if (!path) return
  const request = ++loadGen
  const same = loadedPath === path
  loading.value = !same
  error.value = ''
  try {
    const lib = await loadPdfjs()
    if (!lib) throw new Error('PDF.js 加载失败')
    const data = await window.electronAPI.readPdf(path)
    if (request !== loadGen) return
    if (!data) throw new Error('文件不可读取')
    const doc = await lib.getDocument({ data, isEvalSupported: false }).promise
    if (request !== loadGen) { void doc.destroy(); return }
    const previous = pdfDoc
    pdfDoc = doc
    totalPages.value = doc.numPages
    hasPdf.value = true
    if (!same) {
      rotation.value = 0
      currentPage.value = 1
      pagesRef.value?.replaceChildren()
    }
    loadedPath = path
    loading.value = false
    await nextTick()
    if (request !== loadGen) { void previous?.destroy(); return }
    try { await renderAllPages() } finally { void previous?.destroy() }
    if (request !== loadGen) return
    await loadOutline()
    if (containerRef.value) {
      lastW = containerRef.value.clientWidth
      lastH = containerRef.value.clientHeight
    }
    updateViewport()
  } catch (err: any) {
    if (request !== loadGen) return
    console.error('[PdfViewer] loadPdf error:', err)
    error.value = `无法加载 PDF：${err?.message || err}`
  } finally {
    if (request === loadGen) loading.value = false
  }
}

async function renderAllPages() {
  if (!pdfDoc) return
  for (let i = 0; i < 40 && !pagesRef.value; i++) {
    await new Promise((r) => setTimeout(r, 50))
  }
  const container = pagesRef.value
  if (!container) return

  const gen = ++renderGen
  cancelAllRenders()

  // 先按适配模式算好 scale，再只渲染一遍，避免二次全量重绘导致发黑/卡顿
  if (fitMode.value === 'width' || fitMode.value === 'page') {
    await computeFitScale()
  }
  if (gen !== renderGen) return

  const first = await pdfDoc.getPage(1)
  if (gen !== renderGen) return
  const size = first.getViewport({ scale: scale.value, rotation: rotation.value })
  const root = containerRef.value!
  const anchor = container.children[Math.min(currentPage.value, totalPages.value) - 1] as HTMLElement
  const fraction = anchor ? (root.getBoundingClientRect().top - anchor.getBoundingClientRect().top) / Math.max(1, anchor.clientHeight) : 0
  while (container.children.length > totalPages.value) container.lastElementChild?.remove()
  pageCanvases = []
  pageTextLayers = []
  for (let i = 1; i <= totalPages.value; i++) {
    let wrapper = container.children[i - 1] as HTMLElement
    if (!wrapper) {
      wrapper = document.createElement('div')
      wrapper.className = 'pdf-page-wrapper'
      wrapper.dataset.page = String(i)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 0
      canvas.className = 'pdf-page-canvas'
      const layer = document.createElement('div')
      layer.className = 'textLayer'
      wrapper.append(canvas, layer)
      container.appendChild(wrapper)
    }
    wrapper.style.width = Math.floor(size.width) + 'px'
    wrapper.style.height = Math.floor(size.height) + 'px'
    pageCanvases.push(wrapper.firstElementChild as HTMLCanvasElement)
    pageTextLayers.push(wrapper.children[1] as HTMLElement)
  }
  // 在首屏绘制之前恢复页码，避免平滑滚动与分栏宽度变化相互打断。
  if (syncTex.initialPage) {
    const index = Math.min(syncTex.initialPage, totalPages.value) - 1
    const wrapper = container.children[index] as HTMLElement
    root.scrollTo({ top: wrapper.offsetTop - 12, behavior: 'instant' })
    syncTex.initialPage = 0
  } else if (anchor) root.scrollTop += anchor.getBoundingClientRect().top - root.getBoundingClientRect().top + fraction * anchor.clientHeight
  else root.scrollTop = 0
  updateViewport()
}

function discardPage(n: number) {
  resident.delete(n)
  renderedPages.get(n)?.cleanup()
  renderedPages.delete(n)
  renderTasks.get(n)?.cancel()
  renderTasks.delete(n)
  textLayerInstances.get(n)?.cancel()
  textLayerInstances.delete(n)
  textLayerPending.delete(n)
  textRendered.delete(n)
  const canvas = pageCanvases[n - 1]
  if (canvas) {
    canvas.width = canvas.height = 0
    canvas.parentElement?.classList.remove('is-ready')
    pageTextLayers[n - 1].replaceChildren()
  }
}

function updateViewport() {
  const root = containerRef.value
  const pages = pagesRef.value?.children
  if (!root || !pages?.length || !pdfDoc || !root.clientHeight) return
  const rect = root.getBoundingClientRect()
  const { startPage, endPage, current } = visiblePages(pages, rect)
  for (const n of resident) if (n < startPage || n > endPage) discardPage(n)
  currentPage.value = current
  pageInput.value = String(current)
  for (let n = startPage; n <= endPage; n++) {
    if (resident.has(n)) continue
    resident.add(n)
    void renderPageToCanvas(n)
  }
}

function trackScroll() {
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; updateViewport() })
}

function cancelAllRenders() {
  for (const task of renderTasks.values()) {
    try { task?.cancel?.() } catch { /* ignore */ }
  }
  renderTasks.clear()
  for (const layer of textLayerInstances.values()) layer.cancel?.()
  textLayerInstances.clear()
  textLayerPending.clear()
  textRendered.clear()
  for (const page of renderedPages.values()) page.cleanup()
  renderedPages.clear()
  resident.clear()
}

/** 按当前容器尺寸计算适配缩放（不触发重绘） */
async function computeFitScale() {
  if (!pdfDoc || !containerRef.value) return
  try {
    const page = await pdfDoc.getPage(1)
    const unscaled = page.getViewport({ scale: 1, rotation: rotation.value })
    if (fitMode.value === 'width') {
      const avail = containerRef.value.clientWidth - 24
      if (avail > 0) scale.value = avail / unscaled.width
    } else if (fitMode.value === 'page') {
      const availW = containerRef.value.clientWidth - 24
      const availH = containerRef.value.clientHeight - 24
      if (availW > 0 && availH > 0) {
        scale.value = Math.min(availW / unscaled.width, availH / unscaled.height)
      }
    }
  } catch { /* ignore */ }
}

/** 渲染文字选中层 — 全局 CSS 保证透明；默认 pointer-events:none 避免干扰显示 */
const textLayerPending = new Map<number, Promise<void>>()
const textLayerInstances = new Map<number, any>()

async function renderTextLayer(pageNum: number) {
  if (textRendered.has(pageNum)) return
  const existing = textLayerPending.get(pageNum)
  if (existing) return existing

  const task = (async () => {
    const textLayerDiv = pageTextLayers[pageNum - 1]
    const canvas = pageCanvases[pageNum - 1]
    if (!pdfDoc || !textLayerDiv || !canvas) return
    const gen = renderGen
    const lib = await loadPdfjs()
    if (!lib?.TextLayer || gen !== renderGen || !pdfDoc) return
    try {
      // 先关掉上一实例，避免叠字
      const prevLayer = textLayerInstances.get(pageNum)
      if (prevLayer) {
        try { prevLayer.cancel?.() } catch { /* ignore */ }
        textLayerInstances.delete(pageNum)
      }
      const page = await pdfDoc.getPage(pageNum)
      if (gen !== renderGen || canvas !== pageCanvases[pageNum - 1] || !resident.has(pageNum)) return
      const cssW = canvas.clientWidth || parseFloat(canvas.style.width) || 0
      const cssH = canvas.clientHeight || parseFloat(canvas.style.height) || 0
      if (cssW < 2 || cssH < 2) return
      const viewport = page.getViewport({ scale: scale.value, rotation: rotation.value })
      textLayerDiv.innerHTML = ''
      textLayerDiv.style.width = `${cssW}px`
      textLayerDiv.style.height = `${cssH}px`
      textLayerDiv.style.setProperty('--scale-factor', String(viewport.scale))
      textLayerDiv.classList.remove('enabled')
      const source = page.streamTextContent
        ? page.streamTextContent()
        : await page.getTextContent()
      const layer = new lib.TextLayer({
        textContentSource: source,
        container: textLayerDiv,
        viewport
      })
      textLayerInstances.set(pageNum, layer)
      await layer.render()
      if (gen !== renderGen || canvas !== pageCanvases[pageNum - 1] || !resident.has(pageNum)) {
        textLayerDiv.innerHTML = ''
        return
      }
      textRendered.add(pageNum)
    } catch {
      if (gen === renderGen) {
        textLayerDiv.innerHTML = ''
        textRendered.delete(pageNum)
      }
    } finally {
      if (gen === renderGen && canvas === pageCanvases[pageNum - 1]) textLayerPending.delete(pageNum)
    }
  })()

  textLayerPending.set(pageNum, task)
  return task
}

async function renderPageToCanvas(pageNum: number, gen: number = renderGen) {
  if (!pdfDoc) return
  const old = pageCanvases[pageNum - 1]
  if (!old) return
  const canvas = document.createElement('canvas')
  canvas.className = 'pdf-page-canvas'
  try {
    const page = await pdfDoc.getPage(pageNum)
    if (gen !== renderGen || !resident.has(pageNum) || renderTasks.has(pageNum) || pageCanvases[pageNum - 1] !== old) return
    const cssViewport = page.getViewport({ scale: scale.value, rotation: rotation.value })
    renderedPages.set(pageNum, page)
    const distance = Math.abs(pageNum - currentPage.value)
    const pixelLimit = distance >= 2 ? 1_200_000 : 4_000_000
    const outputScale = Math.min(Math.max(window.devicePixelRatio || 1, 1.2), 2, Math.sqrt(pixelLimit / (cssViewport.width * cssViewport.height)))
    // 用「渲染视口」直接吃掉 HiDPI，避免 transform 与 css 尺寸不一致导致空白页
    const renderViewport = page.getViewport({ scale: scale.value * outputScale, rotation: rotation.value })
    const cssW = Math.max(1, Math.floor(cssViewport.width))
    const cssH = Math.max(1, Math.floor(cssViewport.height))
    canvas.width = Math.max(1, Math.floor(renderViewport.width))
    canvas.height = Math.max(1, Math.floor(renderViewport.height))
    canvas.style.width = `${cssW}px`
    canvas.style.height = `${cssH}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const task = page.render({
      canvasContext: ctx,
      viewport: renderViewport,
      background: '#ffffff'
    })
    renderTasks.set(pageNum, task)
    await task.promise
    if (gen !== renderGen || renderTasks.get(pageNum) !== task) return
    renderTasks.delete(pageNum)
    const wrapper = old.parentElement!
    wrapper.style.width = canvas.style.width
    wrapper.style.height = canvas.style.height
    old.replaceWith(canvas)
    old.width = old.height = 0
    pageCanvases[pageNum - 1] = canvas
    wrapper.classList.add('is-ready')
    const layer = document.createElement('div')
    layer.className = 'textLayer'
    pageTextLayers[pageNum - 1].replaceWith(layer)
    pageTextLayers[pageNum - 1] = layer
    void renderTextLayer(pageNum)
  } catch (err: any) {
    if (gen !== renderGen || err?.name === 'RenderingCancelledException') return
    renderTasks.delete(pageNum)
    console.warn(`渲染第 ${pageNum} 页失败`, err)
  }
}

async function fitWidth() {
  if (!pdfDoc || !containerRef.value) return
  fitMode.value = 'width'
  await rerenderAll()
}

async function fitPage() {
  if (!pdfDoc || !containerRef.value) return
  fitMode.value = 'page'
  await rerenderAll()
}

function zoomIn() { fitMode.value = 'custom'; scale.value = Math.min(4, scale.value + 0.15); void rerenderAll() }
function zoomOut() { fitMode.value = 'custom'; scale.value = Math.max(0.3, scale.value - 0.15); void rerenderAll() }
const rerenderAll = renderAllPages

/** 当前适配模式下重算缩放（窗口/面板尺寸变化时调用） */
async function applyFitMode() {
  if (!pdfDoc || !hasPdf.value || !containerRef.value) return
  if (fitMode.value === 'width') await fitWidth()
  else if (fitMode.value === 'page') await fitPage()
  // custom：保持用户手动缩放比例，不强制改
}

// 容器尺寸变化（窗口最大化/缩小、分栏拖动、侧栏显隐）→ 自适应重排
let resizeObserver: ResizeObserver | null = null
let resizeTimer: ReturnType<typeof setTimeout> | null = null
let lastW = 0
let lastH = 0

function onContainerResize() {
  const el = containerRef.value
  if (!el || !hasPdf.value || !pdfDoc) return
  const w = el.clientWidth
  const h = el.clientHeight
  if (w < 1 || h < 1) return
  if (Math.abs(w - lastW) < 4 && Math.abs(h - lastH) < 4) return
  lastW = w
  lastH = h
  if (resizeTimer) clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    void applyFitMode().then(() => updateViewport())
  }, 180)
}

function bindResizeWatch() {
  resizeObserver?.disconnect()
  if (!containerRef.value) return
  lastW = containerRef.value.clientWidth
  lastH = containerRef.value.clientHeight
  resizeObserver = new ResizeObserver(() => onContainerResize())
  resizeObserver.observe(containerRef.value)
  window.addEventListener('resize', onContainerResize)
}

function unbindResizeWatch() {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (resizeTimer) {
    clearTimeout(resizeTimer)
    resizeTimer = null
  }
  window.removeEventListener('resize', onContainerResize)
}

function rotateLeft() {
  rotation.value = (rotation.value - 90 + 360) % 360
  rerenderAll()
}
function rotateRight() {
  rotation.value = (rotation.value + 90) % 360
  rerenderAll()
}

// 页码跳转
function goToPageInput() {
  const n = parseInt(pageInput.value, 10)
  if (n >= 1 && n <= totalPages.value) {
    scrollToPage(n)
  } else {
    pageInput.value = String(currentPage.value)
  }
}

// ===== PDF 大纲（目录）=====
async function loadOutline() {
  outline.value = []
  if (!pdfDoc) return
  try {
    const raw = await pdfDoc.getOutline()
    if (!raw || raw.length === 0) return

    const resolveDest = async (dest: any): Promise<number | null> => {
      try {
        let d = dest
        if (typeof d === 'string') d = await pdfDoc.getDestination(d)
        if (!Array.isArray(d) || !d[0]) return null
        const idx = await pdfDoc.getPageIndex(d[0])
        return idx + 1
      } catch {
        return null
      }
    }

    const build = async (items: any[], depth = 0): Promise<PdfOutlineItem[]> => {
      if (depth > 6) return []
      const result: PdfOutlineItem[] = []
      for (const item of items) {
        const page = await resolveDest(item.dest)
        const children = item.items ? await build(item.items, depth + 1) : []
        result.push({ title: item.title?.trim() || '(无标题)', page, children })
      }
      return result
    }

    outline.value = await build(raw)
  } catch (err) {
    console.warn('加载 PDF 大纲失败:', err)
  }
}

function outlineClick(item: PdfOutlineItem) {
  if (item.page) scrollToPage(item.page)
}

function scrollToPage(pageNum: number) {
  if (!pagesRef.value || !containerRef.value) return
  const wrapper = pagesRef.value.querySelector(`[data-page="${pageNum}"]`) as HTMLElement
  if (wrapper) {
    containerRef.value.scrollTo({ top: wrapper.offsetTop - 12, behavior: 'smooth' })
    currentPage.value = pageNum
    pageInput.value = String(pageNum)
  }
}

function prevPage() { if (currentPage.value > 1) scrollToPage(currentPage.value - 1) }
function nextPage() { if (currentPage.value < totalPages.value) scrollToPage(currentPage.value + 1) }

function closeWindow() { window.close() }
function openExternal() {
  const tab = compileStore.activePdfTab
  if (tab) window.electronAPI.openPdfExternal(tab.path)
}

async function exportPdf() {
  const tab = compileStore.activePdfTab
  if (tab) await window.electronAPI.exportPdf(tab.path)
}

// SyncTeX
const syncTex = useSyncTexStore()
if (standalone) watch(currentPage, page => {
  if (loadedPath) window.electronAPI.pdfRelay({ kind: 'position', path: loadedPath, page })
})
watch(() => syncTex.target, detail => {
  if (detail?.page) {
    currentPage.value = detail.page
    const root = containerRef.value
    const wrapper = pageCanvases[detail.page - 1]?.parentElement
    if (!root || !wrapper || detail.x == null || detail.y == null) return scrollToPage(detail.page)
    let x = detail.x * scale.value, y = detail.y * scale.value
    const rot = (rotation.value % 360 + 360) % 360
    if (rot === 90) [x, y] = [wrapper.clientWidth - y, x]
    if (rot === 180) [x, y] = [wrapper.clientWidth - x, wrapper.clientHeight - y]
    if (rot === 270) [x, y] = [y, wrapper.clientHeight - x]
    const r = wrapper.getBoundingClientRect()
    const box = root.getBoundingClientRect()
    root.scrollBy(r.left - box.left + x - root.clientWidth / 2, r.top - box.top + y - root.clientHeight / 2)
    updateViewport()
    const mark = document.createElement('div')
    mark.style.cssText = `position:absolute;pointer-events:none;z-index:3;left:${Math.max(0, x-10)}px;top:${y-15}px;width:112px;height:24px;background:#ffc40065;border:2px solid #ed9a00;border-radius:4px`
    wrapper.append(mark)
    mark.animate([{ opacity: 1, offset: 0.5 }, { opacity: 0 }], 2000).onfinish = () => mark.remove()
  }
})

let inverseTimer: ReturnType<typeof setTimeout> | undefined
function cancelPendingClick() {
  clearTimeout(inverseTimer)
  inverseTimer = undefined
}

function onContainerClick(e: MouseEvent) {
  cancelPendingClick()
  if (e.button !== 0 || e.shiftKey || e.altKey || e.detail > 1 || !(e.target instanceof Element)) return
  const wrapper = e.target.closest<HTMLElement>('.pdf-page-wrapper.is-ready')
  if (!wrapper || !loadedPath) return
  const path = loadedPath
  const page = Number(wrapper.dataset.page)
  const canvas = pageCanvases[page - 1]
  const base = renderedPages.get(page)?.getViewport({ scale: 1, rotation: 0 })
  if (!canvas || !base) return
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const u = (e.clientX - rect.left) / rect.width
  const v = (e.clientY - rect.top) / rect.height
  if (u < 0 || u > 1 || v < 0 || v > 1) return
  const { x, y } = inversePoint(u, v, base.width, base.height, rotation.value)
  const jump = () => {
    // 点击时已得到 PDF 坐标，分栏重排替换画布后仍然有效。
    if (path !== compileStore.activePdfTab?.path || loadedPath !== path) return
    if (standalone) window.electronAPI.pdfRelay({ kind: 'inverse', path, page, x, y })
    else void syncTex.backward(page, x, y)
  }
  if (e.ctrlKey || e.metaKey) return jump()
  // 给双击选词留出时间，拖选文字时保留 PDF 焦点。
  const selecting = () => {
    const selection = window.getSelection()
    return selection && !selection.isCollapsed && pagesRef.value?.contains(selection.anchorNode)
  }
  if (selecting()) return
  inverseTimer = setTimeout(() => {
    if (!selecting()) jump()
  }, 300)
}

function onWheel(e: WheelEvent) {
  if (!e.ctrlKey && !e.metaKey) return
  e.preventDefault()
  e.stopPropagation()
  if (e.deltaY < 0) zoomIn(); else zoomOut()
}

// PDF 标签拖拽
const dragPdfId = ref<string | null>(null)
const dropPdfTargetId = ref<string | null>(null)

function onPdfDragStart(e: DragEvent, id: string) {
  dragPdfId.value = id
  e.dataTransfer?.setData('text/plain', id)
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function onPdfDragOver(e: DragEvent, id: string) {
  e.preventDefault()
  if (dragPdfId.value && dragPdfId.value !== id) {
    dropPdfTargetId.value = id
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  }
}
function onPdfDrop(e: DragEvent, targetId: string) {
  e.preventDefault()
  if (dragPdfId.value && dragPdfId.value !== targetId) {
    compileStore.movePdfTab(dragPdfId.value, targetId)
  }
  dragPdfId.value = null
  dropPdfTargetId.value = null
}
function onPdfDragEnd() {
  dragPdfId.value = null
  dropPdfTargetId.value = null
}

// ===== 标签页联动 =====
// 将同一次编译的标签切换和刷新合并成一次加载。
watch(
  [() => compileStore.activePdfTabId, () => compileStore.pdfReloadToken],
  () => {
    const tab = compileStore.activePdfTab
    if (tab) {
      void loadPdf(tab.path)
    } else {
      releasePreview()
      hasPdf.value = false
      error.value = ''
      loadedPath = null
      pagesRef.value?.replaceChildren()
    }
  }
)

onMounted(() => {
  document.addEventListener('click', closeCompileMenu)
  bindResizeWatch()
  // 从起始页直接打开 PDF 时，标签在预览组件挂载前已经选中。
  const tab = compileStore.activePdfTab
  if (tab) void loadPdf(tab.path)
})

function releasePreview() {
  cancelPendingClick()
  loadGen++
  renderGen++
  loading.value = false
  cancelAnimationFrame(scrollFrame)
  scrollFrame = 0
  cancelAllRenders()
  void pdfDoc?.destroy()
  pdfDoc = null
  for (const canvas of pageCanvases) canvas.width = canvas.height = 0
  pageCanvases = []
  pageTextLayers = []
}

onUnmounted(() => {
  document.removeEventListener('click', closeCompileMenu)
  unbindResizeWatch()
  releasePreview()
})
</script>

<template>
  <div class="pdf-viewer">
    <!-- PDF 标签栏（始终显示以与编辑器标签对齐） -->
    <div v-if="!standalone" class="pdf-tabs-bar">
      <template v-if="compileStore.pdfTabs.length > 0">
        <div
          v-for="tab in compileStore.pdfTabs"
          :key="tab.id"
          class="pdf-tab"
          :class="{
            active: compileStore.activePdfTabId === tab.id,
            dragging: dragPdfId === tab.id,
            'drop-target': dropPdfTargetId === tab.id
          }"
          draggable="true"
          @click="compileStore.activatePdfTab(tab.id)"
          @dragstart="onPdfDragStart($event, tab.id)"
          @dragover="onPdfDragOver($event, tab.id)"
          @drop="onPdfDrop($event, tab.id)"
          @dragend="onPdfDragEnd"
          :title="tab.path"
        >
          <span class="pdf-tab-name">{{ tab.name }}</span>
          <button class="pdf-tab-close" @click.stop="compileStore.closePdfTab(tab.id)">✕</button>
        </div>
      </template>
      <span v-else class="pdf-tabs-placeholder">PDF 预览</span>
    </div>

    <!-- PDF 工具栏按实际行数占位 -->
    <div class="pdf-stage">
      <div class="pdf-toolbar glass-toolbar">
      <!-- 编译：固定 75% 编译 + 25% 下拉三角；进度不改按钮文案 -->
      <div v-if="!standalone" class="compile-dropdown">
        <button
          class="compile-main-btn"
          :disabled="compileStore.isCompiling"
          :title="compileStore.isCompiling
            ? (compileStore.compileProgress || '编译中…')
            : `编译 · ${MODE_LABELS[compileMode]}`"
          @click.stop="compileWithCurrent"
        >
          <span v-if="compileStore.isCompiling" class="compile-spin" aria-hidden="true"></span>
          <span v-else class="compile-label">编译</span>
        </button>
        <button
          class="compile-arrow-btn"
          :disabled="compileStore.isCompiling"
          :title="`编译模式：${MODE_LABELS[compileMode]}`"
          aria-label="选择编译模式"
          @click.stop="toggleCompileMenu"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2 3.5 L5 6.5 L8 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <div v-if="showCompileMenu" class="compile-menu">
          <button class="menu-item" @click="runCompile('quick')">
            <span class="menu-check">{{ compileMode === 'quick' ? '✓' : '' }}</span>
            <span class="menu-label">快速编译</span>
          </button>
          <div class="menu-divider"></div>
          <button class="menu-item" @click="runCompile('full')">
            <span class="menu-check">{{ compileMode === 'full' ? '✓' : '' }}</span>
            <span class="menu-label">完整编译</span>
          </button>
          <div class="menu-divider"></div>
          <button class="menu-item" @click="runCompile('clean')">
            <span class="menu-check">{{ compileMode === 'clean' ? '✓' : '' }}</span>
            <span class="menu-label">从头编译</span>
          </button>
        </div>
      </div>

      <span class="toolbar-sep"></span>

      <!-- 大纲 -->
      <button
        class="pdf-tool-btn"
        :class="{ active: showOutline }"
        title="PDF 目录 / 大纲"
        :disabled="!hasPdf || outline.length === 0"
        @click="showOutline = !showOutline"
      >目录</button>

      <span class="toolbar-sep"></span>

      <div class="pdf-toolbar-group">
        <button title="上一页" @click="prevPage" :disabled="currentPage <= 1 || !hasPdf">↑</button>
        <input
          class="page-input"
          type="text"
          inputmode="numeric"
          v-model="pageInput"
          :disabled="!hasPdf"
          title="输入页码后回车跳转"
          @keyup.enter="goToPageInput"
          @blur="goToPageInput"
        />
        <span class="page-total">/ {{ hasPdf ? totalPages : '—' }}</span>
        <button title="下一页" @click="nextPage" :disabled="currentPage >= totalPages || !hasPdf">↓</button>
      </div>
      <div class="pdf-toolbar-group">
        <button title="缩小 (Ctrl+滚轮)" @click="zoomOut" :disabled="!hasPdf">−</button>
        <span class="zoom-info">{{ Math.round(scale * 100) }}%</span>
        <button title="放大 (Ctrl+滚轮)" @click="zoomIn" :disabled="!hasPdf">+</button>
        <button title="适应宽度" :class="{ active: fitMode === 'width' }" @click="fitWidth" :disabled="!hasPdf">宽</button>
        <button title="适应页面" :class="{ active: fitMode === 'page' }" @click="fitPage" :disabled="!hasPdf">页</button>
      </div>
      <div class="pdf-toolbar-group">
        <button title="逆时针旋转 90°" @click="rotateLeft" :disabled="!hasPdf">↺</button>
        <button title="顺时针旋转 90°" @click="rotateRight" :disabled="!hasPdf">↻</button>
      </div>
      <div class="pdf-toolbar-group">
        <button v-if="!standalone" title="在副屏或独立窗口预览 PDF" @click="detach" :disabled="!hasPdf">独立窗口</button>
        <button v-else title="返回主窗口" @click="closeWindow">停靠</button>
        <button title="外部打开"  @click="openExternal" :disabled="!hasPdf">外部</button>
        <button title="导出 PDF" @click="exportPdf" :disabled="!hasPdf">导出</button>
      </div>
    </div>

    <!-- 主体：大纲侧栏 + PDF 内容 -->
    <div class="pdf-main">
      <!-- 大纲侧栏 -->
      <aside v-if="showOutline && outline.length > 0" class="pdf-outline-panel">
        <div class="outline-header">目录</div>
        <div class="outline-tree">
          <template v-for="(item, idx) in outline" :key="idx">
            <button
              class="outline-row"
              :class="`depth-${Math.min(item.children.length ? 0 : 1, 2)}`"
              :title="item.page ? `第 ${item.page} 页` : '无页码'"
              @click="outlineClick(item)"
            >
              <span class="outline-label truncate">{{ item.title }}</span>
              <span v-if="item.page" class="outline-page">{{ item.page }}</span>
            </button>
            <template v-if="item.children.length">
              <button
                v-for="(c, ci) in item.children"
                :key="`${idx}-${ci}`"
                class="outline-row depth-1"
                :title="c.page ? `第 ${c.page} 页` : '无页码'"
                @click="outlineClick(c)"
              >
                <span class="outline-label truncate">{{ c.title }}</span>
                <span v-if="c.page" class="outline-page">{{ c.page }}</span>
              </button>
              <template v-if="item.children.some((gc) => gc.children.length)">
                <button
                  v-for="(gc, gci) in item.children.flatMap((c) => c.children)"
                  :key="`${idx}-g${gci}`"
                  class="outline-row depth-2"
                  :title="gc.page ? `第 ${gc.page} 页` : '无页码'"
                  @click="outlineClick(gc)"
                >
                  <span class="outline-label truncate">{{ gc.title }}</span>
                  <span v-if="gc.page" class="outline-page">{{ gc.page }}</span>
                </button>
              </template>
            </template>
          </template>
        </div>
      </aside>

      <!-- PDF 内容区 -->
      <div ref="containerRef" class="pdf-scroll-container" @pointerdown="cancelPendingClick" @click="onContainerClick" @scroll.passive="trackScroll" @wheel="onWheel">
        <div v-if="loading" class="pdf-status">正在加载 PDF…</div>
        <div v-else-if="error" class="pdf-status error">{{ error }}</div>
        <div v-else-if="!hasPdf" class="pdf-status empty">
          <p>尚未编译生成 PDF</p>
          <p class="hint">点击上方「编译」按钮生成预览</p>
        </div>
        <div ref="pagesRef" class="pdf-pages"></div>
      </div>
    </div>
    </div><!-- /.pdf-stage -->
  </div>
</template>

<style scoped>
.pdf-viewer {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-tertiary);
}

/* PDF 标签栏 */
.pdf-tabs-bar {
  display: flex;
  height: var(--tab-height);
  background: transparent;
  flex-shrink: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
  position: relative;
}
.pdf-tabs-bar::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 10px;
  right: 10px;
  height: 1px;
  background: var(--border);
}
.pdf-tabs-bar::-webkit-scrollbar { height: 3px; }
.pdf-tab {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 10px;
  height: 100%;
  border-right: 1px solid var(--border);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-secondary);
  max-width: 180px;
  min-width: 60px;
  flex-shrink: 0;
  transition: background 0.1s, color 0.1s, opacity 0.15s;
}
.pdf-tab:hover { background: var(--bg-hover); color: var(--text-primary); }
.pdf-tab.active {
  background: var(--bg-primary);
  color: var(--text-primary);
  border-bottom: 2px solid var(--accent);
  font-weight: 500;
}
.pdf-tab.dragging { opacity: 0.4; }
.pdf-tab.drop-target { border-left: 2px solid var(--accent); }
.pdf-tab-name {
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pdf-tab-close {
  font-size: 10px;
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  color: var(--text-tertiary);
  border-radius: 3px;
  flex-shrink: 0;
  opacity: 0;
  transition: opacity 0.1s;
}
.pdf-tab:hover .pdf-tab-close { opacity: 1; }
.pdf-tab-close:hover { background: var(--bg-active); color: var(--error); }
.pdf-tabs-placeholder {
  display: flex;
  align-items: center;
  padding: 0 12px;
  font-size: 12px;
  color: var(--text-tertiary);
  height: 100%;
}

/* PDF 舞台：工具栏与滚动区纵向排列 */
.pdf-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* 保留毛玻璃效果，窄窗换行时工具栏也不遮挡正文。 */
.pdf-toolbar.glass-toolbar {
  position: relative;
  inset: auto;
  margin: 8px 10px 0;
  flex-wrap: wrap;
  overflow: visible;
}
.toolbar-sep {
  width: 1px;
  height: 16px;
  background: var(--border);
  margin: 0 2px;
  opacity: 0.7;
}

/* 编译：固定总宽；严格 75% 编译 + 25% 下拉三角（覆盖 .pdf-toolbar button 的 min-width） */
.compile-dropdown {
  position: relative;
  flex-shrink: 0;
  display: flex;
  width: 72px;
  min-width: 72px;
  max-width: 72px;
  height: 26px;
}
.compile-dropdown > .compile-main-btn,
.compile-dropdown > .compile-arrow-btn {
  min-width: 0 !important;
  max-width: none;
  height: 100% !important;
  padding: 0 !important;
  margin: 0;
  box-sizing: border-box;
  overflow: hidden;
  background: rgba(37, 99, 235, 0.8);
  color: #fff;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 0;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background var(--dur-fast, 140ms) var(--ease-soft, ease),
    border-color var(--dur-fast, 140ms) var(--ease-soft, ease),
    opacity var(--dur-fast, 140ms) var(--ease-soft, ease);
  white-space: nowrap;
  flex: none;
}
.compile-dropdown > .compile-main-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 75%;
  border-right: none;
  border-radius: var(--radius-sm) 0 0 var(--radius-sm);
}
.compile-dropdown > .compile-arrow-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 25%;
  border-left: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  font-size: 0;
  line-height: 0;
}
.compile-main-btn .compile-label {
  display: inline-block;
  text-align: center;
  white-space: nowrap;
  line-height: 1;
}
.compile-main-btn:hover:not(:disabled),
.compile-arrow-btn:hover:not(:disabled) {
  background: rgba(37, 99, 235, 0.8);
  border-color: rgba(255, 255, 255, 0.28);
}
.compile-main-btn:disabled,
.compile-arrow-btn:disabled { opacity: 0.65; cursor: not-allowed; }
.compile-arrow-btn svg {
  display: block;
  flex-shrink: 0;
  width: 10px;
  height: 10px;
  pointer-events: none;
}
/* 编译中：圆环扫光，居中于 3/4 区域 */
.compile-spin {
  position: relative;
  display: block;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.22);
  box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.18);
}
.compile-spin::before {
  content: '';
  position: absolute;
  inset: -1.5px;
  border-radius: 50%;
  background: conic-gradient(
    from 0deg,
    transparent 0deg,
    transparent 40deg,
    #fff 100deg,
    #fff 180deg,
    transparent 200deg,
    transparent 360deg
  );
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2.5px), #000 calc(100% - 2.4px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 2.5px), #000 calc(100% - 2.4px));
  animation: compile-ring 0.85s cubic-bezier(0.45, 0.05, 0.55, 0.95) infinite;
}
@keyframes compile-ring {
  to { transform: rotate(360deg); }
}
.compile-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 100;
  background: var(--bg-secondary);
  border: 1px solid var(--glass-stroke);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
  min-width: 180px;
  overflow: hidden;
  animation: softPop var(--dur-base, 180ms) var(--ease-out, ease);
}
.menu-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 8px 14px;
  text-align: left;
  border: none;
  background: transparent;
  cursor: pointer;
  transition: background 0.1s;
}
.menu-item:hover { background: var(--bg-hover); }
.menu-check {
  width: 14px;
  flex-shrink: 0;
  color: var(--accent);
  font-weight: 700;
  font-size: 12px;
}
.menu-label { font-size: 13px; font-weight: 500; color: var(--text-primary); }
.menu-divider { height: 1px; background: var(--border); margin: 0; }

/* 工具栏按钮 */
.pdf-toolbar-group { display: flex; align-items: center; gap: 4px; }
.pdf-toolbar button {
  font-size: 12px;
  min-width: 26px;
  height: 24px;
  padding: 0 6px;
}
.pdf-toolbar button.active { background: var(--accent-light); color: var(--accent); }
.pdf-tool-btn {
  font-size: 12px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
}
.pdf-tool-btn:hover:not(:disabled) { background: var(--bg-hover); }
.pdf-tool-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.pdf-tool-btn.active { background: var(--accent-light); color: var(--accent); border-color: var(--accent); }
.page-input {
  width: 40px;
  height: 22px;
  text-align: center;
  font-size: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-primary);
  color: var(--text-primary);
  outline: none;
}
.page-input:focus { border-color: var(--accent); }
.page-input:disabled { opacity: 0.5; }
.page-total { font-size: 12px; color: var(--text-secondary); min-width: 32px; }
.zoom-info { font-size: 12px; color: var(--text-secondary); min-width: 36px; text-align: center; }

/* 主体：大纲 + 内容 */
.pdf-main {
  display: flex;
  flex: 1;
  min-height: 0;
}
.pdf-outline-panel {
  width: 200px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  background: var(--bg-secondary);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.outline-header {
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.outline-tree {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}
.outline-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 12px;
  font-size: 12px;
  color: var(--text-primary);
  background: transparent;
  border: none;
  text-align: left;
  cursor: pointer;
}
.outline-row:hover { background: var(--bg-hover); }
.outline-row.depth-1 { padding-left: 24px; }
.outline-row.depth-2 { padding-left: 36px; color: var(--text-secondary); }
.outline-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.outline-page {
  font-size: 11px;
  color: var(--text-tertiary);
  flex-shrink: 0;
}

/* 内容区 */
.pdf-scroll-container {
  position: relative;
  flex: 1;
  overflow-y: auto;
  overflow-x: auto;
  scrollbar-gutter: stable;
  padding: 12px 12px 8px;
  min-width: 0;
  cursor: default;
  scrollbar-color: var(--scrollbar-thumb) transparent;
  scrollbar-width: thin;
}
.pdf-scroll-container::-webkit-scrollbar {
  height: 10px;
  width: 10px;
}
.pdf-scroll-container::-webkit-scrollbar-track {
  background: transparent;
}
.pdf-scroll-container::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: 5px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
.pdf-scroll-container::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover);
  background-clip: padding-box;
}
.pdf-scroll-container::-webkit-scrollbar-corner {
  background: transparent;
}
.pdf-pages {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  min-height: 100px;
  width: max-content;
  min-width: 100%;
  margin: 0 auto;
}
.pdf-status {
  margin-top: 40px;
  color: var(--text-secondary);
  text-align: center;
  font-size: 13px;
  animation: softIn var(--dur-base, 180ms) var(--ease-out, ease);
}
.pdf-status.error { color: var(--error); }
.pdf-status.empty .hint { font-size: 12px; color: var(--text-tertiary); margin-top: 8px; }
</style>

<style>
/* PDF 页面是 JS 动态创建的，scoped 选择器匹配不到，必须放在全局样式里 */
.pdf-page-wrapper {
  position: relative;
  flex-shrink: 0;
  line-height: 0;
  cursor: default;
  background: #fff !important;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  overflow: hidden;
  opacity: 0;
  transform: translateY(6px);
  transition:
    opacity var(--dur-slow, 220ms) var(--ease-out, ease),
    transform var(--dur-slow, 220ms) var(--ease-out, ease);
}
.pdf-page-wrapper.is-ready {
  opacity: 1;
  transform: translateY(0);
}
.pdf-page-canvas {
  background: #fff !important;
  display: block;
  max-width: none;
  pointer-events: auto;
  user-select: none;
  -webkit-user-select: none;
  position: relative;
  z-index: 1;
}
.pdf-page-wrapper > .textLayer {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  line-height: 1;
  z-index: 2;
  user-select: text;
  -webkit-user-select: text;
  cursor: text;
  opacity: 1;
  pointer-events: auto;
  background: transparent !important;
  forced-color-adjust: none;
  transform-origin: 0 0;
}
/* PDF.js 的文本坐标始终使用未旋转的页面，文字选择层需要与画布一起旋转。 */
.pdf-page-wrapper > .textLayer[data-main-rotation="90"] {
  transform: rotate(90deg) translateY(-100%);
}
.pdf-page-wrapper > .textLayer[data-main-rotation="180"] {
  transform: rotate(180deg) translate(-100%, -100%);
}
.pdf-page-wrapper > .textLayer[data-main-rotation="270"] {
  transform: rotate(270deg) translateX(-100%);
}
.pdf-page-wrapper > .textLayer span,
.pdf-page-wrapper > .textLayer .markedContent,
.pdf-page-wrapper > .textLayer .endOfContent,
.pdf-page-wrapper > .textLayer br {
  color: transparent !important;
  background: transparent !important;
  position: absolute;
  white-space: pre;
  cursor: text;
  transform-origin: 0% 0%;
  box-shadow: none !important;
  text-shadow: none !important;
  outline: none !important;
  border: none !important;
  opacity: 1;
}
.pdf-page-wrapper > .textLayer .endOfContent {
  display: block;
  left: 0 !important;
  top: 100% !important;
  right: 0;
  bottom: 0;
  z-index: -1;
  cursor: default;
  user-select: none;
  pointer-events: none;
}
.pdf-page-wrapper > .textLayer ::selection {
  background: rgba(37, 99, 235, 0.35);
  color: transparent;
}
</style>
