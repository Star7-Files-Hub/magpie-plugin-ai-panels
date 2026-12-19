import { expect, test } from "bun:test"
import { NbapiPlugin, OmniAIPlugin, OpenMindsPlugin, QingxiangPlugin, XingchiPlugin, YonghePlugin } from "../index.mjs"
import { CHECKIN_PATHS } from "../site-checkin.mjs"

const factories = { xingchi: XingchiPlugin, openminds: OpenMindsPlugin, omniai: OmniAIPlugin, qingxiang: QingxiangPlugin, yonghe: YonghePlugin, nbapi: NbapiPlugin }
const restore = { id: "restore-magpie-checkin" }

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
  if (id === "nbapi") return { checked_in: done, min_reward: 5, max_reward: 20 }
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
  test(`${id} 同名账号中仅恢复选中的旧账号，保留锁内最新数据且不领取`, async () => {
    const accounts = { first: authOf(id, "first", false), second: authOf(id, "second", false) }
    let slot = "first"
    const writes = []
    const hooks = await factory({
      magpie: { account: () => `${id}#${slot}` },
      client: { auth: {
        lock: async (_opts, run) => {
          accounts[slot].metadata.panelToken = "updated-session"
          return run(accounts[slot])
        },
        set: async ({ path, body }) => {
          writes.push({ path, body })
          accounts[slot] = body
        },
      } },
    }, {})
    const getAuth = async () => structuredClone(accounts[slot])
    await withFetch(() => { throw Error("开关设置不应发出网络请求") }, async calls => {
      expect((await hooks.auth.checkin(getAuth)).outcome).toBe("inactive")
      await hooks.auth.action(getAuth, {}, restore)
      const restored = authOf(id, "first")
      restored.metadata.panelToken = "updated-session"
      expect(accounts.first).toEqual(restored)
      await expect(hooks.auth.action(getAuth, {}, restore)).rejects.toThrow("已跟随")
      expect(writes).toEqual([{ path: { id }, body: restored }])
      slot = "second"
      expect(accounts.second).toEqual(authOf(id, "second", false))
      expect((await hooks.auth.checkin(getAuth)).outcome).toBe("inactive")
      expect(calls).toHaveLength(0)
    })
  })

  test(`${id} Magpie 并发触发同一账号时只领取一次，不依赖插件开关`, async () => {
    const auth = authOf(id, "manual")
    const hooks = await factory({ magpie: { option: () => false, account: () => `${id}#manual` } }, {})
    let claimed = false
    await withFetch(async call => {
      expect(call.headers.get("authorization")).toBe("Bearer session-manual")
      if (id === "xingchi" && call.url.pathname === "/api/v1/lottery") {
        return Response.json({ code: 0, data: { enabled: true, available_tickets: 0, available_blind_boxes: 0 } })
      }
      if (call.method === "POST") {
        expect(call.url.pathname).toBe(CHECKIN_PATHS[id].claim)
        claimed = true
        return Response.json({ code: 0, data: id === "qingxiang" ? { reward_amount: 5 }
          : id === "nbapi" ? { claimed: true, reward: 5 } : { amount: 5 } })
      }
      expect(call.url.pathname).toBe(CHECKIN_PATHS[id].status)
      await Promise.resolve()
      return Response.json({ code: 0, data: state(id, claimed) })
    }, async calls => {
      const results = await Promise.all([
        hooks.auth.checkin(async () => auth),
        hooks.auth.checkin(async () => auth),
      ])
      expect(results.map(result => result.outcome)).toEqual(["claimed", "done"])
      expect(calls.filter(call => call.url.pathname !== "/api/v1/lottery").map(call => call.method)).toEqual(["GET", "POST", "GET"])
      expect(calls.filter(call => call.url.pathname === "/api/v1/lottery")).toHaveLength(id === "xingchi" ? 2 : 0)
      expect(auth).toEqual(authOf(id, "manual"))
    })
  })

  test(`${id} 用量只展示调度状态，只有旧账号明确关闭时显示恢复操作`, async () => {
    const hooks = await factory({}, {})
    await withFetch(call => {
      if (call.url.pathname.endsWith("/usage")) return Response.json({ balance: 25 })
      if (call.url.pathname === CHECKIN_PATHS[id].status) return Response.json({ code: 0, data: state(id) })
      if (call.url.pathname.endsWith("/user/profile") || call.url.pathname.endsWith("/auth/me")) return Response.json({ code: 0, data: { balance: 25 } })
      throw Error(`意外请求 ${call.url.pathname}`)
    }, async calls => {
      for (const enabled of [undefined, true, false]) {
        const result = await hooks.auth.usage(async () => authOf(id, "controls", enabled))
        if (enabled === false) expect(result.actions).toEqual([expect.objectContaining(restore)])
        else expect(result.actions).toBeUndefined()
        expect(result.windows.some(window => window.name === "本账号自动签到")).toBe(false)
        expect(result.windows.find(window => window.name === "每日自动签到调度").display).toContain(enabled === false ? "旧版已关闭本账号签到" : "状态未知")
      }
      const result = await hooks.auth.usage(async () => ({ type: "api", key: "fixture-no-session" }))
      expect(result.actions).toBeUndefined()
      expect(calls.every(call => call.method === "GET")).toBe(true)
    })
  })
}

test("旧账号恢复失败不误报成功，停用的插件动作和取消操作均不能触发签到", async () => {
  const auth = authOf("openminds", "failure", false)
  const hooks = await OpenMindsPlugin({ client: { auth: { set: async () => { throw Error("写入失败") } } } }, {})
  await withFetch(() => { throw Error("不应请求") }, async calls => {
    await expect(hooks.auth.action(async () => auth, {}, restore)).rejects.toThrow("写入失败")
    expect(auth.metadata.autoCheckin).toBe(false)
    for (const id of ["checkin-now", "disable-account-checkin", "enable-account-checkin"]) {
      await expect(hooks.auth.action(async () => auth, {}, { id })).rejects.toThrow("未知账号操作")
    }
    const controller = new AbortController()
    controller.abort()
    await expect(hooks.auth.action(async () => auth, {}, { ...restore, signal: controller.signal })).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })
})

test("旧宿主的空 auth.lock stub 不会被当成设置写入成功", async () => {
  const auth = authOf("openminds", "legacy-lock", false)
  const hooks = await OpenMindsPlugin({ client: { auth: { lock: async () => undefined, set: async () => {} } } }, {})
  await withFetch(() => { throw Error("不应请求") }, async calls => {
    await expect(hooks.auth.action(async () => auth, {}, restore)).rejects.toThrow("账号锁未执行")
    expect(auth.metadata.autoCheckin).toBe(false)
    expect(calls).toHaveLength(0)
  })
})

test("签到读取失败时向 Magpie 返回可重试的失败状态，不尝试领取", async () => {
  const auth = authOf("openminds", "failure")
  const hooks = await OpenMindsPlugin({}, {})
  await withFetch(() => Response.json({ error: "unavailable" }, { status: 503 }), async calls => {
    const result = await hooks.auth.checkin(async () => auth)
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("unavailable")
    expect(result.until).toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe("GET")
  })
})
