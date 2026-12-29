import { parseBibContent } from '../src/utils/bibParser'
import { labelPreview } from '../src/utils/hoverTarget'
import { collectPaper, archivePaper, previewImage } from './paper'
import { registerPreview } from './preview'
import { safeStorage, app, BrowserWindow, ipcMain, dialog, shell, Notification, Menu, nativeImage } from 'electron'
import { recoveryStore, type Draft } from './recovery'
import { existsSync } from 'node:fs'
import { registerTerminal } from './terminal'
import { runGit } from './workspace'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import * as path from 'path'
import { resolveTexRoot } from './tex-root'
import { detectTexLive } from './texlive'
import { compileDocument, cancelCompile, isCompiling, cleanAuxFiles, runBibtex } from './compiler'
import { synctexForward, synctexBackward } from './synctex'
import { loadConfig, saveConfig } from './config'
import { setWorkspace, setTexlivePath } from './tools'
import { runAgentLoop, setAgentLoopWindow } from './agent-loop'
import {
  zoteroStatus,
  zoteroSearch,
  zoteroCollections,
  zoteroExportLibraryBib,
  zoteroFetchItems,
  itemToBibtex,
  makeCiteKey
} from './zotero'
import {
  readTextFile,
  writeTextFile,
  writeBinaryFile,
  listDirectory,
  createFile,
  createDir,
  deletePath,
  renamePath,
  copyPathToDir,
  getFileStats,
  getRecentFiles,
  addRecentFile,
  getRecentWorkspaces,
  addRecentWorkspace
} from './file'

// GPU 合成在部分 Windows 机型上会让 PDF canvas 隔页发黑/花屏，启动前关闭
app.disableHardwareAcceleration()

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    show: false,
    frame: false,
    autoHideMenuBar: true,
    title: '墨灵TeX',
    backgroundColor: '#0f172a',
    icon: join(__dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })

  rendererReady = false
  mainWindow.on('close', event => {
    if (!rendererReady || mainWindow?.webContents.isCrashed()) return
    event.preventDefault()
    sendMenu('request-close')
  })
  mainWindow.webContents.on('did-start-loading', () => {
    rendererReady = false
    history = undefined
  })
  mainWindow.webContents.on('render-process-gone', () => {
    rendererReady = false
    history = undefined
  })
  registerPreview(mainWindow)
  setAgentLoopWindow(mainWindow)

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const pendingFiles = new Set<string>()
let rendererReady = false
function queueTexFiles(argv: string[], cwd: string) {
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-') || !/\.tex$/i.test(arg)) continue
    const file = path.resolve(cwd, arg)
    if (!require('fs').statSync(file, { throwIfNoEntry: false })?.isFile()) continue
    if (rendererReady && mainWindow) mainWindow.webContents.send('file-opened', file)
    else pendingFiles.add(file)
  }
}
ipcMain.on('files-ready', event => {
  if (event.sender !== mainWindow?.webContents) return
  rendererReady = true
  for (const file of pendingFiles) event.sender.send('file-opened', file)
  pendingFiles.clear()
})
const primary = app.requestSingleInstanceLock()
if (!primary) app.quit()
else {
  queueTexFiles(process.argv, process.cwd())
  app.on('second-instance', (_, argv, cwd) => {
    queueTexFiles(argv, cwd)
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })
}

app.whenReady().then(() => {
  if (!primary) return
  electronApp.setAppUserModelId('com.moling.tex')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  buildMenu()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  cancelCompile()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  cancelCompile()
})

function buildMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        { label: '新建文件', accelerator: 'CmdOrCtrl+N', click: () => sendMenu('new-file') },
        { label: '打开文件…', accelerator: 'CmdOrCtrl+O', click: () => sendMenu('open-file') },
        { label: '打开文件夹…', accelerator: 'CmdOrCtrl+K', click: () => sendMenu('open-folder') },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => sendMenu('save') },
        { label: '另存为…', accelerator: 'Ctrl+Shift+S', click: () => sendMenu('save-as') },
        { type: 'separator' },
        { label: '设置', accelerator: 'Ctrl+,', click: () => sendMenu('settings') },
        { type: 'separator' },
        { role: 'quit', label: '退出' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '编译',
      submenu: [
        { label: '编译文档', accelerator: 'F5', click: () => sendMenu('compile') },
        { label: '清理辅助文件', accelerator: 'Ctrl+Shift+D', click: () => sendMenu('clean') },
        { type: 'separator' },
        { label: '在外部打开 PDF', accelerator: 'F7', click: () => sendMenu('open-pdf') }
      ]
    },
    {
      label: '查看',
      submenu: [
        { label: '切换文件树', accelerator: 'Ctrl+B', click: () => sendMenu('toggle-sidebar') },
        { label: '切换预览', accelerator: 'Ctrl+Alt+P', click: () => sendMenu('toggle-preview') },
        { label: '切换日志', accelerator: 'Ctrl+J', click: () => sendMenu('toggle-log') },
        { type: 'separator' },
        { label: '全屏编辑', accelerator: 'F11', click: () => sendMenu('distraction-free') },
        { type: 'separator' },
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' }
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: '关于 墨灵TeX',
              message: `墨灵TeX v${app.getVersion()}`,
              detail:
                '本地 LaTeX 文档编辑、编译、预览一体化工具。\n依赖本机 TeX Live 2024。\n\n快捷键：\nF5 编译 | Ctrl+S 保存 | Ctrl+O 打开\nCtrl+B 文件树 | Ctrl+J 日志 | F11 专注模式'
            })
          }
        }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function sendMenu(action: string): void {
  mainWindow?.webContents.send('menu-action', action)
}

