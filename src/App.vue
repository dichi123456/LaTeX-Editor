<script setup lang="ts">
import { useSyncTexStore } from './stores/synctex'
import { ask, inform, tip } from './utils/dialog'
import { prefKey, rememberLayout } from './utils/workspacePrefs'
import { defineAsyncComponent, onMounted, onUnmounted, ref, computed, watch, nextTick, provide } from 'vue'
import { useDocStore } from './stores/docs'
import { DEFAULT_COMPILE_MODE, useCompileStore } from './stores/compile'
import { useConfigStore } from './stores/config'
import HistoryDialog from './components/HistoryDialog.vue'
import Editor from './components/Editor.vue'
import PdfViewer from './components/PdfViewer.vue'
import FileTree from './components/FileTree.vue'
const GitPanel = defineAsyncComponent(() => import('./components/GitPanel.vue'))
const TerminalPanel = defineAsyncComponent(() => import('./components/TerminalPanel.vue'))
import LogPanel from './components/LogPanel.vue'
import StatusBar from './components/StatusBar.vue'
import Welcome from './components/Welcome.vue'
const Settings = defineAsyncComponent(() => import('./components/Settings.vue'))
import Tabs from './components/Tabs.vue'
import CommandPalette from './components/CommandPalette.vue'
import AiPanel from './components/AiPanel.vue'
const TemplateLibrary = defineAsyncComponent(() => import('./components/TemplateLibrary.vue'))
const ZoteroPanel = defineAsyncComponent(() => import('./components/ZoteroPanel.vue'))
import { useAiStore } from './stores/ai'
import { scanProjectBibs, bibScanner } from './utils/bibtex'
import { scanProjectImages } from './utils/images'
import type { CompileMode } from './stores/compile'
import type { TemplateMeta } from './utils/templates'
import logoUrl from './assets/logo.svg'

const syncTex = useSyncTexStore()
const docStore = useDocStore()
const compileStore = useCompileStore()
const configStore = useConfigStore()
const aiStore = useAiStore()

const historyDialog = ref<InstanceType<typeof HistoryDialog>>()
const showSidebar = ref(true)
const showPreview = ref(true)
const showAi = ref(false)
const aiWidth = ref(300)
const sidebarWidth = ref(220)
// 布局模式: 'default' = 工作区在左, 'swap' = 墨灵在左
const layoutMode = ref<'default' | 'swap'>('default')

function cycleLayout() {
  layoutMode.value = layoutMode.value === 'default' ? 'swap' : 'default'
}
const panelOpen = ref(false)
const terminalCreated = ref(false)
const gitCreated = ref(false)
const panelTab = ref<'problems' | 'output' | 'log' | 'terminal' | 'git'>('log')
const distractionFree = ref(false)
const editorWidth = ref(50)
const panelHeight = ref(200)
const saveLayout = rememberLayout('layout', () => docStore.activeProject, {
  showSidebar, showPreview, showAi, aiWidth, sidebarWidth, layoutMode, editorWidth, panelHeight, panelOpen, panelTab
})
watch(() => docStore.activeProject, root => configStore.selectWorkspace(root), { immediate: true, flush: 'sync' })
watch([panelOpen, panelTab], ([open, tab]) => {
  if (open && tab === 'git') gitCreated.value = true
  if (open && tab === 'terminal') terminalCreated.value = true
}, { immediate: true })
window.addEventListener('pagehide', saveLayout)
watch(() => docStore.activeProject, root => { void scanProjectBibs(root) })
const showCommandPalette = ref(false)
const showSearch = ref(false)
/** 环境插入下拉（与搜索面板同位，贴工具栏下方） */
const showEnvMenu = ref(false)
/** 强制显示起始页（菜单「起始页」）；打开文件/项目时自动关闭 */
const forceWelcome = ref(false)
const openFileMenu = ref(false)
const openRecentMenu = ref(false)
const openHelpMenu = ref(false)
const showTemplateLibrary = ref(false)
/** Zotero 文献检索弹层 */
const showZotero = ref(false)
// 最近一次编译成功的 PDF 路径（供 SyncTeX 使用）
let lastPdfPath: string | null = null

let resizeCleanup: (() => void) | null = null
let autoCompileTimer: ReturnType<typeof setTimeout> | null = null
let autoSaveTimer: ReturnType<typeof setInterval> | null = null
let titleCleanup: (() => void) | null = null

onMounted(async () => {
  await configStore.load()
  await aiStore.loadConfig()
  await compileStore.detectTexLive()
  await docStore.loadRecent()

  const offOpen = window.electronAPI.onFileOpened(async file => {
    try { await openRecentFile(file) }
    catch (err) { inform('打开文件失败，' + String(err)) }
  })
  const offPreview = window.electronAPI.onPdfSignal(msg => {
    if (msg.kind === 'closed') {
      syncTex.initialPage = msg.path === compileStore.activePdfTab?.path ? msg.page || 0 : 0
      syncTex.detached = false
    }
    if (msg.kind === 'inverse' && msg.path === compileStore.activePdfTab?.path) {
      forceWelcome.value = false
      void syncTex.backward(msg.page, msg.x, msg.y)
    }
  })
  const offMenu = window.electronAPI.onMenuAction(handleMenuAction)
  const offProgress = window.electronAPI.onCompileProgress((data) => {
    if (data.type !== 'debug') {
      compileStore.appendLiveLog(data.message)
    }
  })
  const offFileChanged = window.electronAPI.onFileChanged(async (data) => {
    // AI 修改文件后，刷新编辑器中对应的标签页
    const tab = docStore.tabs.find((t) => t.path === data.path)
    if (tab) {
      if (tab.isDirty) {
        inform('AI 已更新磁盘文件。编辑器保留了未保存的修改，请核对后再保存。')
        return
      }
      try {
        const { content } = await window.electronAPI.readFile(data.path)
        // 更新标签内容但不标记为未保存
        tab.content = content
        tab.originalContent = content
        tab.isDirty = false
        // 通知编辑器刷新
        window.dispatchEvent(new CustomEvent('reload-tab', { detail: { tabId: tab.id, content } }))
      } catch { /* ignore */ }
    }
    // AI may create sibling files (figures, .bib, .sty) — keep tree in sync
    window.dispatchEvent(new CustomEvent('refresh-file-tree'))
  })

  const offRequestCompile = () => {
    window.addEventListener('request-compile', onRequestCompile)
  }
  offRequestCompile()

  resizeCleanup = () => {
    offPreview()
    offOpen()
    offMenu()
    offProgress()
    offFileChanged()
    window.removeEventListener('request-compile', onRequestCompile)
  }

  // 自动保存定时器
  setupAutoSave()
  // 窗口标题跟随文件名
  setupWindowTitle()
  // 启动后静默检查更新（约 8 秒）；发现新版本才弹窗
  setTimeout(() => {
    console.log('[update] auto check start')
    void checkForUpdates(false)
  }, 8000)

  document.addEventListener('dragover', onDragOver)
  document.addEventListener('drop', onDrop)
  window.addEventListener('keydown', onGlobalKeydown)
  document.addEventListener('click', onOutsideMenuClick)
  window.addEventListener('close-all-menus', onCloseAllMenusApp)

  // 发送到墨灵
  window.addEventListener('send-to-moling', onSendToMoling as unknown as EventListener)
  // 起始页打开工作区
  window.addEventListener('workspace-opened', onWorkspaceOpened as unknown as EventListener)
  // 工具栏环境菜单：外点关闭 / Esc
  document.addEventListener('click', onToolbarGlobalClick, true)
  window.addEventListener('keydown', onToolbarGlobalKeydown, true)
  window.addEventListener('close-all-menus', closeEnvMenu)
})

onUnmounted(() => {
  saveLayout()
  window.removeEventListener('pagehide', saveLayout)
  resizeCleanup?.()
  document.removeEventListener('dragover', onDragOver)
  document.removeEventListener('drop', onDrop)
  window.removeEventListener('keydown', onGlobalKeydown)
  document.removeEventListener('click', onOutsideMenuClick)
  window.removeEventListener('close-all-menus', onCloseAllMenusApp)
  window.removeEventListener('send-to-moling', onSendToMoling as unknown as EventListener)
  window.removeEventListener('workspace-opened', onWorkspaceOpened as unknown as EventListener)
  document.removeEventListener('click', onToolbarGlobalClick, true)
  window.removeEventListener('keydown', onToolbarGlobalKeydown, true)
  window.removeEventListener('close-all-menus', closeEnvMenu)
  if (autoCompileTimer) clearTimeout(autoCompileTimer)
  if (autoSaveTimer) clearInterval(autoSaveTimer)
  titleCleanup?.()
})

function closeFileMenu() {
  openFileMenu.value = false
  openRecentMenu.value = false
  openHelpMenu.value = false
}

function closeHelpMenu() {
  openHelpMenu.value = false
}

