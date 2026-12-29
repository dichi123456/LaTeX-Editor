import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isAbsolute, join, resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import type { GitAction, GitResult, GitCommit } from '../src/types/git'

const exec = promisify(execFile)

async function checkDirectory(cwd: string) {
  if (!isAbsolute(cwd) || !(await stat(cwd)).isDirectory()) throw new Error('请选择有效的目录')
}

const systemDir = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
let gitPath = ''
async function findGit() {
  // 在系统目录解析 PATH，避免执行项目中同名的 git.exe。
  if (!gitPath) {
    const paths = await exec(join(systemDir, 'where.exe'), ['git.exe'], { cwd: systemDir, windowsHide: true })
      .catch(() => { throw new Error('请安装 Git for Windows 并重启编辑器') })
    gitPath = paths.stdout.split(/\r?\n/)[0]
  }
  return gitPath
}

async function git(cwd: string, ...args: string[]) {
  try {
    // 仅内部固定的自动暂存命令使用排除模式，用户选中的路径始终按字面值处理。
    const argv = args[0] === 'add' && args[1] === '-A' ? args : ['--literal-pathspecs', ...args]
    const result = await exec(await findGit(), argv, {
      cwd, windowsHide: true, timeout: 180000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' }
    })
    return result.stdout
  } catch (error) {
    const e = error as Error & { code?: string; stderr?: string; stdout?: string; killed?: boolean }
    if (args.includes('--no-index') && Number(e.code) === 1 && e.stdout) return e.stdout
    if (e.code === 'ENOENT') throw new Error('未找到 Git，请安装 Git for Windows 并重启编辑器')
    if (e.killed) throw new Error('Git 操作超时，请检查网络或登录状态')
    throw new Error((e.stderr || e.stdout || e.message).trim().replace(/(https?:\/\/)[^/\s]+@/gi, '$1***@'))
  }
}

