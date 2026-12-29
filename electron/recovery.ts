import { gzipSync, gunzipSync } from 'node:zlib'
import { statSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'

export interface Draft { id: string; name: string; path: string | null; content: string }
export function recoveryStore(base: string) {
  const dir = join(base, 'document-history')
  mkdirSync(dir, { recursive: true })
  const key = (s: string) => createHash('sha256').update(s).digest('hex')
  function put(file: string, value: unknown) {
    const tmp = join(dir, randomUUID() + '.tmp')
    writeFileSync(tmp, gzipSync(JSON.stringify(value), { level: 1 }), { mode: 0o600, flush: true })
    renameSync(tmp, join(dir, file))
  }
  function list(prefix: string) {
    return readdirSync(dir).filter(f => f.startsWith(prefix) && f.endsWith('.json.gz')).sort().reverse()
  }
  function read(id: string): Draft & { time: number } {
    if (!/^(draft|saved)-[a-f0-9-]+\.json\.gz$/.test(id)) throw new Error('无效的备份')
    return JSON.parse(gunzipSync(readFileSync(join(dir, id))).toString('utf8'))
  }
  const pending = new Map<string, string>()
  return {
    sync(drafts: Draft[]) {
      const keep = new Set<string>()
      for (const draft of drafts) {
        const file = 'draft-' + key(draft.id) + '.json.gz'
        keep.add(file)
        const hash = key(JSON.stringify(draft))
        if (pending.get(file) === hash) continue
        put(file, { ...draft, time: Date.now() })
        pending.set(file, hash)
      }
      // 只清理本次运行创建且已保存或关闭的草稿。
      for (const file of pending.keys()) if (!keep.has(file)) {
        rmSync(join(dir, file), { force: true })
        pending.delete(file)
      }
    },
    backup(path: string, content: string) {
      const prefix = 'saved-' + key(path.toLowerCase()) + '-'
      const files = list(prefix)
      if (files.length) {
        try { if (read(files[0]).content === content) return }
        catch { /* 单个历史版本损坏时仍可创建新备份 */ }
      }
      const time = Math.max(Date.now(), Number(files[0]?.split('-')[2] || 0) + 1)
      put(prefix + time + '-' + randomUUID() + '.json.gz', { time, name: path.split(/[\\/]/).pop(), path, content })
      for (const file of files.slice(9)) rmSync(join(dir, file))
      // 历史记录共用 64 MiB，待恢复草稿不参与淘汰。
      const all = list('saved-').sort((a,b) => Number(b.split('-')[2]) - Number(a.split('-')[2]))
      let total = 0
      for (const file of all) {
        total += statSync(join(dir, file)).size
        if (total > 64 * 1024 * 1024 && file !== all[0]) rmSync(join(dir, file))
      }
    },
    list(path?: string) {
      return list(path ? 'saved-' + key(path.toLowerCase()) + '-' : 'draft-').flatMap(id => {
        if (pending.has(id)) return []
        try {
          const { time, name, path, content } = read(id)
          return [{ id, name, path, time, length: content.length }]
        } catch { return [] }
      }).sort((a,b) => b.time - a.time)
    },
    read,
    dismiss(id: string) {
      if (/^draft-[a-f0-9]+\.json\.gz$/.test(id)) rmSync(join(dir, id), { force: true })
    }
  }
}
