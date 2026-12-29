<script setup lang="ts">
import { ask } from '../utils/dialog'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDocStore } from '../stores/docs'
import GitDiff from './GitDiff.vue'
import GitGraph from './GitGraph.vue'
import type { GitAction, GitResult } from '../types/git'

const props = defineProps<{ visible: boolean; projects: { name: string; path: string }[] }>()
const docs = useDocStore()
const emit = defineEmits<{ hide: [] }>()
const project = ref(docs.activeProject || '')
const diff = ref<InstanceType<typeof GitDiff>>()
const graphOpen = ref(true)
const graphVersion = ref(0)
const repo = ref<GitResult | null>(null)
const cloning = ref(false)
const url = ref('')
const drafts = ref<Record<string, string>>({})
const busy = ref('')
const error = ref('')
const notice = ref('')
const files = computed(() => repo.value?.files || [])
const staged = computed(() => files.value.filter(f => ![' ', '?'].includes(f.index)))
const changes = computed(() => files.value.filter(f => f.work !== ' '))
let sequence = 0

function describe(err: unknown) {
  return String(err).replace(/^Error: Error invoking remote method .*?: Error: /, '')
}

async function refresh() {
  const id = ++sequence
  if (!props.visible || !project.value || busy.value) return
  try {
    const status = await window.electronAPI.git(project.value, 'status')
    if (id === sequence) repo.value = status
  } catch (err) {
    if (id === sequence) {
      repo.value = null
      error.value = describe(err)
    }
  }
}

function reload() {
  graphVersion.value++
  error.value = notice.value = ''
  void refresh()
}

watch(() => docs.activeProject, path => { project.value = path || '' }, { immediate: true })
watch(() => props.projects, list => {
  if (!list.some(p => p.path === project.value)) project.value = docs.activeProject || ''
})
watch(project, () => { repo.value = null; reload() })
watch(() => props.visible, refresh, { immediate: true })
onMounted(() => window.addEventListener('focus', refresh))
onUnmounted(() => window.removeEventListener('focus', refresh))

const labels = { init: '初始化', stage: '暂存', commitPush: '提交并推送', unstage: '取消暂存', commit: '提交', clone: '克隆', fetch: '获取', push: '推送' }
async function run(action: Exclude<GitAction, 'status' | 'history' | 'diff'>, value = '') {
  if (busy.value) return
  let cwd = project.value
  if (action === 'push' && !await ask('确定推送当前分支到远端？\n' + repo.value?.branch)) return
  if (action === 'init' && !await ask('在此目录初始化 Git 仓库？\n' + cwd)) return
  ++sequence
  busy.value = labels[action] + '中…'
  error.value = notice.value = ''
  try {
    if (action === 'commitPush') {
      const snapshot = await window.electronAPI.git(cwd, 'status')
      const all = snapshot.files || []
      if (!all.length) throw new Error('没有可提交的更改')
      const index = all.filter(f => ![' ', '?'].includes(f.index))
      const scope = index.length ? '仅提交已暂存的内容' : '没有暂存文件，将提交已保存的更改（跳过 .bak）'
      const list = index.length ? index : all.filter(f => !/\.bak$/i.test(f.path))
      if (!list.length) throw new Error('只有备份文件，没有可提交的更改')
      const preview = list.slice(0, 12).map(f => f.path).join('\n') + (list.length > 12 ? '\n…' : '')
      if (!await ask('提交并推送到远端？\n' + snapshot.root + '\n' + snapshot.branch +
        '\n\n' + scope + '（' + list.length + ' 项）\n' + preview + '\n\n推送也会包含当前分支此前未推送的提交。')) return
      value = JSON.stringify({ message: value, snapshot })
    }
    if (action === 'clone') {
      const parent = await window.electronAPI.openFolder()
      if (!parent) return
      cwd = parent
    }
    const result = await window.electronAPI.git(cwd, action, value)
    if (action === 'commit' || action === 'commitPush') drafts.value[cwd] = ''
    if (action === 'clone' && result.root) {
      await docs.openOrAddWorkspace(result.root)
      project.value = result.root
      cloning.value = false
      url.value = ''
      window.dispatchEvent(new Event('refresh-file-tree'))
    }
    if (result.pushFailed) error.value = result.message || '推送失败'
    else notice.value = result.message || ''
  } catch (err) {
    error.value = describe(err)
  } finally {
    busy.value = ''
    if (['init', 'clone', 'commit', 'commitPush', 'push', 'fetch'].includes(action)) graphVersion.value++
    await refresh()
  }
}
</script>