function toggleFileMenu() {
  if (!openFileMenu.value) {
    window.dispatchEvent(new CustomEvent('close-all-menus'))
  }
  openFileMenu.value = !openFileMenu.value
  openRecentMenu.value = false
  openHelpMenu.value = false
}

function toggleHelpMenu() {
  if (!openHelpMenu.value) {
    window.dispatchEvent(new CustomEvent('close-all-menus'))
  }
  openHelpMenu.value = !openHelpMenu.value
  openFileMenu.value = false
  openRecentMenu.value = false
}

async function onCheckUpdate() {
  closeFileMenu()
  closeHelpMenu()
  await checkForUpdates(true)
}

// silent=true：仅在发现新版本时提示；silent=false：手动检查（含已是最新提示）
async function checkForUpdates(interactive: boolean): Promise<void> {
  try {
    if (!interactive && configStore.config?.skipUpdatePrompt) return
    const result = await window.electronAPI.checkUpdate()
    if (result.success && result.hasUpdate) {
      if (result.url && await ask(`发现新版本 v${result.latest}（当前 v${result.current}），前往 GitHub 查看并下载？`, interactive ? undefined : 'skipUpdatePrompt')) {
        await window.electronAPI.openExternal(result.url)
      }
    } else if (interactive) {
      if (result.success) {
        inform(`已是最新版本（v${result.current}）`)
      } else {
        inform(`检查更新失败：${result.error || '未知错误'}`)
      }
    }
  } catch (err: any) {
    if (interactive) {
      inform(`检查更新异常：${err.message}`)
    } else {
      console.warn('[update] auto check failed:', err)
    }
  }
}

function onShowAbout() {
  closeFileMenu()
  closeHelpMenu()
  window.electronAPI.showAbout()
}

function onOutsideMenuClick(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (!target.closest('.menu-bar') && !target.closest('.menu-dropdown')) {
    closeFileMenu()
  }
}

function onCloseAllMenusApp() {
  closeFileMenu()
  openHelpMenu.value = false
}

function runFileAction(action: string) {
  closeFileMenu()
  switch (action) {
    case 'new-file': newFile(); break
    case 'open-file': openFile(); break
    case 'open-folder': openFolder(); break
    case 'save': save(); break
    case 'save-as': saveAs(); break
    case 'open-pdf': openPdfExternal(); break
    case 'clean': cleanAux(); break
    case 'settings': configStore.showSettings = true; break
    case 'command': showCommandPalette.value = true; break
  }
}

async function openRecentFile(path: string) {
  forceWelcome.value = false
  closeFileMenu()
  await docStore.openFile(path)
}

function onRequestCompile() {
  compileDoc()
}

function setupAutoSave() {
  if (autoSaveTimer) clearInterval(autoSaveTimer)
  const enabled = configStore.config?.autoSave !== false
  const intervalSec = configStore.config?.autoSaveInterval || 30
  if (!enabled) return
  autoSaveTimer = setInterval(async () => {
    if (!docStore.hasDirty) return
    const tab = docStore.activeTab
    if (!tab?.path || !tab.isDirty) return // 只自动保存当前已修改文件
    await docStore.saveTab(tab.id)
  }, Math.max(5, intervalSec) * 1000)
}

// 配置变化时重建自动保存定时器
watch(
  () => [configStore.config?.autoSave, configStore.config?.autoSaveInterval],
  () => setupAutoSave()
)

function setupWindowTitle() {
  const update = () => {
    const tab = docStore.activeTab
    const name = tab ? `${tab.isDirty ? '● ' : ''}${tab.name}` : '墨灵TeX'
    window.electronAPI.setTitle(`${name} — 墨灵TeX`)
  }
  watch(() => [docStore.activeTabId, docStore.activeTab?.isDirty, docStore.activeTab?.name], update, { immediate: true })
  titleCleanup = () => { /* watcher 自动随组件卸载清理 */ }
}

function onGlobalKeydown(e: KeyboardEvent) {
  if (e.ctrlKey && e.shiftKey && e.key === 'P') {
    e.preventDefault()
    showCommandPalette.value = !showCommandPalette.value
  } else if (e.key === 'Escape') {
    if (showCommandPalette.value) {
      showCommandPalette.value = false
    }
  }
}

function onDragOver(e: DragEvent) {
  e.preventDefault()
}

async function onDrop(e: DragEvent) {
  e.preventDefault()
  const files = e.dataTransfer?.files
  if (!files || files.length === 0) return
  for (const f of Array.from(files)) {
    const path = (f as any).path
    if (path && /\.(tex|bib|sty|cls|md|txt)$/i.test(path)) {
      await docStore.openFile(path)
    }
  }
}

async function handleMenuAction(action: string) {
  switch (action) {
    case 'request-close': await windowClose(); break
    case 'new-file': newFile(); break
    case 'new-template': openTemplateLibrary(); break
    case 'open-file': openFile(); break
    case 'open-folder': openFolder(); break
    case 'save': await save(); break
    case 'save-as': await saveAs(); break
    case 'compile': await compileDoc(); break
    case 'clean': await cleanAux(); break
    case 'open-pdf': openPdfExternal(); break
    case 'toggle-sidebar': toggleSidebar(); break
    case 'toggle-preview': if (syncTex.detached) dockPreview(); else showPreview.value = !showPreview.value; break
    case 'toggle-log': onTogglePanel('log'); break
    case 'distraction-free': distractionFree.value = !distractionFree.value; break
    case 'settings': configStore.showSettings = true; break
    case 'command-palette': showCommandPalette.value = true; break
    case 'zotero': showZotero.value = true; break
  }
}

/** 模板目标目录：工作区右键时为选中项目；起始页/菜单为 null（继续弹选目录） */
const templateTargetDir = ref<string | null>(null)

function openTemplateLibrary(targetDir?: unknown) {
  closeFileMenu()
  closeHelpMenu()
  templateTargetDir.value = typeof targetDir === 'string' && targetDir ? targetDir : null
  showTemplateLibrary.value = true
}

