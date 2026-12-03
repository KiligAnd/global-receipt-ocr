<script setup>
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showDialog, showToast, showSuccessToast } from 'vant'
import { useAuthStore } from '@/stores/auth'

const router = useRouter()
const auth = useAuthStore()

const type = ref('PERSONAL') // PERSONAL / ENTERPRISE
const email = ref('')
const companyName = ref('')
const submitting = ref(false)

const typeOptions = [
  { value: 'PERSONAL', icon: '👤', title: '个人用户', desc: '自己即管理员，适合个人使用' },
  { value: 'ENTERPRISE', icon: '🏢', title: '企业用户', desc: '注册人成为管理员，可管理成员与审批' },
]

const isEnterprise = computed(() => type.value === 'ENTERPRISE')

async function submit() {
  const e = email.value.trim().toLowerCase()
  if (!/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(e)) return showToast('请输入正确的邮箱地址')
  if (isEnterprise.value) {
    const name = companyName.value.trim()
    if (name.length < 2 || name.length > 100) return showToast('请输入企业名称（2-100字）')
  }
  submitting.value = true
  try {
    const res = await auth.register({
      type: type.value,
      email: e,
      companyName: isEnterprise.value ? companyName.value.trim() : undefined,
    })
    await showDialog({
      title: '注册成功',
      message: isEnterprise.value
        ? `企业租户已创建（${res.tenantCode}），你已成为该企业的管理员。\n请使用邮箱验证码登录。`
        : '个人账号创建成功。\n请使用邮箱验证码登录。',
      confirmButtonText: '去登录',
    })
    router.replace('/login')
  } catch (err) {
    showToast(err.message)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="page-body" style="padding-top: 20px">
    <div class="card">
      <div class="section-title">选择账号类型</div>
      <div class="type-cards">
        <div
          v-for="t in typeOptions"
          :key="t.value"
          class="type-card"
          :class="{ active: type === t.value }"
          @click="type = t.value"
        >
          <div class="tc-icon">{{ t.icon }}</div>
          <div class="tc-title">{{ t.title }}</div>
          <div class="tc-desc">{{ t.desc }}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="form-group">
        <label class="form-label">邮箱（登录账号，全局唯一）</label>
        <input v-model="email" class="form-input" type="email" placeholder="例如 you@company.com">
      </div>
      <div v-if="isEnterprise" class="form-group">
        <label class="form-label">企业名称（唯一，不可与已注册企业重复）</label>
        <input v-model="companyName" class="form-input" placeholder="例如 某某建设工程有限公司">
      </div>
      <div class="reg-tip">
        {{ isEnterprise ? '注册即创建企业租户，你自动成为该企业管理员（ADMIN）。' : '个人用户即自己租户的管理员，无成员管理。' }}
        登录采用邮箱验证码，无需设置密码。
      </div>
      <button class="btn btn-primary btn-lg" :disabled="submitting" @click="submit">
        {{ submitting ? '注册中...' : '注 册' }}
      </button>
      <div class="login-links" @click="router.replace('/login')">已有账号？去登录</div>
    </div>
  </div>
</template>

<style scoped>
.type-cards {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.type-card {
  border: 1.5px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 10px;
  text-align: center;
  cursor: pointer;
  transition: all var(--transition);
}
.type-card.active {
  border-color: var(--primary);
  background: var(--primary-light);
}
.tc-icon {
  font-size: 28px;
}
.tc-title {
  font-size: 14px;
  font-weight: 700;
  margin-top: 4px;
}
.tc-desc {
  font-size: 11px;
  color: var(--text-secondary);
  margin-top: 4px;
  line-height: 1.4;
}
.reg-tip {
  font-size: 12px;
  color: var(--text-tertiary);
  line-height: 1.6;
  margin: 4px 0 6px;
}
.login-links {
  text-align: center;
  margin-top: 14px;
  font-size: 13px;
  color: var(--primary);
  cursor: pointer;
}
</style>
