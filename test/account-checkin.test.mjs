import { expect, test } from "bun:test"
import { OmniAIPlugin, OpenMindsPlugin, QingxiangPlugin, XingchiPlugin, YonghePlugin } from "../index.mjs"
import { accountCheckinEnabled } from "../account-checkin.mjs"
import { CHECKIN_PATHS } from "../site-checkin.mjs"

const factories = { xingchi: XingchiPlugin, openminds: OpenMindsPlugin, omniai: OmniAIPlugin, qingxiang: QingxiangPlugin, yonghe: YonghePlugin }

const authOf = (id, slot, enabled) => ({
  type: "api", key: `fixture-${id}-${slot}`, accountId: "same@example.test",
  metadata: {
    panelToken: `session-${slot}`, refreshToken: `refresh-${slot}`,
    requestHeaders: { "x-channel": slot }, groupKeys: { 3: `group-${slot}` },
    ...(enabled === undefined ? {} : { autoCheckin: enabled }),
  },
})

function state(id, done = false) {
  if (id === "omniai") return { enabled: true, checked_in: done, can_checkin: !done, amount: 5, streak: 2 }
  if (id === "qingxiang") return { enabled: true, checked_in_today: done, today_reward: 5, current_streak: 2 }
  if (id === "yonghe") return { enabled: true, checked: done, today_amount: 5, streak: 2 }
  return { enabled: true, claimed_today: done, available: 5, amount: 5, total_count: 2 }
}

async function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    const call = { url: new URL(String(url)), options, method: options.method ?? "GET", headers: new Headers(options.headers) }
    calls.push(call)
    return handler(call)
  }
  try { return await run(calls) } finally { globalThis.fetch = original }
}

for (const [id, factory] of Object.entries(factories)) {
  test(`${id} 两个同名账号可独立开关，修改不签到、不影响凭据与另一账号`, async () => {
    const accounts = { first: authOf(id, "first"), second: authOf(id, "second") }
    let slot = "first"
    const writes = []
    const hooks = await factory({
      magpie: { account: () => `${id}#${slot}` },
      client: { auth: {
        lock: async (_opts, run) => run(accounts[slot]),
        set: async ({ path, body }) => {
          writes.push({ path, body })
          accounts[slot] = body
        },
      } },
    }, {})
    const getAuth = async () => structuredClone(accounts[slot])
    await withFetch(() => { throw Error("开关设置不应发出网络请求") }, async calls => {
      expect(accountCheckinEnabled(accounts.first)).toBe(true)
      await hooks.auth.action(getAuth, {}, { id: "disable-account-checkin" })
      expect(accountCheckinEnabled(accounts.first)).toBe(false)
      expect(accountCheckinEnabled(accounts.second)).toBe(true)
      expect((await hooks.auth.checkin(getAuth)).outcome).toBe("inactive")
      expect(accounts.first.metadata).toMatchObject({
        panelToken: "session-first", refreshToken: "refresh-first", requestHeaders: { "x-channel": "first" }, groupKeys: { 3: "group-first" },
      })
      expect(writes[0].path.id).toBe(id)
      slot = "second"
      await hooks.auth.action(getAuth, {}, { id: "disable-account-checkin" })
      expect(accountCheckinEnabled(accounts.second)).toBe(false)
      slot = "first"
      await hooks.auth.action(getAuth, {}, { id: "enable-account-checkin" })
      expect(accountCheckinEnabled(accounts.first)).toBe(true)
      expect(accountCheckinEnabled(accounts.second)).toBe(false)
      expect(calls).toHaveLength(0)
    })
  })

  test(`${id} 自动开关关闭仍可对选中账号立即签到；同账号并发只领取一次`, async () => {
    const auth = authOf(id, "manual", false)
    const hooks = await factory({ magpie: { option: () => false, account: () => `${id}#manual` } }, {})
    let claimed = false
    await withFetch(async call => {
      expect(call.headers.get("authorization")).toBe("Bearer session-manual")
      if (call.method === "POST") {
        expect(call.url.pathname).toBe(CHECKIN_PATHS[id].claim)
        claimed = true
        return Response.json({ code: 0, data: id === "qingxiang" ? { reward_amount: 5 } : { amount: 5 } })
      }
      expect(call.url.pathname).toBe(CHECKIN_PATHS[id].status)
      await Promise.resolve()
      return Response.json({ code: 0, data: state(id, claimed) })
    }, async calls => {
      expect((await hooks.auth.checkin(async () => auth)).outcome).toBe("inactive")
      expect(calls).toHaveLength(0)
      const results = await Promise.all([
        hooks.auth.action(async () => auth, {}, { id: "checkin-now" }),
        hooks.auth.action(async () => auth, {}, { id: "checkin-now" }),
      ])
      expect(results.every(result => typeof result.message === "string")).toBe(true)
      expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
      expect(auth.metadata.autoCheckin).toBe(false)
    })
  })

  test(`${id} 用量读取带上账号控制；缺网页令牌时没有签到按钮`, async () => {
    const hooks = await factory({}, {})
    await withFetch(call => {
      if (call.url.pathname.endsWith("/usage")) return Response.json({ balance: 25 })
      if (call.url.pathname === CHECKIN_PATHS[id].status) return Response.json({ code: 0, data: state(id) })
      if (call.url.pathname.endsWith("/user/profile") || call.url.pathname.endsWith("/auth/me")) return Response.json({ code: 0, data: { balance: 25 } })
      throw Error(`意外请求 ${call.url.pathname}`)
    }, async calls => {
      for (const enabled of [true, false]) {
        const result = await hooks.auth.usage(async () => authOf(id, "controls", enabled))
        expect(result.actions.map(action => action.id)).toEqual(["checkin-now", enabled ? "disable-account-checkin" : "enable-account-checkin"])
        expect(result.windows.find(window => window.name === "本账号自动签到").display).toBe(enabled ? "已允许（仍受每日签到调度控制）" : "已关闭")
      }
      const result = await hooks.auth.usage(async () => ({ type: "api", key: "fixture-no-session" }))
      expect(result.actions).toBeUndefined()
      expect(calls.every(call => call.method === "GET")).toBe(true)
    })
  })
}