async function useTemplate(payload: { template: TemplateMeta }) {
  const { template } = payload
  const mainFile = 'main.tex'

  let projectDir = templateTargetDir.value
  if (!projectDir) {
    projectDir = await window.electronAPI.chooseDirectory({
      title: `为「${template.name}」选择或新建项目文件夹`,
      defaultPath: docStore.projectRoot || undefined
    })
  }
  if (!projectDir) return

  showTemplateLibrary.value = false
  templateTargetDir.value = null

  try {
    const sep = projectDir.includes('\\') ? '\\' : '/'
    const mainPath = projectDir + sep + mainFile
    const okMain = await window.electronAPI.writeFile(mainPath, template.content)
    if (!okMain) throw new Error('写入主文件失败，请检查目录权限')

    if (template.extraFiles) {
      for (const f of template.extraFiles) {
        const ok = await window.electronAPI.writeFile(projectDir + sep + f.name, f.content)
        if (!ok) throw new Error(`写入附带文件失败：${f.name}`)
      }
    }

    if (template.assetFiles?.length) {
      for (const a of template.assetFiles) {
        const filePath = projectDir + sep + a.name.replace(/\//g, sep)
        const idx = a.dataUrl.indexOf('base64,')
        const b64 = idx >= 0 ? a.dataUrl.slice(idx + 7) : a.dataUrl
        const ok = await window.electronAPI.writeBinaryFile(filePath, b64)
        if (!ok) throw new Error(`写入资源失败：${a.name}`)
      }
    }

    // 切换工作区（若所选目录不在当前工作区内）
    // 用「路径前缀 + 分隔符」判断，避免 D:\Work 误匹配 D:\Work2
    const root = docStore.projectRoot
    const underRoot = !!root && (projectDir === root || projectDir.startsWith(root.endsWith('\\') || root.endsWith('/') ? root : root + (projectDir.includes('\\') ? '\\' : '/')))
    if (!underRoot) {
      // 已有工作区 A：模板目录 B 追加在 A 下方，不替换
      await docStore.openOrAddWorkspace(projectDir)
      showSidebar.value = true
      forceWelcome.value = false
    }
    // 目标已在工作区 / 新加入：都刷新文件树
    window.dispatchEvent(new CustomEvent('refresh-file-tree'))

    // 固定主文档与引擎，避免模板创建后无法编译
    await docStore.openFile(mainPath)
    docStore.setMainTex(mainPath)
    if (template.engine) {
      await configStore.save({ engine: template.engine })
    }
    compileStore.appendLiveLog(
      `[模板] 已导入「${template.name}」→ ${projectDir}，主文档 ${mainPath}，引擎 ${template.engine}\n`
    )
  } catch (err: any) {
    inform(`创建项目失败：${err.message}`)
  }
}

function newFile() {
  forceWelcome.value = false
  const tpl = `\\documentclass[UTF8,a4paper,12pt]{ctexart}
\\usepackage{ctex}
\\setCJKmainfont{SimSun}
\\setCJKsansfont{Microsoft YaHei}
\\setCJKmonofont{FangSong}
\\parindent = 2em

\\title{未命名文档}
\\author{作者}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{引言}

在这里输入内容……

\\end{document}
`
  docStore.newTab('未命名.tex', tpl)
}

async function openFile() {
  const path = await window.electronAPI.openFile()
  if (path) {
    forceWelcome.value = false
    await docStore.openFile(path)
  }
}

async function openFolder() {
  const path = await window.electronAPI.openFolder()
  if (!path) return
  showSidebar.value = true
  forceWelcome.value = false

  // 已有 A → B 追加在下方；无 A → B 作主工作区
  const result = await docStore.openOrAddWorkspace(path)

  if (result === 'exists') {
    compileStore.appendLiveLog(`[工作区] 项目已在列表中：${path}\n`)
    return
  }

  if (result === 'opened') {
    scanProjectImages(path).then((imgs) => {
      if (imgs.length > 0) {
        compileStore.appendLiveLog(`[图片] 已扫描到 ${imgs.length} 个图片文件\n`)
      }
    })
  } else {
    compileStore.appendLiveLog(`[工作区] 已在下方添加项目：${path}\n`)
  }
  // 进入项目后自动打开主 tex
  await openMainTexForProject(path)
}

async function save(): Promise<boolean> {
  const tab = docStore.activeTab
  if (!tab) return false
  if (!tab.path) return saveAs()
  const ok = await docStore.saveTab()
  if (ok && configStore.config?.autoCompile) {
    scheduleAutoCompile()
  }
  return ok
}

function scheduleAutoCompile() {
  if (autoCompileTimer) clearTimeout(autoCompileTimer)
  const savedId = docStore.activeTabId
  autoCompileTimer = setTimeout(() => {
    if (savedId === docStore.activeTabId && !docStore.activeTab?.isDirty) void compileDoc('auto')
  }, 800)
}

async function saveAs(): Promise<boolean> {
  const tab = docStore.activeTab
  if (!tab) return false
  const defaultName = tab.name || '未命名.tex'
  const newPath = await window.electronAPI.saveAs(defaultName)
  if (!newPath) return false
  return docStore.saveTabAs(tab.id, newPath)
}

async function compileDoc(mode: CompileMode = DEFAULT_COMPILE_MODE) {
  if (autoCompileTimer) clearTimeout(autoCompileTimer)
  // 未保存的新文件：先引导另存为，再编译
  const activeTab0 = docStore.activeTab
  if (activeTab0 && !activeTab0.path && /\.tex$/i.test(activeTab0.name)) {
    const goSave = await ask('当前文件尚未保存到磁盘。\n\n点击「确定」先另存为，再继续编译。', 'skipSaveAsPrompt')
    if (!goSave) return
    const ok = await saveAs()
    if (!ok) return
  } else if (docStore.activeTab?.isDirty) {
    const ok = await docStore.saveTab()
    if (!ok) return
  }
  // 优先编译当前激活的 .tex 文件
  const activeTab = docStore.activeTab
  let mainPath: string | null = null
  if (activeTab?.path && /\.tex$/i.test(activeTab.path)) {
    mainPath = activeTab.path
  } else {
    mainPath = docStore.mainTexPath
  }
  mainPath = configStore.mainFile || mainPath
  if (!mainPath) {
    tip('请先打开并保存一个 .tex 文件后再编译')
    return
  }
  try {
    mainPath = await window.electronAPI.texRoot(mainPath)
    docStore.setMainTex(mainPath)
  } catch (err) {
    inform('无法定位主文档，' + String(err))
    return
  }
  if (!compileStore.texLiveFound) {
    const setup = await ask(
      '未检测到 TeX Live。\n\n是否打开设置手动指定 TeX Live 安装路径？\n（例如 C:\\texlive\\2024\\bin\\windows）'
    )
    if (setup) configStore.showSettings = true
    return
  }
  const cfg = configStore.config
  // 按文档类自动纠正引擎，避免模板/期刊类用错 pdflatex/xelatex
  let engine = cfg?.engine || 'xelatex'
  if (engine !== 'latexmk' && engine !== 'lualatex' && !configStore.explicitEngine) try {
    const { content } = await window.electronAPI.readFile(mainPath)
    const head = content.slice(0, 1200)
    if (/\\documentclass[^%]*\{[^}]*IEEEtran\}/i.test(head) || /\\documentclass[^%]*\{[^}]*elsarticle\}/i.test(head) || /\belsarticle\b/.test(head)) {
      engine = 'pdflatex'
    } else if (
      /\\documentclass[^%]*\{[^}]*ctex/i.test(head) ||
      /cumcmthesis/.test(head) ||
      /\\setCJKmainfont/.test(head) ||
      /\\usepackage(\[[^\]]*\])?\{ctex\}/.test(head)
    ) {
      engine = 'xelatex'
    } else if (/\\documentclass[^%]*\{article\}/.test(head) || /Wiley/i.test(head)) {
      engine = 'pdflatex'
    }
  } catch { /* ignore read fail */ }

  const extraArgs = (cfg?.extraArgs || '').split(/\s+/).filter(Boolean)
  if (!extraArgs.some((a: string) => a.includes('synctex'))) {
    extraArgs.push('-synctex=1')
  }
  compileStore.appendLiveLog(`[编译] 引擎 ${engine} · ${mainPath}\n`)
  await compileStore.compile(mainPath, engine, extraArgs, cfg?.timeout || 120, mode)

  if (compileStore.lastResult?.success && mainPath) {
    lastPdfPath = compileStore.lastResult.pdfPath
    if (lastPdfPath) {
      compileStore.appendLiveLog('[SyncTeX] 双击编辑器跳转至 PDF，单击 PDF 正文跳转至源码\n')
    }
  }
}

function onSendToMoling(e: CustomEvent) {
  const { text, filePath, fileName, lineRange, kind, isImage, imageSrc } = e.detail || {}
  // 文件树右键：text 可能已在 detail 里；仅当两者都空时忽略
  if (!text && !filePath && !fileName && !imageSrc) return
  showAi.value = true
  window.dispatchEvent(new CustomEvent('moling-prefill', {
    detail: {
      text: text || (filePath ? `[文件] ${filePath}` : ''),
      filePath: filePath || docStore.mainTexPath || docStore.activeTab?.path || '',
      fileName: fileName || '选中文本',
      lineRange,
      kind: kind || (lineRange || text?.includes?.('选中') ? 'selection' : 'file'),
      isImage: !!isImage,
      imageSrc
    }
  }))
}

const packaging = ref(false)
async function exportSubmission() {
  closeFileMenu()
  if (packaging.value || compileStore.isCompiling) return
  const tab = docStore.activeTab
  const file = configStore.mainFile || (tab && /\.tex$/i.test(tab.name) ? tab.path : docStore.mainTexPath)
  if (!file) return inform('请先保存并打开论文的 TeX 主文件。')
  const root = docStore.activeProject
  const dirty = docStore.tabs.filter(t => t.isDirty && t.path && (!root || t.path.toLowerCase().replace(/\\/g, '/').startsWith(root.toLowerCase().replace(/\\/g, '/') + '/')))
  packaging.value = true
  try {
    if (dirty.length && !await ask('打包前保存以下文件？\n' + dirty.map(t => t.name).join('\n'))) return
    for (const t of dirty) if (!await docStore.saveTab(t.id) || t.isDirty) throw new Error('文件尚未保存：' + t.name)
    const result = await window.electronAPI.submission(file, root)
    if (result) compileStore.appendLiveLog(`[投稿] ${result.path} · ${result.files.length} 个文件\n${result.files.join('\n')}\n`)
  } catch (e) { inform('投稿包导出失败。' + String(e)) }
  finally { packaging.value = false }
}

async function cleanAux() {
  const mainPath = configStore.mainFile || docStore.mainTexPath || docStore.activeTab?.path
  if (!mainPath) return
  const deleted = await compileStore.cleanAux(mainPath)
  // 刷新文件树
  window.dispatchEvent(new CustomEvent('refresh-file-tree'))
  if (deleted.length > 0) {
    tip(`已清理 ${deleted.length} 个辅助文件：\n${deleted.join('\n')}`)
  } else {
    tip('没有找到需要清理的辅助文件')
  }
}

function openPdfExternal() {
  const pdf = compileStore.lastResult?.pdfPath
  if (pdf) {
    window.electronAPI.openPdfExternal(pdf)
  } else {
    tip('请先编译生成 PDF')
  }
}

function jumpToLine(line: number | null, file?: string | null) {
  if (line == null) return
  window.dispatchEvent(new CustomEvent('jump-to-line', { detail: { line, file } }))
}

// 工作区分割线拖拽
function startSidebarResize(e: MouseEvent) {
  e.preventDefault()
  function onMove(ev: MouseEvent) {
    sidebarWidth.value = Math.min(400, Math.max(160, ev.clientX - 12))
  }
  function onUp() {
    document.removeEventListener('mousemove', onMove)
    document.removeEventListener('mouseup', onUp)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  }
  document.addEventListener('mousemove', onMove)
  document.addEventListener('mouseup', onUp)
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
}

