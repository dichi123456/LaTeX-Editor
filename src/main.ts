import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './assets/main.css'

async function start() {
  const root = location.hash === '#pdf' ? await import('./components/PdfWindow.vue') : await import('./App.vue')
  createApp(root.default).use(createPinia()).mount('#app')
}
void start()
