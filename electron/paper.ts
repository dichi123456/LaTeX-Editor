import { createReadStream, createWriteStream } from 'node:fs'
import { readFile, stat, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { finished } from 'node:stream/promises'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { workspacePath } from './kilo/workspace-path'

const pictures = ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg', '.webp', '.gif', '.bmp']
const allowed = /\.(fls|tex|ltx|tikz|bib|bbl|bst|sty|cls|clo|cfg|def|bbx|cbx|lbx|ist|pdf|png|jpg|jpeg|eps|svg|webp|gif|bmp|csv|dat|tsv|txt|py|m|cpp|c|h|java|r|lua|otf|ttf|woff2?)$/i
const stripComments = (s: string) => s.replace(/(?<!\\)%[^\n]*/g, '').replace(/\\begin\{(verbatim\*?|lstlisting|comment)\}[\s\S]*?\\end\{\1\}/g, '')
function graphicsPaths(source: string) {
  return [...source.matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\}\s*)+)\}/g)]
    .flatMap(m => [...m[1].matchAll(/\{([^{}]+)\}/g)].map(p => p[1]))
}
export function inside(root: string, file: string) {
  const rel = relative(root, file)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

async function locate(root: string, dirs: string[], name: string, suffixes: string[]) {
  name = name.trim().replace(/^"|"$/g, '')
  if (!name || /^[\\/]{2}|[\0#{}]/.test(name)) return
  const extensions = extname(name) && suffixes.includes(extname(name).toLowerCase()) ? [''] : suffixes
  for (const dir of new Set(dirs)) {
    for (const suffix of extensions) {
      const candidate = resolve(dir, name + suffix)
      const rel = relative(root, candidate)
      if (!inside(root, candidate) || rel.split(sep).some(p => p.startsWith('.') || p === 'node_modules') || !allowed.test(rel)) continue
      try {
        const file = workspacePath(root, candidate)
        const info = await stat(file)
        if (info.isFile()) return { file, size: info.size, mtime: info.mtimeMs }
      } catch { /* 不跟随链接，也不读取工作区之外的文件 */ }
    }
  }
}

export async function previewImage(source: string, project: string | null, main: string | null, name: string, head: string) {
  const root = project && inside(project, source) ? project : dirname(source)
  const home = main && inside(root, main) ? main : source
  if (home !== source && /\.tex$/i.test(home)) {
    try { head += '\n' + (await readFile(workspacePath(root, home), 'utf8')).slice(0, 32000) } catch { /* 可单独预览子文档 */ }
  }
  const dirs = [dirname(home), dirname(source), root]
  const paths = graphicsPaths(stripComments(head))
  const search = [...dirs, ...dirs.flatMap(d => paths.map(p => resolve(d, p)))]
  let image = await locate(root, search, name, pictures)
  if (image && /\.eps$/i.test(image.file)) {
    const base = image.file.slice(0,-4)
    image = await locate(root, search, base + '-eps-converted-to.pdf', ['']) ||
      await locate(root, search, base + '.pdf', ['']) || image
  }
  if (!image) return null
  if (image.size > 32 * 1024 * 1024) throw new Error('图片超过 32 MiB，请单独打开')
  return { name: basename(image.file), bytes: await readFile(image.file) }
}

export async function collectPaper(main: string, project: string | null) {
  if (!/\.tex$/i.test(main) || !isAbsolute(main)) throw new Error('请选择已保存的 TeX 主文件')
  const selected = project && inside(project, main) ? project : dirname(main)
  main = workspacePath(selected, main)
  const root = workspacePath(selected, '.')
  const home = dirname(main)
  const entries = new Map<string, {file:string; size:number; mtime:number}>()
  const missing = new Set<string>()
  const warnings = new Set<string>()
  const graphics = new Set<string>()
  async function add(name: string, dirs: string[], suffixes: string[], optional = false) {
    const item = await locate(root, dirs, name, suffixes)
    if (!item) {
      if (!optional) missing.add(name)
      return
    }
    if (/\.fls$/i.test(item.file)) return
    if (!inside(root, item.file)) throw new Error('依赖路径超出项目范围')
    const key = relative(root, item.file).split(sep).join('/')
    if (entries.has(key)) return
    if (entries.size >= 4000) throw new Error('依赖过多，请核对主文件')
    entries.set(key, item)
    if (!/\.(tex|ltx|tikz|sty|cls)$/i.test(item.file)) return
    const local = dirname(item.file)
    const bases = [home, local]
    const source = stripComments(await readFile(item.file, 'utf8'))
    const macro = /\.(sty|cls)$/i.test(item.file)
    for (const folder of graphicsPaths(source)) for (const base of bases) graphics.add(resolve(base, folder))
    for (const m of source.matchAll(/\\(input|include|subfile|includegraphics|includepdf|addbibresource|bibliography|bibliographystyle|documentclass|LoadClass|RequirePackage|usepackage|lstinputlisting|verbatiminput|inputminted|import|subimport)\*?\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}(?:\s*\{([^{}]*)\})?/g)) {
      const cmd = m[1]
      const arg = cmd === 'inputminted' ? m[3] : /^(sub)?import$/.test(cmd) ? m[2] + (m[3] || '') : m[2]
      if (!arg || /[#\\]/.test(arg)) {
        if (!macro) warnings.add('动态路径需核对：' + m[0])
        continue
      }
      const names = /^(bibliography|usepackage|RequirePackage)$/.test(cmd) ? arg.split(',') : [arg]
      for (const value of names) {
        if (/^(usepackage|RequirePackage)$/.test(cmd)) await add(value, bases, ['.sty'], true)
        else if (/^(documentclass|LoadClass)$/.test(cmd)) await add(value, bases, ['.cls'], true)
        else if (cmd === 'bibliographystyle') await add(value, bases, ['.bst'], true)
        else if (/^(bibliography|addbibresource)$/.test(cmd)) await add(value, bases, ['.bib'], macro)
        else if (/^(includegraphics|includepdf)$/.test(cmd)) await add(value, [...bases, ...graphics], pictures, macro)
        else if (/^(lstinputlisting|verbatiminput|inputminted)$/.test(cmd)) await add(value, bases, [''], macro)
        else await add(value, bases, ['', '.tex'], macro)
      }
    }
    for (const m of source.matchAll(/\\input[ \t]+([^\s{}\\%]+)/g)) await add(m[1], bases, ['', '.tex'], macro)
  }
  await add(main, [home], ['.tex'])
  if (!entries.size) throw new Error('主文档不存在或不是本地普通文件')
  const stem = basename(main, extname(main))
  const newest = Math.max(...Array.from(entries.values(), e => e.mtime))
  const fls = await locate(root, [home], stem + '.fls', [''])
  if (fls && fls.mtime >= newest) {
    const inputs = (await readFile(fls.file, 'utf8')).split(/\r?\n/).filter(l => l.startsWith('INPUT ')).map(l => l.slice(6))
    if (inputs.some(i => resolve(home,i) === resolve(main))) {
      for (const file of new Set(inputs)) {
        if (!inside(root, resolve(home, file)) || !/\.(tex|ltx|tikz|bib|bst|sty|cls|clo|cfg|def|bbx|cbx|lbx|pdf|png|jpg|jpeg|eps|svg|csv|dat|ttf|otf)$/i.test(file)) continue
        await add(file, [home], [''], true)
      }
    }
  }
  for (const suffix of ['.bbl', '.pdf']) {
    const item = await locate(root, [home], stem + suffix, [''])
    if (item) {
      if (item.mtime < newest) warnings.add(stem + suffix + ' 早于部分依赖，请确认已重新编译')
      await add(stem + suffix, [home], [''], true)
    } else if (suffix === '.pdf') warnings.add('尚未生成主 PDF，仅包含源码和已有依赖')
  }
  if (missing.size) warnings.add('未找到或不在项目内：' + [...missing].join('、'))
  return { entries, warnings: [...warnings] }
}

// 按块读取，图片和 PDF 直接写入，避免大图重复压缩与整包驻留内存。
export async function archivePaper(paper: Awaited<ReturnType<typeof collectPaper>>, output: string) {
  if (!/\.zip$/i.test(output)) throw new Error('输出文件须为 ZIP')
  if ([...paper.entries.values()].reduce((n,e) => n + e.size, 0) > 3900 * 1024 * 1024) throw new Error('超过 ZIP 容量限制')
  const tmp = output + '.' + randomUUID() + '.tmp'
  const sink = createWriteStream(tmp, { flags: 'wx' })
  const done = finished(sink)
  void done.catch(() => {})
  const zip = new Zip((err, chunk, final) => {
    if (err) throw err
    sink.write(chunk)
    if (final) sink.end()
  })
  try {
    for (const [name, item] of paper.entries) {
      if (isAbsolute(name) || /[:\\\0]/.test(name) || name.split('/').some(p => !p || p === '..' || p === '.')) throw new Error('无效的压缩包路径')
      const entry = /\.(pdf|png|jpe?g|gif|webp)$/i.test(name) ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 5 })
      zip.add(entry)
      for await (const chunk of createReadStream(item.file)) {
        if (sink.errored) throw sink.errored
        entry.push(chunk)
        if (sink.writableNeedDrain) await once(sink, 'drain')
      }
      entry.push(new Uint8Array(), true)
      const info = await stat(item.file)
      if (info.size !== item.size || info.mtimeMs !== item.mtime) throw new Error('打包期间文件已变化，请重试：' + name)
    }
    zip.end()
    await done
    await rename(tmp, output)
  } catch (e) {
    zip.terminate()
    sink.destroy()
    await done.catch(() => {})
    await rm(tmp, { force: true })
    throw e
  }
}