function startResize(e: MouseEvent) {
  e.preventDefault()
  const container = (e.currentTarget as HTMLElement).parentElement
  if (!container) return
  const rect = container.getBoundingClientRect()
  function onMove(ev: MouseEvent) {
    const pct = ((ev.clientX - rect.left) / rect.width) * 100
    editorWidth.value = Math.min(80, Math.max(20, pct))
  }
  function onUp() {
    document.removeEventListener('mousemove', onMove)
    document.removeEventListener('mouseup', onUp)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  }
  document.addEventListener('mousemove', onMove)
  document.addEventListener('mouseup', onUp)
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
}

function startPanelResize(e: MouseEvent) {
  e.preventDefault()
  function onMove(ev: MouseEvent) {
    panelHeight.value = Math.min(500, Math.max(80, window.innerHeight - ev.clientY - 28))
  }
  function onUp() {
    document.removeEventListener('mousemove', onMove)
    document.removeEventListener('mouseup', onUp)
    document.body.style.cursor = ''
  }
  document.addEventListener('mousemove', onMove)
  document.addEventListener('mouseup', onUp)
  document.body.style.cursor = 'row-resize'
}

function startAiResize(e: MouseEvent) {
  e.preventDefault()
  function onMove(ev: MouseEvent) {
    aiWidth.value = Math.min(600, Math.max(200, window.innerWidth - ev.clientX))
  }
  function onUp() {
    document.removeEventListener('mousemove', onMove)
    document.removeEventListener('mouseup', onUp)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  }
  document.addEventListener('mousemove', onMove)
  document.addEventListener('mouseup', onUp)
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
}

// 提供给子组件的编译函数
provide('compileDoc', compileDoc)
provide('saveActiveTab', save)

function dockPreview() {
  showPreview.value = true
  window.electronAPI.pdfRelay({ kind: 'close' })
}

function toggleSidebar() {
  showSidebar.value = !showSidebar.value
}

const hasProject = computed(() => !!docStore.projectRoot)
watch([() => compileStore.activePdfTabId, () => compileStore.pdfReloadToken], () => {
  if (!syncTex.detached) return
  const path = compileStore.activePdfTab?.path
  window.electronAPI.pdfRelay(path ? { kind: 'document', path } : { kind: 'close' })
})
const docked = computed(() => showPreview.value && !syncTex.detached)
const showWelcome = computed(() => forceWelcome.value || !docStore.activeTab)
// 从空工作区直接打开 PDF 时允许单独预览，关闭后回到起始页。
const standalonePdf = ref(false)
function openWorkspacePdf(path: string) {
  forceWelcome.value = false
  showPreview.value = true
  standalonePdf.value = !docStore.activeTab
  compileStore.openPdfTab(path)
}
const pdfOnly = computed(() => standalonePdf.value && docked.value && !!compileStore.activePdfTab && !docStore.activeTab)
watch(() => docStore.activeTabId, () => {
  standalonePdf.value = false
  if (!docStore.activeTabId) {
    showSearch.value = false
    closeEnvMenu()
  }
})
const errorCount = computed(() => compileStore.lastResult?.errors.length || 0)
const warningCount = computed(() => compileStore.lastResult?.warnings.length || 0)

// 打开文件、主工作区或追加新项目后退出起始页
watch(
  () => [docStore.tabs.length, docStore.activeTabId, docStore.projectRoot, docStore.extraFolders.length] as const,
  ([tabCount, activeId, root, extraCount]) => {
    if (tabCount > 0 || activeId || root || extraCount > 0) {
      forceWelcome.value = false
    }
  }
)

/** 在项目目录中查找主 tex：main.tex → 与目录同名 .tex → 根下第一个 .tex */
async function findMainTexInDir(dir: string): Promise<string | null> {
  try {
    const entries = await window.electronAPI.listDir(dir)
    const texFiles = entries.filter((e) => !e.isDirectory && /\.tex$/i.test(e.name))
    const main = texFiles.find((e) => /^main\.tex$/i.test(e.name))
    if (main) return main.path
    const folderName = dir.split(/[\\/]/).pop() || ''
    const sameName = texFiles.find((e) => e.name.replace(/\.tex$/i, '') === folderName)
    if (sameName) return sameName.path
    return texFiles[0]?.path || null
  } catch {
    return null
  }
}

/** 进入项目后自动在 TeX 区打开主文档 */
async function openMainTexForProject(dir: string): Promise<void> {
  const saved = localStorage.getItem(prefKey('mainFile', dir))
  const mainTex = saved && await window.electronAPI.getFileStats(saved) ? saved : await findMainTexInDir(dir)
  if (!mainTex) return
  forceWelcome.value = false
  await docStore.openFile(mainTex)
  docStore.setMainTex(mainTex)
  window.dispatchEvent(new CustomEvent('refresh-file-tree'))
}

// 起始页里打开最近工作区等事件
async function onWorkspaceOpened(e: CustomEvent) {
  forceWelcome.value = false
  const path = (e as any)?.detail?.path as string | undefined
  const root = path || docStore.projectRoot
  if (root) await openMainTexForProject(root)
}

function goWelcome() {
  standalonePdf.value = false
  closeFileMenu()
  closeHelpMenu()
  forceWelcome.value = true
}

function onTogglePanel(tab: 'problems' | 'log' | 'output' | 'terminal' | 'git') {
  if (tab === 'git') gitCreated.value = true
  if (tab === 'terminal') terminalCreated.value = true
  if (panelOpen.value && panelTab.value === tab) {
    panelOpen.value = false
  } else {
    panelTab.value = tab
    panelOpen.value = true
  }
}

function onCommandRun(cmd: string) {
  showCommandPalette.value = false
  handleMenuAction(cmd)
}

// 窗口控制
const isMaximized = ref(false)
function windowMinimize() { window.electronAPI.windowMinimize() }
async function windowToggleMaximize() {
  isMaximized.value = await window.electronAPI.windowToggleMaximize()
}
async function windowClose() {
  if (document.querySelector('dialog[open]')) return
  if (docStore.hasDirty) {
    const names = docStore.tabs.filter((t) => t.isDirty).map((t) => t.name).join('、')
    const ok = await ask(`以下文件有未保存的更改：\n${names}\n\n确定退出？未保存内容将丢失。`)
    if (!ok) return
  }
  saveLayout()
  await window.electronAPI.syncDrafts([]).catch(() => {})
  window.electronAPI.windowClose()
}
function onTitlebarDblclick(e: MouseEvent) {
  // 只在双击工具栏空白区域时触发最大化，按钮上双击不触发
  const target = e.target as HTMLElement
  if (target.closest('button') || target.closest('.texlive-badge') || target.closest('.win-controls')) return
  windowToggleMaximize()
}

// 编辑器工具栏动作
function editorAction(action: string) {
  window.dispatchEvent(new CustomEvent('editor-action', { detail: { action } }))
}

// ===== 工具栏：保存 / 同步 PDF / 环境插入 =====
const hasDirtyTab = computed(() => docStore.activeTab?.isDirty === true)
const canSyncPdf = computed(
  () => !!(lastPdfPath || compileStore.lastResult?.pdfPath) && !!(docStore.activeTab?.path || docStore.mainTexPath)
)

async function toolbarSave() {
  await save()
}

function toolbarSyncPdf() {
  const line = docStore.cursorLine || 1
  void syncTex.forward(line)
}

