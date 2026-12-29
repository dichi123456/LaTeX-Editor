import * as path from 'path'
import { readTextFile } from './file'

export async function resolveTexRoot(file: string): Promise<string> {
  const seen = new Set<string>()
  while (seen.size < 16) {
    const key = path.resolve(file).toLowerCase()
    if (seen.has(key)) throw new Error('TeX root 存在循环引用')
    seen.add(key)
    const { content } = await readTextFile(file)
    const root = content.slice(0, 4096).match(/^[ \t]*%[ \t]*!TEX[ \t]+root[ \t]*=[ \t]*(.+?)\s*$/im)?.[1].replace(/^["']|["']$/g, '')
    if (!root) return file
    if (!/\.tex$/i.test(root) || /^[\\/]{2}/.test(root)) throw new Error('无效的 TeX root')
    const next = path.resolve(path.dirname(file), root)
    if (next === file) return file
    file = next
  }
  throw new Error('TeX root 嵌套过深')
}
