import { expect, test } from "bun:test"
import { ninekRequest, resolveNinekApiKey, normalizeNinekCheckin, ninekCheckinWindow, performNinekCheckin, ninekUsage } from "../ninek.mjs"

const site = { id: "ninek", label: "NineK", panelBaseUrl: "https://ninek.example.test", baseUrl: "https://ninek.example.test/api/v1" }
const session = "fixture-website-session"
const profile = { id: 42, username: "fixture-user", email: "owner@example.test", balance: "12.75", giftBalance: "2.5" }
const keyRow = (overrides = {}) => ({ id: 7, name: "magpie", enabled: true, quota: 0, usedQuota: 0, ...overrides })
const state = (overrides = {}) => ({ enabled: true, checkedIn: false, minAmount: "0.1", maxAmount: "0.5", ...overrides })
const done = (overrides = {}) => state({ checkedIn: true, rewardAmount: "0.25", ...overrides })
const response = data => Response.json({ code: 200, message: "success", data })
const perform = (options = {}) => performNinekCheckin({ site, token: session, ua: "Fixture/1", ...options })

async function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const call = { url: new URL(String(input)), method: init.method ?? "GET", headers: new Headers(init.headers), init }
    calls.push(call)
    return handler(call, calls)
  }
  try { return await run(calls) } finally { globalThis.fetch = original }
}

function keyReplies(call, overview = { tokens: [keyRow()], groups: [] }) {
  if (call.url.pathname === "/api/user/me") return response(profile)
  if (call.url.pathname === "/api/relay/overview") {
    expect(call.url.search).toBe("?section=keys")
    return response(overview)
  }
  if (call.url.pathname === "/api/relay/tokens/7/secret") return response("sk-fixture-relay-key")
  throw Error(`Unexpected request: ${call.method} ${call.url.pathname}`)
}

test("NineK 请求使用本站 Bearer 会话和 code 200 协议，禁止重定向", async () => {
  await withFetch(call => {
    expect(call.url.origin).toBe(site.panelBaseUrl)
    expect(call.headers.get("authorization")).toBe(`Bearer ${session}`)
    expect(call.headers.get("user-agent")).toBe("Fixture/1")
    expect(call.headers.get("new-api-user")).toBeNull()
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.init.redirect).toBe("error")
    expect(call.init.signal).toBeInstanceOf(AbortSignal)
    expect(JSON.parse(call.init.body)).toEqual({ name: "fixture" })
    return response({ id: 1 })
  }, async calls => {
    expect(await ninekRequest(site.panelBaseUrl, "/api/relay/tokens", { token: session, ua: "Fixture/1", method: "POST", body: { name: "fixture" } }))
      .toMatchObject({ ok: true, code: 200, status: 200, data: { id: 1 } })
    expect(calls).toHaveLength(1)
  })
  for (const reply of [
    () => Response.json({ code: 0, data: profile }),
    () => Response.json({ code: "200", data: profile }),
    () => Response.json({ code: 200 }),
    () => Response.json({ code: 200, data: profile }, { status: 503 }),
    () => new Response("<html>login</html>"),
  ]) await withFetch(reply, async () => {
    expect((await ninekRequest(site.panelBaseUrl, "/api/user/me", { token: session })).ok).toBe(false)
  })
})