/** 常用环境：name → 插入片段（光标落在 $1 由 insert-text 放到末尾，尽量短） */
const ENV_SNIPPETS: Array<{ group: string; name: string; info: string; snippet: string }> = [
  { group: '结构', name: 'figure', info: '图片浮动体', snippet: '\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\textwidth]{}\n  \\caption{}\n  \\label{fig:}\n\\end{figure}' },
  { group: '结构', name: 'table', info: '表格浮动体', snippet: '\\begin{table}[htbp]\n  \\centering\n  \\caption{}\n  \\label{tab:}\n  \\begin{tabular}{l c r}\n    \\hline\n     &  &  \\\\\n    \\hline\n  \\end{tabular}\n\\end{table}' },
  { group: '结构', name: 'tabular', info: '表格', snippet: '\\begin{tabular}{l c r}\n  \\hline\n   &  &  \\\\\n  \\hline\n\\end{tabular}' },
  { group: '结构', name: 'center', info: '居中', snippet: '\\begin{center}\n  \n\\end{center}' },
  { group: '结构', name: 'quote', info: '引文', snippet: '\\begin{quote}\n  \n\\end{quote}' },
  { group: '结构', name: 'abstract', info: '摘要', snippet: '\\begin{abstract}\n  \n\\end{abstract}' },
  { group: '结构', name: 'minipage', info: '小页', snippet: '\\begin{minipage}{0.45\\textwidth}\n  \n\\end{minipage}' },
  { group: '列表', name: 'itemize', info: '无序列表', snippet: '\\begin{itemize}\n  \\item \n\\end{itemize}' },
  { group: '列表', name: 'enumerate', info: '有序列表', snippet: '\\begin{enumerate}\n  \\item \n\\end{enumerate}' },
  { group: '列表', name: 'description', info: '描述列表', snippet: '\\begin{description}\n  \\item[项] \n\\end{description}' },
  { group: '数学', name: 'equation', info: '编号公式', snippet: '\\begin{equation}\n  \n  \\label{eq:}\n\\end{equation}' },
  { group: '数学', name: 'align', info: '对齐公式', snippet: '\\begin{align}\n  \n  \\label{eq:}\n\\end{align}' },
  { group: '数学', name: 'equation*', info: '无编号公式', snippet: '\\begin{equation*}\n  \n\\end{equation*}' },
  { group: '数学', name: 'align*', info: '无编号对齐', snippet: '\\begin{align*}\n  \n\\end{align*}' },
  { group: '数学', name: 'cases', info: '分段函数', snippet: '\\begin{cases}\n  x, & x \\ge 0 \\\\\n  -x, & x < 0\n\\end{cases}' },
  { group: '数学', name: 'matrix', info: '矩阵', snippet: '\\begin{matrix}\n  a & b \\\\\n  c & d\n\\end{matrix}' },
  { group: '代码与定理', name: 'lstlisting', info: '代码块', snippet: '\\begin{lstlisting}\n  \n\\end{lstlisting}' },
  { group: '代码与定理', name: 'verbatim', info: '原样输出', snippet: '\\begin{verbatim}\n  \n\\end{verbatim}' },
  { group: '代码与定理', name: 'theorem', info: '定理', snippet: '\\begin{theorem}\n  \n\\end{theorem}' },
  { group: '代码与定理', name: 'proof', info: '证明', snippet: '\\begin{proof}\n  \n\\end{proof}' },
  { group: 'Beamer', name: 'frame', info: '幻灯片帧', snippet: '\\begin{frame}{}\n  \n\\end{frame}' },
  { group: 'Beamer', name: 'block', info: 'Beamer 块', snippet: '\\begin{block}{}\n  \n\\end{block}' },
  { group: 'Beamer', name: 'columns', info: '多栏', snippet: '\\begin{columns}\n  \\begin{column}{0.48\\textwidth}\n  \\end{column}\n  \\begin{column}{0.48\\textwidth}\n  \\end{column}\n\\end{columns}' }
]

const envGroups = computed(() => {
  const map = new Map<string, typeof ENV_SNIPPETS>()
  for (const e of ENV_SNIPPETS) {
    if (!map.has(e.group)) map.set(e.group, [])
    map.get(e.group)!.push(e)
  }
  return [...map.entries()].map(([group, items]) => ({ group, items }))
})

function toggleEnvMenu() {
  showEnvMenu.value = !showEnvMenu.value
  if (showEnvMenu.value) showSearch.value = false
}

function closeEnvMenu() {
  showEnvMenu.value = false
}

function insertEnv(env: { name: string; snippet: string }) {
  showEnvMenu.value = false
  window.dispatchEvent(new CustomEvent('insert-text', { detail: { text: env.snippet } }))
}

function onToolbarGlobalClick(e: Event) {
  const t = e.target as HTMLElement | null
  if (!showEnvMenu.value) return
  if (t?.closest('.env-dropdown') || t?.closest('.et-env-btn')) return
  closeEnvMenu()
}

function onToolbarGlobalKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && showEnvMenu.value) {
    e.stopPropagation()
    closeEnvMenu()
  }
}
</script>

