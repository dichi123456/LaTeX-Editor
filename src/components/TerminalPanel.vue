<script setup lang="ts">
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

  scrollback: 5000, windowsPty: { backend: 'conpty' }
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

function resize() {
  if (host.value?.clientWidth && host.value.clientHeight) fit.fit()
}
const observer = new ResizeObserver(resize)
async function start() {
  if (starting.value || (running.value && !confirm('重启终端会结束当前命令，确定继续？'))) return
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
  term.onData(data => { if (running.value) api.input(data) })
  term.onResize(({ cols, rows }) => { if (running.value) api.resize(cols, rows) })
  term.attachCustomKeyEventHandler(event => {
    if (event.ctrlKey && event.key.toLowerCase() === 'c' && term.hasSelection()) {
      if (event.type === 'keydown') void navigator.clipboard.writeText(term.getSelection())
      return false
    }
    return true
  })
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
      <button @click="term.clear(); term.focus()">清屏</button>
      <button :disabled="starting" @click="start">{{ running ? '重启' : '启动' }}</button>
      <button title="隐藏终端，保留会话" @click="$emit('hide')">×</button>
    </header>
    <div ref="host" class="terminal-host"></div>
  </section>
</template>

<style scoped>
.terminal-panel { display:flex; flex-direction:column; flex:1; min-height:0; background:var(--bg-primary); }
header { display:flex; gap:8px; align-items:center; padding:4px 10px; font-size:12px; background:var(--bg-secondary); white-space:nowrap; }
header span { flex:1; min-width:0; color:var(--text-secondary); text-overflow:ellipsis; overflow:hidden; }
.terminal-host { flex:1; min-height:0; margin:6px 0 4px 10px; user-select:text; }
</style>