<template>
  <section class="git-dock" :class="{ compact: !graphOpen }" @keydown.stop>
    <section class="git">
    <div class="heading">更改
      <span v-if="files.length" class="count">{{ files.length }}</span>
    </div>
    <div class="body">
      <fieldset :disabled="!!busy">
        <select v-if="projects.length > 1" v-model="project" :title="project" aria-label="Git 项目">
          <option v-for="p in projects" :key="p.path" :value="p.path">{{ p.name }} · {{ p.path }}</option>
        </select>
        <div class="row">
          <span class="branch" :title="repo?.root || project">{{ repo?.branch || projects.find(p => p.path === project)?.name || '未打开项目' }}</span>
          <button @click="cloning = !cloning">{{ cloning ? '取消' : '克隆' }}</button>
          <button v-if="project" @click="reload" title="刷新 Git 状态">刷新</button>
        </div>
        <div v-if="cloning" class="stack">
          <input v-model.trim="url" placeholder="仓库地址或本地路径" aria-label="克隆地址" @keyup.enter="url && run('clone', url)" />
          <button class="primary" :disabled="!url" @click="run('clone', url)">选择父目录并克隆</button>
        </div>
        <template v-else-if="repo?.root">
          <div v-if="repo.root !== project" class="hint">仓库范围 {{ repo.root }}</div>
          <input v-model="drafts[project]" placeholder="提交说明" aria-label="提交说明" @keydown.ctrl.enter.prevent="staged.length && drafts[project]?.trim() && run('commit', drafts[project])" />
          <button class="primary commit-push" :disabled="!files.length || !drafts[project]?.trim()"
            @click="run('commitPush', drafts[project])">提交并推送</button>
          <div class="row">
            <button :disabled="!staged.length || !drafts[project]?.trim()" @click="run('commit', drafts[project])">提交 ({{ staged.length }})</button>
            <button title="获取远端更新，不合并" @click="run('fetch')">获取</button>
            <button @click="run('push')">推送</button>
          </div>
          <div v-if="docs.hasDirty" class="hint">未保存的编辑不会进入暂存区</div>
        </template>
        <button v-else-if="repo" @click="run('init')">初始化 Git 仓库</button>
        <div v-if="busy || error || notice" role="status" :class="{ error }">{{ busy || error || notice }}</div>
        <template v-if="repo?.root && !cloning">
          <div v-if="!files.length">工作区干净</div>
          <template v-for="group in [{ name: '已暂存', items: staged, undo: true }, { name: '更改', items: changes, undo: false }]" :key="group.name">
            <div v-if="group.items.length" class="caption">{{ group.name }} · {{ group.items.length }}</div>
            <div v-for="f in group.items" :key="f.path" class="row">
              <code>{{ group.undo ? f.index : f.work }}</code>
              <button class="path" :title="'查看差异 · ' + f.path" @click="diff?.open(project, f.path, group.undo)">{{ f.path }}</button>
              <button :title="group.undo ? '取消暂存' : '暂存磁盘上的文件'" @click="run(group.undo ? 'unstage' : 'stage', f.path)">{{ group.undo ? '−' : '+' }}</button>
            </div>
          </template>
        </template>
      </fieldset>
    </div>
    </section>
    <GitDiff ref="diff" />
    <GitGraph @diff="hash => diff?.open(project, '', false, hash)" v-if="visible"  v-model:open="graphOpen" :project="project" :projects="projects" :version="graphVersion" />
    <button class="hide" title="隐藏 Git 面板" @click="emit('hide')">×</button>
  </section>
</template>

<style scoped>
.git-dock { display:grid; grid-template-columns:clamp(200px,32%,360px) minmax(160px,1fr) 24px; grid-template-rows:100%; min-height:0; height:100%; overflow:auto; }
.git-dock.compact { grid-template-columns:minmax(200px,1fr) 75px 24px; }
.hide { align-self:start; padding:3px; height:26px; }
.git { display:flex; flex-direction:column; min-height:0; padding:0 9px; font-size:12px; border-right:1px solid var(--border); }
.heading { display:flex; flex:none; align-items:center; gap:6px; height:26px; padding:0 2px; font-size:11px; font-weight:600; color:var(--sidebar-strong); }
.count,.caption,.hint { color:var(--text-secondary); font-size:11px; }
.body { overflow:auto; overflow-wrap:anywhere; }
fieldset,.stack { display:flex; flex-direction:column; gap:5px; min-width:0; padding:0 1px 8px; margin:0; border:none; }
.row { display:flex; align-items:center; gap:4px; flex-wrap:wrap; }
.branch,.path { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.body button.path { text-align:left; background:transparent }
.branch,code { color:var(--accent); }
input,select,.body button { padding:3px 6px; border-radius:4px; font:inherit; color:var(--text-primary); background:var(--bg-active); }
input,select { width:100%; border:1px solid var(--border-strong); background:var(--bg-primary); }
.body .primary { background:var(--accent); color:var(--bg-primary); }
.body button:disabled { opacity:.5; }
.body button:enabled:hover { box-shadow:inset 0 0 0 1px var(--accent); }
.error { color:var(--error); white-space:pre-wrap; }
</style>
