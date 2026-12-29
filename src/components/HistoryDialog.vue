<script setup lang="ts">
import { ref, watch, onMounted } from 'vue'
import { useDocStore } from '../stores/docs'
import { ask, inform } from '../utils/dialog'

const docs = useDocStore()
const api = window.electronAPI
const modal = ref<HTMLDialogElement>()
const list = ref<HistoryItem[]>([])
let timer: ReturnType<typeof setTimeout> | undefined
let failed = false
async function sync() {
  clearTimeout(timer)
  timer = undefined
  try {
    await api.syncDrafts(docs.tabs.filter(t => t.isDirty).map(({ id, path, name, content }) => ({ id, path, name, content })))
    failed = false
    return true
  } catch (e) {
    if (!failed) inform('自动备份失败，请手动保存。' + String(e))
    failed = true
    return false
  }
}
watch(() => docs.tabs.map(t => [t.id, t.path, t.isDirty, t.content]), () => {
  if (!docs.hasDirty) void sync()
  else timer ??= setTimeout(sync, 1200)
})
async function open(startup = false) {
  try {
    const drafts = await api.historyList()
    if (startup && !drafts.length) return
    const path = docs.activeTab?.path
    list.value = [...drafts, ...(path && !startup ? await api.historyList(path) : [])]
    modal.value?.showModal()
  } catch (e) { inform('无法读取备份。' + String(e)) }
}
async function restore(item: HistoryItem) {
  try {
    const data = await api.historyRead(item.id)
    const tab = docs.newTab('恢复-' + data.name, data.content)
    const copy = docs.tabs.find(t => t.id === tab.id)!
    copy.originalContent = ''
    copy.isDirty = true
    if (await sync() && item.id.startsWith('draft-')) await api.historyDismiss(item.id)
    modal.value?.close()
  } catch (e) { inform('无法恢复。' + String(e)) }
}
async function discard(item: HistoryItem) {
  if (!await ask('永久丢弃这份未保存的草稿？\n' + item.name)) return
  await api.historyDismiss(item.id)
  list.value = list.value.filter(i => i.id !== item.id)
  if (!list.value.length) modal.value?.close()
}
onMounted(() => void open(true))
defineExpose({ open })
</script>
<template>
  <dialog ref="modal" class="app-dialog history">
    <h3>草稿恢复与本地历史</h3>
    <p>恢复为新标签页，原文件保持不变。关闭此窗口可稍后再处理。</p>
    <p v-if="!list.length">暂无待恢复的草稿或当前文件的历史版本。</p>
    <div v-for="item in list" :key="item.id" class="version">
      <div :title="item.path || item.name"><strong>{{ item.name }}</strong>
        <small>{{ item.id.startsWith('draft-') ? '未保存草稿' : '保存前版本' }} · {{ new Date(item.time).toLocaleString() }} · {{ item.length }} 字符</small>
      </div>
      <button v-if="item.id.startsWith('draft-')" @click="discard(item)">丢弃</button>
      <button @click="restore(item)">恢复副本</button>
    </div>
    <button @click="modal?.close()">关闭</button>
  </dialog>
</template>
<style scoped>
.history { width: min(620px,90vw); max-height: 76vh; overflow: auto; }
h3 { text-align: left; margin-bottom: 12px }
.version { display:flex; text-align:left; align-items:center; padding:12px 0; border-top:1px solid var(--border) }
.version div { flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
small { display:block; color:var(--text-secondary); margin-top:5px }
</style>