test("NineK 拒绝跨站路径、带凭据地址和取消后的请求", async () => {
  await withFetch(() => { throw Error("must not fetch") }, async calls => {
    for (const [base, path] of [
      [site.panelBaseUrl, "//external.example/api/user/me"],
      [site.panelBaseUrl, "https://external.example/api/user/me"],
      [site.panelBaseUrl, "/../user/me"],
      [site.panelBaseUrl, "/api\\user/me"],
      ["https://account:fixture@ninek.example.test", "/api/user/me"],
      [`${site.panelBaseUrl}?route=x`, "/api/user/me"],
      [`${site.panelBaseUrl}#fragment`, "/api/user/me"],
      [`${site.panelBaseUrl}/panel`, "/%2e%2e/api/user/me"],
      ["file:///tmp/site", "/api/user/me"],
      ["http://ninek.example.test", "/api/user/me"],
      ["http://127.0.0.1:8080", "/api/user/me"],
    ]) await expect(ninekRequest(base, path, { token: session })).rejects.toThrow()
    await expect(ninekRequest("http://ninek.example.test", "/api/user/me", { token: session }))
      .rejects.toThrow("NineK 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
    await expect(ninekRequest(site.panelBaseUrl, "/api/user/me", { token: " " })).rejects.toThrow("缺少")
    const controller = new AbortController()
    controller.abort(Error("fixture cancelled"))
    await expect(ninekRequest(site.panelBaseUrl, "/api/user/me", { token: session, signal: controller.signal })).rejects.toThrow("cancelled")
    expect(calls).toHaveLength(0)
  })
})

test("NineK 严格解析 camelCase 签到状态，仅在额度卡片显示预计的北京时间午夜重置", () => {
  expect(normalizeNinekCheckin(state())).toMatchObject({ enabled: true, done: false, canClaim: true, minAmount: 0.1, maxAmount: 0.5 })
  expect(normalizeNinekCheckin(done({ rewardAmount: 0 }))).toMatchObject({ done: true, canClaim: false, amount: 0 })
  expect(normalizeNinekCheckin({ enabled: false, checkedIn: false })).toMatchObject({ enabled: false, canClaim: false })
  const window = ninekCheckinWindow(done())
  expect(window.display).toBe("今日已签到 · 获得 0.250000 USD")
  expect(window.resetsAt).toMatch(/T16:00:00\.000Z$/)
  expect(Date.parse(window.resetsAt)).toBeGreaterThan(Date.now())
  expect(Date.parse(window.resetsAt) - Date.now()).toBeLessThanOrEqual(86400000)
  expect(ninekCheckinWindow({ enabled: false, checkedIn: false }).display).toBe("当前未开放")
  for (const data of [
    null, [], {}, { enabled: false },
    state({ enabled: "true" }), state({ checkedIn: "false" }),
    { enabled: true, checked_in: false, amount: 9 },
    state({ minAmount: undefined }), state({ maxAmount: undefined }), state({ minAmount: 2, maxAmount: 1 }),
    done({ rewardAmount: undefined }),
    ...[null, "", " ", [], {}, true, -1, "NaN", Infinity].map(value => done({ rewardAmount: value })),
  ]) {
    expect(normalizeNinekCheckin(data)).toBeNull()
    expect(ninekCheckinWindow(data)).toBeNull()
  }
})

test("NineK 先读取状态再无请求体签到，不向通用 Sub2API 路由发送会话", async () => {
  await withFetch(call => {
    expect(call.url.pathname).toBe("/api/user/check-in")
    expect(call.headers.get("authorization")).toBe(`Bearer ${session}`)
    expect(call.init.body).toBeUndefined()
    return response(call.method === "POST" ? done() : state())
  }, async calls => {
    const result = await perform()
    expect(result).toMatchObject({ outcome: "claimed", credit: 0.25 })
    expect(result).not.toHaveProperty("until")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })
})

test("NineK 已签、未开放、异常状态和缺会话均不发领取", async () => {
  for (const [data, outcome] of [[done(), "done"], [{ enabled: false, checkedIn: false }, "inactive"], [{ enabled: true }, "failed"]]) {
    await withFetch(() => response(data), async calls => {
      const result = await perform()
      expect(result.outcome).toBe(outcome)
      expect(result).not.toHaveProperty("until")
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
  await withFetch(() => { throw Error("must not fetch") }, async calls => {
    expect((await perform({ token: "" })).outcome).toBe("ineligible")
    expect(calls).toHaveLength(0)
  })
})

test("NineK 网页会话过期要求重新登录，不猜测续期接口", async () => {
  for (const expireOn of ["GET", "POST"]) {
    for (const reply of [
      () => Response.json({ code: 401, message: "expired" }, { status: 401 }),
      () => Response.json({ code: 401, message: "expired" }),
    ]) await withFetch(call => call.method === expireOn ? reply() : response(state()), async calls => {
      const result = await perform()
      expect(result.outcome).toBe("failed")
      expect(result.message).toContain("重新通过浏览器登录 GitHub")
      expect(calls.map(call => call.method)).toEqual(expireOn === "GET" ? ["GET"] : ["GET", "POST"])
      expect(calls.every(call => call.url.pathname === "/api/user/check-in")).toBe(true)
    })
  }
})

test("NineK 领取异常或超时后只复查一次，不重发也不虚报奖励", async () => {
  for (const claim of [
    () => response({}),
    () => response(done({ rewardAmount: -1 })),
    () => Response.json({ code: 409, message: "already claimed" }),
    () => { throw Error("fixture timeout") },
  ]) for (const recheckDone of [true, false]) {
    let reads = 0
    await withFetch(call => call.method === "POST" ? claim() : response(reads++ && recheckDone ? done() : state()), async calls => {
      const result = await perform()
      expect(result.outcome).toBe(recheckDone ? "done" : "failed")
      expect(result).not.toHaveProperty("until")
      expect(result.credit).toBeUndefined()
      expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    })
  }
})

test("NineK 取消后不继续领取或复查，并透传调用方信号", async () => {
  for (const abortOn of ["GET", "POST"]) {
    const controller = new AbortController()
    await withFetch(call => {
      expect(call.init.signal).toBe(controller.signal)
      if (call.method === abortOn) controller.abort(Error("fixture cancelled"))
      return response(call.method === "POST" ? done() : state())
    }, async calls => {
      expect((await perform({ signal: controller.signal })).outcome).toBe("failed")
      expect(calls.map(call => call.method)).toEqual(abortOn === "GET" ? ["GET"] : ["GET", "POST"])
    })
  }
})

test("NineK 绑定显式 API key 只校验网页账号，不创建密钥或调用模型", async () => {
  await withFetch(call => {
    expect(call.url.pathname).toBe("/api/user/me")
    return response({ ...profile, id: "user-uuid-42" })
  }, async calls => {
    expect(await resolveNinekApiKey(site.panelBaseUrl, session, "Fixture/1", " sk-explicit-fixture "))
      .toMatchObject({ key: "sk-explicit-fixture", profile: { id: "user-uuid-42" } })
    expect(calls).toHaveLength(1)
  })
})

test("NineK 优先复用 magpie 密钥，忽略禁用、过期和配额耗尽项", async () => {
  const tokens = [
    keyRow({ id: 1, enabled: false }),
    keyRow({ id: 2, expiresAt: "2000-01-01T00:00:00Z" }),
    keyRow({ id: 3, quota: "5", usedQuota: "5" }),
    keyRow({ id: 4, expiresAt: "invalid-date" }),
    keyRow({ id: 5, quota: "NaN" }),
    keyRow({ id: "../bad" }),
    keyRow({ id: 6, name: "other", quota: "1", usedQuota: "0.5" }),
    keyRow(),
  ]
  await withFetch(call => keyReplies(call, { tokens }), async calls => {
    expect(await resolveNinekApiKey(site.panelBaseUrl, session, "Fixture/1")).toEqual({ key: "sk-fixture-relay-key", profile })
    expect(calls.map(call => call.url.pathname)).toEqual(["/api/user/me", "/api/relay/overview", "/api/relay/tokens/7/secret"])
    expect(calls.every(call => call.method === "GET")).toBe(true)
    expect(calls.every(call => call.headers.get("authorization") === `Bearer ${session}`)).toBe(true)
  })
})

test("NineK 没有可用密钥时按已启用分组创建一次，再读取实际密钥", async () => {
  let created = false
  await withFetch(call => {
    if (call.method === "POST") {
      expect(call.url.pathname).toBe("/api/relay/tokens")
      expect(JSON.parse(call.init.body)).toEqual({ name: "magpie", groups: "default", quota: 0, rpmLimit: 0, tpmLimit: 0, ipWhitelist: "", userAgentBlacklist: "" })
      created = true
      return response({ id: 7 })
    }
    return keyReplies(call, { tokens: created ? [keyRow()] : [], groups: [{ code: "blocked", enabled: false }, { code: "other", enabled: true }, { code: "default", enabled: true }] })
  }, async calls => {
    expect((await resolveNinekApiKey(site.panelBaseUrl, session)).key).toBe("sk-fixture-relay-key")
    expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST", "GET", "GET"])
  })
})

test("NineK 同账号并发绑定串行化密钥创建，不生成重复密钥", async () => {
  let created = false
  await withFetch(async call => {
    await Promise.resolve()
    if (call.method === "POST") {
      expect(created).toBe(false)
      created = true
      return response({})
    }
    return keyReplies(call, { tokens: created ? [keyRow()] : [], groups: [{ code: "pro", enabled: true }] })
  }, async calls => {
    const results = await Promise.all([resolveNinekApiKey(site.panelBaseUrl, session), resolveNinekApiKey(site.panelBaseUrl, session)])
    expect(results.map(result => result.key)).toEqual(["sk-fixture-relay-key", "sk-fixture-relay-key"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
    expect(JSON.parse(calls.find(call => call.method === "POST").init.body).groups).toBe("pro")
  })
})

test("NineK 账号或密钥列表异常、无可用分组时禁止自动创建", async () => {
  for (const data of [{}, [], null, { tokens: {} }, { tokens: [], groups: [{ code: "default", enabled: false }] }]) {
    await withFetch(call => keyReplies(call, data), async calls => {
      await expect(resolveNinekApiKey(site.panelBaseUrl, session)).rejects.toThrow()
      expect(calls.every(call => call.method === "GET")).toBe(true)
    })
  }
  for (const data of [{}, { id: 42 }, { id: 0, username: "fixture" }, { id: {}, username: "fixture" }]) {
    await withFetch(() => response(data), async calls => {
      await expect(resolveNinekApiKey(site.panelBaseUrl, session)).rejects.toThrow("账号资料格式异常")
      expect(calls.map(call => call.url.pathname)).toEqual(["/api/user/me"])
    })
  }
})

test("NineK 不接受伪装的密钥对象，创建后的错误不重发创建", async () => {
  await withFetch(call => call.url.pathname.endsWith("/secret") ? response({ key: "wrong-shape" }) : keyReplies(call), async () => {
    await expect(resolveNinekApiKey(site.panelBaseUrl, session)).rejects.toThrow("模型 API key 格式异常")
  })
  await withFetch(call => call.method === "POST" ? response({}) : keyReplies(call, { tokens: [], groups: [{ code: "default", enabled: true }] }), async calls => {
    await expect(resolveNinekApiKey(site.panelBaseUrl, session)).rejects.toThrow("已提交创建但未出现在列表中")
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
})

test("NineK 会话用量仅访问面板，显示 USD 余额和签到窗口", async () => {
  await withFetch(call => {
    expect(call.headers.get("authorization")).toBe(`Bearer ${session}`)
    if (call.url.pathname === "/api/user/me") return response(profile)
    if (call.url.pathname === "/api/user/check-in") return response(state())
    throw Error(`Unexpected request ${call.url.pathname}`)
  }, async calls => {
    const result = await ninekUsage(site, { key: "sk-model-key", metadata: { panelToken: session } }, "Fixture/1")
    expect(result.balance).toBe("12.750000 USD")
    expect(result.windows.map(window => window.name)).toEqual(["赠送余额", "每日签到"])
    expect(result.windows[1].display).toBe("今日可签到 · 0.100000–0.500000 USD")
    expect(calls.every(call => call.method === "GET")).toBe(true)
    expect(calls).toHaveLength(2)
  })
})

test("NineK 纯 API key 余额使用 /api/v1 并接收独立请求头", async () => {
  await withFetch(call => {
    expect(call.url.href).toBe(`${site.baseUrl}/user/balance`)
    expect(call.headers.get("authorization")).toBe("Bearer sk-model-key")
    expect(call.headers.get("x-account-route")).toBe("fixture-route")
    expect(call.headers.get("user-agent")).toBe("Fixture/1")
    expect(call.init.redirect).toBe("error")
    return Response.json({ balance: 9.5, todayCost: "0.75", todayRequests: 3, unit: "USD" })
  }, async calls => {
    const result = await ninekUsage(site, { type: "api", key: "sk-model-key" }, "Fixture/1", undefined, { "x-account-route": "fixture-route" })
    expect(result.balance).toBe("9.500000 USD")
    expect(result.windows).toEqual([{ name: "今日消费", display: "0.750000 USD · 3 次请求", aside: true }])
    expect(calls).toHaveLength(1)
  })
})

test("NineK 用量读取明确展示过期或格式错误，不把异常当零余额", async () => {
  await withFetch(() => Response.json({ code: 401, message: "expired" }), async calls => {
    const result = await ninekUsage(site, { metadata: { panelToken: session } })
    expect(result.balance).toBeUndefined()
    expect(result.error).toContain("网页会话已过期")
    expect(result.windows[0].display).toContain("重新登录")
    expect(calls.every(call => call.method === "GET")).toBe(true)
  })
  for (const data of [{}, { balance: true }, { balance: "NaN" }, { balance: null }]) {
    await withFetch(() => Response.json(data), async () => {
      const result = await ninekUsage(site, { key: "fixture-api-key" })
      expect(result.balance).toBeUndefined()
      expect(result.error).toContain("余额失败")
    })
  }
  await withFetch(() => { throw Error("must not fetch") }, async calls => {
    expect((await ninekUsage(site, {})).error).toBe("没有登录 NineK")
    expect(calls).toHaveLength(0)
  })
})
