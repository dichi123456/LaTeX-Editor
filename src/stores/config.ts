import { hasProjectEngine, prefKey, projectConfig, saveProjectConfig } from '../utils/workspacePrefs'
import { themeIds, themeMode, themeNames, type ThemeName } from '../themes'
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { Ref } from 'vue'

export const useConfigStore = defineStore('config', () => {
  const config: Ref<AppConfig | null> = ref(null)
  const workspace = ref<string | null>(null)
  let common: AppConfig | null = null
  const mainFile = ref('')
  const explicitEngine = ref(false)
  function setMainFile(file: string) {
    if (!workspace.value) return
    const key = prefKey('mainFile', workspace.value)
    if (file) localStorage.setItem(key, file)
    else localStorage.removeItem(key)
    mainFile.value = file
  }
  function selectWorkspace(root: string | null) {
    workspace.value = root
    mainFile.value = root ? localStorage.getItem(prefKey('mainFile', root)) || '' : ''
    explicitEngine.value = !!root && hasProjectEngine(root)
    if (!common) return
    config.value = projectConfig(root, common)
    applyTheme()
  }
  function resetWorkspace() {
    if (!workspace.value) return
    setMainFile('')
    localStorage.removeItem(prefKey('settings', workspace.value))
    selectWorkspace(workspace.value)
  }
  const showSettings: Ref<boolean> = ref(false)
  const themeVersion: Ref<number> = ref(0)
  let mediaQuery: MediaQueryList | null = null
  let mediaListener: ((e: MediaQueryListEvent) => void) | null = null

  const systemDark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches)
  const selected = computed(() => config.value?.theme || 'dark')
  const resolvedTheme = computed(() => themeMode(selected.value, systemDark.value))

  async function load(): Promise<void> {
    try {
      config.value = await window.electronAPI.loadConfig()
      if (!themeIds.includes(config.value.theme)) {
        config.value.theme = 'dark'
      }
      console.log('[config store] loaded:', JSON.stringify(config.value).slice(0, 300))
    } catch (err) {
      console.error('[config store] load failed:', err)
      config.value = config.value || ({ theme: 'dark' } as AppConfig)
    }
    common = { ...config.value }
    setupSystemThemeListener()
    selectWorkspace(workspace.value)
  }

  async function save(partial: Partial<AppConfig>): Promise<void> {
    if (!config.value) {
      console.warn('[config store] save skipped: config is null')
      return
    }
    common = saveProjectConfig(workspace.value, common || config.value, partial)
    if (workspace.value && 'engine' in partial) explicitEngine.value = true
    Object.assign(config.value, partial)
    console.log('[config store] saving theme =', config.value.theme, 'showLineNumbers =', config.value.showLineNumbers)
    try {
      const ok = await window.electronAPI.saveConfig(JSON.parse(JSON.stringify(common)))
      console.log('[config store] save result:', ok)
    } catch (err) {
      console.error('[config store] save failed:', err)
    }
    if ('theme' in partial) {
      applyTheme()
    }
  }

  function applyTheme(id: ThemeName = selected.value): void {
    const resolved = themeMode(id, systemDark.value)
    const el = document.documentElement
    el.dataset.palette = id
    el.setAttribute('data-theme', resolved)
    el.classList.remove('theme-light', 'theme-dark')
    el.classList.add(`theme-${resolved}`)
    themeVersion.value++
    console.log('[config store] applyTheme →', resolved, 'version =', themeVersion.value)
  }

  function setupSystemThemeListener(): void {
    if (mediaQuery && mediaListener) {
      mediaQuery.removeEventListener('change', mediaListener)
    }
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    mediaListener = event => {
      systemDark.value = event.matches
      if (config.value?.theme === 'system') {
        applyTheme()
      }
    }
    mediaQuery.addEventListener('change', mediaListener)
  }

  function toggleTheme(): void {
    const index = themeIds.indexOf(selected.value)
    void save({ theme: themeIds[(index + 1) % themeIds.length] })
  }

  function themeIcon(): string {
    if (selected.value === 'system') return '🖥'
    return resolvedTheme.value === 'dark' ? '☀' : '☾'
  }

  function themeLabel(): string {
    return themeNames[selected.value]
  }

  return {
    config,
    showSettings, workspace, mainFile, setMainFile, explicitEngine, selectWorkspace, resetWorkspace,
    resolvedTheme,
    systemDark,
    themeVersion,
    load,
    save,
    applyTheme,
    toggleTheme,
    themeIcon,
    themeLabel
  }
})
