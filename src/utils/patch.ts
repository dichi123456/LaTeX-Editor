export function parsePatch(raw: string) {
  let before = 0, after = 0, added = 0, removed = 0, hunk = false
  const lines = raw.split('\n', 4001)
  const rows = lines.slice(0, 4000).map(text => {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text)
    if (header) {
      before = Number(header[1])
      after = Number(header[2])
      hunk = true
    } else if (text.startsWith('diff --git')) hunk = false
    if (hunk && text.startsWith('+')) {
      added++
      return { kind: 'plus', text, right: after++ }
    }
    if (hunk && text.startsWith('-')) {
      removed++
      return { kind: 'minus', text, left: before++ }
    }
    if (hunk && text.startsWith(' ')) return { kind: 'same', text, left: before++, right: after++ }
    return { kind: 'header', text }
  })
  return { rows, added, removed, truncated: lines.length > 4000 }
}
