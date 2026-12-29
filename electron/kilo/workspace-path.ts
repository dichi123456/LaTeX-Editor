import { lstatSync, realpathSync } from 'fs'
import { isAbsolute, join, relative, resolve, sep } from 'path'

// 逐段检查，拒绝链接、目录联接、硬链接和 Windows 设备路径。允许新建不存在的子目录。
export function workspacePath(root: string | null, input: string): string {
  if (!root || !isAbsolute(root)) throw new Error('请先打开工作区')
  if (/^[\\/]{2}|^[A-Za-z]:[^\\/]/.test(input) || /^[\\/]{2}/.test(root)) throw new Error('仅支持本地工作区')
  const path = resolve(root, input)
  const rel = relative(root, path)
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new Error('路径超出工作区')
  let current = realpathSync.native(root)
  if (!rel) return current
  for (const part of rel.split(sep)) {
    if (/[:\0]|[. ]$|^\.git$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) throw new Error('不允许的路径')
    current = join(current, part)
    const st = lstatSync(current, { throwIfNoEntry: false })
    if (st && (st.isSymbolicLink() || (st.isFile() && st.nlink > 1))) throw new Error('不允许访问链接')
  }
  return current
}
