export type GitAction = 'status' | 'init' | 'clone' | 'stage' | 'unstage' | 'commit' | 'fetch' | 'push'
export interface GitResult {
  root?: string
  branch?: string
  files?: { path: string; index: string; work: string }[]
  message?: string
}