<template>
  <div class="app-root" :class="{ 'distraction-free': distractionFree }">
    <div class="app-shell">
      <!-- ===== 左通栏侧栏（贯穿顶底，默认布局） ===== -->
      <template v-if="!distractionFree && layoutMode === 'default' && showSidebar">
        <Transition name="slide-x">
          <aside class="left-rail" :style="{ width: sidebarWidth + 'px' }">
          <!-- 品牌：顶部居中、稍大 -->
          <div class="rail-brand drag-region">
            <div class="rail-brand-inner">
              <img class="rail-logo" :src="logoUrl" alt="墨灵TeX" draggable="false" />
              <span class="rail-title">墨灵TeX</span>
            </div>
          </div>
          <!-- 快捷入口（MiMo 风导航） -->
          <div class="rail-actions">
            <button class="rail-action" title="打开项目文件夹（可打开多个）" @click="openFolder">
              <span class="rail-action-icon">＋</span>
              <span>新建项目</span>
            </button>
            <button class="rail-action" title="从模板新建" @click="() => openTemplateLibrary()">
              <span class="rail-action-icon">▣</span>
              <span>模板库</span>
            </button>
          </div>
            <div class="rail-body">
              <FileTree @open-pdf="openWorkspacePdf" @open-template-library="(dir?: string) => openTemplateLibrary(dir)" />
            </div>
          </aside>
        </Transition>
        <Transition name="slide-x">
          <div class="rail-divider" @mousedown="startSidebarResize"></div>
        </Transition>
      </template>

      <!-- ===== 右侧列：顶栏 + 主体 + 状态栏 ===== -->
      <div class="right-column">
    <!-- 顶部工具栏（无边框标题栏，仅主区） -->
    <header v-if="!distractionFree" class="toolbar" @dblclick="onTitlebarDblclick">
      <div class="toolbar-left drag-region">
        <!-- VS Code 风格菜单栏 -->
        <div class="menu-bar">
          <div class="menu-item-wrap">
            <button
              class="menu-btn"
              :class="{ open: openFileMenu }"
              @click.stop="toggleFileMenu()"
            >文件</button>
            <div v-if="openFileMenu" class="menu-dropdown" @click.stop>
              <button class="menu-entry" @click="runFileAction('new-file')">
                <span>新建文件</span><span class="menu-key">Ctrl+N</span>
              </button>
              <button class="menu-entry" @click="runFileAction('open-file')">
                <span>打开文件…</span><span class="menu-key">Ctrl+O</span>
              </button>
              <button class="menu-entry" @click="runFileAction('open-folder')">
                <span>打开文件夹…</span><span class="menu-key">Ctrl+K</span>
              </button>
              <button class="menu-entry" @click="runFileAction('new-template')">
                <span>从模板新建…</span>
              </button>

              <div class="menu-sep"></div>

              <!-- 打开最近的文件 -->
              <div class="menu-item-wrap nested">
                <button
                  class="menu-entry has-sub"
                  @click="openRecentMenu = !openRecentMenu"
                  @mouseenter="openRecentMenu = true"
                >
                  <span>打开最近的文件</span><span class="menu-arrow">▸</span>
                </button>
                <div v-if="openRecentMenu" class="menu-dropdown submenu">
                  <template v-if="docStore.recentFiles.length">
                    <button
                      v-for="rf in docStore.recentFiles.slice(0, 12)"
                      :key="rf"
                      class="menu-entry"
                      :title="rf"
                      @click="openRecentFile(rf)"
                    >
                      <span class="truncate">{{ rf.split(/[\\/]/).pop() }}</span>
                    </button>
                  </template>
                  <div v-else class="menu-empty">暂无最近文件</div>
                </div>
              </div>

              <div class="menu-sep"></div>

              <button class="menu-entry" @click="runFileAction('save')">
                <span>保存</span><span class="menu-key">Ctrl+S</span>
              </button>
              <button class="menu-entry" @click="runFileAction('save-as')">
                <span>另存为…</span><span class="menu-key">Ctrl+Shift+S</span>
              </button>

              <div class="menu-sep"></div>

              <button class="menu-entry" :disabled="packaging || compileStore.isCompiling" @click="exportSubmission">{{ packaging ? '正在打包…' : '打包论文投稿文件…' }}</button>
              <button class="menu-entry" @click="closeFileMenu(); historyDialog?.open()">草稿恢复与本地历史…</button>
              <button class="menu-entry" @click="runFileAction('open-pdf')">
                <span>外部打开 PDF</span><span class="menu-key">F7</span>
              </button>
              <button class="menu-entry" @click="runFileAction('clean')">
                <span>清理辅助文件</span><span class="menu-key">Ctrl+Shift+D</span>
              </button>

              <div class="menu-sep"></div>

              <button class="menu-entry" @click="runFileAction('settings')">
                <span>设置</span><span class="menu-key">Ctrl+,</span>
              </button>
              <button class="menu-entry" @click="runFileAction('command')">
                <span>命令面板</span><span class="menu-key">Ctrl+Shift+P</span>
              </button>
            </div>
          </div>

          <button class="menu-btn" title="命令面板 (Ctrl+Shift+P)" @click="showCommandPalette = true">命令</button>
          <button class="menu-btn" title="显示或隐藏内置终端"
            :class="{ active: panelOpen && panelTab === 'terminal' }"
            @click="onTogglePanel('terminal')">终端</button>
          <button class="menu-btn" title="显示或隐藏 Git 与提交图表"
            :class="{ active: panelOpen && panelTab === 'git' }"
            @click="onTogglePanel('git')">Git</button>
          <button class="menu-btn" title="设置 (Ctrl+,)" @click="configStore.showSettings = true">设置</button>
          <button
            class="menu-btn"
            :class="{ active: showWelcome && !pdfOnly }"
            title="起始页"
            @click="goWelcome"
          >起始页</button>
          <!-- 帮助菜单 -->
          <div class="menu-item-wrap">
            <button class="menu-btn" :class="{ open: openHelpMenu }" @click.stop="toggleHelpMenu()">帮助</button>
            <div v-if="openHelpMenu" class="menu-dropdown" @click.stop>
              <button class="menu-entry" @click="onCheckUpdate">
                <span>检查更新</span>
              </button>
              <button class="menu-entry" @click="onShowAbout">
                <span>关于 墨灵TeX</span>
              </button>
            </div>
          </div>
        </div>
      </div>
      <div class="toolbar-right">
        <button
          class="icon-btn"
          :class="{ active: showAi }"
          title="墨灵 AI 助手"
          @click="showAi = !showAi"
        >
          <!-- 聊天框图标 -->
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M2.5 3.5A1.5 1.5 0 0 1 4 2h8a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 12 11H6.5L3.5 13.5V11H4a1.5 1.5 0 0 1-1.5-1.5v-6z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>
            <circle cx="5.5" cy="6.5" r="0.7" fill="currentColor"/>
            <circle cx="8" cy="6.5" r="0.7" fill="currentColor"/>
            <circle cx="10.5" cy="6.5" r="0.7" fill="currentColor"/>
          </svg>
        </button>
        <button
          class="icon-btn"
          :title="`主题：${configStore.themeLabel()}（点击切换）`"
          @click="configStore.toggleTheme()"
        >
          {{ configStore.themeIcon() }}
        </button>
        <button class="icon-btn" title="全屏编辑 (F11)" @click="distractionFree = !distractionFree">⛶</button>
        <span class="right-divider"></span>
        <!-- 布局切换图标（紧邻窗口控制） -->
        <button
          class="icon-btn layout-btn"
          :class="{ active: showSidebar }"
          title="切换文件树 (Ctrl+B)"
          @click="toggleSidebar"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="1" y="2" width="14" height="12" rx="1.5" stroke="currentColor" stroke-width="1.2"/>
            <line x1="6" y1="2" x2="6" y2="14" stroke="currentColor" stroke-width="1.2"/>
          </svg>
        </button>
        <button
          class="icon-btn layout-btn"
          :class="{ active: showPreview }"
          :title="syncTex.detached ? '停靠 PDF 预览' : '切换 PDF 预览 (Ctrl+Alt+P)'"
          @click="syncTex.detached ? dockPreview() : showPreview = !showPreview"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="1" y="2" width="14" height="12" rx="1.5" stroke="currentColor" stroke-width="1.2"/>
            <line x1="10" y1="2" x2="10" y2="14" stroke="currentColor" stroke-width="1.2"/>
          </svg>
        </button>
        <!-- 布局互换 -->
        <button
          class="icon-btn layout-btn"
          :class="{ active: layoutMode === 'swap' }"
          title="切换布局：工作区与墨灵互换位置"
          @click="cycleLayout"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M4 5h8M4 5l2-2M4 5l2 2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M12 11H4M12 11l-2-2M12 11l-2 2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <!-- 窗口控制按钮 -->
        <span class="win-controls">
          <button class="win-btn" title="最小化" @click="windowMinimize">
            <svg width="12" height="12" viewBox="0 0 12 12"><line x1="1" y1="6" x2="11" y2="6" stroke="currentColor" stroke-width="1.2"/></svg>
          </button>
          <button class="win-btn" title="最大化/还原" @click="windowToggleMaximize">
            <svg v-if="!isMaximized" width="12" height="12" viewBox="0 0 12 12"><rect x="1.5" y="1.5" width="9" height="9" rx="1" stroke="currentColor" stroke-width="1.2" fill="none"/></svg>
            <svg v-else width="12" height="12" viewBox="0 0 12 12"><rect x="1.5" y="3.5" width="7" height="7" rx="1" stroke="currentColor" stroke-width="1.2" fill="none"/><polyline points="3.5,1.5 10.5,1.5 10.5,8.5" stroke="currentColor" stroke-width="1.2" fill="none"/></svg>
          </button>
          <button class="win-btn win-close" title="关闭" @click="windowClose">
            <svg width="12" height="12" viewBox="0 0 12 12"><line x1="2" y1="2" x2="10" y2="10" stroke="currentColor" stroke-width="1.2"/><line x1="10" y1="2" x2="2" y2="10" stroke="currentColor" stroke-width="1.2"/></svg>
          </button>
        </span>
      </div>
    </header>

    <!-- 主体 -->
    <div class="main-body">
      <!-- 互换布局：墨灵在左 -->
      <template v-if="layoutMode === 'swap' && showAi && !distractionFree">
        <aside class="panel ai-panel" :style="{ width: aiWidth + 'px' }">
          <AiPanel />
        </aside>
        <div class="panel-divider v" @mousedown="startAiResize" @dblclick="aiWidth = 300"></div>
      </template>

      <div class="center-area">
        <div class="editor-preview">
          <!-- TEX 编辑器面板 -->
          <div v-if="!pdfOnly" class="panel editor-panel" :style="docked && !showWelcome ? { flex: editorWidth } : { flex: 1 }">
            <Tabs v-if="!showWelcome" />
            <div class="editor-stage">
              <!-- 编辑器工具栏 -->
              <div v-if="!showWelcome" class="editor-toolbar glass-toolbar">
                <div class="et-group">
                  <button class="et-btn" title="撤销 (Ctrl+Z)" @click="editorAction('undo')">
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3 7h6a3 3 0 0 1 0 6H7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><polyline points="5.5,4.5 3,7 5.5,9.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>
                  </button>
                  <button class="et-btn" title="重做 (Ctrl+Y)" @click="editorAction('redo')">
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M11 7H5a3 3 0 0 0 0 6h2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><polyline points="8.5,4.5 11,7 8.5,9.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>
                  </button>
                </div>
                <div class="et-sep"></div>
                <div class="et-group">
                  <button
                    class="et-btn"
                    :class="{ dirty: hasDirtyTab }"
                    :title="hasDirtyTab ? '保存 (Ctrl+S) · 有未保存更改' : '保存 (Ctrl+S)'"
                    @click="toolbarSave"
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2.5 2.5h7.5l2 2v7a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M4.5 2.5v3.5h5V2.5" stroke="currentColor" stroke-width="1.2"/><rect x="4" y="8" width="6" height="3.5" stroke="currentColor" stroke-width="1.2"/></svg>
                    <span v-if="hasDirtyTab" class="et-dirty-dot" aria-hidden="true"></span>
                  </button>
                  <button
                    class="et-btn"
                    :class="{ active: showSearch }"
                    title="查找 / 替换 (Ctrl+F / Ctrl+H)"
                    @click="showSearch = !showSearch; if (showSearch) closeEnvMenu()"
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><circle cx="6" cy="6" r="4.5" stroke="currentColor" stroke-width="1.3"/><line x1="9.5" y1="9.5" x2="13" y2="13" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
                  </button>
                  <button
                    class="et-btn et-env-btn"
                    :class="{ active: showEnvMenu }"
                    title="插入环境"
                    @click.stop="toggleEnvMenu"
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3 3.5h8M3 7h8M3 10.5h5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M11 9.5l1.2 1.2L14 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" fill="none" transform="translate(-1.5,-0.5) scale(0.85)"/></svg>
                  </button>
                  <button
                    class="et-btn"
                    :disabled="!canSyncPdf"
                    :title="canSyncPdf ? `同步到 PDF（当前第 ${docStore.cursorLine} 行）` : '请先编译生成 PDF'"
                    @click="toolbarSyncPdf"
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2.5 3.5h6.5v7H2.5z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9 5.5h2.5v5H9" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M4.5 12.5h5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M7 8.5V6.2M7 6.2l-1.2 1.2M7 6.2l1.2 1.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                  </button>
                  <button
                    class="et-btn et-zotero-btn"
                    :class="{ active: showZotero }"
                    title="Zotero 文献：检索并插入 \cite"
                    @click="showZotero = true; closeEnvMenu()"
                  >
                    Zotero
                  </button>
                </div>
              </div>

              <div class="editor-stage-body">
              <!-- 环境插入下拉：与搜索面板同位（工具栏下方） -->
              <div
                v-if="showEnvMenu && !showWelcome"
                class="env-dropdown"
                @click.stop
              >
                <div class="env-dropdown-head">
                  <span>插入环境</span>
                  <button class="env-close" title="关闭 (Esc)" @click="closeEnvMenu">✕</button>
                </div>
                <div class="env-groups">
                  <div v-for="g in envGroups" :key="g.group" class="env-group">
                    <div class="env-group-title">{{ g.group }}</div>
                    <div class="env-chips">
                      <button
                        v-for="e in g.items"
                        :key="e.name"
                        class="env-chip"
                        :title="e.info"
                        @click="insertEnv(e)"
                      >{{ e.name }}</button>
                    </div>
                  </div>
                </div>
              </div>

                <Welcome v-if="showWelcome" @new-file="newFile" @open-file="openFile" @open-folder="openFolder" @open-template-library="() => openTemplateLibrary()" />
                <Editor v-if="docStore.activeTab" v-show="!showWelcome" :show-search="showSearch" @close-search="showSearch = false" />
              </div>
            </div>
          </div>

          <!-- TEX/PDF 分割线 -->
          <Transition name="slide-x">
            <div v-if="docked && !showWelcome" class="panel-divider v" @mousedown="startResize" @dblclick="editorWidth = 50"></div>
          </Transition>

          <!-- PDF 预览面板 -->
          <Transition name="slide-r">
            <div v-if="pdfOnly || (docked && !showWelcome)" class="panel preview-panel" :style="{ flex: pdfOnly ? 1 : 100 - editorWidth }">
              <PdfViewer />
            </div>
          </Transition>
        </div>

        <!-- 底部面板隐藏时保留终端会话 -->
        <div class="bottom-panel" :class="{ open: panelOpen }">
          <Transition name="panel-slide">
            <div v-show="panelOpen" class="panel-body" :style="{ height: panelHeight + 'px' }">
              <div class="panel-resize" @mousedown="startPanelResize"></div>
              <GitPanel v-if="gitCreated" v-show="panelTab === 'git'"
                :visible="panelOpen && panelTab === 'git'" :projects="docStore.projects"
                @hide="panelOpen = false" />
              <TerminalPanel
                v-if="terminalCreated"
                v-show="panelTab === 'terminal'"
                :visible="panelOpen && panelTab === 'terminal'"
                @hide="panelOpen = false"
              />
              <LogPanel
                v-if="panelTab === 'log' || panelTab === 'problems' || panelTab === 'output'"
                :mode="panelTab"
                @jump="jumpToLine"
              />
            </div>
          </Transition>
        </div>
      </div>

      <!-- 默认布局：墨灵在右 -->
      <template v-if="layoutMode === 'default' && showAi && !distractionFree">
        <div class="panel-divider v" @mousedown="startAiResize" @dblclick="aiWidth = 300"></div>
        <aside class="panel ai-panel" :style="{ width: aiWidth + 'px' }">
          <AiPanel />
        </aside>
      </template>

      <!-- 互换布局：工作区在右（非通栏） -->
      <template v-if="layoutMode === 'swap'">
        <div v-if="showSidebar && !distractionFree" class="panel-divider v" @mousedown="startSidebarResize"></div>
        <aside v-if="showSidebar && !distractionFree" class="panel sidebar-panel" :style="{ width: sidebarWidth + 'px' }">
          <FileTree @open-pdf="openWorkspacePdf" @open-template-library="(dir?: string) => openTemplateLibrary(dir)" />
        </aside>
      </template>
    </div>

    <StatusBar
      v-if="!distractionFree"
      :panel-open="panelOpen"
      :panel-tab="panelTab"
      :error-count="errorCount"
      :warning-count="warningCount"
      @toggle-panel="onTogglePanel"
    />
      </div><!-- /.right-column -->
    </div><!-- /.app-shell -->

    <div v-if="syncTex.notice" class="sync-notice" role="status">{{ syncTex.notice }}</div>
    <HistoryDialog ref="historyDialog" />
    <Settings v-if="configStore.showSettings" />

    <TemplateLibrary
      v-if="showTemplateLibrary"
      @close="showTemplateLibrary = false; templateTargetDir = null"
      @use="useTemplate"
    />

    <!-- 命令面板 -->
    <CommandPalette
      v-if="showCommandPalette"
      @close="showCommandPalette = false"
      @run="onCommandRun"
    />

    <ZoteroPanel v-if="showZotero" @close="showZotero = false" />

    <!-- 全屏退出按钮 -->
    <button
      v-if="distractionFree"
      class="exit-fullscreen-btn"
      title="退出全屏 (F11)"
      @click="distractionFree = false"
    >
      <span class="exit-icon">⛶</span>
      <span class="exit-text">退出全屏</span>
    </button>
  </div>
