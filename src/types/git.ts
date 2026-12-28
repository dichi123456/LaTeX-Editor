export type GitAction = 'status' | 'history' | 'init' | 'clone' | 'stage' | 'commitPush' | 'unstage' | 'commit' | 'fetch' | 'push'
export interface GitCommit {
  hash: string
  parents: string[]
  author: string
  date: string
  subject: string
  head: boolean
  refs: { type: 'branch' | 'remote' | 'tag'; name: string }[]
}

export interface GitResult {
  history?: GitCommit[]
  more?: boolean
  root?: string
  branch?: string
  files?: { path: string; index: string; work: string }[]
  message?: string
  pushFailed?: boolean
}
