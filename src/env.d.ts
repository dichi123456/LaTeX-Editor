/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

declare module '*.svg' {
  const src: string
  export default src
}

interface HistoryItem { id: string; name: string; path: string | null; time: number; length: number }
interface Window {
  electronAPI: {
    paperLookup(file: string, root: string | null, key: string, cite: boolean): Promise<{entry?:import('./utils/bibtex').BibEntry; snippet?:string} | undefined>
    previewImage(source: string, project: string | null, main: string | null, name: string, head: string): Promise<{name: string; bytes: Uint8Array} | null>
    submission(file: string, root: string | null): Promise<{path:string; files:string[]} | undefined>
    detachPdf(path: string, page: number): Promise<boolean>
    pdfRelay(msg: import('./types/preview').PreviewSignal): void
    onPdfSignal(cb: (msg: import('./types/preview').PreviewSignal) => void): () => void
    syncDrafts(drafts: {id: string; name: string; path: string | null; content: string}[]): Promise<void>
    historyList(path?: string): Promise<HistoryItem[]>
    historyRead(id: string): Promise<{name:string; content:string}>
    historyDismiss(id: string): Promise<void>
    git: (cwd: string, action: import('./types/git').GitAction, value?: string) => Promise<import('./types/git').GitResult>
    terminal: {
      copy(text: string): void
      readClipboard(): string
      open(root: string | null, file: string | null, cols: number, rows: number): Promise<string>
      input(data: string): void
      resize(cols: number, rows: number): void
      close(): void
      listen(callback: (data: string, exited: boolean) => void): () => void
    }
    // 文件
    openFile: () => Promise<string | null>
    openFolder: () => Promise<string | null>
    texRoot: (file: string) => Promise<string>
    readFile: (filePath: string) => Promise<{ content: string; encoding: string }>
    writeFile: (filePath: string, content: string) => Promise<boolean>
    writeBinaryFile: (filePath: string, base64: string) => Promise<boolean>
    readPdf: (filePath: string) => Promise<Uint8Array | null>
    listDir: (dirPath: string, expanded?: string[]) => Promise<DirEntry[]>
    createFile: (dirPath: string, fileName: string) => Promise<string | null>
    createDir: (dirPath: string, dirName: string) => Promise<string | null>
    deleteFile: (filePath: string) => Promise<boolean>
    renameFile: (oldPath: string, newPath: string) => Promise<boolean>
    copyPathToDir: (srcPath: string, destDir: string) => Promise<string | null>
    getFileStats: (filePath: string) => Promise<{ size: number; mtime: number } | null>
    getRecentFiles: () => Promise<string[]>
    addRecentFile: (filePath: string) => Promise<void>
    getRecentWorkspaces: () => Promise<string[]>
    addRecentWorkspace: (wsPath: string) => Promise<void>
    getTemplateDir: () => Promise<string>

    // 编译
    detectTexLive: () => Promise<{ found: boolean; path: string | null; engine: string | null }>
    compile: (options: CompileOptions) => Promise<CompileResult>
    cancelCompile: () => Promise<boolean>
    isCompiling: () => Promise<boolean>
    cleanAuxFiles: (mainPath: string) => Promise<string[]>
    runBibtex: (mainPath: string, texlivePath: string | null) => Promise<{ success: boolean; log: string }>
    zoteroStatus: () => Promise<{ ok: boolean; hasBBT: boolean; message: string; itemCount?: number }>
    zoteroCollections: () => Promise<{ success: boolean; error?: string; items: Array<{ key: string; name: string; numItems?: number }> }>
    zoteroSearch: (payload: { query?: string; limit?: number; collectionKey?: string }) => Promise<{
      success: boolean
      error?: string
      items: Array<{ key: string; title: string; authors: string; year: string; venue: string; itemType: string; citeKey: string }>
    }>
    zoteroBibtex: (keys: string[]) => Promise<{
      success: boolean
      error?: string
      map: Record<string, { citeKey: string; bibtex: string }>
    }>
    zoteroExportBib: () => Promise<{ bib: string; count: number; error?: string }>
    synctexForward: (texPath: string, line: number, pdfPath: string, texlivePath: string | null) => Promise<{
      success: boolean
      page: number | null
      x: number | null
      y: number | null
      error?: string
    }>
    synctexBackward: (page: number, x: number, y: number, pdfPath: string, texlivePath: string | null) => Promise<{
      success: boolean
      line: number | null
      file: string | null
      error?: string
    }>

    // 配置
    loadConfig: () => Promise<AppConfig>
    saveConfig: (config: AppConfig) => Promise<boolean>

    // 对话框 / 系统
    chooseDirectory: (options?: { title?: string; defaultPath?: string }) => Promise<string | null>
    saveAs: (defaultName: string) => Promise<string | null>
    openExternal: (url: string) => Promise<void>
    openPdfExternal: (pdfPath: string) => Promise<void>
    showInExplorer: (targetPath: string) => Promise<boolean>
    openTexLiveGuide: () => Promise<boolean>
    exportPdf: (srcPath: string) => Promise<string | null>
    showNotification: (title: string, body: string) => Promise<void>
    setTitle: (title: string) => Promise<void>
    checkUpdate: () => Promise<{ success: boolean; current: string; latest?: string; hasUpdate?: boolean; url?: string; error?: string }>
    protectKey: (key: string, decrypt: boolean) => Promise<string>
    showAbout: () => Promise<void>
    windowMinimize: () => Promise<void>
    windowMaximize: () => Promise<void>
    windowClose: () => Promise<void>
    windowToggleMaximize: () => Promise<boolean>
    windowIsMaximized: () => Promise<boolean>
    aiFetchModels: (options: { apiBase: string; apiKey: string }) => Promise<{ success: boolean; error?: string; models: Array<{ id: string; name: string; owned_by: string }> }>
    aiCancel: () => Promise<boolean>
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
    }) => Promise<{ success: boolean; content?: string; error?: string; reasoning?: string }>
    onAiStream: (cb: (data: { type: string; text?: string; toolName?: string; args?: string; result?: string; success?: boolean; current?: number; max?: number; final?: boolean }) => void) => () => void
    onFileChanged: (cb: (data: { path: string }) => void) => () => void
    notifyCompileDone: (success: boolean) => Promise<void>

    // 事件
    onCompileProgress: (cb: (data: { message: string; type: string }) => void) => () => void
    onFileOpened: (cb: (filePath: string) => void) => () => void
    onMenuAction: (cb: (action: string) => void) => () => void
  }
}

interface DirEntry {
  name: string
  path: string
  isDirectory: boolean
  children?: DirEntry[]
}

interface CompileOptions {
  filePath: string
  engine: string
  extraArgs?: string[]
  timeout?: number
  texlivePath?: string | null
  draft?: boolean
}

interface CompileResult {
  success: boolean
  pdfPath: string | null
  logPath: string | null
  log: string
  errors: CompileIssue[]
  warnings: CompileIssue[]
  duration: number
}

interface CompileIssue {
  type: 'error' | 'warning'
  message: string
  line: number | null
  file: string | null
}

interface AppConfig {
  engine: string
  extraArgs: string
  timeout: number
  autoSave: boolean
  autoSaveInterval: number
  autoCompile: boolean
  theme: import('./themes').ThemeName
  texlivePath: string
  showLineNumbers: boolean
  fontSize: number
  fontFamily: string
  lastOpenFolder: string | null
  lastOpenFile: string | null
  notifications: boolean
  hideTips: boolean
  skipUpdatePrompt: boolean
  skipSavedExitPrompt: boolean
  skipSaveAsPrompt: boolean
  mainWindow: { width: number; height: number }
}

declare module '*?inline' {
  const dataUrl: string
  export default dataUrl
}
