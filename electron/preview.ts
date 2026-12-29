import { BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'node:path'
import { is } from '@electron-toolkit/utils'
import type { PreviewSignal } from '../src/types/preview'

export function registerPreview(editor: BrowserWindow) {
  let preview: BrowserWindow | undefined
  let current: Extract<PreviewSignal, { kind: 'document' }> | undefined
  let ready = false
  const send = (msg: PreviewSignal) => {
    if (!editor.isDestroyed()) editor.webContents.send('pdf-signal', msg)
  }
  ipcMain.handle('detach-pdf', async (event, file: string, page: number) => {
    if (event.sender !== editor.webContents || !/\.pdf$/i.test(file)) return false
    current = { kind: 'document', path: file, page }
    if (preview) {
      if (ready) preview.webContents.send('pdf-signal', current)
      preview.show()
      return true
    }
    const home = screen.getDisplayMatching(editor.getBounds())
    const second = screen.getAllDisplays().find(d => d.id !== home.id)
    const area = (second || home).workArea
    const width = Math.min(area.width, second ? area.width : 940)
    const height = Math.min(area.height, second ? area.height : 1000)
    const win = new BrowserWindow({
      x: area.x + area.width - width, y: area.y, width, height,
      minWidth: 460, minHeight: 320, show: false, autoHideMenuBar: true,
      title: '墨灵TeX · PDF', icon: join(__dirname, '../../resources/icon.png'),
      webPreferences: { preload: join(__dirname, '../preload/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
    })
    preview = win
    win.setMenu(null)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.on('closed', () => {
      preview = undefined
      send({ kind: 'closed', path: current?.path, page: current?.page })
      current = undefined
      ready = false
    })
    win.webContents.on('render-process-gone', () => win.destroy())
    try {
      if (is.dev && process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL + '#pdf')
      else await win.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'pdf' })
      if (win.isDestroyed()) return false
      win.show()
      return true
    } catch (e) {
      if (!win.isDestroyed()) win.destroy()
      throw e
    }
  })
  const relay = (event: Electron.IpcMainEvent, msg: PreviewSignal) => {
    if (!preview) return
    if (event.sender === editor.webContents) {
      if (msg.kind === 'close') return preview.close()
      if (msg.kind === 'document' && /\.pdf$/i.test(msg.path)) current = msg
      else if (msg.kind !== 'target') return
      if (ready) preview.webContents.send('pdf-signal', msg)
    } else if (event.sender === preview.webContents) {
      if (msg.kind === 'ready') {
        ready = true
        if (current) preview.webContents.send('pdf-signal', current)
      } else if (msg.kind === 'position' && current && current.path === msg.path) {
        if (Number.isSafeInteger(msg.page) && msg.page > 0) current.page = msg.page
      } else if (msg.kind === 'inverse' && current?.path === msg.path) {
        send(msg)
        if (editor.isMinimized()) editor.restore()
        editor.focus()
      }
    }
  }
  ipcMain.on('pdf-relay', relay)
  editor.webContents.on('did-start-loading', () => preview?.destroy())
  editor.webContents.on('render-process-gone', () => preview?.destroy())
  editor.once('closed', () => {
    ipcMain.removeHandler('detach-pdf')
    ipcMain.off('pdf-relay', relay)
    preview?.destroy()
  })
}
