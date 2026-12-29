import { hoverTooltip } from '@codemirror/view'
import { useDocStore } from '../stores/docs'
import { bibScanner, parseBibContent } from './bibtex'
import { findHoverTarget, labelPreview } from './hoverTarget'

async function formula(dom: HTMLElement, tex: string) {
  const [{ default: katex }] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')])
  try {
    katex.render(tex, dom, { trust: false, maxSize: 15, maxExpand: 300, displayMode: true, throwOnError: true, strict: 'ignore' })
  } catch { dom.textContent = tex }
}

async function image(dom: HTMLElement, filename: string) {
  const docs = useDocStore()
  const tab = docs.activeTab
  if (!tab?.path) { dom.textContent = '请先保存文档以定位图片'; return }
  const result = await window.electronAPI.previewImage(tab.path, docs.activeProject, docs.mainTexPath, filename, tab.content.slice(0,32000))
  if (!result) { dom.textContent = '未找到项目图片 · ' + filename; return }
  if (/\.pdf$/i.test(result.name)) {
    const lib = await import('pdfjs-dist')
    lib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href
    const pdf = await lib.getDocument({ data: result.bytes, isEvalSupported: false }).promise
    try {
      const page = await pdf.getPage(1)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: Math.min(720/base.width,420/base.height) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise
      dom.append(canvas)
    } finally { await pdf.destroy() }
  } else if (/\.eps$/i.test(result.name)) {
    dom.textContent = 'EPS 请先转为 PDF 预览'
  } else {
    const img = document.createElement('img')
    const mime = /\.svg$/i.test(result.name) ? 'image/svg+xml' : /\.jpe?g$/i.test(result.name) ? 'image/jpeg' : 'image/' + result.name.split('.').pop()?.toLowerCase()
    const url = URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: mime }))
    img.alt = result.name
    img.onload = () => URL.revokeObjectURL(url)
    img.onerror = () => { URL.revokeObjectURL(url); img.replaceWith('无法解码图片') }
    img.src = url
    dom.append(img)
  }
  const caption = document.createElement('small')
  caption.textContent = result.name
  dom.append(caption)
}

export const paperHover = hoverTooltip(async (view, pos) => {
  const doc = view.state.doc
  const start = Math.max(0, pos - 4000)
  const target = findHoverTarget(doc.sliceString(start, Math.min(doc.length,pos+4000)), pos - start)
  if (!target?.value) return null
  const docs = useDocStore()
  const file = docs.activeTab?.path
  const dom = document.createElement('div')
  dom.className = 'paper-hover'
  const { kind, value } = target
  try {
    if (kind === 'formula') await formula(dom, value)
    else if (kind === 'image') await image(dom, value)
    else {
      const root = docs.activeProject?.toLowerCase().replace(/\\/g,'/')
      const same = docs.tabs.filter(t => t.path && (!root || t.path.toLowerCase().replace(/\\/g,'/').startsWith(root+'/')))
      if (kind === 'citation') {
        let entry = same.filter(t => t.name.endsWith('.bib')).flatMap(t => parseBibContent(t.content)).find(e => e.key === value)
          || bibScanner.getDatabase().entries.get(value)
        if (!entry && file) entry = (await window.electronAPI.paperLookup(file, docs.activeProject, value, true))?.entry
        const title = document.createElement('b')
        title.textContent = entry?.title?.replace(/[{}]/g,'') || value
        const meta = document.createElement('small')
        meta.textContent = entry ? [entry.author,entry.year,entry.journal,entry.key].filter(Boolean).join(' · ') : '未找到 BibTeX 条目'
        dom.append(title,meta)
      } else {
        let snippet = labelPreview(docs.activeTab?.content || '', value)
        for (const t of same) if (!snippet) snippet = labelPreview(t.content, value)
        if (!snippet && file) snippet = (await window.electronAPI.paperLookup(file, docs.activeProject, value, false))?.snippet
        const inner = snippet ? findHoverTarget(snippet, Math.max(0, snippet.indexOf('\\label{'))) : null
        if (inner?.kind === 'formula') await formula(dom,inner.value)
        else {
          const graphic = snippet?.match(/\\includegraphics\*?(?:\[[^\]]*\])?\{([^}]+)\}/)
          if (graphic) await image(dom,graphic[1])
          const text = document.createElement('div')
          text.textContent = snippet?.match(/\\caption\{([^}]+)\}/)?.[1] || snippet?.slice(0,360) || '未找到标签 · ' + value
          dom.append(text)
        }
      }
    }
  } catch { dom.textContent = '无法预览 · ' + value.slice(0,100) }
  if (view.state.doc !== doc || file !== docs.activeTab?.path) return null
  return { pos: start + target.from, end: start + target.to, above: true, create: () => ({ dom }) }
}, { hoverTime: 430, hideOnChange: true })
