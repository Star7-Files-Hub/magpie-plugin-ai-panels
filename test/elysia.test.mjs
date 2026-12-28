import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"
import {
  cdpEvaluate,
  cdpStorageSession,
  waitForBrowserSession,
} from "../browser.mjs"
import {
  ELYSIA_EXPIRED_MESSAGE,
  ELYSIA_QUOTA_PER_UNIT,
  elysiaCheckinWindow,
  elysiaExpired,
  elysiaRequest,
  elysiaUsage,
  formatElysiaQuota,
  normalizeElysiaCheckin,
  normalizeElysiaUid,
  performElysiaCheckin,
  readElysiaAccessToken,
  resolveElysiaApiKey,
} from "../elysia.mjs"
import { ElysiaPlugin } from "../index.mjs"
import { SITE_PRESETS, resolveSitePreset } from "../site-presets.mjs"

const origin = "https://elysia.h-e.top"
const panelBase = "https://elysia.h-e.top"
const site = SITE_PRESETS.elysia
const profile = { id: 42, username: "linuxdo-user", email: "fixture@example.test" }
const authOf = metadata => ({
  type: "api", key: "sk-model-key",
  metadata: { sitePreset: "elysia", baseUrl: site.baseUrl, panelBaseUrl: site.panelBaseUrl, panelToken: "access-token", uid: "42", ...metadata },
})
const statusData = (overrides = {}) => ({
  enabled: true, min_quota: 500000, max_quota: 1000000,
  stats: { checked_in_today: false, total_checkins: 2, total_quota: 1500000 },
  ...overrides,
})
const statusReply = (data = statusData()) => Response.json({ success: true, data })
const claimReply = (data = { quota_awarded: 750000, checkin_date: "2026-12-27" }) =>
  Response.json({ success: true, message: "Check-in successful", data })

async function mockFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const call = {
      url: new URL(input?.url ?? String(input)),
      method: String(init.method ?? input?.method ?? "GET").toUpperCase(),
      headers: new Headers(init.headers ?? input?.headers), init,
    }
    calls.push(call)
    return handler(call, calls)
  }
  try { return await run(calls) } finally { globalThis.fetch = original }
}

function mockCdp(respond) {
  return class {
    constructor() { queueMicrotask(() => this.onopen?.()) }
    send(text) {
      const request = JSON.parse(text)
      const response = respond(request)
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: request.id, ...response }) }))
    }
    close() { this.onclose?.() }
  }
}

test("Elysia 预设注册独立供应商、LinuxDo 浏览器登录、网页令牌与原生签到", async () => {
  expect(resolveSitePreset("elysia")).toMatchObject({
    id: "elysia", name: "Elysia", label: "Elysia",
    baseUrl: "https://elysia.h-e.top/v1", panelBaseUrl: "https://elysia.h-e.top",
    loginUrl: "https://elysia.h-e.top/sign-up?aff=qNIM",
    panelKind: "elysia", checkin: "elysia", lottery: false, gatewayCompatibility: false,
  })
  expect(site.icon).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
  const hooks = await ElysiaPlugin({}, {})
  const config = {}
  await hooks.config(config)
  expect(config.provider.elysia).toMatchObject({
    name: "Elysia", npm: "@ai-sdk/openai", api: "https://elysia.h-e.top/v1",
  })
  expect(hooks.auth.provider).toBe("elysia")
  expect(hooks.auth.icon).toBe(site.icon)
  expect(hooks.auth.options).toEqual([])
  expect(hooks.auth.refresh).toBeUndefined()
  expect(hooks.auth.refreshLead).toBeUndefined()
  expect(hooks.auth.methods.map(method => method.type)).toEqual(["oauth", "api", "api"])
  expect(hooks.auth.methods[0].label).toContain("LinuxDo")
  expect(hooks.auth.methods[0].label).toContain("可自动签到")
  expect(hooks.auth.methods[1].label).toBe("Elysia API key")
  expect(hooks.auth.methods[2].label).toContain("网页令牌")
  expect(hooks.auth.methods[2].label).toContain("可自动签到")
  expect(hooks.auth.methods[2].prompts.map(prompt => prompt.key)).toEqual([
    "uid", "accessToken", "apiKey", "requestHeaders", "modelApiHeaders",
  ])
  expect(hooks.auth.methods[2].prompts[0].message).toContain("New-Api-User")
  expect(hooks.auth.methods[2].prompts[1].message).toContain("LinuxDo")
  expect(hooks.auth.methods[2].prompts[1].message).toContain("重新生成")
  expect(hooks.auth.methods[2].prompts.some(prompt => prompt.key === "refreshToken")).toBe(false)
  expect(typeof hooks.auth.checkin).toBe("function")
  expect(resolveSitePreset("elysia", { sites: { elysia: { baseUrl: "https://gateway.test/v1/" } } })).toMatchObject({
    baseUrl: "https://gateway.test/v1", panelBaseUrl: "https://gateway.test", loginUrl: "https://gateway.test/login",
  })
  expect(resolveSitePreset("elysia", { sites: { elysia: { loginUrl: "https://login.test/sign-up?aff=fixture" } } }).loginUrl)
    .toBe("https://login.test/sign-up?aff=fixture")
  expect(() => resolveSitePreset("elysia", { sites: { elysia: { loginUrl: "https://login.test/sign-up#fragment" } } })).toThrow()
})

test("Elysia 用户 ID 与火花换算只接受公开接口规定的数值", () => {
  expect(normalizeElysiaUid(42)).toBe("42")
  expect(normalizeElysiaUid("42")).toBe("42")
  expect(normalizeElysiaUid(" 42 ")).toBe("42")
  expect(normalizeElysiaUid("1234567890123456")).toBe("1234567890123456")
  for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "", "0", "042", "-1", "abc", "42.0", "12345678901234567", null, undefined, {}, true]) {
    expect(normalizeElysiaUid(invalid)).toBe("")
  }
  expect(ELYSIA_QUOTA_PER_UNIT).toBe(500000)
  expect(formatElysiaQuota(0)).toBe("0")
  expect(formatElysiaQuota(1)).toBe("0.000002")
  expect(formatElysiaQuota(250000)).toBe("0.5")
  expect(formatElysiaQuota(500000)).toBe("1")
  expect(formatElysiaQuota(750000)).toBe("1.5")
  expect(formatElysiaQuota(1000000)).toBe("2")
  expect(formatElysiaQuota(123456789)).toBe("246.913578")
  expect(formatElysiaQuota(-500000)).toBe("-1")
})

test("Elysia 面板请求同时发送访问令牌与 New-Api-User，并严格校验地址和路径", async () => {
  await expect(elysiaRequest(panelBase, "/api/user/self", { token: "", uid: "42" })).rejects.toThrow("缺少 Elysia 访问令牌")
  await expect(elysiaRequest(panelBase, "/api/user/self", { token: "token", uid: "abc" })).rejects.toThrow("缺少有效的 Elysia 用户 ID")
  for (const base of ["http://elysia.h-e.top", "ftp://elysia.h-e.top", "https://user:secret@elysia.h-e.top", "https://elysia.h-e.top?x=1", "https://elysia.h-e.top#x"]) {
    await expect(elysiaRequest(base, "/api/user/self", { token: "token", uid: "42" }))
      .rejects.toThrow("Elysia 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
  }
  for (const path of ["api/user/self", "//evil.test/api", "/api\\evil", "/../evil", "/api/../evil", "https://evil.test/api"]) {
    await expect(elysiaRequest(panelBase, path, { token: "token", uid: "42" })).rejects.toThrow(TypeError)
  }
  await expect(elysiaRequest(panelBase, "/api/user/self#x", { token: "token", uid: "42" })).rejects.toThrow("Elysia 接口必须属于配置的站点")
  const aborted = new AbortController()
  aborted.abort(new Error("stopped"))
  await expect(elysiaRequest(panelBase, "/api/user/self", { token: "token", uid: "42", signal: aborted.signal })).rejects.toThrow("stopped")

  const controller = new AbortController()
  await mockFetch(call => {
    expect(call.url.href).toBe("https://elysia.h-e.top/api/user/checkin")
    expect(call.method).toBe("POST")
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.headers.get("authorization")).toBe("Bearer access-token")
    expect(call.headers.get("new-api-user")).toBe("42")
    expect(call.headers.get("user-agent")).toBe("FixtureUA/1")
    expect(call.headers.get("content-type")).toBe("application/json")
    expect(call.init.body).toBe('{"probe":true}')
    expect(call.init.redirect).toBe("error")
    expect(call.init.signal).toBe(controller.signal)
    return Response.json({ success: true, message: "ok", data: { value: 1 } })
  }, async calls => {
    const result = await elysiaRequest(panelBase, "/api/user/checkin", {
      token: " access-token ", uid: 42, method: "POST", body: { probe: true }, ua: "FixtureUA/1", signal: controller.signal,
    })
    expect(result).toEqual({ ok: true, status: 200, success: true, code: undefined, data: { value: 1 }, message: "ok" })
    expect(calls).toHaveLength(1)
  })

  await mockFetch(call => {
    expect(call.headers.has("content-type")).toBe(false)
    expect(call.init.body).toBeUndefined()
    return Response.json({ success: false, message: "boom" })
  }, async () => {
    const result = await elysiaRequest(panelBase, "/api/user/checkin", { token: "access-token", uid: "42" })
    expect(result).toMatchObject({ ok: false, status: 200, success: false, message: "boom" })
  })
  await mockFetch(() => new Response("<html>login</html>", { status: 502 }), async () => {
    const result = await elysiaRequest(panelBase, "/api/user/checkin", { token: "access-token", uid: "42" })
    expect(result).toMatchObject({ ok: false, status: 502, message: "HTTP 502" })
  })
  await mockFetch(() => ({
    ok: true, status: 200,
    text: async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) },
  }), async () => {
    await expect(elysiaRequest(panelBase, "/api/user/checkin", { token: "access-token", uid: "42" }))
      .rejects.toMatchObject({ message: "socket hang up", code: "ECONNRESET" })
  })
  await mockFetch(() => Response.json({ success: false, message: "Unauthorized, not logged in and no access token provided" }, { status: 401 }), async () => {
    const result = await elysiaRequest(panelBase, "/api/user/checkin", { token: "access-token", uid: "42" })
    expect(result).toMatchObject({ ok: false, status: 401 })
    expect(elysiaExpired(result)).toBe(true)
  })
  expect(elysiaExpired({ status: 200, message: "Unauthorized, invalid access token" })).toBe(true)
  expect(elysiaExpired({ status: 200, message: "AuthUserId mismatch" })).toBe(true)
  expect(elysiaExpired({ status: 200, message: "Already checked in today" })).toBe(false)
})

test("Elysia 浏览器登录从 localStorage 读取 uid，并从页面会话换取访问令牌", async () => {
  const reads = []
  let frameUrl = `${origin}/sign-up?aff=qNIM`
  const WebSocketImpl = mockCdp(request => {
    if (request.method === "Page.getFrameTree") {
      return { result: { frameTree: { frame: { url: frameUrl, securityOrigin: new URL(frameUrl).origin } } } }
    }
    reads.push(request)
    expect(request.method).toBe("DOMStorage.getDOMStorageItems")
    return { result: { entries: [
      ["uid", "42"],
      ["aff", "qNIM"],
      ["auth_token", "unrelated-sub2api-token"],
      ["refresh_token", "unrelated-refresh"],
    ] } }
  })
  const result = await waitForBrowserSession(
    () => cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl, "elysia"),
    1000, { pollMs: 1, sessionKind: "elysia" },
  )
  expect(result).toEqual({ accessToken: "42", refreshToken: "", email: undefined, expiresAt: 0, uid: "42", userId: "42" })
  expect(reads).toHaveLength(1)
  expect(reads[0].params.storageId).toEqual({ securityOrigin: origin, isLocalStorage: true })

  for (const invalid of ["", "0", "-1", "abc", "12345678901234567"]) {
    expect(await waitForBrowserSession(async () => ({ access: invalid }), 15, { sessionKind: "elysia", pollMs: 1 })).toBe(null)
  }
  const trimmed = await waitForBrowserSession(async () => ({ access: " 42 " }), 50, { sessionKind: "elysia", pollMs: 1 })
  expect(trimmed).toMatchObject({ accessToken: "42", uid: "42", userId: "42" })
})