// ========== IPC Handlers ==========

// TeX Live
ipcMain.handle('workspace-git', (_, cwd, action, value) => runGit(cwd, action, value))
registerTerminal(() => mainWindow)

ipcMain.handle('detect-texlive', async () => {
  const config = await loadConfig()
  return detectTexLive(config.texlivePath || null)
})

// 编译
ipcMain.handle('compile', async (_event, options) => {
  if (!mainWindow) return null
  const config = await loadConfig()
  const binPath = options.texlivePath || config.texlivePath
  return compileDocument(options, binPath, (message, type) => {
    mainWindow?.webContents.send('compile-progress', { message, type })
  })
})

ipcMain.handle('cancel-compile', async () => cancelCompile())
ipcMain.handle('is-compiling', async () => isCompiling())
ipcMain.handle('clean-aux', async (_event, mainPath: string) => cleanAuxFiles(mainPath))
ipcMain.handle('run-bibtex', async (_event, mainPath: string, texlivePath: string | null) => {
  return runBibtex(mainPath, texlivePath, (message, type) => {
    mainWindow?.webContents.send('compile-progress', { message, type })
  })
})

// Zotero 本地 API（localhost:23119）
ipcMain.handle('zotero-status', async () => zoteroStatus())
ipcMain.handle('zotero-collections', async () => {
  try {
    return { success: true as const, items: await zoteroCollections() }
  } catch (e: any) {
    return { success: false as const, error: String(e?.message || e), items: [] }
  }
})
ipcMain.handle('zotero-search', async (_event, payload: { query?: string; limit?: number; collectionKey?: string }) => {
  try {
    return {
      success: true as const,
      items: await zoteroSearch(payload?.query || '', {
        limit: payload?.limit,
        collectionKey: payload?.collectionKey
      })
    }
  } catch (e: any) {
    return { success: false as const, error: String(e?.message || e), items: [] }
  }
})
ipcMain.handle('zotero-bibtex', async (_event, keys: string[]) => {
  try {
    const items = await zoteroFetchItems(keys)
    const map: Record<string, { citeKey: string; bibtex: string }> = {}
    for (const it of items) {
      const ck = makeCiteKey(it)
      map[it.key] = { citeKey: ck, bibtex: itemToBibtex(it, ck) }
    }
    return { success: true as const, map }
  } catch (e: any) {
    return { success: false as const, error: String(e?.message || e), map: {} }
  }
})
ipcMain.handle('zotero-export-bib', async (_event) => {
  try {
    return await zoteroExportLibraryBib(300)
  } catch (e: any) {
    return { bib: '', count: 0, error: String(e?.message || e) }
  }
})

// SyncTeX 正向：源码行 → PDF 位置
ipcMain.handle('synctex-forward', async (_event, texPath: string, line: number, pdfPath: string, texlivePath: string | null) => {
  return synctexForward(texPath, line, pdfPath, texlivePath)
})

// SyncTeX 反向：PDF 坐标 → 源码行
ipcMain.handle('synctex-backward', async (_event, page: number, x: number, y: number, pdfPath: string, texlivePath: string | null) => {
  return synctexBackward(page, x, y, pdfPath, texlivePath)
})

