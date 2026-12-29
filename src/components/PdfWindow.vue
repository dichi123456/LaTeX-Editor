<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import PdfViewer from './PdfViewer.vue'
import { useCompileStore } from '../stores/compile'
import { useSyncTexStore } from '../stores/synctex'
import { useConfigStore } from '../stores/config'

const compiler = useCompileStore()
const sync = useSyncTexStore()
const off = window.electronAPI.onPdfSignal(msg => {
  if (msg.kind === 'document') {
    document.title = (msg.path.split(/[\\/]/).pop() || 'PDF') + ' · 墨灵TeX'
    compiler.pdfTabs = []
    compiler.openPdfTab(msg.path)
    compiler.pdfReloadToken++
    sync.initialPage = msg.page || 0
  } else if (msg.kind === 'target') sync.target = msg
})
onMounted(() => {
  void useConfigStore().load()
  window.electronAPI.pdfRelay({ kind: 'ready' })
})
onUnmounted(off)
</script>
<template><PdfViewer /></template>