test("Elysia 浏览器存储在 DOMStorage 不可用时只降级读取 uid 并守住站点来源", async () => {
  const reads = []
  let currentOrigin = origin
  const WebSocketImpl = mockCdp(request => {
    if (request.method === "Page.getFrameTree") return { result: { frameTree: { frame: { url: `${origin}/sign-up?aff=qNIM`, securityOrigin: origin } } } }
    if (request.method === "DOMStorage.getDOMStorageItems") return { error: { message: "Storage unavailable" } }
    const value = runInNewContext(request.params.expression, {
      location: { origin: currentOrigin },
      localStorage: { getItem(key) { reads.push(key); return key === "uid" ? "42" : "unrelated" } },
    })
    return { result: { result: { value } } }
  })
  const result = await cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl, "elysia")
  expect(result).toEqual({ access: "42", refresh: null, user: null, expiresAt: null })
  expect(reads).toEqual(["uid"])
  currentOrigin = "https://connect.linux.do"
  expect(await cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl, "elysia")).toBe(null)
  expect(reads).toHaveLength(1)
  expect(() => cdpStorageSession("ws://fixture", origin, 1000, undefined, "unknown")).toThrow("未知浏览器会话类型")
  await expect(waitForBrowserSession(() => { throw new Error("must not run") }, 1, { sessionKind: "unknown" }))
    .rejects.toThrow("未知浏览器会话类型")
})

test("CDP 求值默认不等待 Promise，Elysia 页面令牌请求显式启用 awaitPromise", async () => {
  const requests = []
  const WebSocketImpl = mockCdp(request => {
    requests.push(request)
    if (request.params.expression === "boom") {
      return { result: { exceptionDetails: { exception: { description: "Error: fixture failure" } } } }
    }
    return { result: { result: { value: "evaluated" } } }
  })
  expect(await cdpEvaluate("ws://fixture", "plain", 1000, WebSocketImpl)).toBe("evaluated")
  expect(requests[0].params).toEqual({ expression: "plain", returnByValue: true })
  expect(Object.hasOwn(requests[0].params, "awaitPromise")).toBe(false)
  expect(await cdpEvaluate("ws://fixture", "async", 1000, WebSocketImpl, { awaitPromise: true })).toBe("evaluated")
  expect(requests[1].params).toEqual({ expression: "async", returnByValue: true, awaitPromise: true })
  await expect(cdpEvaluate("ws://fixture", "boom", 1000, WebSocketImpl)).rejects.toThrow("fixture failure")
  let hangingSends = 0, hangingCloses = 0
  const HangingWebSocket = class {
    constructor() { queueMicrotask(() => this.onopen?.()) }
    send() { hangingSends++ }
    close() { hangingCloses++ }
  }
  const started = Date.now()
  await expect(cdpEvaluate("ws://fixture", "slow", 5000, HangingWebSocket, { timeout: 15 })).rejects.toThrow("CDP timed out")
  expect(Date.now() - started).toBeLessThan(1000)
  expect(hangingSends).toBe(1)
  expect(hangingCloses).toBe(1)
  for (const invalidTimeout of [0, -1, -0.5, NaN, Infinity, -Infinity, "15", null, undefined, {}]) {
    let sends = 0, closes = 0
    const InvalidTimeoutWebSocket = class {
      constructor() { queueMicrotask(() => this.onopen?.()) }
      send() { sends++ }
      close() { closes++ }
    }
    const began = Date.now()
    await expect(cdpEvaluate("ws://fixture", "slow", 15, InvalidTimeoutWebSocket, { timeout: invalidTimeout }))
      .rejects.toThrow("CDP timed out")
    expect(Date.now() - began).toBeLessThan(1000)
    expect(sends).toBe(1)
    expect(closes).toBe(1)
  }
})

test("Elysia 页面访问令牌只请求一次，并区分会话过期、业务失败和格式异常", async () => {
  await expect(readElysiaAccessToken({ evaluate() {} }, panelBase, "abc")).rejects.toThrow("缺少有效的 Elysia 用户 ID")
  await expect(readElysiaAccessToken({}, panelBase, "42")).rejects.toThrow("浏览器会话不可用")
  let expression, options
  const session = result => ({
    async evaluate(text, opts) {
      expression = text
      options = opts
      if (result instanceof Error) throw result
      return result
    },
  })
  expect(await readElysiaAccessToken(session({ ok: true, status: 200, success: true, data: "  page-token  " }), panelBase, "42"))
    .toBe("page-token")
  expect(options).toEqual({ awaitPromise: true, timeout: 15000 })
  expect(expression).toContain(`location.origin !== ${JSON.stringify(origin)}`)
  expect(expression).toContain('"/api/user/token"')
  expect(expression).toContain('credentials: "include"')
  expect(expression).toContain('redirect: "error"')
  expect(expression).toContain(`"New-Api-User": "42"`)
  await expect(readElysiaAccessToken(session({ ok: false, status: 401, message: "Unauthorized, not logged in" }), panelBase, "42"))
    .rejects.toThrow("Elysia 登录会话无效或已过期，请重新使用 LinuxDo 账号登录")
  await expect(readElysiaAccessToken(session({ ok: true, status: 200, success: false, message: "Unauthorized, invalid access token" }), panelBase, "42"))
    .rejects.toThrow("Elysia 登录会话无效或已过期，请重新使用 LinuxDo 账号登录")
  await expect(readElysiaAccessToken(session({ ok: false, status: 500, message: "boom" }), panelBase, "42"))
    .rejects.toThrow("读取 Elysia 访问令牌失败：boom")
  await expect(readElysiaAccessToken(session({ ok: true, status: 200, success: true, data: "" }), panelBase, "42"))
    .rejects.toThrow("Elysia 返回的访问令牌格式异常")
  await expect(readElysiaAccessToken(session(null), panelBase, "42")).rejects.toThrow("未能读取 Elysia 访问令牌：浏览器没有返回结果")
  await expect(readElysiaAccessToken(session(new Error("page closed")), panelBase, "42")).rejects.toThrow("page closed")
  await expect(readElysiaAccessToken(session(new Error("CDP timed out")), panelBase, "42"))
    .rejects.toThrow("读取 Elysia 访问令牌超时：网站响应过慢或网络中断；若此前已有登录会话，旧访问令牌可能已失效，请重新登录（使用 LinuxDo 账号）")
  await expect(readElysiaAccessToken(session(new Error("cdp timed out")), panelBase, "42"))
    .rejects.toThrow("旧访问令牌可能已失效")
  for (const message of ["CDP timed out during evaluation", "wrapper: CDP timed out", "CDP timed out; retry later"]) {
    await expect(readElysiaAccessToken(session(new Error(message)), panelBase, "42")).rejects.toThrow(message)
  }

  // Run the generated page expression against a fake same-origin page.
  const pageFetch = []
  const page = {
    location: { origin },
    fetch: async (path, init) => {
      pageFetch.push({ path, init })
      return Response.json({ success: true, data: "page-token" })
    },
  }
  const value = await runInNewContext(expression, page)
  expect(value).toMatchObject({ ok: true, status: 200, success: true, data: "page-token" })
  expect(pageFetch).toHaveLength(1)
  expect(pageFetch[0].path).toBe("/api/user/token")
  expect(pageFetch[0].init).toMatchObject({ method: "GET", credentials: "include", redirect: "error" })
  expect(pageFetch[0].init.headers).toEqual({ accept: "application/json", "New-Api-User": "42" })

  let calls = 0
  const wrongOrigin = {
    location: { origin: "https://connect.linux.do" },
    fetch: async () => { calls++; throw Error("must not fetch") },
  }
  expect(await runInNewContext(expression, wrongOrigin)).toMatchObject({ ok: false, status: 0 })
  expect(calls).toBe(0)
  const failedPage = {
    location: { origin },
    fetch: async () => { throw new Error("network down") },
  }
  expect(await runInNewContext(expression, failedPage)).toMatchObject({ ok: false, status: 0, message: "network down" })
})

test("Elysia 自动选取可用 API 密钥，缺失时创建 magpie 密钥并补上 sk- 前缀", async () => {
  await expect(resolveElysiaApiKey(panelBase, "token", "abc")).rejects.toThrow("缺少有效的 Elysia 用户 ID")

  await mockFetch(call => {
    expect(call.url.pathname).toBe("/api/user/self")
    return Response.json({ success: true, data: profile })
  }, async calls => {
    const result = await resolveElysiaApiKey(panelBase, "explicit-token", "42", "FixtureUA/1", "  sk-explicit  ")
    expect(result).toEqual({ key: "sk-explicit", profile })
    expect(calls).toHaveLength(1)
    expect(calls[0].headers.get("authorization")).toBe("Bearer explicit-token")
    expect(calls[0].headers.get("new-api-user")).toBe("42")
    expect(calls[0].headers.get("user-agent")).toBe("FixtureUA/1")
    expect(calls[0].init.redirect).toBe("error")
  })
  await mockFetch(() => Response.json({ success: true, data: profile }), async () => {
    await expect(resolveElysiaApiKey(panelBase, "blank-key-token", "42", undefined, "   ")).rejects.toThrow("Elysia API key 不能为空")
  })

  const rows = [
    { id: 1, name: "other", status: 1, expired_time: -1, unlimited_quota: true },
    { id: 2, name: "magpie", status: 2, expired_time: -1, unlimited_quota: true },
    { id: 3, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true },
    { id: 4, name: "magpie", status: 1, expired_time: 1, unlimited_quota: true },
    { id: 5, name: "magpie", status: 1, expired_time: -1, unlimited_quota: false, remain_quota: 0 },
    { id: 6, name: "magpie", status: 1, expired_time: null, unlimited_quota: true },
    { id: 7, name: "magpie", status: 1, expired_time: -1, unlimited_quota: false, remain_quota: 12 },
  ]
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/") {
      expect(call.method).toBe("GET")
      expect(call.url.searchParams.get("p")).toBe("1")
      expect(call.url.searchParams.get("size")).toBe("100")
      return Response.json({ success: true, data: { items: rows, total: rows.length, page: 1, page_size: 100 } })
    }
    if (call.url.pathname === "/api/token/3/key") {
      expect(call.method).toBe("POST")
      return Response.json({ success: true, data: { key: "raw-key" } })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const result = await resolveElysiaApiKey(panelBase, "select-token", "42", undefined)
    expect(result.key).toBe("sk-raw-key")
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/user/self", "GET /api/token/", "POST /api/token/3/key",
    ])
  })
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/") return Response.json({ success: true, data: { items: [{ id: 9, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }] } })
    if (call.url.pathname === "/api/token/9/key") return Response.json({ success: true, data: "sk-already-prefixed" })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async () => {
    expect((await resolveElysiaApiKey(panelBase, "already-prefixed-token", "42", undefined)).key).toBe("sk-already-prefixed")
  })

  let lists = 0
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      lists++
      return Response.json({ success: true, data: { items: lists === 1
        ? [{ id: 1, name: "magpie", status: 2, expired_time: -1, unlimited_quota: true }]
        : [{ id: 9, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }] } })
    }
    if (call.url.pathname === "/api/token/" && call.method === "POST") {
      expect(call.headers.get("content-type")).toBe("application/json")
      expect(JSON.parse(call.init.body)).toEqual({
        name: "magpie", remain_quota: 0, expired_time: -1, unlimited_quota: true,
        model_limits_enabled: false, model_limits: "", allow_ips: "", group: "", cross_group_retry: false,
      })
      return Response.json({ success: true, message: "" })
    }
    if (call.url.pathname === "/api/token/9/key") return Response.json({ success: true, data: { key: "new-raw" } })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const result = await resolveElysiaApiKey(panelBase, "create-token", "42", undefined)
    expect(result.key).toBe("sk-new-raw")
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/user/self", "GET /api/token/", "POST /api/token/", "GET /api/token/", "POST /api/token/9/key",
    ])
  })

  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/" && call.method === "GET") return Response.json({ success: true, data: { items: [] } })
    if (call.url.pathname === "/api/token/" && call.method === "POST") return Response.json({ success: true, message: "" })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    await expect(resolveElysiaApiKey(panelBase, "missing-after-create-token", "42", undefined))
      .rejects.toThrow("Elysia 密钥已提交创建但未出现在列表中，请在网站确认后重试登录")
    expect(calls.filter(call => call.method === "POST" && call.url.pathname === "/api/token/")).toHaveLength(1)
    expect(calls.some(call => call.url.pathname.endsWith("/key"))).toBe(false)
  })
})