</template>

<style scoped>
.sync-notice {
  position: fixed;
  z-index: 500;
  bottom: 38px;
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: min(80vw, 600px);
  padding: 9px 14px;
  color: var(--text-primary);
  background: var(--bg-secondary);
  border: 1px solid var(--border-strong);
  border-radius: 7px;
  box-shadow: 0 3px 16px #0002;
  font-size: 13px;
  pointer-events: none;
  overflow-wrap: anywhere;
}
.app-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-primary);
  overflow: hidden;
}

/* 外壳：左通栏 + 右列 */
.app-shell {
  display: flex;
  flex: 1;
  min-height: 0;
  width: 100%;
}

.left-rail {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  min-width: 160px;
  max-width: 400px;
  background: var(--bg-secondary);
  border-right: 1px solid var(--glass-stroke, var(--border));
  box-shadow: var(--glass-shadow);
  overflow: hidden;
}

.rail-brand {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 48px;
  padding: 0 12px;
  flex-shrink: 0;
  user-select: none;
  border-bottom: 1px solid var(--glass-stroke, var(--border));
  background: transparent;
}
.rail-brand-inner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.rail-logo {
  width: 22px;
  height: 22px;
  border-radius: 5px;
  flex-shrink: 0;
  pointer-events: none;
}
.rail-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--sidebar-strong);
  letter-spacing: 0.04em;
}

.rail-actions {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 8px 6px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--glass-stroke, var(--border));
  background: transparent;
}
.rail-action {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 12px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--sidebar-strong);
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.02em;
  cursor: pointer;
  text-align: left;
  transition: background 0.12s, color 0.12s;
}
.rail-action:hover {
  background: var(--bg-hover);
  color: var(--sidebar-strong);
}
.rail-action-icon {
  font-size: 15px;
  width: 16px;
  text-align: center;
  flex-shrink: 0;
  opacity: 0.95;
  color: var(--sidebar-strong);
}

.rail-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: transparent;
}

.rail-divider {
  flex-shrink: 0;
  width: 1px;
  cursor: col-resize;
  background: transparent;
  margin-right: 2px;
}
.rail-divider:hover {
  background: var(--accent);
  opacity: 0.5;
}

.right-column {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.toolbar {
  position: relative;
  z-index: 50;
  container-type: inline-size;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  min-height: var(--titlebar-height);
  padding: 0 10px;
  background: var(--bg-primary);
  border-bottom: none;
  flex-shrink: 0;
  -webkit-app-region: drag;
  user-select: none;
}
.toolbar :deep(button) { -webkit-app-region: no-drag; }
.toolbar-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

/* VS Code 风格菜单栏 */
.menu-bar {
  display: flex;
  align-items: center;
  gap: 2px;
}
/* 侧栏内嵌文件树：顶部分区与品牌/操作区对齐 */
.rail-body .file-tree {
  height: 100%;
  background: transparent;
}
.rail-body .file-tree .tree-header {
  padding-top: 6px;
  padding-bottom: 6px;
}
.rail-body .file-tree .tree-header::after {
  left: 8px;
  right: 8px;
}
.menu-item-wrap {
  position: relative;
}
.menu-bar :deep(.menu-btn) {
  font-size: 13px;
  padding: 4px 10px;
  white-space: nowrap;
  color: var(--text-primary);
  border-radius: var(--radius-sm);
  background: transparent;
  border: none;
  cursor: pointer;
}
.menu-bar :deep(.menu-btn:hover),
.menu-bar :deep(.menu-btn.open) {
  background: var(--bg-hover);
}
.menu-dropdown {
  position: absolute;
  top: calc(100% + 2px);
  left: 0;
  min-width: 220px;
  background: var(--bg-secondary);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
  padding: 4px;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  gap: 1px;
  animation: softPop var(--dur-base) var(--ease-out);
}
[data-theme="light"] .menu-dropdown {
  background: var(--bg-secondary);
  border-color: rgba(0, 0, 0, 0.06);
}
.menu-entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  width: 100%;
  padding: 6px 12px;
  font-size: 13px;
  color: var(--text-primary);
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-align: left;
}
.menu-entry:hover {
  background: var(--accent);
  color: #fff;
}
.menu-entry:hover .menu-key,
.menu-entry:hover .menu-arrow {
  color: rgba(255, 255, 255, 0.85);
}
.menu-key {
  font-size: 11px;
  color: var(--text-tertiary);
  flex-shrink: 0;
}
.menu-arrow {
  font-size: 11px;
  color: var(--text-tertiary);
  flex-shrink: 0;
}
.menu-sep {
  height: 1px;
  background: var(--border);
  margin: 4px 8px;
}
.menu-entry.has-sub {
  justify-content: space-between;
}
.menu-dropdown.submenu {
  position: absolute;
  top: 0;
  left: 100%;
  min-width: 240px;
  margin-left: 2px;
  background: var(--bg-secondary);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
  animation: softPop var(--dur-base) var(--ease-out);
}
[data-theme="light"] .menu-dropdown.submenu {
  background: var(--bg-secondary);
  border-color: rgba(0, 0, 0, 0.08);
}
.menu-empty {
  padding: 8px 12px;
  font-size: 12px;
  color: var(--text-tertiary);
}
.menu-entry .truncate {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: nowrap;
  overflow: hidden;
}
.toolbar-actions button {
  font-size: 12px;
  padding: 3px 8px;
  white-space: nowrap;
  color: var(--text-primary);
}
.toolbar-actions button.active {
  background: var(--accent-light);
  color: var(--accent);
}
.toolbar-actions .compile-btn {
  background: var(--accent);
  color: #fff;
  border-radius: var(--radius-sm);
}
.toolbar-actions .compile-btn:hover:not(:disabled) {
  background: var(--accent-hover);
}
.divider {
  width: 1px;
  height: 16px;
  background: var(--border);
  margin: 0 4px;
}
.toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.texlive-badge {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 10px;
  font-weight: 500;
}
.texlive-badge.ok {
  background: var(--success-bg);
  color: var(--success);
}
.texlive-badge.missing {
  background: var(--error-bg);
  color: var(--error);
}
.right-divider {
  width: 1px;
  height: 16px;
  background: var(--border);
  margin: 0 2px;
}
.icon-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  font-size: 14px;
  border: none;
  background: transparent;
  cursor: pointer;
  transition: background 0.1s, color 0.1s;
}
.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.icon-btn.active {
  background: var(--accent-light);
  color: var(--accent);
}
.layout-btn svg {
  display: block;
}

