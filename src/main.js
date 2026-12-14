import { createApp } from 'vue'
import { createPinia } from 'pinia'
import Vant from 'vant'
import 'vant/lib/index.css'
import '@vant/touch-emulator'
import App from './App.vue'
import router from './router'
import { useConsumptionTypeStore } from './stores/consumptionType'
import './styles/base.css'

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.use(Vant)
// 启动即预加载消费类型字典：失败不阻塞，store 内用本地兜底
useConsumptionTypeStore().fetchTypes()
app.mount('#app')