test("Elysia API 密钥列表按页读取，跨页复用 magpie 密钥且分页异常时不新建", async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    id: index + 1,
    name: index === 0 ? "magpie" : `key-${index + 1}`,
    status: index === 0 ? 2 : 1,
    expired_time: -1,
    unlimited_quota: true,
  }))
  const secondPage = [{ id: 101, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }]
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      const page = Number(call.url.searchParams.get("p"))
      expect(call.url.searchParams.get("size")).toBe("100")
      return Response.json({ success: true, data: {
        items: page === 1 ? firstPage : page === 2 ? secondPage : [], total: 101, page, page_size: 100,
      } })
    }
    if (call.url.pathname === "/api/token/101/key" && call.method === "POST") return Response.json({ success: true, data: { key: "page-two-key" } })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const result = await resolveElysiaApiKey(panelBase, "paged-token", "42", undefined)
    expect(result.key).toBe("sk-page-two-key")
    expect(calls.map(call => `${call.method} ${call.url.pathname}${call.url.search}`)).toEqual([
      "GET /api/user/self",
      "GET /api/token/?p=1&size=100",
      "GET /api/token/?p=2&size=100",
      "POST /api/token/101/key",
    ])
    expect(calls.some(call => call.method === "POST" && call.url.pathname === "/api/token/")).toBe(false)
  })

  const fullPage = Array.from({ length: 100 }, (_, index) => ({
    id: index + 1, name: index === 50 ? "magpie" : `key-${index + 1}`,
    status: 1, expired_time: -1, unlimited_quota: true,
  }))
  let listReads = 0
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      listReads++
      return Response.json({ success: true, data: { items: fullPage, total: 100, page: 1, page_size: 100 } })
    }
    if (call.url.pathname === "/api/token/51/key") return Response.json({ success: true, data: { key: "full-page-key" } })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    expect((await resolveElysiaApiKey(panelBase, "full-page-token", "42", undefined)).key).toBe("sk-full-page-key")
    expect(listReads).toBe(1)
    expect(calls.some(call => call.method === "POST" && call.url.pathname === "/api/token/")).toBe(false)
  })

  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      return Response.json({ success: true, data: { items: firstPage, total: 500, page: 1, page_size: 100 } })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    await expect(resolveElysiaApiKey(panelBase, "repeated-page-token", "42", undefined))
      .rejects.toThrow("Elysia API 密钥列表分页不完整，未创建新密钥")
    expect(calls.filter(call => call.method === "GET" && call.url.pathname === "/api/token/")).toHaveLength(2)
    expect(calls.some(call => call.method === "POST")).toBe(false)
  })

  let listPages = 0
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      const page = Number(call.url.searchParams.get("p"))
      listPages++
      const items = Array.from({ length: 100 }, (_, index) => ({
        id: (page - 1) * 100 + index + 1, name: `key-${page}-${index}`, status: 1, expired_time: -1, unlimited_quota: true,
      }))
      return Response.json({ success: true, data: { items, total: 100000, page, page_size: 100 } })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    await expect(resolveElysiaApiKey(panelBase, "cap-page-token", "42", undefined))
      .rejects.toThrow("Elysia API 密钥列表分页不完整，未创建新密钥")
    expect(listPages).toBe(50)
    expect(calls.some(call => call.method === "POST")).toBe(false)
  })
})

test("Elysia API 密钥列表严格处理 page_size、total、空页、无效 ID、重复行与翻页中的 total 变化", async () => {
  const unusable = id => ({ id, name: "other", status: 2, expired_time: -1, unlimited_quota: true })
  const usable = id => ({ id, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true })
  const listCase = async (token, dataForPage) => {
    let reads = 0
    return await mockFetch(call => {
      if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
      if (call.url.pathname === "/api/token/" && call.method === "GET") {
        reads++
        const page = Number(call.url.searchParams.get("p"))
        return Response.json({ success: true, data: dataForPage(page, reads) })
      }
      if (call.url.pathname === "/api/token/" && call.method === "POST") {
        return Response.json({ success: true, message: "" })
      }
      if (call.method === "POST" && /^\/api\/token\/[^/]+\/key$/.test(call.url.pathname)) {
        return Response.json({ success: true, data: { key: "boundary-key" } })
      }
      throw Error(`unexpected ${call.method} ${call.url.pathname}`)
    }, async calls => {
      const outcome = await resolveElysiaApiKey(panelBase, token, "42", undefined)
        .then(value => ({ value }), error => ({ error }))
      return {
        outcome,
        pages: calls.filter(c => c.method === "GET" && c.url.pathname === "/api/token/").map(c => Number(c.url.searchParams.get("p"))),
        creates: calls.filter(c => c.method === "POST" && c.url.pathname === "/api/token/"),
        keyReads: calls.filter(c => c.url.pathname.endsWith("/key")),
      }
    })
  }

  for (const [index, pageSize] of [1000, 250, 50, 0, -1, "100", "abc", null].entries()) {
    const pageOneItems = Array.from({ length: pageSize === 50 ? 50 : 100 }, (_, i) => unusable(i + 1))
    const { outcome, pages, creates } = await listCase(`page-size-${index}`, page => page === 1
      ? { items: pageOneItems, page_size: pageSize }
      : { items: [usable(101)], page_size: pageSize })
    expect(outcome.value?.key).toBe("sk-boundary-key")
    expect(pages).toEqual([1, 2])
    expect(creates).toHaveLength(0)
  }

  for (const [index, total] of [null, undefined].entries()) {
    const data = { items: [usable(9)], page_size: 100 }
    if (total !== undefined) data.total = total
    const { outcome, pages } = await listCase(`null-missing-total-${index}`, () => data)
    expect(outcome.value?.key).toBe("sk-boundary-key")
    expect(pages).toEqual([1])
  }

  {
    const { outcome, pages, creates } = await listCase("zero-total-items", page => page === 1
      ? { items: [unusable(1)], total: 0, page_size: 100 }
      : page === 2
        ? { items: [usable(101)], total: 0, page_size: 100 }
        : { items: [], total: 0, page_size: 100 })
    expect(outcome.value?.key).toBe("sk-boundary-key")
    expect(pages).toEqual([1, 2, 3])
    expect(creates).toHaveLength(0)
  }

  for (const [index, total] of ["abc", -1, 1.5, true, "", {}].entries()) {
    const { outcome, pages, creates } = await listCase(`invalid-total-${index}`, () => ({ items: [], total }))
    expect(outcome.error?.message).toBe("Elysia API 密钥列表格式异常，未创建新密钥")
    expect(pages).toEqual([1])
    expect(creates).toHaveLength(0)
  }

  {
    const { outcome, pages, creates } = await listCase("empty-page-incomplete", page => page === 1
      ? { items: Array.from({ length: 100 }, (_, i) => unusable(i + 1)), total: 150, page_size: 100 }
      : { items: [], total: 150, page_size: 100 })
    expect(outcome.error?.message).toBe("Elysia API 密钥列表分页不完整，未创建新密钥")
    expect(pages).toEqual([1, 2])
    expect(creates).toHaveLength(0)
  }

  for (const [index, id] of [undefined, 0, "0", "bad/id", null, -1].entries()) {
    const row = { name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }
    if (id !== undefined) row.id = id
    const { outcome, pages, creates } = await listCase(`invalid-id-${index}`, page => page === 1
      ? { items: [row], total: 1, page_size: 100 }
      : { items: [], total: 1, page_size: 100 })
    expect(outcome.error?.message).toBe("Elysia API 密钥列表分页不完整，未创建新密钥")
    expect(pages).toEqual([1, 2])
    expect(creates).toHaveLength(0)
  }

  {
    const { outcome, pages } = await listCase("valid-string-id", () => ({
      items: [{ id: "key-abc_1", name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }],
      total: 1, page_size: 100,
    }))
    expect(outcome.value?.key).toBe("sk-boundary-key")
    expect(pages).toEqual([1])
  }

  {
    const duplicates = Array.from({ length: 100 }, (_, i) => unusable((i % 50) + 1))
    const { outcome, pages, creates } = await listCase("duplicate-page-total", page => page === 1
      ? { items: duplicates, total: 100, page_size: 100 }
      : { items: [], total: 100, page_size: 100 })
    expect(outcome.error?.message).toBe("Elysia API 密钥列表分页不完整，未创建新密钥")
    expect(pages).toEqual([1, 2])
    expect(creates).toHaveLength(0)
  }

  {
    const pageOne = Array.from({ length: 100 }, (_, i) => unusable(i + 1))
    const pageTwo = [
      ...Array.from({ length: 25 }, (_, i) => unusable(101 + i)),
      ...Array.from({ length: 75 }, (_, i) => unusable((i % 100) + 1)),
    ]
    const { outcome, pages, creates } = await listCase("duplicate-cross-page", page => page === 1
      ? { items: pageOne, total: 150, page_size: 100 }
      : page === 2
        ? { items: pageTwo, total: 150, page_size: 100 }
        : { items: [], total: 150, page_size: 100 })
    expect(outcome.error?.message).toBe("Elysia API 密钥列表分页不完整，未创建新密钥")
    expect(pages).toEqual([1, 2, 3])
    expect(creates).toHaveLength(0)
  }

  {
    const { outcome, pages, creates } = await listCase("total-downgrade", page => page === 1
      ? { items: Array.from({ length: 100 }, (_, i) => unusable(i + 1)), total: 300, page_size: 100 }
      : page === 2
        ? { items: Array.from({ length: 100 }, (_, i) => unusable(101 + i)), total: 100, page_size: 100 }
        : { items: [], total: 100, page_size: 100 })
    expect(outcome.error?.message).toBe("Elysia API 密钥列表分页不完整，未创建新密钥")
    expect(pages).toEqual([1, 2, 3])
    expect(creates).toHaveLength(0)
  }

  {
    let lists = 0
    await mockFetch(call => {
      if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
      if (call.url.pathname === "/api/token/" && call.method === "GET") {
        lists++
        return Response.json({ success: true, data: lists === 1 ? { items: [], total: 0 } : { items: null } })
      }
      if (call.url.pathname === "/api/token/" && call.method === "POST") return Response.json({ success: true, message: "" })
      throw Error(`unexpected ${call.method} ${call.url.pathname}`)
    }, async calls => {
      const error = await resolveElysiaApiKey(panelBase, "recheck-format-token", "42", undefined).then(() => null, value => value)
      expect(error?.message).toBe("Elysia 密钥已创建，但重新读取 API 密钥列表格式异常，请在网站确认后重试登录")
      expect(error?.message).not.toContain("未创建新密钥")
      expect(calls.filter(call => call.method === "POST" && call.url.pathname === "/api/token/")).toHaveLength(1)
      expect(calls.some(call => call.url.pathname.endsWith("/key"))).toBe(false)
    })
  }

  {
    let lists = 0
    await mockFetch(call => {
      if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
      if (call.url.pathname === "/api/token/" && call.method === "GET") {
        lists++
        const page = Number(call.url.searchParams.get("p"))
        if (lists === 1) return Response.json({ success: true, data: { items: [], total: 0 } })
        return Response.json({ success: true, data: page === 1
          ? { items: Array.from({ length: 100 }, (_, i) => unusable(i + 1)), total: 150, page_size: 100 }
          : { items: [], total: 150, page_size: 100 } })
      }
      if (call.url.pathname === "/api/token/" && call.method === "POST") return Response.json({ success: true, message: "" })
      throw Error(`unexpected ${call.method} ${call.url.pathname}`)
    }, async calls => {
      const error = await resolveElysiaApiKey(panelBase, "recheck-incomplete-token", "42", undefined).then(() => null, value => value)
      expect(error?.message).toBe("Elysia 密钥已创建，但重新读取 API 密钥列表分页不完整，请在网站确认后重试登录")
      expect(error?.message).not.toContain("未创建新密钥")
      expect(calls.filter(call => call.method === "POST" && call.url.pathname === "/api/token/")).toHaveLength(1)
      expect(calls.filter(call => call.method === "GET" && call.url.pathname === "/api/token/").map(c => Number(c.url.searchParams.get("p"))))
        .toEqual([1, 1, 2])
      expect(calls.some(call => call.url.pathname.endsWith("/key"))).toBe(false)
    })
  }

  {
    let lists = 0
    await mockFetch(call => {
      if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
      if (call.url.pathname === "/api/token/" && call.method === "GET") {
        lists++
        if (lists === 1) return Response.json({ success: true, data: { items: [], total: 0 } })
        return Response.json({ success: false, message: "recheck failed" })
      }
      if (call.url.pathname === "/api/token/" && call.method === "POST") return Response.json({ success: true, message: "" })
      throw Error(`unexpected ${call.method} ${call.url.pathname}`)
    }, async calls => {
      const error = await resolveElysiaApiKey(panelBase, "recheck-failed-token", "42", undefined).then(() => null, value => value)
      expect(error?.message).toBe("Elysia 密钥已创建，但重新读取 API 密钥列表失败：recheck failed")
      expect(calls.filter(call => call.method === "POST" && call.url.pathname === "/api/token/")).toHaveLength(1)
      expect(calls.some(call => call.url.pathname.endsWith("/key"))).toBe(false)
    })
  }
})

