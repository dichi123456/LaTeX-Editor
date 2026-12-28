<script setup lang="ts">
const props = defineProps<{ label: string }>()
const emit = defineEmits<{ resize: [fraction: number]; reset: [] }>()
let drag: { id: number; y: number; above: number; total: number } | undefined

function start(e: PointerEvent) {
  if (e.button !== 0 || drag) return
  const bar = e.currentTarget as HTMLElement
  const panes = Array.from(bar.parentElement!.querySelectorAll<HTMLElement>(':scope > [data-pane]'))
  const below = panes.findIndex(p => p === bar.nextElementSibling)
  if (below < 1) return
  // flex-basis 是每个面板保留的最小高度，拖动只分配剩余空间。
  const extra = (el: HTMLElement) => el.getBoundingClientRect().height - parseFloat(getComputedStyle(el).flexBasis)
  const above = extra(panes[below - 1])
  const total = above + extra(panes[below])
  if (total <= 0) return
  bar.setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, y: e.clientY, above, total }
}

function move(e: PointerEvent) {
  if (drag && drag.id === e.pointerId) emit('resize', (drag.above + e.clientY - drag.y) / drag.total)
}
</script>

<template>
  <div class="sidebar-divider" role="separator" aria-orientation="horizontal" :aria-label="props.label"
    :title="props.label + ' · 上下拖动调整高度，双击恢复默认'"
    @pointerdown.prevent="start" @pointermove="move" @lostpointercapture="drag = undefined"
    @dblclick="emit('reset')" />
</template>

<style scoped>
.sidebar-divider {
  flex: none;
  height: 8px;
  margin: 0 10px;
  display: grid;
  place-items: center;
  background: linear-gradient(var(--border), var(--border)) center / 100% 1px no-repeat;
  cursor: row-resize;
  touch-action: none;
  user-select: none;
}
.sidebar-divider::after {
  content: '';
  width: 28px;
  height: 3px;
  border-radius: 2px;
  background: var(--text-tertiary);
}
.sidebar-divider:hover::after, .sidebar-divider:active::after {
  background: var(--accent);
  width: 100%;
}
</style>
