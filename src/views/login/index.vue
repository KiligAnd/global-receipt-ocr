<script setup>
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showSuccessToast } from 'vant'
import { loginByMobile } from '@/services/gateway'

const router = useRouter()
const route = useRoute()

// 开发期用 .env 的 VITE_OWNER_MOBILE 预填，正式使用时由业务员输入
const mobile = ref(String(import.meta.env.VITE_OWNER_MOBILE || ''))
const logging = ref(false)

// 手机号直接换 ownerId：后端不会自动建用户，未开通的手机号会提示联系管理员
async function login() {
  const phone = mobile.value.trim()
  if (!/^1\d{10}$/.test(phone)) return showToast('请输入正确的 11 位手机号')
  if (logging.value) return
  logging.value = true
  try {
    await loginByMobile(phone)
    showSuccessToast('登录成功')
    router.replace(route.query.redirect || '/')
  } catch (e) {
    showToast(e.message || '登录失败，请稍后重试')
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
      <div class="login-sub">手机号登录 · 无需密码</div>

      <div class="form-group" style="margin-top: 22px">
        <label class="form-label">手机号</label>
        <input
          v-model="mobile"
          class="form-input"
          type="tel"
          inputmode="numeric"
          maxlength="11"
          placeholder="请输入已开通账号的手机号"
          @keyup.enter="login"
        >
      </div>

      <button class="btn btn-primary btn-lg" :disabled="logging" @click="login">
        {{ logging ? '登录中...' : '登 录' }}
      </button>

      <div class="login-hint">
        仅支持已开通账号的手机号；没有账号请联系管理员开通
      </div>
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
.login-hint {
  margin-top: 14px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-tertiary);
  text-align: center;
}
</style>