test("Elysia API 密钥列表分页边界：后页 total 增长与 page_size 变化时继续读取完整列表", async () => {
  const unusable = id => ({ id, name: "other", status: 2, expired_time: -1, unlimited_quota: true })
  const usable = id => ({ id, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true })

  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      const page = Number(call.url.searchParams.get("p"))
      if (page === 1) return Response.json({ success: true, data: {
        items: Array.from({ length: 100 }, (_, i) => unusable(i + 1)), total: 150, page_size: 100,
      } })
      if (page === 2) return Response.json({ success: true, data: {
        items: Array.from({ length: 100 }, (_, i) => unusable(101 + i)), total: 250, page_size: 100,
      } })
      if (page === 3) return Response.json({ success: true, data: {
        items: [...Array.from({ length: 49 }, (_, i) => unusable(201 + i)), usable(250)], total: 250, page_size: 100,
      } })
      return Response.json({ success: true, data: { items: [], total: 250, page_size: 100 } })
    }
    if (call.url.pathname === "/api/token/250/key" && call.method === "POST") {
      return Response.json({ success: true, data: { key: "growth-key" } })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const result = await resolveElysiaApiKey(panelBase, "total-growth-token", "42", undefined)
    expect(result.key).toBe("sk-growth-key")
    expect(calls.filter(call => call.method === "GET" && call.url.pathname === "/api/token/").map(call => Number(call.url.searchParams.get("p")))).toEqual([1, 2, 3])
    expect(calls.some(call => call.method === "POST" && call.url.pathname === "/api/token/")).toBe(false)
  })

  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      const page = Number(call.url.searchParams.get("p"))
      if (page === 1) return Response.json({ success: true, data: {
        items: Array.from({ length: 100 }, (_, i) => unusable(i + 1)), page_size: 100,
      } })
      if (page === 2) return Response.json({ success: true, data: {
        items: Array.from({ length: 50 }, (_, i) => unusable(101 + i)), page_size: 50,
      } })
      if (page === 3) return Response.json({ success: true, data: {
        items: [...Array.from({ length: 49 }, (_, i) => unusable(151 + i)), usable(200)], page_size: 50,
      } })
      return Response.json({ success: true, data: { items: [], page_size: 50 } })
    }
    if (call.url.pathname === "/api/token/200/key" && call.method === "POST") {
      return Response.json({ success: true, data: { key: "page-size-key" } })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const result = await resolveElysiaApiKey(panelBase, "page-size-change-token", "42", undefined)
    expect(result.key).toBe("sk-page-size-key")
    expect(calls.filter(call => call.method === "GET" && call.url.pathname === "/api/token/").map(call => Number(call.url.searchParams.get("p")))).toEqual([1, 2, 3, 4])
    expect(calls.some(call => call.method === "POST" && call.url.pathname === "/api/token/")).toBe(false)
  })
})

test("Elysia API 密钥解析拒绝无效令牌、资料异常、列表异常和密钥响应异常", async () => {
  await mockFetch(() => Response.json({ success: false, message: "Unauthorized, not logged in and no access token provided" }, { status: 401 }), async () => {
    await expect(resolveElysiaApiKey(panelBase, "expired-401-token", "42", undefined)).rejects.toThrow(ELYSIA_EXPIRED_MESSAGE)
  })
  await mockFetch(() => Response.json({ success: false, message: "Unauthorized, invalid access token" }), async () => {
    await expect(resolveElysiaApiKey(panelBase, "expired-200-token", "42", undefined)).rejects.toThrow(ELYSIA_EXPIRED_MESSAGE)
  })
  await mockFetch(() => Response.json({ success: false, message: "boom" }), async () => {
    await expect(resolveElysiaApiKey(panelBase, "profile-business-token", "42", undefined)).rejects.toThrow("读取 Elysia 账号失败：boom")
  })
  await mockFetch(() => Response.json({ success: true, data: { id: 43, username: "other-user" } }), async () => {
    await expect(resolveElysiaApiKey(panelBase, "mismatch-token", "42", undefined)).rejects.toThrow("Elysia 用户 ID 与访问令牌不匹配")
  })
  await mockFetch(() => Response.json({ success: true, data: { id: 42 } }), async () => {
    await expect(resolveElysiaApiKey(panelBase, "nameless-token", "42", undefined)).rejects.toThrow("Elysia 账号资料格式异常")
  })
  for (const data of [{}, { items: null }, { items: {} }]) {
    await mockFetch(call => call.url.pathname === "/api/user/self"
      ? Response.json({ success: true, data: profile })
      : Response.json({ success: true, data }), async calls => {
      await expect(resolveElysiaApiKey(panelBase, `bad-list-token-${JSON.stringify(data)}`, "42", undefined))
        .rejects.toThrow("Elysia API 密钥列表格式异常，未创建新密钥")
      expect(calls.filter(call => call.method === "POST")).toHaveLength(0)
    })
  }
  for (const [index, data] of [{}, { key: "" }, { key: "   " }, { key: 123 }, "", [], null].entries()) {
    await mockFetch(call => {
      if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
      if (call.url.pathname === "/api/token/") return Response.json({ success: true, data: { items: [{ id: 9, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }] } })
      if (call.url.pathname === "/api/token/9/key") return Response.json({ success: true, data })
      throw Error(`unexpected ${call.url.pathname}`)
    }, async () => {
      await expect(resolveElysiaApiKey(panelBase, `bad-key-token-${index}`, "42", undefined)).rejects.toThrow("Elysia 返回的 API key 格式异常")
    })
  }
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/") return Response.json({ success: true, data: { items: [{ id: 9, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }] } })
    if (call.url.pathname === "/api/token/9/key") return Response.json({ success: false, message: "key failed" })
    throw Error(`unexpected ${call.url.pathname}`)
  }, async () => {
    await expect(resolveElysiaApiKey(panelBase, "key-failed-token", "42", undefined)).rejects.toThrow("读取 Elysia API 密钥失败：key failed")
  })
})

test("Elysia 并发解析同一面板会话时串行执行，前一次失败不阻塞后一次", async () => {
  let active = 0, maxActive = 0
  const order = []
  await mockFetch(async call => {
    active++
    maxActive = Math.max(maxActive, active)
    order.push(`${call.method} ${call.url.pathname}`)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/") return Response.json({ success: true, data: { items: [{ id: 9, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }] } })
    if (call.url.pathname === "/api/token/9/key") return Response.json({ success: true, data: { key: "serial-key" } })
    throw Error(`unexpected ${call.url.pathname}`)
  }, async () => {
    const results = await Promise.all([
      resolveElysiaApiKey(panelBase, "serial-token", "42", undefined),
      resolveElysiaApiKey(panelBase, "serial-token", "42", undefined),
    ])
    expect(results.map(result => result.key)).toEqual(["sk-serial-key", "sk-serial-key"])
    expect(maxActive).toBe(1)
    expect(order).toEqual([
      "GET /api/user/self", "GET /api/token/", "POST /api/token/9/key",
      "GET /api/user/self", "GET /api/token/", "POST /api/token/9/key",
    ])
  })
  let attempts = 0
  await mockFetch(async call => {
    if (call.url.pathname === "/api/user/self") {
      attempts++
      if (attempts === 1) throw new Error("first attempt failed")
      return Response.json({ success: true, data: profile })
    }
    if (call.url.pathname === "/api/token/") return Response.json({ success: true, data: { items: [{ id: 9, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }] } })
    if (call.url.pathname === "/api/token/9/key") return Response.json({ success: true, data: { key: "retry-key" } })
    throw Error(`unexpected ${call.url.pathname}`)
  }, async () => {
    const results = await Promise.allSettled([
      resolveElysiaApiKey(panelBase, "failure-serial-token", "42", undefined),
      resolveElysiaApiKey(panelBase, "failure-serial-token", "42", undefined),
    ])
    expect(results.map(result => result.status)).toEqual(["rejected", "fulfilled"])
    expect(results[1].value.key).toBe("sk-retry-key")
  })
})

test("Elysia 签到状态解析与用量窗口按火花显示，异常数据返回空", () => {
  expect(normalizeElysiaCheckin(statusData())).toEqual({
    enabled: true, done: false, canClaim: true, minAmount: 500000, maxAmount: 1000000, streak: 2, totalQuota: 1500000,
  })
  expect(normalizeElysiaCheckin(statusData({ stats: { checked_in_today: true, total_checkins: 3 } }))).toEqual({
    enabled: true, done: true, canClaim: false, minAmount: 500000, maxAmount: 1000000, streak: 3, totalQuota: undefined,
  })
  expect(normalizeElysiaCheckin(statusData({ stats: { checked_in_today: true } }))).toEqual({
    enabled: true, done: true, canClaim: false, minAmount: 500000, maxAmount: 1000000, streak: undefined, totalQuota: undefined,
  })
  expect(normalizeElysiaCheckin({ enabled: false })).toEqual({
    enabled: false, done: false, canClaim: false, minAmount: undefined, maxAmount: undefined, streak: undefined, totalQuota: undefined,
  })
  for (const invalid of [
    null, [], {}, { enabled: "true" }, { enabled: true }, { enabled: true, stats: {} },
    statusData({ min_quota: -1 }), statusData({ min_quota: 1.5 }), statusData({ max_quota: "x" }),
    statusData({ min_quota: 1000001, max_quota: 1000000 }),
    statusData({ stats: { checked_in_today: false, total_checkins: -1 } }),
    statusData({ stats: { checked_in_today: false, total_checkins: 1.5 } }),
    statusData({ stats: { checked_in_today: false, total_quota: "x" } }),
  ]) expect(normalizeElysiaCheckin(invalid)).toBe(null)

  const before = Date.now()
  const claimWindow = elysiaCheckinWindow(statusData())
  expect(claimWindow.name).toBe("每日签到")
  expect(claimWindow.display).toBe("今日可签到 · 随机 1–2 火花")
  expect(claimWindow.aside).toBe(true)
  expect(Date.parse(claimWindow.resetsAt)).toBeGreaterThan(before)
  expect(Date.parse(claimWindow.resetsAt)).toBeLessThanOrEqual(before + 86400000 + 1000)
  expect(elysiaCheckinWindow(statusData({ stats: { checked_in_today: true, total_checkins: 3 } })).display).toBe("今日已签到 · 累计 3 天")
  expect(elysiaCheckinWindow(statusData({ stats: { checked_in_today: true } })).display).toBe("今日已签到")
  expect(elysiaCheckinWindow({ enabled: false })).toMatchObject({ name: "每日签到", display: "当前未开放", aside: true })
  expect(elysiaCheckinWindow({ enabled: true })).toBe(null)
})

