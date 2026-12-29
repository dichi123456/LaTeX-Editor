<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { GitCommit } from '../types/git'
import { graphRows } from '../utils/gitGraph'

const emit = defineEmits<{ diff: [hash: string] }>()
const props = defineProps<{ project: string; projects: { name: string; path: string }[]; version: number }>()
const open = defineModel<boolean>('open', { required: true })
const project = computed(() => props.project)
const current = ref(false)
const commits = ref<GitCommit[]>([])
const rows = computed(() => graphRows(commits.value))
const selected = ref('')
const detail = computed(() => commits.value.find(c => c.hash === selected.value))
const list = ref<HTMLElement>()
const repoName = computed(() => props.projects.find(p => p.path === project.value)?.name)
const limit = ref(100)
const more = ref(false)
const busy = ref(false)
const error = ref('')
const colors = ['var(--accent)', 'var(--syntax-keyword)', 'var(--syntax-string)', 'var(--syntax-number)', 'var(--syntax-escape)', 'var(--syntax-property)']
const color = (n: number) => colors[n % colors.length]
const info = (c: GitCommit) => [c.subject, c.author + ' · ' + new Date(c.date).toLocaleString(), c.hash,
  c.refs.map(r => r.name).join(' · ')].filter(Boolean).join('\n')

let sequence = 0
async function refresh() {
  const id = ++sequence
  if (!open.value || !project.value) return
  busy.value = true
  error.value = ''
  try {
    const data = await window.electronAPI.git(project.value, 'history', (current.value ? 'current:' : 'all:') + limit.value)
    if (sequence !== id) return
    commits.value = data.history || []
    more.value = !!data.more
    if (!data.root) error.value = '此项目尚未初始化 Git'
  } catch (e) {
    if (sequence === id) error.value = String(e).replace(/^Error: Error invoking remote method .*?: Error: /, '')
  } finally {
    if (sequence === id) busy.value = false
  }
}
watch([project, current], () => {
  selected.value = ''
  commits.value = []
  limit.value = 100
  more.value = busy.value = false
  error.value = ''
  if (list.value) list.value.scrollTop = 0
  void refresh()
})
watch([open, () => props.version], refresh, { immediate: true })
onMounted(() => window.addEventListener('focus', refresh))
onUnmounted(() => window.removeEventListener('focus', refresh))
</script>

<template>
  <section class="graph">
    <header>
      <button class="title" :aria-expanded="open" @click="open = !open">
        <span :class="{ open }">▸</span>图表
      </button>
      <template v-if="open && project">
        <span class="name" :title="project">{{ repoName }}</span>
        <button :title="current ? '切换到全部分支' : '仅查看当前分支'" @click="current = !current">
          {{ current ? '当前' : '全部' }}
        </button>
        <button class="refresh" :disabled="busy" title="刷新提交图表" @click="refresh">↻</button>
      </template>
    </header>
    <div v-if="open" ref="list" class="history">
      <div v-if="!project || error || !rows.length" class="hint">
        {{ !project ? '请先打开项目' : error || (busy ? '正在读取提交记录…' : '暂无提交记录') }}
      </div>
      <template v-else>
        <button v-for="{ commit: c, cx, width, edges, color: index } in rows" :key="c.hash"
          class="commit" :class="{ selected: selected === c.hash, head: c.head }"
          :title="info(c)" :aria-pressed="selected === c.hash" @click="selected = selected === c.hash ? '' : c.hash">
          <svg :width="width" height="24" aria-hidden="true">
            <path v-for="(edge, i) in edges" :key="i" :d="edge.path" :stroke="color(edge.color)" stroke-width="1.6" fill="none"/>
            <circle :cx="cx" cy="12" :r="c.head ? 4.6 : 3" :stroke="color(index)" stroke-width="1.8"
              :fill="c.head || c.parents.length > 1 ? 'var(--bg-primary)' : color(index)"/>
            <circle v-if="c.parents.length > 1" :cx="cx" cy="12" r="1.8" :fill="color(index)"/>
          </svg>
          <span class="subject">{{ c.subject || c.hash.slice(0, 8) }}</span>
          <span class="author">{{ c.author }}</span>
          <span v-if="c.refs.length || c.head" class="labels">
            <span v-if="c.head && !c.refs.some(r => r.type === 'branch')" class="badge">HEAD</span>
            <span v-for="r in c.refs" :key="r.type + r.name" class="badge" :class="r.type" :title="r.name">
              {{ r.type === 'remote' ? '☁' : r.type === 'tag' ? '◆ ' + r.name : r.name }}
            </span>
          </span>
        </button>
        <button v-if="more && limit < 1000" class="load" :disabled="busy" @click="limit += 100; refresh()">加载更多</button>
        <div v-else-if="more" class="hint">已显示最近 1000 条提交</div>
      </template>
    </div>
    <div v-if="open && detail" class="detail">
      <button title="关闭详情" @click="selected = ''">×</button>
      <button @click="emit('diff', detail.hash)">查看差异</button>
      <b>{{ detail.subject }}</b>
      <div>{{ detail.author }} · {{ new Date(detail.date).toLocaleString() }}</div>
      <div>{{ detail.refs.map(r => r.name).join(' · ') }}</div>
      <code>{{ detail.hash }}</code>
    </div>
  </section>
</template>

<style scoped>
.graph { min-height:0; display:flex; flex:none; flex-direction:column; margin:0 8px; font-size:12px; min-width:0; }
header,.title,.commit,.labels { display:flex; align-items:center; }
header { height:26px; flex:none; gap:3px; }
header button { font-size:11px; padding:2px 4px; flex:none; }
.title { font-weight:600; color:var(--sidebar-strong); gap:6px; margin-right:auto; }
.title span { font-size:9px; width:12px; }
.title .open { transform:rotate(90deg); }
.name,.subject,.author,.badge { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.name { font-size:11px; color:var(--text-secondary); padding:1px 2px; max-width:50%; }
.refresh { font-size:16px; }
.history { flex:1; min-height:0; overflow:auto; }
.commit { gap:4px; width:100%; height:24px; padding:0 2px; text-align:left; font-size:12px; border-radius:3px; }
.commit.selected { background:var(--bg-active); }
.commit.head .subject { font-weight:600; }
svg { flex:none; }
.subject { flex:0 1 auto; min-width:28px; }
.author { font-size:11px; color:var(--text-secondary); max-width:30%; flex-shrink:2; }
.labels { gap:2px; margin-left:auto; max-width:44%; flex:none; overflow:hidden; }
.badge { background:var(--accent-light); color:var(--accent); font-size:10px; padding:1px 5px; border-radius:9px; font-weight:600; }
.remote { color:var(--syntax-keyword); flex:none; padding:0 3px; font-size:12px; }
.tag { color:var(--syntax-number); }
.hint,.detail,.load { padding:5px; color:var(--text-secondary); font-size:11px; overflow-wrap:anywhere; }
.load { width:100%; color:var(--accent); }
.detail { flex:none; max-height:45%; overflow:auto; border-top:1px solid var(--border); user-select:text; line-height:1.6; }
.detail b { color:var(--text-primary); }
.detail button { float:right; padding:0 4px; }
.detail code { color:var(--accent); }
</style>
