// Node 22.18+，仅使用临时本地仓库。
import { runGit } from '../electron/workspace.ts'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const base = mkdtempSync(join(tmpdir(), '墨灵 Git & '))
const src = join(base, '论文')
const dst = join(base, '副本')
const name = '测试 [1] & 2.tex'
const git = (cwd, ...args) => execFileSync('git.exe', args, { cwd, windowsHide: true, encoding: 'utf8' })
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'Test'
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 'test@example.invalid'
try {
  mkdirSync(src)
  mkdirSync(dst)
  assert.deepEqual(await runGit(src, 'status'), {})
  await runGit(src, 'init')
  writeFileSync(join(src, name), 'v1')
  writeFileSync(join(src, 'other.tex'), 'other')
  await runGit(src, 'stage', name)
  await runGit(src, 'unstage', name)
  assert.equal((await runGit(src, 'status')).files.find(f => f.path === name).index, '?')
  await runGit(src, 'stage', name)
  writeFileSync(join(src, name), 'v2')
  await runGit(src, 'commit', '首次提交 & test')
  assert.equal(git(src, 'show', 'HEAD:' + name), 'v1')
  assert.equal((await runGit(src, 'status')).files.length, 2)
  const remote = join(base, 'remote.git')
  git(base, 'clone', '--bare', src, remote)
  const { root } = await runGit(dst, 'clone', remote)
  assert.equal((await runGit(root, 'status')).files.length, 0)
  writeFileSync(join(root, name), 'v3')
  await runGit(root, 'stage', name)
  await runGit(root, 'commit', '修改')
  await runGit(root, 'fetch')
  await runGit(root, 'push')
  assert.equal(git(remote, 'show', 'HEAD:' + name), 'v3')
  await assert.rejects(runGit(src, 'stage', '../outside'))
  await assert.rejects(runGit(dst, 'clone', '--bad-option'))
  console.log('Git tests passed')
} finally {
  rmSync(base, { recursive: true, force: true })
}
