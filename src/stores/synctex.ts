import { defineStore } from 'pinia'
import { nextTick, ref } from 'vue'
import { useCompileStore } from './compile'
import { useDocStore } from './docs'

export const useSyncTexStore = defineStore('synctex', () => {
  const docStore = useDocStore()
  const compileStore = useCompileStore()
  const initialPage = ref(0)
  const detached = ref(false)
  const target = ref<{ page: number; x: number | null; y: number | null } | null>(null)

  // 正向同步：编辑器 双击/Ctrl+Click/右键 → 跳转 PDF（走官方 synctex CLI）
  async function forward(line: number) {
    if (!line) return

    const texPath = docStore.activeTab?.path || docStore.mainTexPath
    const pdfPath = compileStore.activePdfTab?.path || compileStore.lastResult?.pdfPath
    if (!texPath || !/\.tex$/i.test(texPath)) {
      compileStore.appendLiveLog('[SyncTeX] 请先打开一个 .tex 文件\n')
      return
    }
    if (!pdfPath) {
      compileStore.appendLiveLog('[SyncTeX] 请先编译生成 PDF\n')
      return
    }

    const tl = compileStore.texLivePath
    const result = await window.electronAPI.synctexForward(texPath, line, pdfPath, tl)
    if (result.success && result.page) {
      const coords = { page: result.page, x: result.x, y: result.y }
      target.value = coords
      if (detached.value) window.electronAPI.pdfRelay({ kind: 'target', ...coords })
    } else {
      compileStore.appendLiveLog(`[SyncTeX] 正向同步失败：${result.error || '未找到对应位置'}（第 ${line} 行）\n`)
    }
  }

  const notice = ref('')
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let inverseRequest = 0
  function reportError(message: string) {
    compileStore.appendLiveLog(`[SyncTeX] 反向同步失败：${message}\n`)
    notice.value = message
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => { notice.value = '' }, 4500)
  }

  async function backward(page: number, x: number, y: number) {
    const pdfPath = compileStore.activePdfTab?.path
    if (!page || !pdfPath) return
    const request = ++inverseRequest
    const current = () => request === inverseRequest && pdfPath === compileStore.activePdfTab?.path
    notice.value = ''
    try {
      const result = await window.electronAPI.synctexBackward(page, x, y, pdfPath, compileStore.texLivePath)
      if (!current()) return
      const { file, line } = result
      if (!result.success || !file || !line) return reportError(result.error || '未匹配到源码，请重新编译主文档。')
      // Windows 路径的大小写和斜杠可能不同，优先使用已打开的版本，保留未保存的内容。
      const normalize = (p: string) => p.replace(/\\/g, '/').toLowerCase()
      const existing = docStore.tabs.find(t => t.path && normalize(t.path) === normalize(file))
      const tab = await docStore.openFile(existing?.path || file)
      await nextTick()
      if (!current() || tab.id !== docStore.activeTabId) return
      window.dispatchEvent(new CustomEvent('jump-to-line', { detail: { line, file } }))
    } catch (err) {
      if (current()) reportError('无法定位源码。' + String(err))
    }
  }

  return { initialPage, detached, target, forward, backward, notice }
})
