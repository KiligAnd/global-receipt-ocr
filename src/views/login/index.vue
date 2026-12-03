<script setup>
import { onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showSuccessToast } from 'vant'
import { useAuthStore } from '@/stores/auth'

const router = useRouter()
const route = useRoute()
const auth = useAuthStore()

const email = ref('')
const code = ref('')
const sending = ref(false)
const logging = ref(false)
const countdown = ref(0)
let timer = null

onUnmounted(() => timer && clearInterval(timer))

async function sendCode() {
  const e = email.value.trim()
  if (!e || sending.value || countdown.value > 0) return
  if (!/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(e)) return showToast('请输入正确的邮箱地址')
  sending.value = true
  try {
    await auth.sendCode(e)
    showSuccessToast('验证码已发送，请到邮箱查收')
    countdown.value = 60
    timer = setInterval(() => {
      if (--countdown.value <= 0) clearInterval(timer)
    }, 1000)
  } catch (err) {
    showToast(err.message)
  } finally {
    sending.value = false
  }
}

async function login() {
  const e = email.value.trim()
  const c = code.value.trim()
  if (!e || !c) return showToast('请输入邮箱和验证码')
  logging.value = true
  try {
    await auth.login(e, c)
    showSuccessToast('登录成功')
    router.replace(route.query.redirect || '/')
  } catch (err) {
    showToast(err.message)
  } finally {
    logging.value = false
  }
}
</script>

<template>
  <div class="page-body" style="padding-top: 36px">
    <div class="card login-card">
      <div class="login-logo">🧾</div>
      <div class="login-title">境外票据处理小助手</div>
      <div class="login-sub">邮箱验证码登录 · 无需密码</div>

      <div class="form-group" style="margin-top: 22px">
        <label class="form-label">邮箱</label>
        <input
          v-model="email"
          class="form-input"
          type="email"
          placeholder="注册时使用的邮箱"
          @keyup.enter="sendCode"
        >
      </div>

      <div class="form-group code-field">
        <div style="flex: 1; min-width: 0">
          <label class="form-label">验证码</label>
          <input
            v-model="code"
            class="form-input"
            inputmode="numeric"
            maxlength="6"
            placeholder="邮箱收到的6位验证码"
            @keyup.enter="login"
          >
        </div>
        <button
          class="btn btn-outline btn-send"
          :disabled="sending || countdown > 0"
          @click="sendCode"
        >
          {{ countdown > 0 ? `${countdown}s` : sending ? '发送中' : '获取验证码' }}
        </button>
      </div>

      <button class="btn btn-primary btn-lg" :disabled="logging" @click="login">
        {{ logging ? '登录中...' : '登 录' }}
      </button>

      <div class="login-links">
        <span @click="router.push('/register')">没有账号？立即注册</span>
      </div>
    </div>
    <div class="text-center" style="color: var(--text-tertiary); font-size: 12px">
      新邮箱注册后首次验证码登录即完成邮箱验证
    </div>
  </div>
</template>

<style scoped>
.login-card {
  padding: 28px 20px;
}
.login-logo {
  font-size: 44px;
  text-align: center;
}
.login-title {
  font-size: 18px;
  font-weight: 700;
  text-align: center;
  margin-top: 6px;
}
.login-sub {
  font-size: 12px;
  color: var(--text-tertiary);
  text-align: center;
  margin-top: 4px;
}
.code-field {
  display: flex;
  gap: 10px;
  align-items: flex-end;
}
.btn-send {
  flex-shrink: 0;
  min-width: 96px;
  padding: 9px 10px;
  font-size: 13px;
}
.login-links {
  text-align: center;
  margin-top: 14px;
  font-size: 13px;
  color: var(--primary);
  cursor: pointer;
}
</style>
