import { createHash } from "node:crypto"

const running = new Map()

// Only accounts explicitly excluded by an older plugin need a migration.
export const restoreCheckinAction = {
  id: "restore-magpie-checkin",
  label: "恢复跟随 Magpie 每日签到",
  labels: { en: "Resume Magpie daily check-in", zh: "恢复跟随 Magpie 每日签到", "zh-TW": "恢復跟隨 Magpie 每日簽到" },
}

export function legacyAccountOptOut(auth) {
  return auth?.metadata?.autoCheckin === false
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

export async function restoreAccountCheckin(input, provider, getAuth, validate, signal) {
  if (typeof input?.client?.auth?.set !== "function") throw new Error("宿主不支持保存账号设置")
  const first = await getAuth()
  return withAccountCheckin(input, provider, first, async () => {
    const save = async auth => {
      signal?.throwIfAborted()
      validate(auth)
      if (!legacyAccountOptOut(auth)) throw new Error("本账号已跟随 Magpie 签到设置")
      const metadata = { ...auth.metadata }
      delete metadata.autoCheckin
      await input.client.auth.set({ path: { id: provider }, body: { ...auth, metadata } })
    }
    if (typeof input?.client?.auth?.lock === "function") {
      let ran = false
      await input.client.auth.lock({ path: { id: provider } }, async stored => {
        ran = true
        return save(stored)
      })
      if (!ran) throw new Error("宿主账号锁未执行设置写回")
    } else await save(await getAuth())
    return { message: "本账号已恢复跟随 Magpie，请在用量页确认「自动签到」设置" }
  })
}
