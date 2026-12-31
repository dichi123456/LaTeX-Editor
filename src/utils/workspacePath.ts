// 文件树提供绝对路径。项目可能嵌套，优先使用右键所在的树，再按最长目录匹配。
export function workspacePath(path: string, roots: string[], preferred?: string) {
  const full = path.replace(/\\/g, '/')
  const lower = full.toLowerCase()
  let match: { root: string; relative: string } | null = null
  for (const root of roots) {
    const base = root.replace(/\\/g, '/').replace(/\/+$/, '')
    const key = base.toLowerCase()
    if (lower !== key && !lower.startsWith(key + '/')) continue
    const relative = full.slice(base.length + 1) || '.'
    if (root === preferred) return { root, relative }
    if (!match || root.length > match.root.length) match = { root, relative }
  }
  return match
}
