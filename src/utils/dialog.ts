import { useConfigStore } from '../stores/config'

// 使用系统模态焦点管理，避免确认前键盘操作落到编辑器或终端。
let queue = Promise.resolve(false)
type Preference = 'hideTips' | 'skipUpdatePrompt' | 'skipSaveAsPrompt' | 'skipSavedExitPrompt'
function show(message: string, cancelable: boolean, preference?: Preference) {
  queue = queue.then(() => new Promise<boolean>(resolve => {
    const prefs = preference ? useConfigStore() : null
    if (preference && prefs?.config?.[preference]) {
      resolve(preference === 'skipSaveAsPrompt' || preference === 'skipSavedExitPrompt')
      return
    }
    const dialog = document.createElement('dialog')
    dialog.className = 'app-dialog'
    dialog.setAttribute('aria-label', cancelable ? '请确认' : '墨灵TeX')
    const body = document.createElement('p')
    body.textContent = message
    dialog.append(body)
    const remember = document.createElement('input')
    if (preference) {
      const label = document.createElement('label')
      remember.type = 'checkbox'
      label.append(remember, preference === 'hideTips' ? '普通操作不再提示' : '不再提示')
      dialog.append(label)
    }
    const button = (label: string, value: string) => {
      const element = document.createElement('button')
      element.textContent = label
      element.onclick = () => dialog.close(value)
      dialog.append(element)
    }
    if (cancelable) button('取消', 'cancel')
    button('确定', 'ok')
    dialog.onclose = () => {
      dialog.remove()
      if (preference && remember.checked && (dialog.returnValue === 'ok' ||
          (preference === 'skipUpdatePrompt' && dialog.returnValue === 'cancel'))) {
        void prefs?.save({ [preference]: true })
      }
      resolve(dialog.returnValue === 'ok')
    }
    document.body.append(dialog)
    dialog.showModal()
  }))
  return queue
}
export const ask = (message: string, preference?: Exclude<Preference, 'hideTips'>) => show(message, true, preference)
export const tip = (message: string) => show(message, false, 'hideTips')
export const inform = (message: string) => show(message, false)
