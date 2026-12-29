import { watch, type Ref } from 'vue'

const scopedKeys = ['engine', 'extraArgs', 'timeout', 'autoSave', 'autoSaveInterval',
  'autoCompile', 'showLineNumbers', 'fontSize', 'fontFamily', 'theme'] as const

export function prefKey(group: string, root: string | null) {
  return 'moling.' + group + '.' + (root?.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() || 'default')
}
function stored(key: string) {
  try { return JSON.parse(localStorage.getItem(key) || '{}') || {} } catch { return {} }
}
export function hasProjectEngine(root: string) {
  return !!stored(prefKey('settings', root)).engine
}
export function projectConfig(root: string | null, common: AppConfig): AppConfig {
  if (!root) return { ...common }
  const data = stored(prefKey('settings', root))
  const patch = Object.fromEntries(scopedKeys.filter(k => typeof data[k] === typeof common[k]).map(k => [k, data[k]]))
  return { ...common, ...patch }
}
export function saveProjectConfig(root: string | null, common: AppConfig, updates: Partial<AppConfig>) {
  const global = { ...common, ...updates }
  if (root) {
    const key = prefKey('settings', root)
    const data = stored(key)
    for (const k of scopedKeys) {
      if (k in updates) data[k] = updates[k]
      Object.assign(global, { [k]: common[k] })
    }
    localStorage.setItem(key, JSON.stringify(data))
  }
  return global
}

// 布局随项目切换，不写入 Git 工作树。拖动结束后批量保存。
export function rememberLayout(group: string, project: () => string | null, fields: Record<string, Ref>) {
  const values = () => Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]))
  const defaults = values()
  let key = ''
  let restoring = false
  let timer: ReturnType<typeof setTimeout> | undefined
  function save() {
    if (!key) return
    clearTimeout(timer)
    try { localStorage.setItem(key, JSON.stringify(values())) } catch { /* 存储已满时不影响编辑 */ }
  }
  watch(project, root => {
    save()
    key = prefKey(group, root)
    const data = stored(key)
    restoring = true
    for (const [k, field] of Object.entries(fields)) {
      const v = data[k]
      field.value = typeof v === typeof defaults[k] ? v : defaults[k]
    }
    restoring = false
  }, { immediate: true, flush: 'sync' })
  watch(values, () => {
    if (restoring) return
    clearTimeout(timer)
    timer = setTimeout(save, 180)
  }, { flush: 'sync' })
  return save
}