/* 窗口控制按钮 */
.win-controls {
  display: flex;
  align-items: center;
  margin-left: 4px;
  -webkit-app-region: no-drag;
}
.win-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: var(--titlebar-height);
  border: none;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 0;
  transition: background 0.1s;
}
.win-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.win-close:hover {
  background: #e81123;
  color: #fff;
}
.win-btn svg {
  display: block;
}
.drag-region {
  -webkit-app-region: drag;
}

@container (max-width: 750px) {
  .toolbar-right { gap: 2px; }
  .menu-bar :deep(.menu-btn) { padding-inline: 5px; }
  .win-btn { width: 30px; }
}
@container (max-width: 610px) {
  .menu-bar { gap: 0; }
  .menu-bar :deep(.menu-btn) { padding-inline: 3px; font-size: 12px; }
  .toolbar-right .icon-btn { width: 23px; }
  .right-divider { display: none; }
}
@container (max-width: 505px) {
  .toolbar-right { margin-left: auto; }
  .win-btn { width: 24px; }
}

/* ===== 面板化布局 ===== */
.main-body {
  display: flex;
  flex: 1;
  min-height: 0;
  padding: 2px;
  gap: 2px;
  background: var(--bg-primary);
}

/* 状态栏只占右列（侧栏通栏到底时不压状态栏） */
.right-column > :last-child.status-bar,
.right-column > .status-bar {
  flex-shrink: 0;
}

/* 通用面板：圆角矩形（加大圆角，非微圆角） */
.panel {
  border: 1px solid var(--border);
  border-radius: var(--panel-radius, 12px);
  background: var(--bg-secondary);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

/* TeX / PDF 主区域更明显圆角 */
.editor-panel,
.preview-panel {
  border-radius: var(--panel-radius, 12px);
}

.sidebar-panel {
  flex-shrink: 0;
  min-width: 160px;
  max-width: 400px;
  background: var(--bg-secondary);
  border-color: var(--glass-stroke, var(--border));
  box-shadow: var(--glass-shadow);
}

.editor-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

/* 编辑器舞台：工具栏按实际高度占位 */
.editor-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.editor-stage-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  padding-top: 0;
}

.preview-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.ai-panel {
  flex-shrink: 0;
  min-width: 200px;
  max-width: 600px;
}

/* 面板间分割线（可拖拽） */
.panel-divider {
  flex-shrink: 0;
  border-radius: 1px;
  transition: background 0.15s;
}
.panel-divider.v {
  width: 1px;
  cursor: col-resize;
  background: transparent;
  min-width: 1px;
}
.panel-divider.v:hover {
  background: var(--accent);
  opacity: 0.5;
}

.center-area {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  gap: 2px;
}

.editor-preview {
  display: flex;
  flex: 1;
  min-height: 0;
  gap: 2px;
}

.editor-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

/* 工具栏保持在正文上方 */
.editor-toolbar {
  margin: 8px 10px 4px;
}
.et-group {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-wrap: wrap;
}
.et-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 30px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: 3px;
  cursor: pointer;
  transition: background 0.1s, color 0.1s;
}
.et-btn svg { width: 19px; height: 19px; }
.et-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.et-btn.active {
  background: var(--accent-light);
  color: var(--accent);
}
.et-zotero-btn {
  width: auto !important;
  min-width: 72px;
  max-width: none;
  height: 30px;
  flex-shrink: 0;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.02em;
  white-space: nowrap;
  overflow: visible;
  color: var(--accent);
  border: 1px solid rgba(130, 170, 255, 0.4);
  background: rgba(130, 170, 255, 0.1);
  border-radius: var(--radius-sm);
}
.et-zotero-btn:hover:not(:disabled) {
  background: var(--accent-light);
  color: var(--accent);
  border-color: var(--accent);
}
.et-zotero-btn.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}
.et-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.et-btn:disabled:hover {
  background: transparent;
  color: var(--text-secondary);
}
.et-btn.dirty {
  color: var(--accent);
}
.et-dirty-dot {
  position: absolute;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--warning, #f59e0b);
  top: 3px;
  right: 3px;
  pointer-events: none;
}
.et-btn {
  position: relative;
}
.et-sep {
  width: 1px;
  height: 16px;
  background: var(--border);
  margin: 0 2px;
}

/* 环境插入下拉：与 Editor .search-panel 同一纵向位置 */
.env-dropdown {
  position: absolute;
  top: 4px;
  left: calc(36px + 14px + 1px + 8px);
  right: 10px;
  z-index: 50;
  background: var(--bg-secondary);
  border: 1px solid var(--glass-stroke, rgba(255, 255, 255, 0.1));
  border-radius: 8px;
  box-shadow: var(--shadow-lg);
  padding: 8px 10px 10px;
  min-width: 240px;
  max-height: min(420px, calc(100% - 60px));
  overflow: auto;
  animation: softPop var(--dur-base) var(--ease-out);
}
.env-dropdown-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}
.env-close {
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  font-size: 11px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 3px;
}
.env-close:hover {
  background: var(--bg-hover);
  color: var(--error);
}
.env-groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.env-group-title {
  font-size: 11px;
  color: var(--text-tertiary);
  margin-bottom: 4px;
  letter-spacing: 0.02em;
}
.env-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.env-chip {
  padding: 4px 10px;
  font-size: 12px;
  font-family: var(--font-mono, Consolas, monospace);
  color: var(--text-primary);
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: 6px;
  cursor: pointer;
  transition: border-color 0.1s, background 0.1s, color 0.1s;
}
.env-chip:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-light);
}

/* ========== 底部日志面板（无把手，状态栏控制） ========== */
.bottom-panel {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: transparent;
  position: relative;
}
.bottom-panel:not(.open) {
  display: none;
}

.menu-bar :deep(.menu-btn.active) {
  background: var(--accent-light);
  color: var(--accent);
}

.panel-body {
  position: relative;
  border-top: 1px solid var(--border);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* 面板展开/收起过渡 */
.panel-slide-enter-active {
  transition: height var(--dur-base) var(--ease-out), opacity var(--dur-fast) var(--ease-out);
}
.panel-slide-leave-active {
  transition: height var(--dur-fast) var(--ease-soft), opacity var(--dur-fast) var(--ease-soft);
}
.panel-slide-enter-from,
.panel-slide-leave-to {
  opacity: 0;
  height: 0 !important;
}

.panel-resize {
  position: absolute;
  top: -3px;
  left: 0;
  right: 0;
  height: 6px;
  cursor: row-resize;
  z-index: 10;
}
.panel-resize:hover {
  background: var(--accent);
  opacity: 0.5;
}

.distraction-free .main-body { padding: 0; }
.distraction-free .app-shell { padding: 0; }

.exit-fullscreen-btn {
  position: fixed;
  top: 12px;
  right: 12px;
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: 20px;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  opacity: 0.5;
  transition: opacity 0.2s, background 0.2s;
  box-shadow: var(--shadow);
}
.exit-fullscreen-btn:hover {
  opacity: 1;
  background: var(--bg-hover);
  color: var(--text-primary);
}
.exit-icon { font-size: 14px; }
</style>
