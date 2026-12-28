import { app, ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import { dirname, join } from 'node:path'
import type { IPty } from 'node-pty'

export function registerTerminal(window: () => BrowserWindow | null) {
  let shell: IPty | undefined
  const allowed = (event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>) =>
    event.sender === window()?.webContents && event.senderFrame === event.sender.mainFrame
  const dimension = (n: number) => Number.isInteger(n) ? Math.min(1000, Math.max(2, n)) : 24

  function close() {
    const current = shell
    shell = undefined
    current?.kill()
  }

  app.on('before-quit', close)
  ipcMain.handle('terminal-open', (event, root: string | null, file: string | null, cols: number, rows: number) => {
    if (!allowed(event)) throw new Error('仅允许编辑器主窗口打开终端')
    const sender = event.sender
    const cwd = root || (file && dirname(file)) || app.getPath('home')
    close()
    const pty: typeof import('node-pty') = require('node-pty')
    const cmd = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
    const session = pty.spawn(cmd, ['/d'], {
      cwd, cols: dimension(cols), rows: dimension(rows), useConpty: true
    })
    shell = session
    const dispose = () => { if (shell === session) close() }
    sender.once('destroyed', dispose)
    sender.once('render-process-gone', dispose)
    sender.once('did-start-loading', dispose)
    session.onData(data => {
      if (shell === session && !sender.isDestroyed()) sender.send('terminal-output', data, false)
    })
    session.onExit(({ exitCode }) => {
      sender.removeListener('destroyed', dispose)
      sender.removeListener('render-process-gone', dispose)
      sender.removeListener('did-start-loading', dispose)
      if (shell !== session) return
      shell = undefined
      if (!sender.isDestroyed()) sender.send('terminal-output', '\r\n[终端已退出，代码 ' + exitCode + ']', true)
    })
    return cwd
  })
  ipcMain.on('terminal-input', (event, data) => {
    if (allowed(event) && typeof data === 'string') shell?.write(data)
  })
  ipcMain.on('terminal-resize', (event, cols, rows) => {
    if (allowed(event)) shell?.resize(dimension(cols), dimension(rows))
  })
  ipcMain.on('terminal-close', event => { if (allowed(event)) close() })
}