test("Elysia 签到先读状态再领取，成功后返回火花奖励额度", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect((await performElysiaCheckin({ site: requestSite, token: "", uid: "42" })).outcome).toBe("ineligible")
    expect((await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "bad" })).outcome).toBe("ineligible")
    expect(calls).toHaveLength(0)
  })
  await mockFetch(call => {
    expect(call.url.href).toBe(`${panelBase}/api/user/checkin`)
    expect(call.headers.get("authorization")).toBe("Bearer access-token")
    expect(call.headers.get("new-api-user")).toBe("42")
    expect(call.headers.get("user-agent")).toBe("FixtureUA/1")
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.headers.has("content-type")).toBe(false)
    expect(call.init.redirect).toBe("error")
    return call.method === "POST" ? claimReply() : statusReply()
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: 42, ua: "FixtureUA/1" })
    expect(result).toEqual({ outcome: "claimed", credit: 1.5, message: "Elysia 签到成功，获得 1.5 火花" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    expect(calls[1].init.body).toBeUndefined()
  })
  await mockFetch(call => call.method === "POST"
    ? claimReply({ quota_awarded: 0, checkin_date: "2026-12-27" })
    : statusReply(statusData({ min_quota: 0, max_quota: 0 })), async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result).toMatchObject({ outcome: "claimed", credit: 0, message: "Elysia 签到成功，获得 0 火花" })
    expect(calls).toHaveLength(2)
  })
})

test("Elysia 签到奖励按火花单位返回数值，performElysiaCheckin 与 auth.checkin 双入口一致", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  const hooks = await ElysiaPlugin({}, {})
  const auth = authOf()
  const cases = [
    { awarded: 4004206, spark: "8.008412", credit: 8.008412 },
    { awarded: "4004206", spark: "8.008412", credit: 8.008412 },
    { awarded: 750000, spark: "1.5", credit: 1.5 },
    { awarded: "750000", spark: "1.5", credit: 1.5 },
    { awarded: 1, spark: "0.000002", credit: 0.000002 },
    { awarded: "1", spark: "0.000002", credit: 0.000002 },
    { awarded: 0, spark: "0", credit: 0 },
    { awarded: "0", spark: "0", credit: 0 },
  ]
  const expectClaim = (result, expected) => {
    expect(result.outcome).toBe("claimed")
    expect(typeof result.credit).toBe("number")
    expect(Number.isFinite(result.credit)).toBe(true)
    expect(result.credit).toBe(expected.credit)
    expect(result.message).toBe(`Elysia 签到成功，获得 ${expected.spark} 火花`)
    expect(result.message.match(/获得 ([0-9.]+) 火花$/)?.[1]).toBe(expected.spark)
    expect(Number(result.message.match(/获得 ([0-9.]+) 火花$/)?.[1])).toBe(result.credit)
  }
  for (const expected of cases) {
    const reply = () => claimReply({ quota_awarded: expected.awarded, checkin_date: "2026-12-27" })
    await mockFetch(call => call.method === "POST" ? reply() : statusReply(), async calls => {
      const result = await performElysiaCheckin({ site: requestSite, token: "test-panel-token", uid: "42" })
      expectClaim(result, expected)
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
      expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
    })
    await mockFetch(call => call.method === "POST" ? reply() : statusReply(), async calls => {
      const result = await hooks.auth.checkin(async () => auth)
      expectClaim(result, expected)
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
      expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
    })
  }
})

test("Elysia 奖励缺失或非法时不报告到账，只读复查且不重发领取", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  const invalidAwards = [undefined, null, -1, 1.5, "abc", true, Number.MAX_SAFE_INTEGER + 1]
  for (const award of invalidAwards) {
    const data = award === undefined ? {} : { quota_awarded: award, checkin_date: "2026-12-27" }
    await mockFetch(call => call.method === "POST" ? claimReply(data) : statusReply(), async calls => {
      const result = await performElysiaCheckin({ site: requestSite, token: "test-panel-token", uid: "42" })
      expect(result).toEqual({
        outcome: "failed",
        message: "Elysia 签到失败：领取结果格式异常；未重复发送领取请求",
      })
      expect(result.credit).toBeUndefined()
      expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
      expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
    })
    let statusReads = 0
    await mockFetch(call => {
      if (call.method === "POST") return claimReply(data)
      statusReads++
      return statusReads === 1 ? statusReply() : statusReply(statusData({ stats: { checked_in_today: true, total_checkins: 4, total_quota: 1500000 } }))
    }, async calls => {
      const result = await performElysiaCheckin({ site: requestSite, token: "test-panel-token", uid: "42" })
      expect(result).toMatchObject({ outcome: "done", message: "Elysia 今天已经签到" })
      expect(result.credit).toBeUndefined()
      expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
      expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
    })
  }
})

test("Elysia 已签、重复签到与断网复查边界不受 credit 单位修复影响", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  const hooks = await ElysiaPlugin({}, {})
  const auth = authOf()
  await mockFetch(() => statusReply(statusData({ stats: { checked_in_today: true, total_checkins: 5 } })), async calls => {
    for (const result of [
      await performElysiaCheckin({ site: requestSite, token: "test-panel-token", uid: "42" }),
      await hooks.auth.checkin(async () => auth),
    ]) {
      expect(result).toMatchObject({ outcome: "done", streak: 5, message: "Elysia 今天已经签到" })
      expect(result.credit).toBeUndefined()
    }
    expect(calls.map(call => call.method)).toEqual(["GET", "GET"])
  })
  await mockFetch(call => call.method === "POST"
    ? Response.json({ success: false, message: "Already checked in today" })
    : statusReply(), async calls => {
    for (const result of [
      await performElysiaCheckin({ site: requestSite, token: "test-panel-token", uid: "42" }),
      await hooks.auth.checkin(async () => auth),
    ]) {
      expect(result).toMatchObject({ outcome: "done", streak: 2, message: "Elysia 今天已经签到" })
      expect(result.credit).toBeUndefined()
    }
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET", "POST"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(2)
  })
  const reset = () => Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })
  let reads = 0
  await mockFetch(call => {
    if (call.method === "POST") throw reset()
    reads++
    return reads === 1 || reads === 3 ? statusReply() : statusReply(statusData({ stats: { checked_in_today: true, total_checkins: 3 } }))
  }, async calls => {
    for (const result of [
      await performElysiaCheckin({ site: requestSite, token: "test-panel-token", uid: "42" }),
      await hooks.auth.checkin(async () => auth),
    ]) {
      expect(result).toMatchObject({ outcome: "done", message: "Elysia 今天已经签到" })
      expect(result.credit).toBeUndefined()
    }
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET", "GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(2)
  })
  await mockFetch(call => {
    if (call.method === "POST") throw reset()
    return statusReply()
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "test-panel-token", uid: "42" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("领取连接中断")
    expect(result.message).toContain("未重复发送领取请求")
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
})

