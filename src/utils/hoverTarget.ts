export interface HoverTarget {
  from: number; to: number; kind: 'formula' | 'image' | 'citation' | 'reference'; value: string
}
export function findHoverTarget(source: string, pos: number): HoverTarget | null {
  const lineStart = source.lastIndexOf('\n', pos - 1) + 1
  if (/(^|[^\\])%/.test(source.slice(lineStart,pos))) return null
  const commands = /\\(includegraphics|includepdf|[a-zA-Z]*cite[a-zA-Z]*|[a-zA-Z]*ref)\*?\s*(?:\[[^\]]*\]\s*){0,2}\{([^{}]+)\}/g
  for (const m of source.matchAll(commands)) {
    const from = m.index!, to = from + m[0].length
    if (pos < from || pos >= to) continue
    const kind = m[1].startsWith('include') ? 'image' : m[1].toLowerCase().includes('cite') ? 'citation' : 'reference'
    const arg = m[2]
    const offset = Math.max(0, pos - from - m[0].lastIndexOf('{') - 1)
    const value = kind === 'image' ? arg : arg.split(',')[arg.slice(0,offset).split(',').length - 1]
    return { from, to, kind, value: value.trim() }
  }
  const math = /\\begin\{(equation\*?|align\*?|gather\*?|displaymath|math|multline\*?)\}([\s\S]*?)\\end\{\1\}|\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)|(?<!\\)\$\$([\s\S]*?)(?<!\\)\$\$|(?<![\\$])\$(?!\$)((?:\\.|[^$\n\\])+?)\$/g
  for (const m of source.matchAll(math)) {
    const from = m.index!, to = from + m[0].length
    if (pos < from || pos >= to) continue
    let value = (m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6]).replace(/\\label\{[^{}]+\}|\\(?:nonumber|notag)\b/g, '').trim()
    if (m[1]?.startsWith('align')) value = '\\begin{aligned}' + value + '\\end{aligned}'
    if (/^(gather|multline)/.test(m[1])) value = '\\begin{gathered}' + value + '\\end{gathered}'
    return { from, to, kind: 'formula', value }
  }
  return null
}

export function labelPreview(text: string, label: string) {
  const index = text.indexOf('\\label{' + label + '}')
  if (index < 0) return
  const before = text.slice(Math.max(0, index-1800), index)
  const snippet = before + text.slice(index, index+1800)
  const point = before.length
  for (const m of snippet.matchAll(/\\begin\{(figure\*?|table\*?|equation\*?|align\*?|gather\*?)\}[\s\S]*?\\end\{\1\}/g)) {
    if (m.index! <= point && m.index! + m[0].length > point) return m[0]
  }
  return snippet.slice(Math.max(0,point-130),point+170).trim()
}