test("写回失败不能误报设置成功；未知操作和取消不发请求", async () => {
  const auth = authOf("openminds", "failure")
  const hooks = await OpenMindsPlugin({ client: { auth: { set: async () => { throw Error("写入失败") } } } }, {})
  await withFetch(() => { throw Error("不应请求") }, async calls => {
    await expect(hooks.auth.action(async () => auth, {}, { id: "disable-account-checkin" })).rejects.toThrow("写入失败")
    expect(auth.metadata.autoCheckin).toBeUndefined()
    await expect(hooks.auth.action(async () => auth, {}, { id: "unknown" })).rejects.toThrow("未知账号操作")
    const controller = new AbortController()
    controller.abort()
    await expect(hooks.auth.action(async () => auth, {}, { id: "checkin-now", signal: controller.signal })).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })
})

test("旧宿主的空 auth.lock stub 不会被当成设置写入成功", async () => {
  const auth = authOf("openminds", "legacy-lock")
  const hooks = await OpenMindsPlugin({ client: { auth: { lock: async () => undefined, set: async () => {} } } }, {})
  await withFetch(() => { throw Error("不应请求") }, async calls => {
    await expect(hooks.auth.action(async () => auth, {}, { id: "disable-account-checkin" })).rejects.toThrow("账号锁未执行")
    expect(auth.metadata.autoCheckin).toBeUndefined()
    expect(calls).toHaveLength(0)
  })
})

test("自动签到失败时只报告失败，不能通过账号操作吞掉业务错误", async () => {
  const auth = authOf("openminds", "failure")
  const hooks = await OpenMindsPlugin({}, {})
  await withFetch(() => Response.json({ error: "unavailable" }, { status: 503 }), async calls => {
    await expect(hooks.auth.action(async () => auth, {}, { id: "checkin-now" })).rejects.toThrow("unavailable")
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe("GET")
  })
})