// 文件
ipcMain.handle('open-file-dialog', async () => {
  if (!mainWindow) return null
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '打开文件',
    filters: [
      { name: 'LaTeX 文件', extensions: ['tex', 'ltx', 'sty', 'cls', 'bib', 'bbl', 'txt'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  })
  if (result.canceled || result.filePaths.length === 0) return null
  const filePath = result.filePaths[0]
  await addRecentFile(filePath)
  return filePath
})

ipcMain.handle('open-folder-dialog', async () => {
  if (!mainWindow) return null
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '打开文件夹',
    properties: ['openDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
})

ipcMain.handle('tex-root', (_, file: string) => resolveTexRoot(file))
ipcMain.handle('paper-lookup', async (_, file: string, root: string | null, key: string, cite: boolean) => {
  const main = await resolveTexRoot(file)
  const paper = await collectPaper(main, root)
  for (const { file, size } of paper.entries.values()) {
    if (size > 12 * 1024 * 1024 || !(cite ? /\.bib$/i : /\.tex$/i).test(file)) continue
    const { content } = await readTextFile(file)
    if (cite) {
      const entry = parseBibContent(content).find(e => e.key === key)
      if (entry) return { entry }
    } else {
      const snippet = labelPreview(content, key)
      if (snippet) return { snippet }
    }
  }
})
ipcMain.handle('preview-image', (_, ...args: Parameters<typeof previewImage>) => previewImage(...args))
ipcMain.handle('submission', async (event, file: string, project: string | null) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return
  const main = await resolveTexRoot(file)
  const paper = await collectPaper(main, project)
  if (paper.warnings.length) {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning', title: '投稿文件检查', message: '以下内容需要核对，仍要打包吗？',
      detail: paper.warnings.join('\n').slice(0, 1800), buttons: ['返回检查', '继续打包'], cancelId: 0, defaultId: 0
    })
    if (result.response !== 1) return
  }
  const result = await dialog.showSaveDialog(mainWindow, {
    title: `导出投稿包（${paper.entries.size} 个文件）`, defaultPath: main.replace(/\.tex$/i, '-submission.zip'),
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
  })
  if (result.canceled || !result.filePath) return
  await archivePaper(paper, result.filePath)
  shell.showItemInFolder(result.filePath)
  return { path: result.filePath, files: [...paper.entries.keys()] }
})
ipcMain.handle('read-file', async (_event, filePath: string) => readTextFile(filePath))
ipcMain.handle('read-pdf', async (_event, filePath: string) => {
  try {
    return await require('fs/promises').readFile(filePath)
  } catch (err: any) {
    console.error('[read-pdf] failed:', err?.message)
    return null
  }
})
let history: ReturnType<typeof recoveryStore> | undefined
function snapshots() { return history ??= recoveryStore(app.getPath('userData')) }
ipcMain.handle('draft-sync', (_, drafts: Draft[]) => snapshots().sync(drafts))
ipcMain.handle('draft-list', (_, path?: string) => snapshots().list(path))
ipcMain.handle('draft-read', (_, id: string) => snapshots().read(id))
ipcMain.handle('draft-dismiss', (_, id: string) => snapshots().dismiss(id))
ipcMain.handle('write-file', async (_event, filePath: string, content: string) => {
  if (existsSync(filePath)) {
    const previous = await readTextFile(filePath)
    if (previous.content !== content) snapshots().backup(filePath, previous.content)
  }
  return writeTextFile(filePath, content)
})
ipcMain.handle('write-binary-file', async (_event, filePath: string, base64: string) =>
  writeBinaryFile(filePath, base64)
)
ipcMain.handle('list-dir', async (_event, dirPath: string, expanded?: string[]) =>
  listDirectory(dirPath, 0, expanded && new Set(expanded)))
ipcMain.handle('create-file', async (_event, dirPath: string, fileName: string) =>
  createFile(dirPath, fileName)
)
ipcMain.handle('create-dir', async (_event, dirPath: string, dirName: string) =>
  createDir(dirPath, dirName)
)
ipcMain.handle('delete-file', async (_event, filePath: string) => deletePath(filePath))
ipcMain.handle('rename-file', async (_event, oldPath: string, newPath: string) =>
  renamePath(oldPath, newPath)
)
ipcMain.handle('copy-path-to-dir', async (_event, srcPath: string, destDir: string) =>
  copyPathToDir(srcPath, destDir)
)
ipcMain.handle('file-stats', async (_event, filePath: string) => getFileStats(filePath))
ipcMain.handle('get-recent-files', async () => getRecentFiles())
ipcMain.handle('add-recent-file', async (_event, filePath: string) => addRecentFile(filePath))
ipcMain.handle('get-recent-workspaces', async () => getRecentWorkspaces())
ipcMain.handle('add-recent-workspace', async (_event, wsPath: string) => addRecentWorkspace(wsPath))
ipcMain.handle('get-template-dir', async () => {
  const config = await loadConfig()
  const userTemplates = path.join(config.texlivePath || '', '..', '..', 'latex-editor-templates')
  // 使用应用内置模板
  if (is.dev) {
    return join(app.getAppPath(), 'src', 'templates')
  }
  return join(process.resourcesPath || app.getAppPath(), 'templates')
})