test("Elysia 签到已签、未开放、过期与异常状态不会发送领取请求", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  await mockFetch(() => statusReply(statusData({ stats: { checked_in_today: true, total_checkins: 5 } })), async calls => {
    expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
      .toMatchObject({ outcome: "done", streak: 5, message: "Elysia 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  await mockFetch(() => statusReply({ enabled: false }), async calls => {
    expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
      .toMatchObject({ outcome: "inactive", message: "Elysia 当前未开放每日签到" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  for (const reply of [
    () => Response.json({ success: false, message: "Check-in feature is not enabled" }),
    () => Response.json({ success: false, message: "签到功能未开启" }),
  ]) {
    await mockFetch(reply, async calls => {
      expect((await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })).outcome).toBe("inactive")
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
  for (const reply of [
    () => Response.json({ success: false, message: "Unauthorized, not logged in and no access token provided" }, { status: 401 }),
    () => Response.json({ success: false, message: "Unauthorized, invalid access token" }),
  ]) {
    await mockFetch(reply, async calls => {
      expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
        .toEqual({ outcome: "failed", message: ELYSIA_EXPIRED_MESSAGE })
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
  for (const reply of [
    () => statusReply({ enabled: true }),
    () => statusReply({ enabled: true, min_quota: 10, max_quota: 5, stats: { checked_in_today: false } }),
  ]) {
    await mockFetch(reply, async calls => {
      expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
        .toEqual({ outcome: "failed", message: "Elysia 签到状态格式异常，未执行领取" })
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
  for (const reply of [
    () => new Response("<html>login</html>"),
    () => Response.json({ success: false, message: "boom" }),
    () => Response.json({}),
  ]) {
    await mockFetch(reply, async calls => {
      const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
      expect(result.outcome).toBe("failed")
      expect(result.message).toMatch(/^读取 Elysia 签到状态失败：/)
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
})

test("Elysia 领取遇到 Turnstile、已签或不确定结果时不绕过验证也不重复 POST", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  await mockFetch(call => call.method === "POST"
    ? Response.json({ success: false, message: "Turnstile verification failed" })
    : statusReply(), async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("Turnstile")
    expect(result.message).toContain("不会绕过")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })
  await mockFetch(call => call.method === "POST"
    ? Response.json({ success: false, message: "Already checked in today" })
    : statusReply(), async calls => {
    expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
      .toMatchObject({ outcome: "done", streak: 2, message: "Elysia 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })
  await mockFetch(call => call.method === "POST"
    ? Response.json({ success: false, message: "Check-in failed, please try again later" })
    : statusReply(), async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result).toEqual({
      outcome: "failed",
      message: "Elysia 签到失败：Check-in failed, please try again later；未重复发送领取请求",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
  let statusReads = 0
  await mockFetch(call => {
    if (call.method === "POST") return Response.json({ success: true, data: {} })
    statusReads++
    return statusReads === 1 ? statusReply() : statusReply(statusData({ stats: { checked_in_today: true, total_checkins: 3 } }))
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result).toMatchObject({ outcome: "done", message: "Elysia 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
  await mockFetch(call => call.method === "POST" ? Response.json({ success: true, data: {} }) : statusReply(), async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result).toEqual({
      outcome: "failed",
      message: "Elysia 签到失败：领取结果格式异常；未重复发送领取请求",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
})

test("Elysia 领取连接中断只复查状态一次，不重复提交领取", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  const reset = () => Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })
  await mockFetch(call => {
    if (call.method === "POST") throw reset()
    return statusReply()
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("领取连接中断")
    expect(result.message).not.toContain("连接中断：连接中断")
    expect(result.message).toContain("socket hang up")
    expect(result.message).toContain("未重复发送领取请求")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
  let statusReads = 0
  await mockFetch(call => {
    if (call.method === "POST") throw reset()
    statusReads++
    return statusReads === 1 ? statusReply() : statusReply(statusData({ stats: { checked_in_today: true } }))
  }, async calls => {
    expect((await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })).outcome).toBe("done")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
  await mockFetch(call => {
    if (call.method === "POST") throw reset()
    return Response.json({ success: false, message: "Unauthorized, invalid access token" })
  }, async () => {
    expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
      .toEqual({ outcome: "failed", message: ELYSIA_EXPIRED_MESSAGE })
  })
  let reads = 0
  await mockFetch(call => {
    if (call.method === "POST") throw reset()
    reads++
    if (reads === 2) throw new Error("recheck down")
    return statusReply()
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("复查签到状态失败：recheck down")
    expect(result.message).toContain("未重复发送领取请求")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})

test("Elysia 响应体读取中断按连接错误处理，领取只复查不重发", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  const bodyReset = () => ({
    ok: true, status: 200,
    text: async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) },
  })
  let reads = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      reads++
      return reads === 1 ? bodyReset() : statusReply()
    }
    return claimReply()
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result).toMatchObject({ outcome: "claimed", credit: 1.5 })
    expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST"])
  })
  let postCount = 0
  await mockFetch(call => {
    if (call.method === "POST") {
      postCount++
      return bodyReset()
    }
    return statusReply()
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("领取连接中断")
    expect(result.message).not.toContain("连接中断：连接中断")
    expect(result.message).toContain("socket hang up")
    expect(result.message).toContain("未重复发送领取请求")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(postCount).toBe(1)
  })
  let doneReads = 0
  await mockFetch(call => {
    if (call.method === "POST") return bodyReset()
    doneReads++
    return doneReads === 1 ? statusReply() : statusReply(statusData({ stats: { checked_in_today: true, total_checkins: 3 } }))
  }, async calls => {
    expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
      .toMatchObject({ outcome: "done", message: "Elysia 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
})

test("Elysia 领取 POST 返回过期、未开放、非 JSON 502 或超时时不重发领取", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  for (const reply of [
    () => Response.json({ success: false, message: "Unauthorized, invalid access token" }),
    () => Response.json({ success: false, message: "Unauthorized, not logged in and no access token provided" }, { status: 401 }),
  ]) {
    await mockFetch(call => call.method === "POST" ? reply() : statusReply(), async calls => {
      expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
        .toEqual({ outcome: "failed", message: ELYSIA_EXPIRED_MESSAGE })
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    })
  }
  for (const message of ["Check-in feature is not enabled", "签到功能未开启"]) {
    await mockFetch(call => call.method === "POST"
      ? Response.json({ success: false, message })
      : statusReply(), async calls => {
      expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
        .toEqual({ outcome: "inactive", message: "Elysia 当前未开放每日签到" })
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    })
  }
  await mockFetch(call => call.method === "POST"
    ? new Response("<html>Bad Gateway</html>", { status: 502, headers: { "content-type": "text/html" } })
    : statusReply(), async calls => {
    expect(await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" }))
      .toEqual({ outcome: "failed", message: "Elysia 签到失败：HTTP 502；未重复发送领取请求" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
  await mockFetch(call => {
    if (call.method === "POST") throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" })
    return statusReply()
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toBe("Elysia 领取请求异常：The operation timed out；领取结果尚未确认，未重复发送领取请求")
    expect(result.message).not.toContain("领取连接中断")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
})

test("Elysia 签到遇到 AbortSignal 中止时停止重试、领取与复查", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  const retryController = new AbortController()
  let retryReads = 0
  await mockFetch(() => {
    retryReads++
    setTimeout(() => retryController.abort(new Error("fixture abort during retry")), 10)
    throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42", signal: retryController.signal })
    expect(result).toEqual({ outcome: "failed", message: "Elysia 签到请求失败：fixture abort during retry" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
    expect(retryReads).toBe(1)
  })
  const claimController = new AbortController()
  await mockFetch(call => {
    if (call.method === "POST") {
      claimController.abort(new Error("fixture abort during claim"))
      throw claimController.signal.reason
    }
    return statusReply()
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42", signal: claimController.signal })
    expect(result).toEqual({ outcome: "failed", message: "Elysia 签到请求失败：fixture abort during claim" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })
  const recheckController = new AbortController()
  let statusReads = 0
  await mockFetch(call => {
    if (call.method === "POST") return Response.json({ success: false, message: "Check-in failed, please try again later" })
    statusReads++
    if (statusReads === 1) return statusReply()
    recheckController.abort(new Error("fixture abort during recheck"))
    throw recheckController.signal.reason
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42", signal: recheckController.signal })
    expect(result).toEqual({ outcome: "failed", message: "Elysia 签到请求失败：fixture abort during recheck" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    const result = await performElysiaCheckin({
      site: requestSite, token: "access-token", uid: "42", signal: AbortSignal.abort(new Error("fixture already aborted")),
    })
    expect(result).toEqual({ outcome: "failed", message: "Elysia 签到请求失败：fixture already aborted" })
    expect(calls).toHaveLength(0)
  })
})

test("Elysia 签到读取状态时仅对连接中断重试一次，不重试超时或业务失败", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  let reads = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      reads++
      if (reads === 1) throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" })
      return statusReply()
    }
    return claimReply()
  }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result.outcome).toBe("claimed")
    expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST"])
  })
  await mockFetch(() => { throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" }) }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("读取 Elysia 签到状态失败")
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  await mockFetch(() => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) }, async calls => {
    const result = await performElysiaCheckin({ site: requestSite, token: "access-token", uid: "42" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("socket hang up")
    expect(calls.map(call => call.method)).toEqual(["GET", "GET"])
  })
})

test("Elysia 面板用量同时读取账户与签到状态，并以火花展示余额", async () => {
  const auth = authOf({ requestHeaders: { "X-Account": "private" } })
  await mockFetch(call => {
    expect(call.url.origin).toBe(origin)
    expect(call.headers.get("authorization")).toBe("Bearer access-token")
    expect(call.headers.get("new-api-user")).toBe("42")
    expect(call.headers.get("user-agent")).toBe("FixtureUA/1")
    expect(call.headers.has("x-account")).toBe(false)
    if (call.url.pathname === "/api/user/self") {
      return Response.json({ success: true, data: { ...profile, quota: 1250000, used_quota: 500000, request_count: 7 } })
    }
    if (call.url.pathname === "/api/user/checkin") return statusReply()
    throw Error(`unexpected ${call.url.pathname}`)
  }, async calls => {
    const reading = await elysiaUsage(site, auth, "FixtureUA/1", undefined, { "x-gateway": "must-not-leak" })
    expect(reading.balance).toBe("2.5 火花")
    expect(reading.error).toBeUndefined()
    expect(reading.windows).toEqual([
      { name: "账户余额", display: "2.5 火花", aside: true },
      { name: "累计使用", display: "1 火花", aside: true },
      { name: "请求次数", display: "7 次", aside: true },
      expect.objectContaining({ name: "每日签到", display: "今日可签到 · 随机 1–2 火花", aside: true }),
    ])
    expect(reading.windows[3].resetsAt).toBeDefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "GET"])
    expect(calls.every(call => !call.headers.has("x-gateway"))).toBe(true)
  })
  await mockFetch(call => call.url.pathname === "/api/user/self"
    ? Response.json({ success: true, data: { ...profile, quota: "500000" } })
    : statusReply(statusData({ stats: { checked_in_today: true, total_checkins: 4 } })), async () => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1")
    expect(reading.balance).toBe("1 火花")
    expect(reading.windows.map(window => window.display)).toEqual(["1 火花", "今日已签到 · 累计 4 天"])
  })
  await mockFetch(call => call.url.pathname === "/api/user/self"
    ? Response.json({ success: true, data: { ...profile, quota: 0 } })
    : Response.json({ success: false, message: "Check-in feature is not enabled" }), async () => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1")
    expect(reading.balance).toBe("0 火花")
    expect(reading.windows[1]).toMatchObject({ name: "每日签到", display: "当前未开放", aside: true })
    expect(reading.windows[1].resetsAt).toBeDefined()
  })
  await mockFetch(call => call.url.pathname === "/api/user/self"
    ? Response.json({ success: true, data: { ...profile, quota: 500000 } })
    : Response.json({ success: false, message: "Unauthorized, invalid access token" }), async () => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1")
    expect(reading.windows[1]).toEqual({ name: "每日签到", display: "访问令牌已失效，请重新登录", aside: true })
  })
  await mockFetch(call => call.url.pathname === "/api/user/self"
    ? Response.json({ success: true, data: { ...profile, quota: 500000 } })
    : statusReply({ enabled: true }), async () => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1")
    expect(reading.windows[1]).toEqual({ name: "每日签到", display: "签到状态读取失败", aside: true })
  })
})

test("Elysia 面板用量在令牌过期、业务失败、缺 uid 或网络失败时给出明确提示", async () => {
  await mockFetch(() => Response.json({ success: false, message: "Unauthorized, not logged in and no access token provided" }, { status: 401 }), async () => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1")
    expect(reading.error).toBe(ELYSIA_EXPIRED_MESSAGE)
    expect(reading.balance).toBeUndefined()
    expect(reading.windows).toEqual([{ name: "每日签到", display: "访问令牌已失效，请重新登录", aside: true }])
  })
  await mockFetch(call => call.url.pathname === "/api/user/self"
    ? Response.json({ success: false, message: "profile failed" })
    : statusReply(), async () => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1")
    expect(reading.error).toBe("读取 Elysia 余额失败：profile failed")
    expect(reading.balance).toBeUndefined()
    expect(reading.windows).toHaveLength(1)
    expect(reading.windows[0]).toMatchObject({ name: "每日签到", display: "今日可签到 · 随机 1–2 火花" })
  })
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    const reading = await elysiaUsage(site, authOf({ uid: undefined }), "FixtureUA/1")
    expect(reading).toEqual({ windows: [], error: "该账号缺少 Elysia 用户 ID，请重新登录" })
    expect(calls).toHaveLength(0)
  })
  await mockFetch(() => { throw new Error("network down") }, async () => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1")
    expect(reading.error).toBe("读取 Elysia 余额失败：请求失败")
    expect(reading.windows).toEqual([{ name: "每日签到", display: "签到状态读取失败", aside: true }])
  })
})

test("Elysia API key 用量读取 /api/usage/token/，区分限额与不限额密钥", async () => {
  const apiAuth = { type: "api", key: "sk-model-key" }
  await mockFetch(call => {
    expect(call.url.href).toBe("https://elysia.h-e.top/api/usage/token/")
    expect(call.method).toBe("GET")
    expect(call.headers.get("authorization")).toBe("Bearer sk-model-key")
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.headers.get("user-agent")).toBe("FixtureUA/1")
    expect(call.headers.get("x-route")).toBe("route-a")
    expect(call.init.redirect).toBe("error")
    return Response.json({ code: true, message: "ok", data: {
      object: "token_usage", name: "magpie", total_granted: 1500000, total_used: 500000,
      total_available: 1000000, unlimited_quota: false, expires_at: 0,
    } })
  }, async calls => {
    const reading = await elysiaUsage(site, apiAuth, "FixtureUA/1", undefined, { "x-route": "route-a" })
    expect(reading.balance).toBe("2 火花")
    expect(reading.error).toBeUndefined()
    expect(reading.windows).toHaveLength(1)
    expect(reading.windows[0]).toMatchObject({
      name: "密钥额度", amount: 1, limit: 3, unit: "火花",
      display: "已用 1 火花 · 剩余 2 火花",
    })
    expect(reading.windows[0].used).toBeCloseTo(100 / 3)
    expect(calls).toHaveLength(1)
  })
  await mockFetch(call => {
    expect(call.url.href).toBe("https://gateway.example.test/prefix/api/usage/token/")
    expect(call.method).toBe("GET")
    expect(call.headers.get("authorization")).toBe("Bearer sk-model-key")
    return Response.json({ code: true, data: { total_used: 500000, total_available: 1000000, unlimited_quota: false } })
  }, async calls => {
    const reading = await elysiaUsage({ baseUrl: "https://gateway.example.test/prefix/v1" }, apiAuth, "FixtureUA/1")
    expect(reading.balance).toBe("2 火花")
    expect(reading.error).toBeUndefined()
    expect(calls).toHaveLength(1)
  })
  for (const data of [
    { object: "token_usage", total_used: 250000, total_available: 0, unlimited_quota: true },
    { object: "token_usage", total_used: 0, unlimited_quota: true },
  ]) {
    await mockFetch(() => Response.json({ code: true, data }), async () => {
      const reading = await elysiaUsage(site, apiAuth, "FixtureUA/1")
      expect(reading).toEqual({ windows: [{ name: "密钥额度", display: `不限额 · 已用 ${formatElysiaQuota(data.total_used)} 火花` }] })
      expect(Object.hasOwn(reading, "balance")).toBe(false)
    })
  }
  for (const data of [
    {},
    { total_used: 0, unlimited_quota: false },
    { total_available: 100, unlimited_quota: false },
    { total_used: -1, total_available: 100, unlimited_quota: false },
  ]) {
    await mockFetch(() => Response.json({ code: true, data }), async () => {
      expect(await elysiaUsage(site, apiAuth, "FixtureUA/1")).toEqual({ windows: [], error: "Elysia 未返回有效的密钥用量" })
    })
  }
  for (const reply of [
    () => Response.json({ success: false, message: "Unauthorized" }, { status: 401 }),
    () => Response.json({ code: false, message: "bad code" }),
    () => Response.json({ code: true, success: false, message: "bad success" }),
    () => new Response("<html>error</html>", { status: 502 }),
  ]) {
    await mockFetch(reply, async () => {
      const reading = await elysiaUsage(site, apiAuth, "FixtureUA/1")
      expect(reading.windows).toEqual([])
      expect(reading.error).toMatch(/^读取 Elysia 密钥用量失败：/)
    })
  }
  await mockFetch(() => { throw new Error("network down") }, async () => {
    expect(await elysiaUsage(site, apiAuth, "FixtureUA/1")).toEqual({ windows: [], error: "读取 Elysia 密钥用量失败：network down" })
  })
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect(await elysiaUsage(site, { type: "api", key: "" }, "FixtureUA/1")).toEqual({ windows: [], error: "没有登录 Elysia" })
    expect(await elysiaUsage({ baseUrl: "https://user:secret@elysia.h-e.top/v1" }, apiAuth, "FixtureUA/1"))
      .toEqual({ windows: [], error: "读取 Elysia 密钥用量失败：Elysia 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段" })
    expect(await elysiaUsage({ baseUrl: "http://elysia.h-e.top/v1" }, apiAuth, "FixtureUA/1"))
      .toEqual({ windows: [], error: "读取 Elysia 密钥用量失败：Elysia 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段" })
    expect(await elysiaUsage({ baseUrl: "https://elysia.h-e.top/v1#fragment" }, apiAuth, "FixtureUA/1"))
      .toEqual({ windows: [], error: "读取 Elysia 密钥用量失败：Elysia 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段" })
    expect(calls).toHaveLength(0)
  })
})

test("Elysia 用量把调用方 AbortSignal 传入 fetch，并正确处理中止与响应体读取中断", async () => {
  const apiAuth = { type: "api", key: "sk-model-key" }
  const panelController = new AbortController()
  await mockFetch(call => {
    expect(call.init.signal).toBe(panelController.signal)
    return call.url.pathname === "/api/user/self"
      ? Response.json({ success: true, data: { ...profile, quota: 500000 } })
      : statusReply()
  }, async calls => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1", panelController.signal)
    expect(reading.balance).toBe("1 火花")
    expect(calls).toHaveLength(2)
  })

  const keyController = new AbortController()
  await mockFetch(call => {
    expect(call.init.signal).toBe(keyController.signal)
    return Response.json({ code: true, data: { total_used: 0, total_available: 500000, unlimited_quota: false } })
  }, async calls => {
    const reading = await elysiaUsage(site, apiAuth, "FixtureUA/1", keyController.signal)
    expect(reading.balance).toBe("1 火花")
    expect(calls).toHaveLength(1)
  })

  const preAborted = new AbortController()
  preAborted.abort(new Error("fixture usage pre-aborted"))
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    await expect(elysiaUsage(site, authOf(), "FixtureUA/1", preAborted.signal)).rejects.toThrow("fixture usage pre-aborted")
    await expect(elysiaUsage(site, apiAuth, "FixtureUA/1", preAborted.signal)).rejects.toThrow("fixture usage pre-aborted")
    expect(calls).toHaveLength(0)
  })

  const panelAbort = new AbortController()
  const panelReason = new Error("fixture panel usage abort")
  await mockFetch(call => {
    expect(call.init.signal).toBe(panelAbort.signal)
    queueMicrotask(() => panelAbort.abort(panelReason))
    return new Promise((_, reject) => panelAbort.signal.addEventListener("abort", () => reject(panelReason), { once: true }))
  }, async calls => {
    await expect(elysiaUsage(site, authOf(), "FixtureUA/1", panelAbort.signal)).rejects.toThrow("fixture panel usage abort")
    expect(calls).toHaveLength(2)
    expect(calls.every(call => call.init.signal === panelAbort.signal)).toBe(true)
  })

  const keyAbort = new AbortController()
  const keyReason = new Error("fixture key usage abort")
  await mockFetch(call => {
    expect(call.init.signal).toBe(keyAbort.signal)
    queueMicrotask(() => keyAbort.abort(keyReason))
    return new Promise((_, reject) => keyAbort.signal.addEventListener("abort", () => reject(keyReason), { once: true }))
  }, async calls => {
    await expect(elysiaUsage(site, apiAuth, "FixtureUA/1", keyAbort.signal)).rejects.toThrow("fixture key usage abort")
    expect(calls).toHaveLength(1)
  })

  await mockFetch(() => ({
    ok: true, status: 200,
    text: async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) },
  }), async () => {
    expect(await elysiaUsage(site, apiAuth, "FixtureUA/1")).toEqual({
      windows: [], error: "读取 Elysia 密钥用量失败：socket hang up",
    })
  })

  const keyBodyAbort = new AbortController()
  const keyBodyReason = new Error("fixture key body abort")
  await mockFetch(() => ({
    ok: true, status: 200,
    text: async () => { keyBodyAbort.abort(keyBodyReason); throw keyBodyReason },
  }), async calls => {
    await expect(elysiaUsage(site, apiAuth, "FixtureUA/1", keyBodyAbort.signal)).rejects.toThrow("fixture key body abort")
    expect(calls).toHaveLength(1)
    expect(calls[0].init.signal).toBe(keyBodyAbort.signal)
  })

  await mockFetch(call => call.url.pathname === "/api/user/self"
    ? { ok: true, status: 200, text: async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) } }
    : statusReply(), async () => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1")
    expect(reading.error).toBe("读取 Elysia 余额失败：请求失败")
    expect(reading.windows).toHaveLength(1)
    expect(reading.windows[0]).toMatchObject({ name: "每日签到", display: "今日可签到 · 随机 1–2 火花", aside: true })
  })

  await mockFetch(call => call.url.pathname === "/api/user/self"
    ? Response.json({ success: true, data: { ...profile, quota: 500000 } })
    : { ok: true, status: 200, text: async () => { throw new Error("checkin body down") } }, async () => {
    const reading = await elysiaUsage(site, authOf(), "FixtureUA/1")
    expect(reading.balance).toBe("1 火花")
    expect(reading.windows[1]).toEqual({ name: "每日签到", display: "签到状态读取失败", aside: true })
  })

  const panelBodyAbort = new AbortController()
  const panelBodyReason = new Error("fixture panel body abort")
  await mockFetch(call => {
    expect(call.init.signal).toBe(panelBodyAbort.signal)
    if (call.url.pathname === "/api/user/self") {
      return { ok: true, status: 200, text: async () => { panelBodyAbort.abort(panelBodyReason); throw panelBodyReason } }
    }
    return statusReply()
  }, async calls => {
    await expect(elysiaUsage(site, authOf(), "FixtureUA/1", panelBodyAbort.signal)).rejects.toThrow("fixture panel body abort")
    expect(calls).toHaveLength(2)
    expect(calls.every(call => call.init.signal === panelBodyAbort.signal)).toBe(true)
  })
})

test("Elysia 插件用量为面板账号添加签到调度，API key 账号只应用网关规则", async () => {
  const hooks = await ElysiaPlugin({}, {})
  const panelAuth = authOf({
    requestHeaders: { "X-Account": "private" },
    modelApiHeaders: { models: { fixture: { "X-Model": "private" } } },
  })
  await mockFetch(call => {
    expect(call.url.origin).toBe(origin)
    expect(call.headers.get("authorization")).toBe("Bearer access-token")
    expect(call.headers.get("new-api-user")).toBe("42")
    expect(call.headers.has("x-account")).toBe(false)
    expect(call.headers.has("x-model")).toBe(false)
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: { ...profile, quota: 1250000, used_quota: 500000, request_count: 7 } })
    if (call.url.pathname === "/api/user/checkin") return statusReply()
    throw Error(`unexpected ${call.url.pathname}`)
  }, async calls => {
    const reading = await hooks.auth.usage(async () => panelAuth)
    expect(reading.balance).toBe("2.5 火花")
    expect(reading.windows.map(window => window.name)).toEqual(["账户余额", "累计使用", "请求次数", "每日签到", "每日自动签到调度"])
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual(["GET /api/user/self", "GET /api/user/checkin"])
  })

  const gatewayHooks = await ElysiaPlugin({}, {
    apiKeyHeaders: { "sk-model-key": { "X-Key-Route": "key" } },
    modelApiHeaders: { apis: { "GET /api/usage/token/": { "X-Usage-Route": "usage" } } },
  })
  const keyAuth = {
    type: "api", key: "sk-model-key",
    metadata: { sitePreset: "elysia", baseUrl: site.baseUrl, panelBaseUrl: site.panelBaseUrl, requestHeaders: { "X-Account": "account" } },
  }
  await mockFetch(call => {
    expect(call.url.href).toBe("https://elysia.h-e.top/api/usage/token/")
    expect(call.method).toBe("GET")
    expect(call.headers.get("authorization")).toBe("Bearer sk-model-key")
    expect(call.headers.get("x-key-route")).toBe("key")
    expect(call.headers.get("x-account")).toBe("account")
    expect(call.headers.get("x-usage-route")).toBe("usage")
    return Response.json({ code: true, data: { total_used: 500000, total_available: 1000000, unlimited_quota: false } })
  }, async calls => {
    const reading = await gatewayHooks.auth.usage(async () => keyAuth)
    expect(reading.balance).toBe("2 火花")
    expect(reading.windows.map(window => window.name)).toEqual(["密钥额度"])
    expect(calls).toHaveLength(1)
  })

  const prefixHooks = await ElysiaPlugin({}, {
    sites: { elysia: { baseUrl: "https://gateway.example.test/prefix/v1" } },
    modelApiHeaders: { apis: { "GET /prefix/api/usage/token/": { "X-Prefix-Route": "prefix" } } },
  })
  const prefixAuth = {
    type: "api", key: "sk-model-key",
    metadata: { sitePreset: "elysia", baseUrl: "https://gateway.example.test/prefix/v1", panelBaseUrl: "https://gateway.example.test/prefix" },
  }
  await mockFetch(call => {
    expect(call.url.href).toBe("https://gateway.example.test/prefix/api/usage/token/")
    expect(call.headers.get("x-prefix-route")).toBe("prefix")
    return Response.json({ code: true, data: { total_used: 500000, total_available: 1000000, unlimited_quota: false } })
  }, async calls => {
    const reading = await prefixHooks.auth.usage(async () => prefixAuth)
    expect(reading.balance).toBe("2 火花")
    expect(calls).toHaveLength(1)
  })
})

test("Elysia 网页令牌登录把访问令牌、uid 与模型 API key 分开保存", async () => {
  const hooks = await ElysiaPlugin({}, {})
  await mockFetch(call => {
    expect(call.url.origin).toBe(origin)
    expect(call.headers.get("authorization")).toBe("Bearer access-token")
    expect(call.headers.get("new-api-user")).toBe("42")
    expect(call.headers.has("x-model-private")).toBe(false)
    expect(call.init.redirect).toBe("error")
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    if (call.url.pathname === "/api/token/") return Response.json({ success: true, data: { items: [{ id: 7, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }] } })
    if (call.url.pathname === "/api/token/7/key") return Response.json({ success: true, data: { key: "raw-key" } })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const saved = await hooks.auth.methods[2].authorize({
      uid: "42",
      accessToken: "access-token",
      requestHeaders: JSON.stringify({ "X-Model-Private": "private" }),
      modelApiHeaders: JSON.stringify({ models: { "fixture-model": { "X-Model": "one" } } }),
    })
    expect(saved).toMatchObject({
      type: "success", key: "sk-raw-key",
      metadata: {
        sitePreset: "elysia", baseUrl: site.baseUrl, panelBaseUrl: site.panelBaseUrl,
        email: "fixture@example.test", username: "linuxdo-user", uid: "42", userId: 42,
        panelToken: "access-token",
        requestHeaders: { "x-model-private": "private" },
        modelApiHeaders: { models: { "fixture-model": { "x-model": "one" } } },
      },
    })
    expect(saved.access).toBeUndefined()
    expect(saved.refresh).toBeUndefined()
    expect(saved.metadata.refreshToken).toBeUndefined()
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/user/self", "GET /api/token/", "POST /api/token/7/key",
    ])
  })
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return Response.json({ success: true, data: profile })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const saved = await hooks.auth.methods[2].authorize({ uid: "42", accessToken: "explicit-token", apiKey: "sk-explicit" })
    expect(saved).toMatchObject({ type: "success", key: "sk-explicit", metadata: { uid: "42", panelToken: "explicit-token" } })
    expect(calls).toHaveLength(1)
  })
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect(await hooks.auth.methods[2].authorize({ accessToken: "access-token" }))
      .toEqual({ type: "failed", error: "缺少有效的 Elysia 用户 ID" })
    expect(await hooks.auth.methods[2].authorize({ uid: "abc", accessToken: "access-token" }))
      .toEqual({ type: "failed", error: "缺少有效的 Elysia 用户 ID" })
    expect(await hooks.auth.methods[2].authorize({ uid: "42" }))
      .toEqual({ type: "failed", error: "缺少 access_token" })
    expect((await hooks.auth.methods[2].authorize({ uid: "42", accessToken: "access-token", requestHeaders: '{"Host":"x"}' })).type)
      .toBe("failed")
    expect(calls).toHaveLength(0)
  })
  await mockFetch(() => Response.json({ success: false, message: "Unauthorized, invalid access token" }), async calls => {
    const failed = await hooks.auth.methods[2].authorize({ uid: "42", accessToken: "expired-token" })
    expect(failed.type).toBe("failed")
    expect(failed.error).toContain("重新通过浏览器使用 LinuxDo 账号登录")
    expect(calls).toHaveLength(1)
  })
})

