import type { GitCommit } from '../types/git'

interface Lane { hash: string; color: number }
interface Edge { path: string; color: number }

// 每行上端沿用前一行的分支位置，下端将当前节点换成它的父提交。
// 多个子提交指向同一父提交时复用已有列，避免画出重复的历史。
export function graphRows(commits: GitCommit[]) {
  let lanes: Lane[] = []
  let nextColor = 0
  const x = (i: number) => 8 + i * 12
  return commits.map(commit => {
    const before = lanes
    const found = before.findIndex(l => l.hash === commit.hash)
    const column = found < 0 ? before.length : found
    const node = before[column] ?? { hash: commit.hash, color: nextColor++ }
    const edges: Edge[] = []
    lanes = before.filter(l => l !== node)
    const incoming = commit.parents.map((hash, i) => {
      let parent = lanes.find(l => l.hash === hash)
      if (!parent) {
        parent = { hash, color: i === 0 ? node.color : nextColor++ }
        lanes.splice(Math.min(column + i, lanes.length), 0, parent)
      }
      return parent
    })
    before.forEach((lane, i) => {
      const start = x(i)
      const end = x(lanes.indexOf(lane))
      edges.push({
        color: lane.color,
        path: lane === node ? 'M' + start + ' 0V12'
          : 'M' + start + ' 0V12C' + start + ' 19 ' + end + ' 17 ' + end + ' 24'
      })
    })
    for (const parent of incoming) {
      const end = x(lanes.indexOf(parent))
      edges.push({ color: parent.color,
        path: 'M' + x(column) + ' 12C' + x(column) + ' 19 ' + end + ' 17 ' + end + ' 24' })
    }
    return { commit, cx: x(column), width: 4 + 12 * Math.max(column + 1, before.length, lanes.length), color: node.color, edges }
  })
}
