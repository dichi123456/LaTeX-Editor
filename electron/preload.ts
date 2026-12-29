import type { PreviewSignal } from '../src/types/preview'
import { ipcRenderer, contextBridge, clipboard } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { DirEntry } from './file'
import type { CompileOptions, CompileResult } from './compiler'
import type { AppConfig } from './config'

// 自定义 API
const api = {
  paperLookup: (file: string, root: string | null, key: string, cite: boolean) => ipcRenderer.invoke('paper-lookup', file, root, key, cite),
  previewImage: (...args: [string, string | null, string | null, string, string]) => ipcRenderer.invoke('preview-image', ...args),
  submission: (file: string, root: string | null) => ipcRenderer.invoke('submission', file, root),
  detachPdf: (path: string, page: number) => ipcRenderer.invoke('detach-pdf', path, page),
  pdfRelay: (signal: PreviewSignal) => ipcRenderer.send('pdf-relay', signal),
  onPdfSignal: (cb: (msg: PreviewSignal) => void) => {
    const handler = (_: unknown, msg: PreviewSignal) => cb(msg)
    ipcRenderer.on('pdf-signal', handler)
    return () => ipcRenderer.off('pdf-signal', handler)
  },
  syncDrafts: (drafts: unknown[]) => ipcRenderer.invoke('draft-sync', drafts),
  historyList: (path?: string) => ipcRenderer.invoke('draft-list', path),
  historyRead: (id: string) => ipcRenderer.invoke('draft-read', id),
  historyDismiss: (id: string) => ipcRenderer.invoke('draft-dismiss', id),
  git: (cwd: string, action: string, value?: string) => ipcRenderer.invoke('workspace-git', cwd, action, value),
  terminal: {
    copy: (text: string) => clipboard.writeText(text),
    readClipboard: () => clipboard.readText(),
    open: (root: string | null, file: string | null, cols: number, rows: number) =>
      ipcRenderer.invoke('terminal-open', root, file, cols, rows),
    input: (data: string) => ipcRenderer.send('terminal-input', data),
    resize: (cols: number, rows: number) => ipcRenderer.send('terminal-resize', cols, rows),
    close: () => ipcRenderer.send('terminal-close'),
    listen: (callback: (data: string, exited: boolean) => void) => {
      const listener = (_: Electron.IpcRendererEvent, data: string, exited: boolean) => callback(data, exited)
      ipcRenderer.on('terminal-output', listener)
      return () => { ipcRenderer.removeListener('terminal-output', listener) }
    }
  },
  // 文件
  openFile: (): Promise<string | null> => ipcRenderer.invoke('open-file-dialog'),
  openFolder: (): Promise<string | null> => ipcRenderer.invoke('open-folder-dialog'),
  texRoot: (file: string): Promise<string> => ipcRenderer.invoke('tex-root', file),
  readFile: (filePath: string): Promise<{ content: string; encoding: string }> =>
    ipcRenderer.invoke('read-file', filePath),
  readPdf: (filePath: string): Promise<Uint8Array | null> =>
    ipcRenderer.invoke('read-pdf', filePath),
  writeFile: (filePath: string, content: string): Promise<boolean> =>
    ipcRenderer.invoke('write-file', filePath, content),
  writeBinaryFile: (filePath: string, base64: string): Promise<boolean> =>
    ipcRenderer.invoke('write-binary-file', filePath, base64),
  listDir: (dirPath: string, expanded?: string[]): Promise<DirEntry[]> => ipcRenderer.invoke('list-dir', dirPath, expanded),
  createFile: (dirPath: string, fileName: string): Promise<string | null> =>
    ipcRenderer.invoke('create-file', dirPath, fileName),
  createDir: (dirPath: string, dirName: string): Promise<string | null> =>
    ipcRenderer.invoke('create-dir', dirPath, dirName),
  deleteFile: (filePath: string): Promise<boolean> => ipcRenderer.invoke('delete-file', filePath),
  renameFile: (oldPath: string, newPath: string): Promise<boolean> =>
    ipcRenderer.invoke('rename-file', oldPath, newPath),
  copyPathToDir: (srcPath: string, destDir: string): Promise<string | null> =>
    ipcRenderer.invoke('copy-path-to-dir', srcPath, destDir),
  getFileStats: (filePath: string): Promise<{ size: number; mtime: number } | null> =>
    ipcRenderer.invoke('file-stats', filePath),
  getRecentFiles: (): Promise<string[]> => ipcRenderer.invoke('get-recent-files'),
  addRecentFile: (filePath: string): Promise<void> =>
    ipcRenderer.invoke('add-recent-file', filePath),
  getRecentWorkspaces: (): Promise<string[]> => ipcRenderer.invoke('get-recent-workspaces'),
  addRecentWorkspace: (wsPath: string): Promise<void> =>
    ipcRenderer.invoke('add-recent-workspace', wsPath),
  getTemplateDir: (): Promise<string> => ipcRenderer.invoke('get-template-dir'),

  // 编译
  detectTexLive: (): Promise<{ found: boolean; path: string | null; engine: string | null }> =>
    ipcRenderer.invoke('detect-texlive'),
  compile: (options: CompileOptions): Promise<CompileResult> =>
    ipcRenderer.invoke('compile', options),
  cancelCompile: (): Promise<boolean> => ipcRenderer.invoke('cancel-compile'),
  isCompiling: (): Promise<boolean> => ipcRenderer.invoke('is-compiling'),
  cleanAuxFiles: (mainPath: string): Promise<string[]> => ipcRenderer.invoke('clean-aux', mainPath),
  runBibtex: (mainPath: string, texlivePath: string | null): Promise<{ success: boolean; log: string }> =>
    ipcRenderer.invoke('run-bibtex', mainPath, texlivePath),

  // Zotero 本地 API
  zoteroStatus: (): Promise<{ ok: boolean; hasBBT: boolean; message: string; itemCount?: number }> =>
    ipcRenderer.invoke('zotero-status'),
  zoteroCollections: (): Promise<{ success: boolean; error?: string; items: Array<{ key: string; name: string; numItems?: number }> }> =>
    ipcRenderer.invoke('zotero-collections'),
  zoteroSearch: (payload: { query?: string; limit?: number; collectionKey?: string }): Promise<{ success: boolean; error?: string; items: Array<{ key: string; title: string; authors: string; year: string; venue: string; itemType: string; citeKey: string }> }> =>
    ipcRenderer.invoke('zotero-search', payload),
  zoteroBibtex: (keys: string[]): Promise<{ success: boolean; error?: string; map: Record<string, { citeKey: string; bibtex: string }> }> =>
    ipcRenderer.invoke('zotero-bibtex', keys),
  zoteroExportBib: (): Promise<{ bib: string; count: number; error?: string }> =>
    ipcRenderer.invoke('zotero-export-bib'),
  synctexForward: (texPath: string, line: number, pdfPath: string, texlivePath: string | null): Promise<{
    success: boolean
    page: number | null
    x: number | null
    y: number | null
    error?: string
  }> => ipcRenderer.invoke('synctex-forward', texPath, line, pdfPath, texlivePath),
  synctexBackward: (page: number, x: number, y: number, pdfPath: string, texlivePath: string | null): Promise<{
    success: boolean
    line: number | null
    file: string | null
    error?: string
  }> => ipcRenderer.invoke('synctex-backward', page, x, y, pdfPath, texlivePath),

  // 配置
  loadConfig: (): Promise<AppConfig> => ipcRenderer.invoke('load-config'),
  saveConfig: (config: AppConfig): Promise<boolean> => ipcRenderer.invoke('save-config', config),

  // 系统
  chooseDirectory: (options?: { title?: string; defaultPath?: string }): Promise<string | null> =>
    ipcRenderer.invoke('choose-directory', options),
  saveAs: (defaultName: string): Promise<string | null> =>
    ipcRenderer.invoke('save-as-dialog', defaultName),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('open-external', url),
  openPdfExternal: (pdfPath: string): Promise<void> =>
    ipcRenderer.invoke('open-pdf-external', pdfPath),
  showInExplorer: (targetPath: string): Promise<boolean> =>
    ipcRenderer.invoke('show-in-explorer', targetPath),
  openTexLiveGuide: (): Promise<boolean> => ipcRenderer.invoke('open-texlive-guide'),
  exportPdf: (srcPath: string): Promise<string | null> =>
    ipcRenderer.invoke('export-pdf-dialog', srcPath),
  showNotification: (title: string, body: string): Promise<void> =>
    ipcRenderer.invoke('show-notification', title, body),
  setTitle: (title: string): Promise<void> => ipcRenderer.invoke('set-title', title),
  checkUpdate: (): Promise<{ success: boolean; current: string; latest?: string; hasUpdate?: boolean; url?: string; error?: string }> =>
    ipcRenderer.invoke('check-update'),
  protectKey: (key: string, decrypt: boolean): Promise<string> => ipcRenderer.invoke('protect-key', key, decrypt),
  showAbout: (): Promise<void> => ipcRenderer.invoke('show-about'),
  notifyCompileDone: (success: boolean): Promise<void> =>
    ipcRenderer.invoke('notify-compile-done', success),

  // 窗口控制
  windowMinimize: (): Promise<void> => ipcRenderer.invoke('window-minimize'),
  windowMaximize: (): Promise<void> => ipcRenderer.invoke('window-maximize'),
  windowClose: (): Promise<void> => ipcRenderer.invoke('window-close'),
  windowToggleMaximize: (): Promise<boolean> => ipcRenderer.invoke('window-toggle-maximize'),
  windowIsMaximized: (): Promise<boolean> => ipcRenderer.invoke('window-is-maximized'),

  // AI 助手
  aiFetchModels: (options: { apiBase: string; apiKey: string }): Promise<{ success: boolean; error?: string; models: Array<{ id: string; name: string; owned_by: string }> }> =>
    ipcRenderer.invoke('ai-fetch-models', options),
  aiCancel: (): Promise<boolean> => ipcRenderer.invoke('ai-cancel'),
  aiChat: (options: {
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
  }): Promise<{ success: boolean; content?: string; error?: string; reasoning?: string }> =>
    ipcRenderer.invoke('ai-chat', options),
  onAiStream: (cb: (data: { type: string; text?: string; toolName?: string; args?: string; result?: string; success?: boolean; current?: number; max?: number; final?: boolean }) => void): (() => void) => {
    const handler = (_e: unknown, data: any): void => cb(data)
    ipcRenderer.on('ai-stream', handler)
    return () => ipcRenderer.removeListener('ai-stream', handler)
  },
  onFileChanged: (cb: (data: { path: string }) => void): (() => void) => {
    const handler = (_e: unknown, data: { path: string }): void => cb(data)
    ipcRenderer.on('file-changed', handler)
    return () => ipcRenderer.removeListener('file-changed', handler)
  },

  // 事件
  onCompileProgress: (cb: (data: { message: string; type: string }) => void): (() => void) => {
    const handler = (_e: unknown, data: { message: string; type: string }): void => cb(data)
    ipcRenderer.on('compile-progress', handler)
    return () => ipcRenderer.removeListener('compile-progress', handler)
  },
  onFileOpened: (cb: (filePath: string) => void): (() => void) => {
    const handler = (_e: unknown, filePath: string): void => cb(filePath)
    ipcRenderer.on('file-opened', handler)
    ipcRenderer.send('files-ready')
    return () => ipcRenderer.removeListener('file-opened', handler)
  },
  onMenuAction: (cb: (action: string) => void): (() => void) => {
    const handler = (_e: unknown, action: string): void => cb(action)
    ipcRenderer.on('menu-action', handler)
    return () => ipcRenderer.removeListener('menu-action', handler)
  }
}

// 使用 contextBridge 安全暴露
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electronAPI', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electronAPI = api
}