test("Elysia 插件签到只发送访问令牌与 uid，模型刷新只读取 /v1/models", async () => {
  const hooks = await ElysiaPlugin({}, { modelApiHeaders: { apis: { "GET /v1/models": { "X-Route": "models" } } } })
  const auth = authOf({ requestHeaders: { "X-Account": "private" } })
  await mockFetch(call => {
    expect(call.url.href).toBe(`${panelBase}/api/user/checkin`)
    expect(call.headers.get("authorization")).toBe("Bearer access-token")
    expect(call.headers.get("new-api-user")).toBe("42")
    expect(call.headers.has("x-account")).toBe(false)
    expect(call.headers.has("x-route")).toBe(false)
    return call.method === "POST" ? claimReply() : statusReply()
  }, async calls => {
    const result = await hooks.auth.checkin(async () => auth)
    expect(result).toMatchObject({ outcome: "claimed", credit: 1.5 })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })
  const modelAuth = {
    type: "api", key: "sk-model-key",
    metadata: {
      sitePreset: "elysia", baseUrl: site.baseUrl, panelBaseUrl: site.panelBaseUrl,
      requestHeaders: { "X-Account": "private" },
    },
  }
  await mockFetch(call => {
    expect(call.url.href).toBe("https://elysia.h-e.top/v1/models")
    expect(call.method).toBe("GET")
    expect(call.headers.get("authorization")).toBe("Bearer sk-model-key")
    expect(call.headers.get("x-route")).toBe("models")
    expect(call.headers.get("x-account")).toBe("private")
    return Response.json({ data: [{ id: "fixture-elysia-model", display_name: "Fixture model" }] })
  }, async calls => {
    const models = await hooks.provider.models({ models: {} }, { auth: modelAuth })
    expect(Object.keys(models)).toEqual(["fixture-elysia-model"])
    expect(models["fixture-elysia-model"].api.url).toBe(site.baseUrl)
    expect(calls).toHaveLength(1)
  })
})

