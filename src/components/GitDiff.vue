<script setup lang="ts">
import { ref, shallowRef } from 'vue'
import { parsePatch } from '../utils/patch'
const modal = ref<HTMLDialogElement>()
const title = ref('')
const state = ref('')
const patch = shallowRef<ReturnType<typeof parsePatch>>()
let seq = 0
async function open(project: string, file: string, staged = false, commit?: string) {
  const request = ++seq
  title.value = commit ? '提交 · ' + commit.slice(0,10) : (staged ? '已暂存 · ' : '工作区 · ') + file
  patch.value = undefined
  state.value = '正在读取差异…'
  modal.value?.showModal()
  try {
    const result = await window.electronAPI.git(project, 'diff', JSON.stringify({ file, staged, commit }))
    if (seq !== request) return
    if (result.patch) patch.value = parsePatch(result.patch)
    else state.value = '没有可显示的差异'
  } catch (e) { if (seq === request) state.value = String(e) }
}
function reset() { seq++; patch.value = undefined }
defineExpose({ open })
</script>
<template>
  <dialog ref="modal" @close="reset" class="diff-modal" aria-label="Git 文件差异">
    <header><b>{{ title }}</b>
      <template v-if="patch">
        <span v-if="patch.truncated">仅显示前 4000 行</span>
        <span class="plus">+{{ patch.added }}</span><span class="minus">−{{ patch.removed }}</span>
      </template>
      <button @click="modal?.close()">关闭</button>
    </header>
    <div v-if="patch" class="scroll">
      <div v-for="(line,i) in patch.rows" :key="i" :class="['line',line.kind]"><i>{{ line.left }}</i><i>{{ line.right }}</i><code>{{ line.text }}</code></div>
    </div>
    <p v-else>{{ state }}</p>
  </dialog>
</template>
<style scoped>
.diff-modal { margin:auto; width:min(94vw,1200px); max-height:86vh; border:1px solid var(--border-strong); border-radius:10px; background:var(--bg-primary); color:var(--text-primary) }
.diff-modal::backdrop { background:#060b1466 }
header { display:flex; align-items:center; padding:12px 16px; gap:12px; background:var(--bg-secondary) }
b { flex:1; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
button,header span { padding:4px 10px; border-radius:4px; color:inherit }
button { background:var(--bg-active) }
.scroll { overflow:auto; max-height:calc(86vh - 62px); user-select:text; font:13px/1.7 Consolas,monospace }
.line { display:flex; min-width:100%; width:max-content }
i { width:54px; font-style:normal; text-align:right; padding-right:10px; color:var(--text-secondary); user-select:none; border-right:1px solid var(--border) }
code { white-space:pre; padding:0 12px; tab-size:4 }
.plus { background:#20b77329 }
.minus { background:#f1565630 }
.header { background:var(--bg-tertiary); color:var(--accent) }
p { padding:20px }
</style>
