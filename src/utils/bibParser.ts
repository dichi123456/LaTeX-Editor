// BibTeX 深度集成 — 扫描项目中所有 .bib 文件，提取引用键与元数据

export interface BibEntry {
  key: string
  type: string // article, book, inproceedings, etc.
  title?: string
  author?: string
  year?: string
  journal?: string
}

export interface BibDatabase {
  entries: Map<string, BibEntry>
  // 按来源文件分组
  byFile: Map<string, BibEntry[]>
}

/**
 * 解析单个 .bib 文件内容
 */
export function parseBibContent(content: string): BibEntry[] {
  const entries: BibEntry[] = []
  // 匹配 @type{key, ... }
  const entryRe = /@(\w+)\s*\{\s*([^,\s]+)\s*,/g
  let match: RegExpExecArray | null

  while ((match = entryRe.exec(content)) !== null) {
    const type = match[1].toLowerCase()
    const key = match[2]

    // 找到这个条目的结束（匹配花括号）
    let depth = 1
    let start = match.index + match[0].length
    let i = start
    while (i < content.length && depth > 0) {
      if (content[i] === '{') depth++
      else if (content[i] === '}') depth--
      i++
    }
    const body = content.slice(start, i - 1)

    const entry: BibEntry = { key, type }

    // 保留标题中的嵌套花括号，避免把 booktitle 误识别成 title。
    for (const field of ['title', 'author', 'journal', 'booktitle', 'year'] as const) {
      const m = new RegExp('(?:^|,)\\s*' + field + '\\s*=\\s*', 'i').exec(body)
      if (!m) continue
      const at = m.index + m[0].length
      const delim = body[at]
      let end = at + 1
      let level = 1
      for (; end < body.length; end++) {
        if (body[end] === '\\') { end++; continue }
        if (delim === '{') {
          if (body[end] === '{') level++
          if (body[end] === '}' && --level === 0) break
        } else if (body[end] === (delim === '"' ? '"' : ',')) break
      }
      const value = body.slice(at + Number(delim === '{' || delim === '"'), end).trim()
      if (field === 'booktitle') entry.journal ??= value
      else entry[field] = value
    }
    entryRe.lastIndex = i
    entries.push(entry)
  }

  return entries
}