// 配置
ipcMain.handle('load-config', async () => {
  const c = await loadConfig()
  console.log('[main] load-config →', c.theme, c.showLineNumbers)
  return c
})
ipcMain.handle('save-config', async (_event, config) => {
  const ok = await saveConfig(config)
  console.log('[main] save-config result:', ok)
  return ok
})

// 对话框
ipcMain.handle('choose-directory', async (_event, options?: { title?: string; defaultPath?: string }) => {
  if (!mainWindow) return null
  const result = await dialog.showOpenDialog(mainWindow, {
    title: options?.title || '选择目录',
    defaultPath: options?.defaultPath || undefined,
    properties: ['openDirectory', 'createDirectory']
  })
  if (result.canceled) return null
  return result.filePaths[0] || null
})

ipcMain.handle('save-as-dialog', async (_event, defaultName: string) => {
  if (!mainWindow) return null
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '另存为',
    defaultPath: defaultName,
    filters: [{ name: 'LaTeX 文件', extensions: ['tex'] }]
  })
  if (result.canceled || !result.filePath) return null
  return result.filePath
})

ipcMain.handle('export-pdf-dialog', async (_event, srcPath: string) => {
  if (!mainWindow) return null
  const defaultName = srcPath.replace(/\.tex$/i, '.pdf')
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出 PDF',
    defaultPath: defaultName,
    filters: [{ name: 'PDF 文件', extensions: ['pdf'] }]
  })
  if (result.canceled || !result.filePath) return null
  const fs = require('fs')
  try {
    fs.copyFileSync(srcPath, result.filePath)
    return result.filePath
  } catch {
    return null
  }
})

ipcMain.handle('open-external', async (_event, url: string) => {
  if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
})

ipcMain.handle('open-pdf-external', async (_event, pdfPath: string) => {
  if (/\.pdf$/i.test(pdfPath)) await shell.openPath(pdfPath)
})

// 在系统文件资源管理器中打开文件/文件夹
ipcMain.handle('show-in-explorer', async (_event, targetPath: string) => {
  if (!targetPath) return false
  const fs = require('fs')
  try {
    if (!fs.existsSync(targetPath)) return false
    shell.showItemInFolder(targetPath)
    return true
  } catch (err: any) {
    console.error('[show-in-explorer]', err)
    return false
  }
})

// 打开内置 TeX Live 安装说明 PDF
ipcMain.handle('open-texlive-guide', async () => {
  const fs = require('fs')
  const candidates = [
    is.dev
      ? join(app.getAppPath(), 'resources', 'texlive-install-guide.pdf')
      : join(process.resourcesPath || '', 'texlive-install-guide.pdf'),
    join(app.getAppPath(), 'resources', 'texlive-install-guide.pdf')
  ]
  for (const p of candidates) {
    if (p && fs.existsSync(p)) {
      const err = await shell.openPath(p)
      if (!err) return true
    }
  }
  // 兜底：打开官方下载页
  await shell.openExternal('https://tug.org/texlive/windows.html')
  return false
})

ipcMain.handle('show-notification', async (_event, title: string, body: string) => {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show()
  }
})

ipcMain.handle('set-title', async (_event, title: string) => {
  mainWindow?.setTitle(title)
})