export async function runGit(cwd: string, action: GitAction, value = ''): Promise<GitResult> {
  await checkDirectory(cwd)
  if (action === 'clone') {
    const url = value.trim()
    if (!/^(?:https?:\/\/|ssh:\/\/|git@[\w.-]+:)/i.test(url) && !isAbsolute(url)) {
      throw new Error('请填写 HTTPS、SSH 地址或本地仓库绝对路径')
    }
    const name = url.replace(/[\\/]+$/, '').split(/[\\/:]/).pop()!.replace(/\.git$/i, '')
    if (!name || /[<>:"|?*\x00-\x1f]|[. ]$/.test(name)) throw new Error('无法确定仓库文件夹名称')
    const root = join(cwd, name)
    await git(cwd, 'clone', '--', url, root)
    return { root, message: '克隆完成' }
  }
  let root: string
  try {
    root = resolve((await git(cwd, 'rev-parse', '--show-toplevel')).trimEnd())
  } catch (err) {
    if (!String(err).includes('not a git repository')) throw err
    if (action === 'status' || action === 'history') return {}
    if (action !== 'init') throw err
    await git(cwd, 'init')
    return { message: '仓库已初始化' }
  }

  switch (action) {
    case 'diff': {
      const { file, staged, commit } = JSON.parse(value)
      const flags = ['--no-color', '--no-ext-diff', '--no-textconv', '--unified=4']
      if (commit) {
        if (!/^[a-f0-9]{40,64}$/i.test(commit)) throw new Error('无效的提交')
        return { patch: await git(root, 'show', '--format=', '--first-parent', ...flags, commit, '--') }
      }
      const status = (await runGit(root, 'status')).files?.find(f => f.path === file)
      if (!status || isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw new Error('文件状态已变更，请刷新')
      const args = status.index === '?' ? ['--no-index', '--', '/dev/null', file]
        : [...(staged ? ['--cached'] : []), '--', file]
      return { patch: await git(root, 'diff', ...flags, ...args) }
    }
    case 'history': {
      const [scope, size] = value.split(':')
      const limit = Math.min(1000, Math.max(1, parseInt(size, 10) || 100))
      // NUL 分隔字段和记录，保留中文、制表符及提交说明中的标点。
      let raw: string
      try {
        raw = await git(root, 'log', '--topo-order', '--decorate=full', '--no-show-signature',
          '--encoding=UTF-8', '-z', '--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%D',
          '-n', String(limit + 1), ...(scope === 'current' ? [] : ['--all']), '--')
      } catch (err) {
        if (String(err).includes('does not have any commits yet')) return { root, history: [] }
        throw err
      }
      const fields = raw.split('\0')
      const history: GitCommit[] = []
      for (let i = 0; i + 5 < fields.length && history.length < limit; i += 6) {
        const [hash, parents, author, date, subject, labels] = fields.slice(i, i + 6)
        const refs: GitCommit['refs'] = []
        let head = false
        for (let label of labels.split(', ')) {
          if (label === 'HEAD' || label.startsWith('HEAD -> ')) head = true
          label = label.replace(/^HEAD -> /, '')
          if (label.startsWith('refs/heads/')) refs.push({ type: 'branch', name: label.slice(11) })
          if (label.startsWith('refs/remotes/') && !label.endsWith('/HEAD')) refs.push({ type: 'remote', name: label.slice(13) })
          if (label.startsWith('tag: refs/tags/')) refs.push({ type: 'tag', name: label.slice(15) })
        }
        history.push({ hash, parents: parents ? parents.split(' ') : [], author, date, subject, head, refs })
      }
      return { root, history, more: fields.length >= (limit + 1) * 6 }
    }
    case 'status': {
      const fields = (await git(root, 'status', '--porcelain=v1', '-z', '-b', '--no-renames', '-uall')).split('\0')
      const branch = fields.shift()!.slice(3).replace(/^No commits yet on /, '')
      const files = fields.filter(Boolean).map(s => ({ path: s.slice(3), index: s[0], work: s[1] }))
      return { root, branch, files }
    }
    case 'commitPush': {
      const { message, snapshot } = JSON.parse(value)
      if (typeof message !== 'string' || !message.trim()) throw new Error('请输入提交说明')
      const current = await runGit(cwd, 'status')
      if (JSON.stringify(current) !== JSON.stringify(snapshot)) {
        throw new Error('分支或文件列表已变化，请核对后重新提交')
      }
      const files = current.files || []
      if (!files.length) throw new Error('没有可提交的更改')
      if (files.some(f => ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(f.index + f.work))) {
        throw new Error('请先解决合并冲突，再提交并推送')
      }
      if (files.some(f => /\.bak$/i.test(f.path) && ![' ', '?', 'D'].includes(f.index))) {
        throw new Error('已暂存备份文件，请取消暂存后再提交并推送')
      }
      if (!files.some(f => f.index !== ' ' && f.index !== '?')) {
        await git(root, 'add', '-A', '--', '.', ':(exclude,icase)*.bak')
      }
      await runGit(root, 'commit', message)
      try {
        await runGit(root, 'push')
        return { message: '已提交并推送' }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        return { pushFailed: true, message: '本地提交已保存，推送失败。解决后单击「推送」即可。\n' + reason }
      }
    }
    case 'stage':
    case 'unstage':
      if (!value || isAbsolute(value) || value.split(/[\\/]/).some(p => !p || p === '.' || p === '..')) {
        throw new Error('文件路径无效')
      }
      if (action === 'stage') await git(root, 'add', '--', value)
      else await git(root, 'reset', '--', value)
      return {}
    case 'commit':
      if (!value.trim()) throw new Error('请输入提交说明')
      await git(root, 'commit', '-m', value.trim())
      return { message: '已提交到本地' }
    case 'fetch':
      await git(root, 'fetch')
      return { message: '已获取远端更新，工作文件未变动' }
    case 'push':
      // 只对本次推送启用自动跟踪，尊重已有的远端和分支配置。
      await git(root, '-c', 'push.autoSetupRemote=true', 'push')
      return { message: '已推送' }
    default:
      throw new Error('不支持此 Git 操作')
  }
}
