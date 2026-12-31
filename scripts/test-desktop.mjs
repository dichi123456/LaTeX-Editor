import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const temp = mkdtempSync(join(tmpdir(), 'moling-test-'))
const root = join(temp, '中文项目')
mkdirSync(root)
const trashed = []
require.cache[require.resolve('electron')] = { loaded: true, exports: {
  app: { getPath: () => temp }, shell: { trashItem: async p => trashed.push(p) }
} }
require.extensions['.ts'] = (mod, filename) => {
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  })
  mod._compile(outputText, filename)
}

try {
  const { workspacePath } = require('../src/utils/workspacePath.ts')
  const roots = ['E:\\Paper', 'E:\\Paper\\附录', 'D:\\Paper 2\\']
  const figure = 'e:/paper/附录/图片/Fig 1.pdf'
  assert.equal(workspacePath(figure, roots).relative, '图片/Fig 1.pdf')
  assert.equal(workspacePath(figure, roots, roots[0]).relative, '附录/图片/Fig 1.pdf')
  assert.equal(workspacePath('D:\\Paper 2\\figs', roots, roots[0]).relative, 'figs')
  assert.equal(workspacePath('E:\\Paper\\.gitignore', roots).relative, '.gitignore')
  assert.equal(workspacePath('E:\\PaperNew\\paper.tex', roots), null)
  assert.equal(workspacePath('E:\\图\\封面.png', ['E:\\']).relative, '图/封面.png')
  assert.equal(workspacePath('\\\\server\\share\\a.tex', ['\\\\server\\share']).relative, 'a.tex')

  const { renderMarkdown } = require('../src/utils/markdown.ts')
  assert.doesNotMatch(renderMarkdown('[bad](javascript:bad) [bad](file:///tmp)'), /<a /)
  assert.match(renderMarkdown('[ok](https://example.org)'), /<a href="https:\/\/example.org"/)
  assert.ok(renderMarkdown('```tex\n**x**\n$\\alpha$\n```').includes('<code>**x**\n$\\alpha$\n</code>'))
  assert.doesNotMatch(renderMarkdown('`<img src=x>`'), /<img/)

  const { setWorkspace, executeTool } = require('../electron/tools.ts')
  const tool = (name, filePath, rest = {}) => executeTool({
    id: 'test', function: { name, arguments: JSON.stringify({ filePath, ...rest }) }
  })
  const paper = join(root, 'paper.tex')
  writeFileSync(paper, 'intro')
  assert.equal((await tool('read', paper)).success, false)
  setWorkspace(root)
  symlinkSync(temp, join(root, 'link'), 'junction')
  for (const path of ['../a.tex', join(temp, 'a.tex'), 'link/a.tex', '.git/x.tex', 'paper.tex:stream.tex', '\\\\server\\x.tex']) {
    assert.equal((await tool('write', path, { content: 'bad' })).success, false, path)
  }
  assert.equal((await tool('edit', 'run.cmd', { oldString: '', newString: 'bad' })).success, false)
  assert.ok((await tool('read', paper)).success)
  assert.ok((await tool('edit', 'paper.tex', { oldString: 'intro', newString: 'body' })).success)
  assert.equal(readFileSync(paper, 'utf8'), 'body')
  assert.ok(!readdirSync(root).includes('paper.tex.bak'))
  const backups = join(temp, 'ai-backups')
  assert.equal(readFileSync(join(backups, readdirSync(backups)[0]), 'utf8'), 'intro')
  const { visiblePages, inversePoint } = require('../src/utils/pdfViewport.ts')
  for (const [u, v, degrees] of [[0.25, 0.75, 0], [0.25, 0.25, 90], [0.75, 0.25, 180], [0.75, 0.75, -90]]) {
    assert.deepEqual(inversePoint(u, v, 600, 800, degrees), { x: 150, y: 600 })
  }
  let checks = 0
  const pages = Array.from({ length: 1000 }, (_, i) => ({
    getBoundingClientRect() { checks++; return { top: i * 100, bottom: (i + 1) * 100 } }
  }))
  assert.deepEqual(visiblePages(pages, { top: 50000, bottom: 50100 }),
    { startPage: 499, endPage: 503, current: 501 })
  assert.ok(checks < 20)
  const { resolveTexRoot } = require('../electron/tex-root.ts')
  const section = join(root, '章节.tex')
  writeFileSync(section, '% !TeX root = "./paper.tex"\n')
  assert.equal(await resolveTexRoot(section), paper)
  writeFileSync(paper, '%!TEX root = 章节.tex\n')
  await assert.rejects(resolveTexRoot(section), /循环/)
  const { copyPathToDir, deletePath } = require('../electron/file.ts')
  const child = join(root, 'child')
  mkdirSync(child)
  assert.equal(await copyPathToDir(root, child), null)
  assert.ok(await deletePath(paper))
  assert.deepEqual(trashed, [paper])

  const { runAgentLoop } = require('../electron/kilo/agent-loop.ts')
  let request
  globalThis.fetch = async (_, options) => {
    request = JSON.parse(options.body)
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')
  }
  const messages = [
    { role: 'system', content: 'system' }, { role: 'user', content: 'a'.repeat(50000) },
    { role: 'assistant', content: 'old' }, { role: 'user', content: 'new' },
    { role: 'assistant', tool_calls: [{ id: '1' }] }, { role: 'tool', tool_call_id: '1', content: 'text' },
    { role: 'assistant', content: 'done' }, { role: 'user', content: 'next' }, { role: 'assistant', content: 'end' }
  ]
  await runAgentLoop({ messages, apiBase: 'https://example.org', model: 'test', apiKey: 'test',
    enableTools: false, send() {}, signal: new AbortController().signal })
  assert.ok(!('tool_choice' in request) && !('tools' in request))
  const idx = request.messages.findIndex(m => m.role === 'tool')
  assert.ok(idx > 0 && request.messages.length < messages.length)
  assert.equal(request.messages[idx - 1].tool_calls[0].id, '1')

  const { createPinia, setActivePinia } = require('pinia')
  setActivePinia(createPinia())
  const storage = new Map()
  globalThis.localStorage = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) }
  storage.set('ai-config', JSON.stringify({ apiKey: 'test-secret', temperature: 0.8, maxSteps: 42 }))
  const calls = []
  globalThis.window = { dispatchEvent() {}, electronAPI: {
    onAiStream: () => () => {}, protectKey: async (_, decrypt) => decrypt ? 'test-secret' : 'protected',
    aiChat: async opts => { request = opts; return { success: true } },
    compile: async opts => { calls.push(opts.engine); return { success: true, log: '', errors: [], warnings: [] } },
    runBibtex: async () => { calls.push('bib'); return { success: true } }, notifyCompileDone() {}
  } }
  const ai = require('../src/stores/ai.ts').useAiStore()
  await ai.loadConfig()
  assert.ok(!storage.get('ai-config').includes('test-secret'))
  const docs = require('../src/stores/docs.ts').useDocStore()
  docs.projectRoot = temp
  docs.extraFolders = [root]
  docs.tabs = [{ id: '123', path: paper, content: '', name: 'paper.tex' }]
  docs.activeTabId = '123'
  await ai.send('question', undefined, ['data:image/png;base64,AAAA'])
  assert.equal(request.workspaceRoot, root)
  assert.equal(request.maxSteps, 42)
  assert.equal(request.temperature, 0.8)
  assert.match(request.messages[0].content, /当前编辑\)/)
  assert.equal(request.messages.at(-1).content[1].type, 'image_url')
  assert.ok(!storage.get('ai-chat-sessions').includes('base64'))
  const compiler = require('../src/stores/compile.ts').useCompileStore()
  await compiler.compile(paper, 'latexmk', [], 30)
  await compiler.compile(paper, 'xelatex', [], 30, 'auto')
  await compiler.compile(paper, 'xelatex', [], 30)
  assert.deepEqual(calls, ['latexmk', 'xelatex', 'xelatex', 'bib', 'xelatex', 'xelatex'])
  window.matchMedia = () => ({ matches: false })
  let saved
  window.electronAPI.saveConfig = async config => { saved = config; return true }
  const settings = require('../src/stores/config.ts').useConfigStore()
  settings.config = {}
  const { ask, tip } = require('../src/utils/dialog.ts')
  let shown = 0
  let answer = 'ok'
  globalThis.document = {
    body: { append() {} },
    createElement: () => ({
      checked: true, append() {}, setAttribute() {}, remove() {},
      showModal() { shown++; this.returnValue = answer; this.onclose() }
    })
  }
  await tip('提示')
  assert.equal(saved.hideTips, true)
  settings.config = { ...saved }
  await tip('提示')
  assert.equal(shown, 1)
  settings.config.hideTips = false
  await tip('恢复')
  assert.equal(shown, 2)
  answer = 'cancel'
  assert.equal(await ask('更新', 'skipUpdatePrompt'), false)
  assert.equal(await ask('更新', 'skipUpdatePrompt'), false)
  assert.equal(shown, 3)
  assert.equal(await ask('退出', 'skipSavedExitPrompt'), false)
  assert.ok(!settings.config.skipSavedExitPrompt)
  settings.config.skipSavedExitPrompt = true
  assert.equal(await ask('退出', 'skipSavedExitPrompt'), true)
  assert.equal(await ask('未保存'), false)
  assert.equal(shown, 5)
  const { recoveryStore } = require('../electron/recovery.ts')
  const drafts = recoveryStore(temp)
  const draft = { id:'a', path:null, name:'未命名.tex', content:'unwritten' }
  drafts.sync([draft])
  const nextSession = recoveryStore(temp)
  assert.equal(nextSession.read(nextSession.list()[0].id).content, 'unwritten')
  assert.equal(drafts.list().length, 0)
  for (let i=0; i<15; i++) nextSession.backup(paper, 'saved' + i)
  assert.equal(nextSession.list(paper).length, 10)
  assert.equal(nextSession.read(nextSession.list(paper)[0].id).content, 'saved14')
  writeFileSync(join(temp, 'document-history', nextSession.list(paper)[0].id), 'corrupted')
  nextSession.backup(paper, 'saved15')
  assert.equal(nextSession.read(nextSession.list(paper)[0].id).content, 'saved15')
  nextSession.sync([{...draft, id:'b'}])
  nextSession.sync([])
  assert.equal(recoveryStore(temp).list().length, 1)
  nextSession.dismiss(nextSession.list()[0].id)
  assert.equal(nextSession.list().length, 0)
  const { parsePatch } = require('../src/utils/patch.ts')
  const diff = parsePatch('--- a/a.tex\n+++ b/a.tex\n@@ -3,2 +3,3 @@\n abc\n-a\n+b\n+c')
  assert.equal(diff.added, 2)
  assert.equal(diff.removed, 1)
  assert.equal(diff.rows.at(-1).right, 5)
  const { findHoverTarget, labelPreview } = require('../src/utils/hoverTarget.ts')
  assert.equal(findHoverTarget('x $a^2+b^2$ y', 4).value,'a^2+b^2')
  assert.equal(findHoverTarget('\\citep[see]{foo,bar}',17).value,'bar')
  assert.equal(findHoverTarget('\\includegraphics[width=3cm]{图}',4).kind,'image')
  assert.equal(findHoverTarget('% \\cite{hidden}',6), null)
  const eq = '\\begin{equation}\nx+y\\label{eq:a}\n\\end{equation}'
  assert.equal(findHoverTarget(labelPreview(eq,'eq:a'),19).value,'x+y')
  assert.equal(require('../src/utils/bibParser.ts').parseBibContent('@article{x, booktitle={CVPR}, title={Deep {RGB} Tracking}, year=2026}')[0].title, 'Deep {RGB} Tracking')
  const { projectConfig, saveProjectConfig, rememberLayout } = require('../src/utils/workspacePrefs.ts')
  const common = { engine:'xelatex', theme:'dark', fontSize:14, notifications:true }
  const global = saveProjectConfig(root, common, {engine:'latexmk', theme:'light', notifications:false})
  assert.equal(projectConfig(root,global).engine,'latexmk')
  assert.equal(projectConfig(temp,global).theme,'dark')
  assert.equal(global.notifications,false)
  const {ref} = require('vue')
  const active = ref(root), width = ref(200)
  const persist = rememberLayout('test', () => active.value, { width })
  width.value = 300
  active.value = temp
  assert.equal(width.value, 200)
  width.value = 240
  active.value = root
  assert.equal(width.value, 300)
  persist()

  const {collectPaper,archivePaper,previewImage} = require('../electron/paper.ts')
  const source = '\\documentclass{article}\n\\usepackage{graphicx,local}\n\\graphicspath{{child/}}\n\\begin{document}\n\\input{child/method}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n'
  writeFileSync(paper, source)
  writeFileSync(join(child,'method.tex'), 'Test \\cite{demo}.\\includegraphics[width=1cm]{logo}\n% \\input{private}\n')
  writeFileSync(join(root,'refs.bib'), '@book{demo,author={Test},title={Title},publisher={Press},year={2026}}')
  writeFileSync(join(root,'local.sty'), '\\ProvidesPackage{local}\n')
  writeFileSync(join(child,'logo.png'), readFileSync('resources/icon.png'))
  writeFileSync(join(child,'unused.png'), 'private')
  writeFileSync(join(root,'private.tex'), 'private')
  writeFileSync(join(root,'secret.bak'), 'private')
  assert.equal((await previewImage(paper,root,paper,'logo',source)).name,'logo.png')
  assert.equal(await previewImage(paper,root,paper,'../logo',source),null)
  const typeset = cwd => {
    const {execFileSync} = require('node:child_process')
    for (const cmd of ['xelatex','bibtex','xelatex','xelatex']) {
      execFileSync(cmd,cmd === 'bibtex' ? ['paper'] : ['-synctex=1','-recorder','-interaction=nonstopmode','-halt-on-error','paper.tex'], { cwd,windowsHide:true, timeout:60000 })
    }
    assert.ok(readFileSync(join(cwd,'paper.bbl'),'utf8').includes('demo'))
    assert.ok(!readFileSync(join(cwd,'paper.log'),'utf8').includes('undefined references'))
  }
  const real = process.argv.includes('--tex')
  const {synctexForward, synctexBackward} = require('../electron/synctex.ts')
  const pdf = join(root,'paper.pdf')
  writeFileSync(pdf, '')
  assert.match((await synctexBackward(1,100,100,pdf)).error, /SyncTeX.*F5/)
  rmSync(pdf)
  if (real) {
    typeset(root)
    const part = join(child,'method.tex')
    const point = await synctexForward(part,1,pdf)
    assert.ok(point.success && point.page && point.x && point.y, JSON.stringify(point))
    const match = await synctexBackward(point.page, point.x, point.y, pdf)
    assert.equal(match.success,true,JSON.stringify(match))
    assert.equal(match.line,1)
    assert.equal(match.file,require('node:fs').realpathSync.native(part))
    console.log('SyncTeX source-to-PDF and PDF-to-source verified')
  }
  const report = await collectPaper(paper,root)
  assert.ok(!report.warnings.some(x => x.includes('未找到')), JSON.stringify(report.warnings))
  const out = join(temp,'投稿.zip')
  await archivePaper(report,out)
  const contents = require('fflate').unzipSync(readFileSync(out))
  const names = ['paper.tex','child/method.tex','child/logo.png','local.sty','refs.bib']
  if (real) names.push('paper.bbl','paper.pdf')
  assert.deepEqual(Object.keys(contents).sort(),names.sort())
  if (real) {
    const target = join(temp,'解压')
    mkdirSync(target)
    mkdirSync(join(target,'child'))
    for (const [name,data] of Object.entries(contents)) writeFileSync(join(target,name),data)
    typeset(target)
    console.log('XeLaTeX and BibTeX verified before and after ZIP export')
  }
  writeFileSync(paper,'\\input{missing}\\input{../external}\\input{link/private}')
  assert.ok((await collectPaper(paper,root)).warnings.some(x => x.includes('missing')))
  console.log('Desktop tests passed')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