test("Elysia 站点绑定变化后拒绝复用旧凭据，不发送请求", async () => {
  const hooks = await ElysiaPlugin({}, { sites: { elysia: { baseUrl: "https://elysia-custom.example.test/v1" } } })
  const auth = authOf()
  const existing = { "existing-model": { id: "existing-model" } }
  await mockFetch(() => { throw Error("绑定变更后不应发送凭据") }, async calls => {
    await expect(hooks.auth.loader(async () => auth)).rejects.toThrow("重新登录")
    expect((await hooks.auth.usage(async () => auth)).error).toContain("重新登录")
    const checkin = await hooks.auth.checkin(async () => auth)
    expect(checkin.outcome).toBe("failed")
    expect(checkin.message).toContain("重新登录")
    expect(await hooks.provider.models({ models: existing }, { auth })).toBe(existing)
    expect(hooks.auth.refresh).toBeUndefined()
    expect(calls).toHaveLength(0)
  })
})

test("Elysia 浏览器登录回调使用指定注册链接，明确提示 LinuxDo，并在成功或失败后关闭会话", () => {
  // Isolate mock.module in a child runtime so browser mocks cannot contaminate
  // the actual CDP tests in the same Bun test process.
  const code = `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    let opened = 0, closed = 0, evaluated = 0, mode = "ok";
    const browser = async (url, options) => {
      assert.equal(url, "https://elysia.h-e.top/sign-up?aff=qNIM");
      assert.equal(options.targetPrefix, "https://elysia.h-e.top/");
      assert.equal(options.sessionKind, "elysia");
      opened++;
      return {
        session: async (timeoutMs) => {
          assert.equal(timeoutMs, 300000);
          if (mode === "empty-null") return null;
          if (mode === "empty-undefined") return undefined;
          if (mode === "empty-object") return {};
          if (mode === "nouid") return { accessToken: "not-a-uid", uid: "not-a-uid" };
          return { accessToken: "42", refreshToken: "", email: undefined, expiresAt: 0, uid: "42", userId: "42" };
        },
        evaluate: async (expression, opts) => {
          evaluated++;
          assert.equal(opts.awaitPromise, true);
          assert.equal(opts.timeout, 15000);
          if (mode === "timeout") throw Error("CDP timed out");
          assert.ok(expression.includes("/api/user/token"));
          assert.ok(expression.includes("New-Api-User"));
          return { ok: true, status: 200, success: true, data: "fixture-access-token" };
        },
        close: async () => { closed++; },
      };
    };
    mock.module("./browser.mjs", () => ({ openBrowserSession: browser }));
    assert.equal((await import("./browser.mjs")).openBrowserSession, browser);
    globalThis.WebSocket = class { constructor() { throw Error("Unexpected live WebSocket"); } };
    globalThis.fetch = async (input, init) => {
      const url = new URL(input?.url ?? String(input));
      assert.equal(url.origin, "https://elysia.h-e.top");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("new-api-user"), "42");
      assert.equal(headers.get("authorization"), "Bearer fixture-access-token");
      assert.equal(headers.get("accept"), "application/json");
      assert.equal(init.redirect, "error");
      if (mode === "fail") {
        return Response.json({ success: false, message: "Unauthorized, not logged in and no access token provided" }, { status: 401 });
      }
      if (url.pathname === "/api/user/self") {
        assert.equal(init.method ?? "GET", "GET");
        return Response.json({ success: true, data: { id: 42, username: "linuxdo-user", email: "fixture@example.test" } });
      }
      if (url.pathname === "/api/token/") {
        assert.equal(init.method ?? "GET", "GET");
        assert.equal(url.searchParams.get("p"), "1");
        assert.equal(url.searchParams.get("size"), "100");
        return Response.json({ success: true, data: { items: [{ id: 7, name: "magpie", status: 1, expired_time: -1, unlimited_quota: true }] } });
      }
      if (url.pathname === "/api/token/7/key") {
        assert.equal(init.method, "POST");
        return Response.json({ success: true, data: { key: "fixture-raw-key" } });
      }
      throw Error("Unexpected request: " + url.pathname);
    };
    const { ElysiaPlugin } = await import("./index.mjs");
    const hooks = await ElysiaPlugin({}, {});
    const start = await hooks.auth.methods[0].authorize();
    assert.equal(start.method, "auto");
    assert.equal(start.opened, true);
    assert.ok(start.instructions.includes("LinuxDo"));
    assert.ok(start.instructions.includes("elysia.h-e.top"));
    const saved = await start.callback();
    assert.equal(saved.type, "success");
    assert.equal(saved.key, "sk-fixture-raw-key");
    assert.equal(saved.access, undefined);
    assert.equal(saved.refresh, undefined);
    assert.equal(saved.metadata.sitePreset, "elysia");
    assert.equal(saved.metadata.baseUrl, "https://elysia.h-e.top/v1");
    assert.equal(saved.metadata.panelBaseUrl, "https://elysia.h-e.top");
    assert.equal(saved.metadata.email, "fixture@example.test");
    assert.equal(saved.metadata.username, "linuxdo-user");
    assert.equal(saved.metadata.uid, "42");
    assert.equal(saved.metadata.userId, 42);
    assert.equal(saved.metadata.panelToken, "fixture-access-token");
    assert.equal(saved.metadata.panelExpiresAt, 0);
    assert.equal(saved.metadata.refreshToken, undefined);
    assert.equal(evaluated, 1);
    assert.equal(opened, 1);
    assert.equal(closed, 1);
    mode = "fail";
    const retry = await hooks.auth.methods[0].authorize();
    const failed = await retry.callback();
    assert.equal(failed.type, "failed");
    assert.ok(failed.error.includes("LinuxDo"));
    assert.equal(opened, 2);
    assert.equal(closed, 2);
    mode = "nouid";
    const before = evaluated;
    const noUid = await hooks.auth.methods[0].authorize();
    const noUidResult = await noUid.callback();
    assert.equal(noUidResult.type, "failed");
    assert.ok(noUidResult.error.includes("用户 ID"));
    assert.equal(evaluated, before);
    assert.equal(opened, 3);
    assert.equal(closed, 3);
    mode = "timeout";
    const timedOut = await hooks.auth.methods[0].authorize();
    const timedOutResult = await timedOut.callback();
    assert.equal(timedOutResult.type, "failed");
    assert.ok(timedOutResult.error.includes("旧访问令牌可能已失效"));
    assert.ok(timedOutResult.error.includes("请重新登录"));
    assert.equal(opened, 4);
    assert.equal(closed, 4);
    for (const emptyMode of ["empty-null", "empty-undefined", "empty-object"]) {
      mode = emptyMode;
      const before = evaluated;
      const openedBefore = opened;
      const closedBefore = closed;
      const empty = await hooks.auth.methods[0].authorize();
      const emptyResult = await empty.callback();
      assert.equal(emptyResult.type, "failed");
      assert.equal(emptyResult.error, "登录超时了，请重新发起登录");
      assert.equal(evaluated, before);
      assert.equal(opened, openedBefore + 1);
      assert.equal(closed, closedBefore + 1);
    }
    console.log("offline-elysia-browser-callback-ok");
  `
  const result = spawnSync(process.execPath, ["-e", code], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, XINGCHI_BROWSER: process.execPath },
    encoding: "utf8", windowsHide: true, timeout: 10000,
  })
  expect(result.error).toBeUndefined()
  expect(result.stderr).toBe("")
  expect(result.status).toBe(0)
  expect(result.stdout.trim()).toBe("offline-elysia-browser-callback-ok")
})
