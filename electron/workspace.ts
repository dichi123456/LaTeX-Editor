import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isAbsolute, join, resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import type { GitAction, GitResult } from '../src/types/git'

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
    const result = await exec(await findGit(), ['--literal-pathspecs', ...args], {
      cwd, windowsHide: true, timeout: 180000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' }
    })
    return result.stdout
  } catch (error) {
    const e = error as Error & { code?: string; stderr?: string; stdout?: string; killed?: boolean }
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
    if (action === 'status') return {}
    if (action !== 'init') throw err
    await git(cwd, 'init')
    return { message: '仓库已初始化' }
  }

  switch (action) {
    case 'status': {
      const fields = (await git(root, 'status', '--porcelain=v1', '-z', '-b', '--no-renames', '-uall')).split('\0')
      const branch = fields.shift()!.slice(3).replace(/^No commits yet on /, '')
      const files = fields.filter(Boolean).map(s => ({ path: s.slice(3), index: s[0], work: s[1] }))
      return { root, branch, files }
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
      await git(root, 'push')
      return { message: '已推送' }
    default:
      throw new Error('不支持此 Git 操作')
  }
}
