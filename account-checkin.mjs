import { createHash } from "node:crypto"

const running = new Map()

export function accountCheckinEnabled(auth) {
  return auth?.metadata?.autoCheckin !== false
}

export function accountCheckinControls(auth) {
  const enabled = accountCheckinEnabled(auth)
  return {
    windows: [{
      name: "本账号自动签到",
      display: enabled ? "已允许（仍受每日签到调度控制）" : "已关闭",
      aside: true,
    }],
    actions: [
      { id: "checkin-now", label: "立即签到", labels: { en: "Check in now", zh: "立即签到", "zh-TW": "立即簽到" } },
      enabled
        ? { id: "disable-account-checkin", label: "关闭本账号自动签到", labels: { en: "Disable auto check-in", zh: "关闭本账号自动签到", "zh-TW": "關閉本帳號自動簽到" } }
        : { id: "enable-account-checkin", label: "允许本账号自动签到", labels: { en: "Allow auto check-in", zh: "允许本账号自动签到", "zh-TW": "允許本帳號自動簽到" } },
    ],
  }
}

function accountScope(input, provider, auth) {
  const account = input?.magpie?.account?.(provider)
  if (typeof account === "string" && account && account !== provider) return `${provider}\n${account}`
  // Hosts without scoped account IDs still keep two sign-ins with different
  // keys apart. Only a digest is held in the lock map.
  const key = auth?.key ?? auth?.access ?? auth?.metadata?.apiKey ?? ""
  return `${provider}\n${createHash("sha256").update(String(key)).digest("hex")}`
}

export async function withAccountCheckin(input, provider, auth, run) {
  const scope = accountScope(input, provider, auth)
  const previous = running.get(scope) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(run)
  running.set(scope, current)
  try {
    return await current
  } finally {
    if (running.get(scope) === current) running.delete(scope)
  }
}

export async function setAccountCheckin(input, provider, getAuth, enabled) {
  if (typeof input?.client?.auth?.set !== "function") throw new Error("宿主不支持保存账号设置")
  const first = await getAuth()
  return withAccountCheckin(input, provider, first, async () => {
    const save = async stored => {
      const auth = stored ?? await getAuth()
      if (!auth || !(auth.key ?? auth.access ?? auth.metadata?.apiKey)) throw new Error("账号未登录")
      const body = { ...auth, metadata: { ...auth.metadata, autoCheckin: enabled } }
      await input.client.auth.set({ path: { id: provider }, body })
    }
    if (typeof input?.client?.auth?.lock === "function") {
      let ran = false
      await input.client.auth.lock({ path: { id: provider } }, async stored => {
        ran = true
        return save(stored)
      })
      if (!ran) throw new Error("宿主账号锁未执行设置写回")
    } else await save(await getAuth())
    return { message: enabled ? "已允许本账号自动签到；还需在 Magpie 每日签到中开启此供应商并允许本账号" : "已关闭本账号自动签到；仍可点击立即签到" }
  })
}
