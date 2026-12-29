<script setup lang="ts">
import { ask } from '../utils/dialog'
import { onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { useConfigStore } from '../stores/config'
import { useDocStore } from '../stores/docs'

const props = defineProps<{ visible: boolean }>()
defineEmits<{ hide: [] }>()
const docs = useDocStore()
const host = ref<HTMLDivElement>()
const api = window.electronAPI.terminal
const term = new Terminal({
  cursorBlink: true, fontSize: 14, fontFamily: 'Consolas, "Microsoft YaHei", monospace',

  scrollback: 2000, windowsPty: { backend: 'conpty' }
})
const config = useConfigStore()
watch(() => config.themeVersion, () => {
  const css = getComputedStyle(document.documentElement)
  const color = (key: string) => css.getPropertyValue('--' + key).trim()
  term.options.theme = {
    background: color('bg-primary'), foreground: color('text-primary'), cursor: color('accent'),
    blue: color('syntax-function'), green: color('syntax-string'), magenta: color('syntax-keyword'),
    yellow: color('syntax-type'), red: color('syntax-property'), cyan: color('syntax-escape')
  }
}, { immediate: true })
const fit = new FitAddon()
const cwd = ref('')
const running = ref(false)
const starting = ref(false)
let unsubscribe: (() => void) | undefined

const selected = ref(false)

function copySelection() {
  if (!term.hasSelection()) return
  api.copy(term.getSelection())
  term.clearSelection()
  term.focus()
}

async function pasteText(text: string) {
  if (!running.value || !text) return
  term.focus()
  // 避免复制命令时带入行尾换行，导致用户还未确认就执行。
  const input = text.replace(/[\r\n]+$/, '')
  if (/[\r\n]/.test(input) && !await ask('粘贴多行内容可能会立即执行命令。继续粘贴？\n\n' + input.slice(0, 300))) return
  if (input) term.paste(input)
}

function pasteClipboard() {
  pasteText(api.readClipboard())
}

function onShortcut(e: KeyboardEvent) {
  if (e.altKey || e.isComposing) return
  const key = e.key.toLowerCase()
  const copy = e.ctrlKey && (key === 'c' || key === 'insert')
  const paste = (e.ctrlKey && key === 'v') || (e.shiftKey && key === 'insert')
  // 没有选区的 Ctrl+C 交给终端中断前台程序。
  if (!paste && !(copy && (term.hasSelection() || e.shiftKey))) return
  e.preventDefault()
  e.stopPropagation()
  if (e.repeat) return
  if (paste) pasteClipboard()
  else copySelection()
}

function resize() {
  if (host.value?.clientWidth && host.value.clientHeight) fit.fit()
}
const observer = new ResizeObserver(resize)
async function start() {
  if (starting.value || (running.value && !await ask('重启终端会结束当前命令，确定继续？'))) return
  starting.value = true
  term.reset()
  resize()
  term.focus()
  running.value = true
  try {
    cwd.value = await api.open(docs.activeProject, docs.activeTab?.path || null, term.cols, term.rows)
  } catch (err) {
    running.value = false
    term.writeln('终端启动失败 ' + String(err))
  } finally {
    starting.value = false
  }
}
watch(() => props.visible, visible => {
  if (visible) { resize(); term.focus() }
}, { flush: 'post' })

onMounted(() => {
  term.loadAddon(fit)
  term.open(host.value!)
  observer.observe(host.value!)
  unsubscribe = api.listen((data, exited) => {
    term.write(data)
    if (exited) running.value = false
  })
  term.onSelectionChange(() => { selected.value = term.hasSelection() })
  term.onData(data => { if (running.value) api.input(data) })
  term.onResize(({ cols, rows }) => { if (running.value) api.resize(cols, rows) })
  void start()
})
onBeforeUnmount(() => {
  observer.disconnect()
  unsubscribe?.()
  api.close()
  term.dispose()
})
</script>

<template>
  <section class="terminal-panel" @keydown.stop>
    <header>
      <strong>终端</strong>
      <span :title="'启动目录 ' + cwd">{{ running ? 'CMD' : '已退出' }} · {{ cwd }}</span>
      <button :disabled="!selected" title="复制选中内容 (Ctrl+C / Ctrl+Shift+C)" @mousedown.prevent @click="copySelection">复制</button>
      <button :disabled="!running" title="粘贴 (Ctrl+V / Ctrl+Shift+V)" @mousedown.prevent @click="pasteClipboard">粘贴</button>
      <button @click="term.clear(); term.focus()">清屏</button>
      <button :disabled="starting" @click="start">{{ running ? '重启' : '启动' }}</button>
      <button title="隐藏终端，保留会话" @click="$emit('hide')">×</button>
    </header>
    <div ref="host" class="terminal-host"
      @keydown.capture="onShortcut"
      @paste.capture.stop.prevent="pasteText($event.clipboardData?.getData('text/plain') ?? api.readClipboard())"
      @contextmenu.capture.stop.prevent="term.hasSelection() ? copySelection() : pasteClipboard()"
    ></div>
  </section>
</template>

<style scoped>
.terminal-panel { display:flex; flex-direction:column; flex:1; min-height:0; background:var(--bg-primary); }
header { display:flex; gap:8px; align-items:center; padding:4px 10px; font-size:12px; background:var(--bg-secondary); white-space:nowrap; }
header span { flex:1; min-width:0; color:var(--text-secondary); text-overflow:ellipsis; overflow:hidden; }
.terminal-host { flex:1; min-height:0; margin:6px 0 4px 10px; user-select:text; }
</style>