// 检查更新（GitHub API）
ipcMain.handle('check-update', async () => {
  const current = app.getVersion()
  try {
    const res = await fetch('https://api.github.com/repos/lyzcmdxz/LaTeX-Editor/releases/latest', {
      signal: AbortSignal.timeout(10000), redirect: 'error'
    })
    if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`)
    const data = await res.json() as { tag_name: string }
    const latest = String(data.tag_name || '').replace(/^v/, '')
    // 语义化版本比较，避免 1.0.10 < 1.0.5 误判
    const parseVer = (v: string) => v.split('.').map((n) => parseInt(n, 10) || 0)
    const lv = parseVer(latest)
    const cv = parseVer(current)
    let hasUpdate = false
    for (let i = 0; i < Math.max(lv.length, cv.length); i++) {
      const a = lv[i] || 0
      const b = cv[i] || 0
      if (a > b) { hasUpdate = true; break }
      if (a < b) { hasUpdate = false; break }
    }
    if (!latest) throw new Error('缺少版本号')
    return { success: true, current, latest, hasUpdate, url: 'https://github.com/lyzcmdxz/LaTeX-Editor/releases/latest' }
  } catch (err: any) {
    return { success: false, error: err?.message || '网络请求失败', current }
  }
})

ipcMain.handle('protect-key', (_, key: string, decrypt: boolean) => {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('系统安全存储不可用')
  }
  return decrypt ? safeStorage.decryptString(Buffer.from(key, 'base64')) : safeStorage.encryptString(key).toString('base64')
})

// 关于墨灵TeX
ipcMain.handle('show-about', async () => {
  if (!mainWindow) return
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: '关于 墨灵TeX',
    message: `墨灵TeX v${app.getVersion()}`,
    detail: '本地 LaTeX 编辑器 — 编辑·编译·预览·AI 助手\n\n开源协议：MIT\n仓库：github.com/lyzcmdxz/LaTeX-Editor\n\n编译使用本机 TeX Live。AI 对话和附件发送至所配置的服务。'
  })
})

// 窗口控制（无边框窗口）
ipcMain.handle('window-minimize', () => { mainWindow?.minimize() })
ipcMain.handle('window-maximize', () => {
  if (mainWindow?.isMaximized()) mainWindow.unmaximize()
  else mainWindow?.maximize()
})
ipcMain.handle('window-close', event => {
  if (event.sender !== mainWindow?.webContents) return
  rendererReady = false
  mainWindow.close()
})
ipcMain.handle('window-is-maximized', () => mainWindow?.isMaximized() ?? false)
ipcMain.handle('window-toggle-maximize', () => {
  if (mainWindow?.isMaximized()) mainWindow.unmaximize()
  else mainWindow?.maximize()
  return mainWindow?.isMaximized() ?? false
})

// 编译完成后通知
ipcMain.handle('notify-compile-done', async (_event, success: boolean) => {
  const config = await loadConfig()
  if (config.notifications && Notification.isSupported()) {
    new Notification({
      title: success ? '编译成功' : '编译失败',
      body: success ? 'PDF 已更新' : '请查看编译日志中的错误信息'
    }).show()
  }
})

// AI 助手：获取可用模型列表
ipcMain.handle('ai-fetch-models', async (_event, options: { apiBase: string; apiKey: string }) => {
  const { apiBase, apiKey } = options
  try {
    const url = apiBase.replace(/\/+$/, '') + '/models'
    const resp = await fetch(url, {
      headers: { 'Authorization': `Bearer ${apiKey}` }
    })
    if (!resp.ok) {
      return { success: false, error: `HTTP ${resp.status}`, models: [] }
    }
    const data = await resp.json()
    const models = (data.data || []).map((m: any) => ({
      id: m.id,
      name: m.id,
      owned_by: m.owned_by || ''
    }))
    return { success: true, models }
  } catch (err: any) {
    return { success: false, error: err.message, models: [] }
  }
})

// AI 助手：中断当前请求
let aiAbortController: AbortController | null = null
ipcMain.handle('ai-cancel', () => {
  if (aiAbortController) {
    aiAbortController.abort()
    mainWindow?.webContents.send('ai-stream', { type: 'cancelled' })
    return true
  }
  return false
})

// AI 助手：Kilo Code 风格 agent 循环（用户可配步数 + doom loop + 末轮收束）
ipcMain.handle('ai-chat', async (_event, options: {
  apiKey: string
  apiBase: string
  model: string
  messages: Array<{ role: string; content: string }>
  temperature?: number
  reasoningEffort?: 'low' | 'medium' | 'high'
  workspaceRoot?: string | null
  texlivePath?: string | null
  enableTools?: boolean
  permissionMode?: string
  maxSteps?: number
}) => {
  const {
    apiKey, apiBase, model, messages,
    temperature = 0.2,
    reasoningEffort,
    workspaceRoot, texlivePath: tlPath,
    enableTools = true, permissionMode = 'ask',
    maxSteps
  } = options

  if (aiAbortController) return { success: false, error: '请等待上一轮任务结束' }
  aiAbortController = new AbortController()
  try {
    setWorkspace(workspaceRoot || null)
    const cfgForAi = await loadConfig()
    setTexlivePath(tlPath || cfgForAi.texlivePath || null)
    const signal = aiAbortController.signal
    const result = await runAgentLoop({
      apiKey,
      apiBase,
      model,
      messages: messages as any[],
      temperature,
      reasoningEffort,
      enableTools,
      permissionMode,
      maxSteps,
      signal,
      send: (payload) => {
        mainWindow?.webContents.send('ai-stream', payload)
      },
      onFileChanged: (path) => {
        mainWindow?.webContents.send('file-changed', { path })
      }
    })
    return result
  } finally {
    setWorkspace(null)
    aiAbortController = null
  }
})
