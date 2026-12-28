export const themeNames = {
  light: '浅色', dark: '深色', system: '跟随系统',
  'one-dark': 'One Dark', dracula: 'Dracula', monokai: 'Monokai',
  nord: 'Nord', 'solarized-light': 'Solarized Light', 'github-light': 'GitHub Light'
} as const

export type ThemeName = keyof typeof themeNames
export const themeIds = Object.keys(themeNames) as ThemeName[]

export function themeMode(id: ThemeName, systemDark: boolean) {
  if (id === 'system') return systemDark ? 'dark' : 'light'
  return id === 'light' || id.endsWith('-light') ? 'light' : 'dark'
}
