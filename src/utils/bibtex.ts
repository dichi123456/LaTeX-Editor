import { parseBibContent, type BibEntry, type BibDatabase } from './bibParser'
export * from './bibParser'

/**
 * 从项目目录扫描所有 .bib 文件并合并
 * 注意：需要前端传入已读取的 .bib 文件内容
 */
export class BibScanner {
  private db: BibDatabase = {
    entries: new Map(),
    byFile: new Map()
  }

  /**
   * 添加一个 .bib 文件的内容
   */
  addFile(filePath: string, content: string): void {
    const entries = parseBibContent(content)
    this.db.byFile.set(filePath, entries)
    for (const e of entries) {
      this.db.entries.set(e.key, e)
    }
  }

  /**
   * 移除一个文件
   */
  removeFile(filePath: string): void {
    const entries = this.db.byFile.get(filePath)
    if (entries) {
      for (const e of entries) {
        this.db.entries.delete(e.key)
      }
      this.db.byFile.delete(filePath)
    }
  }

  /**
   * 获取所有引用键
   */
  getKeys(): string[] {
    return [...this.db.entries.keys()].sort()
  }

  /**
   * 获取所有条目
   */
  getEntries(): BibEntry[] {
    return [...this.db.entries.values()]
  }

  /**
   * 按前缀搜索
   */
  search(prefix: string): BibEntry[] {
    const p = prefix.toLowerCase()
    return this.getEntries().filter(
      (e) => e.key.toLowerCase().includes(p) || (e.title || '').toLowerCase().includes(p)
    )
  }

  /**
   * 获取数据库
   */
  getDatabase(): BibDatabase {
    return this.db
  }

  clear(): void {
    this.db.entries.clear()
    this.db.byFile.clear()
  }
}

// 全局单例
export const bibScanner = new BibScanner()

/**
 * 从项目目录异步扫描 .bib 文件
 * 需要 projectRoot 和 listDir/readFile API
 */
let generation = 0
export async function scanProjectBibs(projectRoot: string | null): Promise<number> {
  if (!window.electronAPI) return 0

  const request = ++generation
  bibScanner.clear()
  if (!projectRoot) return 0

  async function walk(entries: Awaited<ReturnType<typeof window.electronAPI.listDir>>): Promise<void> {
    for (const entry of entries) {
      if (request !== generation) return
      if (entry.isDirectory) {
        await walk(entry.children || [])
      } else if (/\.bib$/i.test(entry.name)) {
        try {
          const { content } = await window.electronAPI.readFile(entry.path)
          if (request !== generation) return
          bibScanner.addFile(entry.path, content)
        } catch {
          // skip unreadable
        }
      }
    }
  }

  await walk(await window.electronAPI.listDir(projectRoot))
  return bibScanner.getKeys().length
}

/**
 * 从 .tex 文本中提取已有的 \cite 键（用于补全时排除）
 */
export function extractExistingCites(texContent: string): Set<string> {
  const keys = new Set<string>()
  const re = /\\cite[tp]?\*?(?:\[[^\]]*\])?\{([^}]+)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(texContent))) {
    for (const k of m[1].split(',')) {
      const key = k.trim()
      if (key) keys.add(key)
    }
  }
  return keys
}
