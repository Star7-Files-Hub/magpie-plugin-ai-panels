import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"
import {
  hollowApiSessionExpression,
  waitForHollowApiBrowserSession,
} from "../browser.mjs"
import {
  HOLLOWAPI_EXPIRED_MESSAGE,
  HOLLOWAPI_QUOTA_PER_UNIT,
  formatHollowApiQuota,
  hollowApiCheckinWindow,
  hollowApiExpired,
  hollowApiRequest,
  hollowApiUsage,
  newHollowApiDeviceId,
  normalizeHollowApiCheckin,
  normalizeHollowApiDeviceId,
  performHollowApiCheckin,
  resolveHollowApiApiKey,
  usageEndpoint,
} from "../hollowapi.mjs"
import { HollowApiPlugin, _internal } from "../index.mjs"
import { SITE_PRESETS, resolveSitePreset } from "../site-presets.mjs"

const origin = "https://hollowapi.cv"
const panelBase = origin
const site = SITE_PRESETS.hollowapi
const profile = { id: 42, username: "hollow-user", email: "fixture@example.test" }
const deviceId = "dev_0123456789abcdef01234567"
const token = "fixture-panel-token"
const apiKey = "fixture-api-key"
const authOf = metadata => ({
  type: "api",
  key: apiKey,
  metadata: {
    sitePreset: "hollowapi",
    baseUrl: site.baseUrl,
    panelBaseUrl: site.panelBaseUrl,
    panelToken: "fixture-panel-token",
    uid: "42",
    deviceId,
    ...metadata,
  },
})
const rewardsData = (overrides = {}) => ({
  current_streak: 2,
  claimed_today: false,
  next_claim_sec: 0,
  next_day: 3,
  ladder: [
    { day: 1, label: "$0.10" },
    { day: 2, label: "$0.20" },
    { day: 3, label: "$0.30" },
  ],
  telegram_linked: true,
  in_tg_channel: true,
  astra: { limit_usd: 5, used_usd: 0.5 },
  ...overrides,
})
const rewardsReply = (data = rewardsData()) => Response.json({ success: true, data })
const claimReply = (data = {}) => Response.json({ success: true, message: "Daily reward claimed!", data })
const profileReply = (data = profile) => Response.json({ success: true, data })
const tokenRow = (overrides = {}) => ({
  id: 7,
  name: "magpie",
  status: 1,
  expired_time: -1,
  unlimited_quota: true,
  remain_quota: 0,
  ...overrides,
})
const listReply = (items, extra = {}) => Response.json({ success: true, data: { items, ...extra } })

async function mockFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const call = {
      url: new URL(input?.url ?? String(input)),
      method: String(init.method ?? input?.method ?? "GET").toUpperCase(),
      headers: new Headers(init.headers ?? input?.headers),
      init,
    }
    calls.push(call)
    return handler(call, calls)
  }
  try {
    return await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

test("HollowAPI 预设注册独立供应商，登录链接精确落点为 https://hollowapi.cv/sign-up?aff=132m", async () => {
  expect(SITE_PRESETS.hollowapi.loginUrl).toBe("https://hollowapi.cv/sign-up?aff=132m")
  expect(resolveSitePreset("hollowapi").loginUrl).toBe("https://hollowapi.cv/sign-up?aff=132m")
  expect(resolveSitePreset("hollowapi")).toMatchObject({
    id: "hollowapi",
    name: "HollowAPI",
    label: "HollowAPI",
    baseUrl: "https://hollowapi.cv/v1",
    panelBaseUrl: "https://hollowapi.cv",
    loginUrl: "https://hollowapi.cv/sign-up?aff=132m",
    panelKind: "hollowapi",
    checkin: "hollowapi",
    lottery: false,
    gatewayCompatibility: false,
  })
  expect(Object.keys(SITE_PRESETS)).toHaveLength(11)
  expect(site.icon).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
  expect(site.icon).not.toBe(SITE_PRESETS.elysia.icon)
  expect(site.icon).not.toBe(SITE_PRESETS.xingchi.icon)

  const hooks = await HollowApiPlugin({}, {})
  const config = {}
  await hooks.config(config)
  expect(config.provider.hollowapi).toMatchObject({
    name: "HollowAPI",
    npm: "@ai-sdk/openai",
    api: "https://hollowapi.cv/v1",
  })
  expect(hooks.auth.provider).toBe("hollowapi")
  expect(hooks.auth.icon).toBe(site.icon)
  expect(hooks.auth.options).toEqual([])
  expect(hooks.auth.refresh).toBeUndefined()
  expect(hooks.auth.refreshLead).toBeUndefined()
  expect(hooks.auth.methods.map(method => method.type)).toEqual(["oauth", "api", "api"])
  expect(hooks.auth.methods[0].label).toBe("HollowAPI 账号 / 浏览器登录（可自动签到）")
  expect(hooks.auth.methods[0].label).not.toContain("LinuxDo")
  expect(hooks.auth.methods[1].label).toBe("HollowAPI API key")
  expect(hooks.auth.methods[2].label).toBe("HollowAPI 网页令牌（可自动签到）")
  expect(hooks.auth.methods[2].prompts.map(prompt => prompt.key)).toEqual([
    "accessToken", "apiKey", "requestHeaders", "modelApiHeaders",
  ])
  expect(hooks.auth.methods[2].prompts[0].message).toContain("/api/user/auth/refresh")
  expect(hooks.auth.methods[2].prompts[0].message).toContain("内存")
  expect(hooks.auth.methods[2].prompts[0].placeholder).toBe("网站返回的 access_token")
  expect(hooks.auth.methods[2].prompts.some(prompt => prompt.key === "uid")).toBe(false)
  expect(hooks.auth.methods[2].prompts.some(prompt => prompt.key === "refreshToken")).toBe(false)
  expect(typeof hooks.auth.checkin).toBe("function")

  expect(resolveSitePreset("hollowapi", { sites: { hollowapi: { baseUrl: "https://gateway.test/v1/" } } })).toMatchObject({
    baseUrl: "https://gateway.test/v1",
    panelBaseUrl: "https://gateway.test",
    loginUrl: "https://gateway.test/login",
  })
  expect(resolveSitePreset("hollowapi", { sites: { hollowapi: { loginUrl: "https://login.test/sign-up?aff=fixture" } } }).loginUrl)
    .toBe("https://login.test/sign-up?aff=fixture")
  expect(() => resolveSitePreset("hollowapi", { sites: { hollowapi: { loginUrl: "https://login.test/sign-up#fragment" } } })).toThrow()
})

test("HollowAPI 额度换算、设备 ID 与过期判断遵循公开页面约定", () => {
  expect(HOLLOWAPI_QUOTA_PER_UNIT).toBe(500000)
  expect(formatHollowApiQuota(0)).toBe("0")
  expect(formatHollowApiQuota(1)).toBe("0.000002")
  expect(formatHollowApiQuota(250000)).toBe("0.5")
  expect(formatHollowApiQuota(500000)).toBe("1")
  expect(formatHollowApiQuota(750000)).toBe("1.5")
  expect(formatHollowApiQuota(1000000)).toBe("2")
  expect(formatHollowApiQuota(123456789)).toBe("246.913578")
  expect(formatHollowApiQuota(-500000)).toBe("-1")
  for (const invalid of [NaN, Infinity, -Infinity, undefined, null, "500000"]) {
    expect(formatHollowApiQuota(invalid)).toBe("0")
  }
  expect(formatHollowApiQuota(1e27)).toBe("2e+21")
  expect(formatHollowApiQuota(5e35)).toBe("1e+30")
  expect(formatHollowApiQuota(7.5e35)).toBe("1.5e+30")

  const generated = newHollowApiDeviceId()
  expect(generated).toMatch(/^dev_[0-9a-f]{24}$/)
  expect(newHollowApiDeviceId()).not.toBe(generated)
  expect(normalizeHollowApiDeviceId(` ${deviceId} `)).toBe(deviceId)
  expect(normalizeHollowApiDeviceId("a".repeat(8))).toBe("a".repeat(8))
  expect(normalizeHollowApiDeviceId("a".repeat(128))).toBe("a".repeat(128))
  for (const invalid of [undefined, null, 42, {}, [], "", "short", "bad id", "bad!id", "a".repeat(129)]) {
    expect(normalizeHollowApiDeviceId(invalid)).toBe("")
  }

  expect(hollowApiExpired({ status: 401 })).toBe(true)
  for (const message of [
    "Unauthorized, invalid access token",
    "not logged in",
    "AUTH_UNAUTHORIZED",
    "AUTH_SESSION_INVALID",
    "AUTH_SESSION_EXPIRED",
    "access token expired",
    "Access token invalid",
  ]) {
    expect(hollowApiExpired({ status: 200, message })).toBe(true)
  }
  for (const code of [
    "AUTH_UNAUTHORIZED",
    "AUTH_SESSION_EXPIRED",
    "AUTH_SESSION_INVALID",
    "TOKEN_EXPIRED",
  ]) {
    expect(hollowApiExpired({ status: 200, code })).toBe(true)
    expect(hollowApiExpired({ status: 200, code, message: "request rejected" })).toBe(true)
  }
  for (const code of ["TURNSTILE_TOKEN_EXPIRED", "REFRESH_TOKEN_EXPIRED"]) {
    expect(hollowApiExpired({ status: 200, code })).toBe(false)
    expect(hollowApiExpired({ status: 200, code, message: "request rejected" })).toBe(false)
    expect(hollowApiExpired({ status: 200, message: code })).toBe(false)
    expect(hollowApiExpired({ status: 200, message: `request failed: ${code}` })).toBe(false)
  }
  for (const code of ["AUTH_UNAUTHORIZED_EXTRA", "AUTH_SESSION_INVALID_EXTRA", "TOKEN_EXPIRED_EXTRA"]) {
    expect(hollowApiExpired({ status: 200, code })).toBe(false)
  }
  expect(hollowApiExpired({ status: 200, code: "RATE_LIMITED", message: "slow down" })).toBe(false)
  expect(hollowApiExpired({ status: 200, message: "Daily rewards disabled" })).toBe(false)
  expect(hollowApiExpired({ status: 500, message: "HTTP 500" })).toBe(false)
  expect(hollowApiExpired(null)).toBe(false)
})

test("HollowAPI 过期识别只匹配独立的 Unauthorized 单词，不误判包含该子串的错误信息", () => {
  for (const message of [
    "NotUnauthorized",
    "UnauthorizedError",
    "XUnauthorizedX",
    "permission NotUnauthorized, keep going",
    "UpstreamUnauthorizedError: request rejected",
  ]) {
    expect(hollowApiExpired({ status: 200, message })).toBe(false)
  }
  for (const message of [
    "Unauthorized",
    "unauthorized",
    "request failed: Unauthorized",
    "Upstream error: (Unauthorized)",
    "Unauthorized.",
  ]) {
    expect(hollowApiExpired({ status: 200, message })).toBe(true)
  }
  expect(hollowApiExpired({ status: 200, message: "not logged in" })).toBe(true)
  expect(hollowApiExpired({ status: 200, code: "AUTH_UNAUTHORIZED" })).toBe(true)
})

test("HollowAPI 面板请求严格校验地址、令牌与设备 ID，并发送 Bearer 与 X-Device-Id（不发 New-Api-User）", async () => {
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    await expect(hollowApiRequest(panelBase, "/api/user/self", { token: "" })).rejects.toThrow("缺少 HollowAPI 访问令牌")
    await expect(hollowApiRequest(panelBase, "/api/user/self", { token: "  " })).rejects.toThrow("缺少 HollowAPI 访问令牌")
    await expect(hollowApiRequest(panelBase, "/api/user/self", { token, deviceId: "bad id" })).rejects.toThrow("HollowAPI 设备 ID 格式无效")
    for (const invalidToken of ["bad\nsecret", "bad\r\nsecret", "bad\x00secret", "bad secret"]) {
      let message = ""
      try { await hollowApiRequest(panelBase, "/api/user/self", { token: invalidToken }) } catch (error) {
        message = String(error?.message ?? error)
      }
      expect(message).toBe("HollowAPI 访问令牌格式无效")
      expect(message).not.toContain("secret")
    }
    for (const base of [
      "http://hollowapi.cv",
      "ftp://hollowapi.cv",
      "https://user:pass@hollowapi.cv",
      "https://hollowapi.cv?x=1",
      "https://hollowapi.cv#x",
    ]) {
      await expect(hollowApiRequest(base, "/api/user/self", { token }))
        .rejects.toThrow("HollowAPI 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
    }
    for (const path of [
      "api/user/self", "//evil.test/api", "/api\\evil", "/../evil", "/api/../evil", "https://evil.test/api",
      "/api/%2e%2e/evil", "/api/%2E%2E/evil", "/api/%2fevil", "/api/%2Fevil", "/api/%5cevil", "/api/%5Cevil",
    ]) {
      await expect(hollowApiRequest(panelBase, path, { token })).rejects.toThrow(TypeError)
    }
    await expect(hollowApiRequest(panelBase, "/api/user/self#x", { token })).rejects.toThrow("HollowAPI 接口必须属于配置的站点")
    const aborted = new AbortController()
    aborted.abort(new Error("stopped"))
    await expect(hollowApiRequest(panelBase, "/api/user/self", { token, signal: aborted.signal })).rejects.toThrow("stopped")
    expect(calls).toHaveLength(0)
  })

  const controller = new AbortController()
  await mockFetch(call => {
    expect(call.url.href).toBe("https://hollowapi.cv/api/user/self")
    expect(call.method).toBe("POST")
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-token")
    expect(call.headers.get("x-device-id")).toBe(deviceId)
    expect(call.headers.has("new-api-user")).toBe(false)
    expect(call.headers.get("user-agent")).toBe("FixtureUA/1")
    expect(call.headers.get("content-type")).toBe("application/json")
    expect(call.init.body).toBe('{"probe":true}')
    expect(call.init.redirect).toBe("error")
    expect(call.init.signal).toBe(controller.signal)
    return Response.json({ success: true, code: "OK", message: "ok", data: { value: 1 } })
  }, async calls => {
    const result = await hollowApiRequest(panelBase, "/api/user/self", {
      token: " fixture-panel-token ",
      deviceId: ` ${deviceId} `,
      method: "POST",
      body: { probe: true },
      ua: "FixtureUA/1",
      signal: controller.signal,
    })
    expect(result).toEqual({ ok: true, status: 200, success: true, code: "OK", data: { value: 1 }, message: "ok" })
    expect(calls).toHaveLength(1)
  })

  await mockFetch(call => {
    expect(call.method).toBe("GET")
    expect(call.headers.has("x-device-id")).toBe(false)
    expect(call.headers.has("content-type")).toBe(false)
    expect(call.headers.has("new-api-user")).toBe(false)
    expect(call.init.body).toBeUndefined()
    expect(call.init.redirect).toBe("error")
    expect(call.init.signal).toBeInstanceOf(AbortSignal)
    return Response.json({ success: false, message: "boom" })
  }, async () => {
    const result = await hollowApiRequest(panelBase, "/api/user/self", { token })
    expect(result).toMatchObject({ ok: false, status: 200, success: false, message: "boom" })
  })

  await mockFetch(() => Response.json({ success: true }), async () => {
    expect(await hollowApiRequest(panelBase, "/api/user/self", { token })).toEqual({
      ok: true, status: 200, success: true, code: undefined, data: undefined, message: "HTTP 200",
    })
  })
  await mockFetch(() => new Response("<html>login</html>", { status: 502 }), async () => {
    expect(await hollowApiRequest(panelBase, "/api/user/self", { token })).toMatchObject({
      ok: false, status: 502, success: undefined, message: "HTTP 502",
    })
  })
  await mockFetch(() => ({
    ok: true,
    status: 200,
    text: async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) },
  }), async () => {
    await expect(hollowApiRequest(panelBase, "/api/user/self", { token })).rejects.toThrow("socket hang up")
  })
})

test("HollowAPI 页面会话表达式只在本站有会话 Cookie 时调用 refresh，并严格解析响应", async () => {
  const expression = hollowApiSessionExpression(origin)
  expect(expression).toContain("/api/user/auth/refresh")
  expect(expression).toContain("new_api_has_session")
  expect(expression).toContain("credentials: \"include\"")

  let fetchCalls = 0
  const neverFetch = async () => { fetchCalls++; throw Error("must not fetch") }
  const sandbox = ({ pageOrigin = origin, cookie = "", storage } = {}) => ({
    location: { origin: pageOrigin },
    document: { cookie },
    window: { localStorage: { getItem: key => storage?.[key] ?? null } },
    fetch: neverFetch,
  })
  expect(await runInNewContext(expression, sandbox({ pageOrigin: "https://evil.test", cookie: "new_api_has_session=1" }))).toBeNull()
  expect(await runInNewContext(expression, sandbox({ cookie: "other=1" }))).toBeNull()
  expect(fetchCalls).toBe(0)

  let seen
  const refreshReply = {
    success: true,
    data: {
      access_token: " fixture-access-token ",
      token_type: "Bearer",
      access_expires_at: 1893456000,
      user: { id: 42, username: " hollow-user ", role: 1, email: " fixture@example.test " },
      session: { sid: "sid-fixture" },
    },
  }
  const result = await runInNewContext(expression, {
    location: { origin },
    document: { cookie: "new_api_has_session=1; hollow_did=ignored_cookie_id" },
    window: { localStorage: { getItem: key => key === "hollow_device_id" ? ` ${deviceId} ` : null } },
    fetch: async (path, init) => {
      seen = { path, init }
      return Response.json(refreshReply)
    },
  })
  expect(seen.path).toBe("/api/user/auth/refresh")
  expect(seen.init).toEqual({
    method: "POST",
    credentials: "include",
    redirect: "error",
    headers: {
      accept: "application/json",
      "Cache-Control": "no-cache, no-store",
      "X-Device-Id": deviceId,
    },
  })
  expect(result).toEqual({
    access: "fixture-access-token",
    refresh: "",
    expiresAt: 1893456000000,
    email: "fixture@example.test",
    uid: "42",
    userId: "42",
    username: "hollow-user",
    deviceId,
  })

  let cookieDevice
  await runInNewContext(expression, {
    location: { origin },
    document: { cookie: "new_api_has_session=1; hollow_did=dev%5Fcookie12345" },
    window: { localStorage: { getItem: () => "bad id" } },
    fetch: async (path, init) => {
      cookieDevice = init.headers["X-Device-Id"]
      return Response.json(refreshReply)
    },
  })
  expect(cookieDevice).toBe("dev_cookie12345")

  let deviceHeaderPresent
  await runInNewContext(expression, {
    location: { origin },
    document: { cookie: "new_api_has_session=1" },
    window: { localStorage: { getItem: () => null } },
    fetch: async (path, init) => {
      deviceHeaderPresent = Object.hasOwn(init.headers, "X-Device-Id")
      return Response.json(refreshReply)
    },
  })
  expect(deviceHeaderPresent).toBe(false)

  const errorResult = await runInNewContext(expression, {
    location: { origin },
    document: { cookie: "new_api_has_session=1" },
    window: { localStorage: { getItem: () => null } },
    fetch: async () => Response.json({
      success: false,
      code: "AUTH_UNAUTHORIZED",
      message: " Unauthorized, invalid access token ",
    }, { status: 401 }),
  })
  expect(errorResult).toEqual({
    hollowApiStatus: 401,
    hollowApiCode: "AUTH_UNAUTHORIZED",
    hollowApiError: "Unauthorized, invalid access token",
  })

  const httpError = await runInNewContext(expression, {
    location: { origin },
    document: { cookie: "new_api_has_session=1" },
    window: { localStorage: { getItem: () => null } },
    fetch: async () => new Response("<html>bad gateway</html>", { status: 502 }),
  })
  expect(httpError).toEqual({ hollowApiStatus: 502, hollowApiCode: "", hollowApiError: "HTTP 502" })

  const validRefreshBody = () => ({
    success: true,
    data: {
      access_token: "fixture-access-token",
      token_type: "Bearer",
      access_expires_at: 1893456000,
      user: { id: 42, username: "hollow-user", role: 1 },
      session: { sid: "sid-fixture" },
    },
  })
  const malformedRefreshBodies = [
    { success: true, data: [] },
    { success: true, data: null },
    (() => { const body = validRefreshBody(); delete body.data.access_token; return body })(),
    (() => { const body = validRefreshBody(); body.data.access_token = ""; return body })(),
    (() => { const body = validRefreshBody(); delete body.data.token_type; return body })(),
    (() => { const body = validRefreshBody(); body.data.token_type = " "; return body })(),
    (() => { const body = validRefreshBody(); body.data.access_expires_at = 0; return body })(),
    (() => { const body = validRefreshBody(); body.data.access_expires_at = "1893456000"; return body })(),
    (() => { const body = validRefreshBody(); body.data.user = null; return body })(),
    (() => { const body = validRefreshBody(); body.data.user.id = 0; return body })(),
    (() => { const body = validRefreshBody(); body.data.user.username = "  "; return body })(),
    (() => { const body = validRefreshBody(); body.data.user.role = Infinity; return body })(),
    (() => { const body = validRefreshBody(); body.data.user.role = "1"; return body })(),
    (() => { const body = validRefreshBody(); delete body.data.session; return body })(),
    (() => { const body = validRefreshBody(); body.data.session.sid = ""; return body })(),
  ]
  for (const body of malformedRefreshBodies) {
    const malformed = await runInNewContext(expression, {
      location: { origin },
      document: { cookie: "new_api_has_session=1" },
      window: { localStorage: { getItem: () => null } },
      fetch: async () => ({ ok: true, status: 200, json: async () => body }),
    })
    expect(malformed).toEqual({ hollowApiStatus: 200, hollowApiCode: "", hollowApiError: "refresh response format invalid" })
  }

  const businessError = await runInNewContext(expression, {
    location: { origin },
    document: { cookie: "new_api_has_session=1" },
    window: { localStorage: { getItem: () => null } },
    fetch: async () => Response.json({ success: false, message: "业务拒绝" }),
  })
  expect(businessError).toEqual({ hollowApiStatus: 200, hollowApiCode: "", hollowApiError: "业务拒绝" })

  const raceError = await runInNewContext(expression, {
    location: { origin },
    document: { cookie: "new_api_has_session=1" },
    window: { localStorage: { getItem: () => null } },
    fetch: async () => Response.json({ success: false, code: "AUTH_REFRESH_RACE", message: " refresh race, retry " }),
  })
  expect(raceError).toEqual({ hollowApiStatus: 200, hollowApiCode: "AUTH_REFRESH_RACE", hollowApiError: "refresh race, retry" })

  let refreshTimeoutMs
  const refreshTimeoutSignal = { fixture: "refresh-timeout-signal" }
  const timedRefresh = await runInNewContext(expression, {
    location: { origin },
    document: { cookie: "new_api_has_session=1" },
    window: { localStorage: { getItem: () => null } },
    AbortSignal: {
      timeout(ms) {
        refreshTimeoutMs = ms
        return refreshTimeoutSignal
      },
    },
    fetch: async (path, init) => {
      expect(init.signal).toBe(refreshTimeoutSignal)
      return Response.json(refreshReply)
    },
  })
  expect(refreshTimeoutMs).toBe(12000)
  expect(timedRefresh).toMatchObject({ userId: "42", uid: "42" })

  const networkError = await runInNewContext(expression, {
    location: { origin },
    document: { cookie: "new_api_has_session=1" },
    window: { localStorage: { getItem: () => null } },
    fetch: async () => { throw Error("network down") },
  })
  expect(networkError).toEqual({ hollowApiStatus: 0, hollowApiCode: "", hollowApiError: "network down" })
})

test("HollowAPI 浏览器会话轮询跨过登录过渡态，区分瞬时与致命 refresh 错误", async () => {
  const rawSession = {
    access: "raw-panel-token",
    refresh: "",
    expiresAt: 1893456000000,
    email: " fixture@example.test ",
    uid: " 42 ",
    userId: "42",
    username: " hollow-user ",
    deviceId,
  }
  let calls = 0
  const found = await waitForHollowApiBrowserSession(async () => {
    calls++
    if (calls === 1) return { hollowApiStatus: 401, hollowApiCode: "AUTH_UNAUTHORIZED", hollowApiError: "Unauthorized" }
    if (calls === 2) return { hollowApiStatus: 409, hollowApiCode: "AUTH_REFRESH_RACE", hollowApiError: "race" }
    if (calls === 3) return { hollowApiStatus: 503, hollowApiCode: "", hollowApiError: "HTTP 503" }
    return rawSession
  }, 1000, { pollMs: 1, fatalGraceMs: 20 })
  expect(calls).toBe(4)
  expect(found).toEqual({
    accessToken: "raw-panel-token",
    refreshToken: "",
    email: "fixture@example.test",
    expiresAt: 1893456000000,
    uid: "42",
    userId: "42",
    username: "hollow-user",
    deviceId,
  })

  let racePolls = 0
  let raceFetchCalls = 0
  const raceSession = await waitForHollowApiBrowserSession(async () => {
    racePolls++
    return runInNewContext(hollowApiSessionExpression(origin), {
      location: { origin },
      document: { cookie: "new_api_has_session=1" },
      window: { localStorage: { getItem: () => null } },
      fetch: async () => {
        raceFetchCalls++
        if (raceFetchCalls <= 2) {
          return Response.json({ success: false, code: "AUTH_REFRESH_RACE", message: "refresh race" })
        }
        return Response.json({
          success: true,
          data: {
            access_token: "race-panel-token",
            token_type: "Bearer",
            access_expires_at: 1893456000,
            user: { id: 42, username: "hollow-user", role: 1 },
            session: { sid: "sid-fixture" },
          },
        })
      },
    })
  }, 1000, { pollMs: 1, fatalGraceMs: 0 })
  expect(racePolls).toBe(3)
  expect(raceFetchCalls).toBe(3)
  expect(raceSession).toMatchObject({ userId: "42", username: "hollow-user", expiresAt: 1893456000000 })

  let minimalCalls = 0
  const minimal = await waitForHollowApiBrowserSession(async () => {
    minimalCalls++
    if (minimalCalls === 1) return { access: "", uid: "0", expiresAt: 0 }
    return { access: "tok", uid: "42", expiresAt: 1, email: "", username: "", deviceId: "bad id" }
  }, 1000, { pollMs: 1 })
  expect(minimal).toEqual({ accessToken: "tok", refreshToken: "", email: undefined, expiresAt: 1, uid: "42", userId: "42" })
  expect(Object.hasOwn(minimal, "username")).toBe(false)
  expect(Object.hasOwn(minimal, "deviceId")).toBe(false)

  let fatalCalls = 0
  await expect(waitForHollowApiBrowserSession(async () => {
    fatalCalls++
    return { hollowApiStatus: 400, hollowApiCode: "", hollowApiError: "invalid device" }
  }, 1000, { pollMs: 1, fatalGraceMs: 0 })).rejects.toThrow("读取 HollowAPI 会话失败：invalid device")
  expect(fatalCalls).toBe(2)

  const resetSequence = [
    { hollowApiStatus: 400, hollowApiCode: "", hollowApiError: "bad request" },
    { hollowApiStatus: 401, hollowApiCode: "", hollowApiError: "try again" },
    { hollowApiStatus: 400, hollowApiCode: "", hollowApiError: "bad request" },
    rawSession,
  ]
  let resetCalls = 0
  const resetFound = await waitForHollowApiBrowserSession(async () => resetSequence[resetCalls++], 1000, {
    pollMs: 1,
    fatalGraceMs: 0,
  })
  expect(resetCalls).toBe(4)
  expect(resetFound.accessToken).toBe("raw-panel-token")

  let cdpFatalCalls = 0
  await expect(waitForHollowApiBrowserSession(async () => {
    cdpFatalCalls++
    throw Object.assign(new Error("cdp fatal"), { fatal: true })
  }, 1000, { pollMs: 1, fatalGraceMs: 0 })).rejects.toThrow("读取 HollowAPI 会话失败：cdp fatal")
  expect(cdpFatalCalls).toBe(2)

  let mixedFatalCalls = 0
  const mixedSequence = [
    () => { throw Object.assign(new Error("cdp fatal"), { fatal: true }) },
    () => { throw new Error("navigation away") },
    () => { throw Object.assign(new Error("cdp fatal"), { fatal: true }) },
    () => rawSession,
  ]
  const mixedFound = await waitForHollowApiBrowserSession(async () => mixedSequence[mixedFatalCalls++](), 1000, {
    pollMs: 1,
    fatalGraceMs: 0,
  })
  expect(mixedFatalCalls).toBe(4)
  expect(mixedFound.accessToken).toBe("raw-panel-token")

  let nonFatalCalls = 0
  expect(await waitForHollowApiBrowserSession(async () => {
    nonFatalCalls++
    throw new Error("navigation away")
  }, 15, { pollMs: 2 })).toBeNull()
  expect(nonFatalCalls).toBeGreaterThan(0)

  let activeCalls = 0
  expect(await waitForHollowApiBrowserSession(async () => {
    activeCalls++
    return rawSession
  }, 1000, { isActive: () => false, pollMs: 1 })).toBeNull()
  expect(activeCalls).toBe(0)

  expect(await waitForHollowApiBrowserSession(async () => ({ access: "tok", uid: "0", expiresAt: 1 }), 12, { pollMs: 2 }))
    .toBeNull()
  await expect(waitForHollowApiBrowserSession(async () => ({
    hollowApiStatus: 400,
    hollowApiCode: "",
    hollowApiError: "persistent fatal",
  }), 15, { pollMs: 3, fatalGraceMs: 10000 })).rejects.toThrow("读取 HollowAPI 会话失败：persistent fatal")
})

test("HollowAPI 密钥解析复用已有可用密钥，优先 magpie、兼容分页与显式 key", async () => {
  let requestIndex = 0
  await mockFetch(call => {
    requestIndex++
    expect(call.url.origin).toBe(origin)
    expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-token")
    expect(call.headers.get("x-device-id")).toBe(deviceId)
    expect(call.headers.has("new-api-user")).toBe(false)
    expect(call.init.redirect).toBe("error")
    if (call.url.pathname === "/api/user/self") {
      expect(call.url.searchParams.get("p")).toBeNull()
      return profileReply()
    }
    if (call.url.pathname === "/api/token/") {
      expect(call.method).toBe("GET")
      expect(call.url.searchParams.get("size")).toBe("100")
      expect(call.headers.has("content-type")).toBe(false)
      if (call.url.searchParams.get("p") === "1") {
        return listReply([
          tokenRow({ id: 1, name: "other" }),
          tokenRow({ id: 2, name: "magpie", status: 2 }),
          tokenRow({ id: 3, name: "magpie", expired_time: 1 }),
          tokenRow({ id: 4, name: "magpie", unlimited_quota: false, remain_quota: 0 }),
        ], { total: 6, page_size: 4 })
      }
      if (call.url.searchParams.get("p") === "2") {
        return listReply([
          tokenRow({ id: 5, name: "other", unlimited_quota: false, remain_quota: 250 }),
          tokenRow({ id: 6, name: "magpie", unlimited_quota: false, remain_quota: 250 }),
        ], { total: 6, page_size: 4 })
      }
      throw Error(`unexpected page ${call.url.href}`)
    }
    if (call.url.pathname === "/api/token/6/key") {
      expect(call.method).toBe("POST")
      expect(call.headers.has("content-type")).toBe(false)
      expect(call.init.body).toBeUndefined()
      return Response.json({ success: true, data: "sk-already-prefixed" })
    }
    throw Error(`unexpected request ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const result = await resolveHollowApiApiKey(panelBase, " fixture-panel-token ", "FixtureUA/1", undefined, undefined, deviceId)
    expect(result).toEqual({ key: "sk-already-prefixed", profile, deviceId })
    expect(calls.map(call => `${call.method} ${call.url.pathname}${call.url.search}`)).toEqual([
      "GET /api/user/self",
      "GET /api/token/?p=1&size=100",
      "GET /api/token/?p=2&size=100",
      "POST /api/token/6/key",
    ])
    expect(requestIndex).toBe(4)
  })

  await mockFetch(call => {
    expect(call.url.pathname).toBe("/api/user/self")
    return Response.json({ success: true, data: { id: "user_abc", display_name: "Display User" } })
  }, async calls => {
    const result = await resolveHollowApiApiKey(
      panelBase,
      "fixture-panel-token",
      undefined,
      "  fixture-explicit-key  ",
    )
    expect(result.key).toBe("fixture-explicit-key")
    expect(result.profile).toEqual({ id: "user_abc", display_name: "Display User" })
    expect(result.deviceId).toMatch(/^dev_[0-9a-f]{24}$/)
    expect(calls).toHaveLength(1)
    expect(calls[0].headers.get("x-device-id")).toBe(result.deviceId)
  })

  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    await expect(resolveHollowApiApiKey(panelBase, "", undefined, "explicit")).rejects.toThrow("缺少 HollowAPI 访问令牌")
    await expect(resolveHollowApiApiKey(panelBase, "panel-token", undefined, "explicit", undefined, "bad id"))
      .rejects.toThrow("HollowAPI 设备 ID 格式无效")
    for (const invalidToken of ["bad\nsecret", "bad\r\nsecret", "panel token"]) {
      let message = ""
      try { await resolveHollowApiApiKey(panelBase, invalidToken, undefined, "explicit") } catch (error) {
        message = String(error?.message ?? error)
      }
      expect(message).toBe("HollowAPI 访问令牌格式无效")
      expect(message).not.toContain("secret")
    }
    expect(calls).toHaveLength(0)
  })
  await mockFetch(() => profileReply(), async calls => {
    await expect(resolveHollowApiApiKey(panelBase, "panel-token", undefined, "   "))
      .rejects.toThrow("HollowAPI API key 不能为空")
    for (const invalidKey of ["bad\nsecret", "bad\r\nsecret", "bad secret"]) {
      let message = ""
      try { await resolveHollowApiApiKey(panelBase, "panel-token", undefined, invalidKey) } catch (error) {
        message = String(error?.message ?? error)
      }
      expect(message).toBe("HollowAPI API key 格式无效")
      expect(message).not.toContain("secret")
    }
    expect(calls).toHaveLength(4)
  })
})

test("HollowAPI 密钥缺失时创建 magpie 密钥，重新读取确认后才取 key", async () => {
  const script = []
  await mockFetch(call => {
    const key = `${call.method} ${call.url.pathname}`
    script.push({ key, search: call.url.search, headers: call.headers, init: call.init })
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      const recheck = script.filter(item => item.key === "GET /api/token/").length > 1
      if (recheck) {
        expect(call.url.searchParams.get("p")).toBe("1")
        expect(call.url.searchParams.get("size")).toBe("100")
        return listReply([tokenRow({ id: 9, name: "magpie" })])
      }
      return listReply([], { total: 0 })
    }
    if (call.url.pathname === "/api/token/" && call.method === "POST") return Response.json({ success: true, data: {} })
    if (call.url.pathname === "/api/token/9/key" && call.method === "POST") {
      return Response.json({ success: true, data: { key: "fixture-created-key" } })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const result = await resolveHollowApiApiKey(panelBase, "fixture-panel-token", "FixtureUA/1")
    expect(result.key).toBe("sk-fixture-created-key")
    expect(result.profile).toEqual(profile)
    expect(result.deviceId).toMatch(/^dev_[0-9a-f]{24}$/)
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/user/self",
      "GET /api/token/",
      "POST /api/token/",
      "GET /api/token/",
      "POST /api/token/9/key",
    ])
    const create = calls[2]
    expect(create.headers.get("content-type")).toBe("application/json")
    expect(create.headers.get("x-device-id")).toBe(result.deviceId)
    expect(create.headers.has("new-api-user")).toBe(false)
    expect(create.init.redirect).toBe("error")
    expect(JSON.parse(create.init.body)).toEqual({
      name: "magpie",
      remain_quota: 0,
      expired_time: -1,
      unlimited_quota: true,
      model_limits_enabled: false,
      model_limits: "",
      allow_ips: "",
      group: "",
      cross_group_retry: false,
    })
    for (const call of calls) {
      expect(call.headers.get("x-device-id")).toBe(result.deviceId)
      expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-token")
      expect(call.headers.has("new-api-user")).toBe(false)
    }
    expect(calls[1].url.searchParams.get("p")).toBe("1")
    expect(calls[1].url.searchParams.get("size")).toBe("100")
    expect(calls[3].url.searchParams.get("p")).toBe("1")
    expect(calls[3].url.searchParams.get("size")).toBe("100")
    expect(calls[4].init.body).toBeUndefined()
  })

  let missingAfterCreateReads = 0
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      missingAfterCreateReads++
      return listReply(missingAfterCreateReads === 1 ? [] : [tokenRow({ id: 11, name: "other", status: 2 })])
    }
    if (call.url.pathname === "/api/token/" && call.method === "POST") return Response.json({ success: true })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow("HollowAPI 密钥已提交创建但未出现在列表中，请在网站确认后重试登录")
    expect(calls).toHaveLength(4)
  })

  let recheckFormatReads = 0
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/" && call.method === "GET") {
      recheckFormatReads++
      if (recheckFormatReads === 1) return listReply([])
      return Response.json({ success: true, data: { items: "bad" } })
    }
    if (call.url.pathname === "/api/token/" && call.method === "POST") return Response.json({ success: true })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async () => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow("HollowAPI 密钥已创建，但重新读取 API 密钥列表格式异常，请在网站确认后重试登录")
  })
})

test("HollowAPI 密钥解析严格校验响应格式、错误与并发串行", async () => {
  for (const reply of [
    () => Response.json({ success: true, data: {} }),
    () => Response.json({ success: true, data: { id: 0, username: "x" } }),
    () => Response.json({ success: true, data: { id: 42 } }),
    () => Response.json({ success: true, data: { id: 42, username: "   " } }),
  ]) {
    await mockFetch(call => call.url.pathname === "/api/user/self" ? reply() : (() => { throw Error("unexpected list") })(), async () => {
      await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
        .rejects.toThrow("HollowAPI 账号资料格式异常")
    })
  }
  await mockFetch(() => Response.json({ success: false, message: "profile failed" }), async () => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow("读取 HollowAPI 账号失败：profile failed")
  })
  await mockFetch(() => Response.json({ success: false, message: "Unauthorized" }, { status: 401 }), async () => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow(HOLLOWAPI_EXPIRED_MESSAGE)
  })
  await mockFetch(call => call.url.pathname === "/api/user/self" ? profileReply() : Response.json({ success: false, message: "list down" }), async () => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow("读取 HollowAPI API 密钥列表失败：list down")
  })
  for (const data of [
    { items: "bad" },
    {},
  ]) {
    await mockFetch(call => call.url.pathname === "/api/user/self" ? profileReply() : Response.json({ success: true, data }), async () => {
      await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
        .rejects.toThrow("HollowAPI API 密钥列表格式异常，未创建新密钥")
    })
  }
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/") {
      if (call.url.searchParams.get("p") === "1") return listReply([tokenRow({ id: 1 })], { total: 4 })
      return listReply([tokenRow({ id: 1 })], { total: 4 })
    }
    throw Error("unexpected create")
  }, async calls => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow("HollowAPI API 密钥列表分页不完整，未创建新密钥")
    const listCalls = calls.filter(call => call.url.pathname === "/api/token/")
    expect(listCalls).toHaveLength(2)
    expect(listCalls.every(call => call.method === "GET")).toBe(true)
    expect(calls.filter(call => call.method === "POST" && call.url.pathname === "/api/token/")).toHaveLength(0)
    expect(calls).toHaveLength(3)
  })
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/") return Response.json({ success: true, data: { items: [], total: 3 } })
    throw Error("unexpected create")
  }, async () => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow("HollowAPI API 密钥列表分页不完整，未创建新密钥")
  })
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/") {
      const page = call.url.searchParams.get("p")
      expect(call.url.searchParams.get("size")).toBe("100")
      if (page === "1") {
        return listReply([
          tokenRow({ id: 1, name: "other" }),
          tokenRow({ id: 2, name: "other" }),
        ], { total: 6, page_size: 2 })
      }
      if (page === "2") {
        return listReply([
          tokenRow({ id: 3, name: "other" }),
          tokenRow({ id: 4, name: "other" }),
        ], { total: 4, page_size: 2 })
      }
      if (page === "3") {
        return listReply([
          tokenRow({ id: 5, name: "other" }),
          tokenRow({ id: 6, name: "magpie" }),
        ], { total: 4, page_size: 2 })
      }
      throw Error(`unexpected page ${page}`)
    }
    if (call.url.pathname === "/api/token/6/key") return Response.json({ success: true, data: "descending-total-key" })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const result = await resolveHollowApiApiKey(panelBase, "fixture-panel-token")
    expect(result.key).toBe("sk-descending-total-key")
    expect(calls.map(call => `${call.method} ${call.url.pathname}${call.url.search}`)).toEqual([
      "GET /api/user/self",
      "GET /api/token/?p=1&size=100",
      "GET /api/token/?p=2&size=100",
      "GET /api/token/?p=3&size=100",
      "POST /api/token/6/key",
    ])
  })
  for (const rawKey of ["", "bad\nsecret", "bad\r\nsecret", "bad secret"]) {
    await mockFetch(call => {
      if (call.url.pathname === "/api/user/self") return profileReply()
      if (call.url.pathname === "/api/token/") return listReply([tokenRow()])
      if (call.url.pathname === "/api/token/7/key") return Response.json({ success: true, data: { key: rawKey } })
      throw Error("unexpected")
    }, async () => {
      let message = ""
      try { await resolveHollowApiApiKey(panelBase, "fixture-panel-token") } catch (error) {
        message = String(error?.message ?? error)
      }
      expect(message).toBe("HollowAPI 返回的 API key 格式异常")
      expect(message).not.toContain("secret")
    })
  }
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/" && call.method === "GET") return listReply([tokenRow()])
    if (call.url.pathname === "/api/token/7/key") return Response.json({ success: true, data: { key: "  trimmed-raw-key  " } })
    throw Error("unexpected")
  }, async () => {
    const result = await resolveHollowApiApiKey(panelBase, "fixture-panel-token")
    expect(result.key).toBe("sk-trimmed-raw-key")
  })
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/" && call.method === "GET") return listReply([tokenRow()])
    if (call.url.pathname === "/api/token/7/key") return Response.json({ success: true, data: 42 })
    throw Error("unexpected")
  }, async () => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow("HollowAPI 返回的 API key 格式异常")
  })
  let createFailListReads = 0
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/") {
      if (call.method === "GET") {
        createFailListReads++
        return createFailListReads === 1 ? listReply([]) : listReply([tokenRow()])
      }
      return Response.json({ success: false, message: "create failed" })
    }
    throw Error("unexpected")
  }, async () => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow("创建 HollowAPI API 密钥失败：create failed")
  })

  let releaseFirst
  const gate = new Promise(resolve => { releaseFirst = resolve })
  let calls = 0
  await mockFetch(call => {
    calls++
    if (calls === 1) return gate.then(() => profileReply())
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/") return listReply([tokenRow()])
    if (call.url.pathname === "/api/token/7/key") return Response.json({ success: true, data: "raw-key" })
    throw Error(`unexpected ${call.url.pathname}`)
  }, async () => {
    const first = resolveHollowApiApiKey(`${panelBase}/`, " fixture-panel-token ")
    const second = resolveHollowApiApiKey(panelBase, "fixture-panel-token")
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(calls).toBe(1)
    releaseFirst()
    const [a, b] = await Promise.all([first, second])
    expect(a.key).toBe("sk-raw-key")
    expect(b.key).toBe("sk-raw-key")
    expect(calls).toBe(6)
  })

  await mockFetch(call => Response.json({ success: false, message: "first failed" }), async () => {
    await expect(resolveHollowApiApiKey(panelBase, "fixture-panel-token"))
      .rejects.toThrow("读取 HollowAPI 账号失败：first failed")
  })
  await mockFetch(call => {
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/") return listReply([tokenRow()])
    if (call.url.pathname === "/api/token/7/key") return Response.json({ success: true, data: "raw-key" })
    throw Error("unexpected")
  }, async () => {
    expect((await resolveHollowApiApiKey(panelBase, "fixture-panel-token")).key).toBe("sk-raw-key")
  })
})

test("HollowAPI 签到状态规范化与窗口显示", () => {
  const state = normalizeHollowApiCheckin(rewardsData({
    ladder: [
      { day: 1, label: " $0.10 " },
      { day: 2, label: "$0.20" },
      { day: 3, label: " $0.30 " },
    ],
  }))
  expect(state).toMatchObject({
    enabled: true,
    done: false,
    canClaim: true,
    streak: 2,
    nextDay: 3,
    nextClaimSec: 0,
    nextReward: "$0.30",
    telegramLinked: true,
    inTgChannel: true,
    telegramReady: true,
  })
  expect(state.ladder).toEqual([
    { day: 1, label: "$0.10" },
    { day: 2, label: "$0.20" },
    { day: 3, label: "$0.30" },
  ])
  expect(state.astra).toEqual({ limitUsd: 5, usedUsd: 0.5 })

  const minimal = normalizeHollowApiCheckin({ claimed_today: true, current_streak: 0 })
  expect(minimal).toMatchObject({
    enabled: true,
    done: true,
    canClaim: false,
    streak: 0,
    nextDay: 1,
    ladder: [],
    telegramLinked: false,
    inTgChannel: false,
    telegramReady: false,
  })
  expect(minimal.nextClaimSec).toBeUndefined()
  expect(minimal.nextReward).toBeUndefined()
  expect(Object.hasOwn(minimal, "astra")).toBe(false)

  const stringy = normalizeHollowApiCheckin({
    claimed_today: false,
    current_streak: "2",
    next_day: "3",
    next_claim_sec: "45",
    ladder: [{ day: "3", label: "bonus" }],
    astra: { limit_usd: "5", used_usd: "0.5" },
  })
  expect(stringy).toMatchObject({ streak: 2, nextDay: 3, nextClaimSec: 45, nextReward: "bonus" })
  expect(stringy.astra).toEqual({ limitUsd: 5, usedUsd: 0.5 })

  const disabled = normalizeHollowApiCheckin(rewardsData({ enabled: false, claimed_today: true }))
  expect(disabled).toEqual({
    enabled: false, done: false, canClaim: false, streak: undefined,
    nextDay: undefined, nextClaimSec: undefined, ladder: [], nextReward: undefined,
    telegramLinked: false, inTgChannel: false, telegramReady: false,
  })
  expect(normalizeHollowApiCheckin({ enabled: false })).toEqual(disabled)
  expect(normalizeHollowApiCheckin({ enabled: false, claimed_today: "broken", current_streak: "broken" })).toEqual(disabled)
  expect(normalizeHollowApiCheckin({ claimed_today: false, current_streak: 0, astra: {} }).astra).toBeUndefined()
  expect(normalizeHollowApiCheckin({ claimed_today: false, current_streak: 0, astra: { limit_usd: null } }).astra).toBeUndefined()

  for (const invalid of [
    null, undefined, [], "x", {},
    { ...rewardsData(), claimed_today: undefined },
    { ...rewardsData(), claimed_today: "false" },
    { ...rewardsData(), enabled: "true" },
    { ...rewardsData(), current_streak: -1 },
    { ...rewardsData(), current_streak: 1.5 },
    { ...rewardsData(), current_streak: "x" },
    { ...rewardsData(), next_day: 0 },
    { ...rewardsData(), next_day: 1.2 },
    { ...rewardsData(), next_day: "x" },
    { ...rewardsData(), next_claim_sec: -1 },
    { ...rewardsData(), next_claim_sec: "x" },
    { ...rewardsData(), ladder: {} },
    { ...rewardsData(), ladder: [null] },
    { ...rewardsData(), ladder: [{ day: 0, label: "x" }] },
    { ...rewardsData(), ladder: [{ day: 1, label: "  " }] },
    { ...rewardsData(), telegram_linked: "yes" },
    { ...rewardsData(), in_tg_channel: 1 },
    { ...rewardsData(), astra: [] },
    { ...rewardsData(), astra: { limit_usd: -1 } },
    { ...rewardsData(), astra: { used_usd: "x" } },
  ]) {
    expect(normalizeHollowApiCheckin(invalid)).toBeNull()
  }

  expect(hollowApiCheckinWindow(null)).toBeNull()
  for (const disabledData of [
    { enabled: false, claimed_today: false, current_streak: 0 },
    { enabled: false },
  ]) {
    const disabledWindow = hollowApiCheckinWindow(disabledData)
    expect(disabledWindow).toMatchObject({ name: "每日签到", display: "当前未开放", aside: true })
    expect(Date.parse(disabledWindow.resetsAt)).toBeGreaterThan(Date.now())
  }

  const claimedWindow = hollowApiCheckinWindow(rewardsData({
    claimed_today: true, current_streak: 4, next_claim_sec: 3600,
  }))
  expect(claimedWindow).toMatchObject({
    name: "每日签到", display: "今日已签到 · 连续 4 天", aside: true,
  })
  const delta = Date.parse(claimedWindow.resetsAt) - Date.now()
  expect(delta).toBeGreaterThan(3590000)
  expect(delta).toBeLessThanOrEqual(3601000)

  for (const nextClaimSec of [0, 1e14, 7 * 86400 + 1, Number.MAX_SAFE_INTEGER]) {
    const fallbackWindow = hollowApiCheckinWindow({
      claimed_today: true, current_streak: 1, next_claim_sec: nextClaimSec,
    })
    const fallback = new Date(fallbackWindow.resetsAt)
    expect(Number.isNaN(fallback.getTime())).toBe(false)
    expect([fallback.getUTCHours(), fallback.getUTCMinutes(), fallback.getUTCSeconds(), fallback.getUTCMilliseconds()])
      .toEqual([0, 0, 0, 0])
    expect(fallback.getTime()).toBeGreaterThan(Date.now())
  }
  const maxCountdownWindow = hollowApiCheckinWindow({
    claimed_today: true, current_streak: 1, next_claim_sec: 7 * 86400,
  })
  const maxCountdownDelta = Date.parse(maxCountdownWindow.resetsAt) - Date.now()
  expect(maxCountdownDelta).toBeGreaterThan(7 * 86400 * 1000 - 5000)
  expect(maxCountdownDelta).toBeLessThanOrEqual(7 * 86400 * 1000)

  const midnightWindow = hollowApiCheckinWindow({ claimed_today: true, current_streak: 1 })
  const midnight = new Date(midnightWindow.resetsAt)
  expect([midnight.getUTCHours(), midnight.getUTCMinutes(), midnight.getUTCSeconds(), midnight.getUTCMilliseconds()])
    .toEqual([0, 0, 0, 0])
  expect(midnight.getTime()).toBeGreaterThan(Date.now())

  expect(hollowApiCheckinWindow(rewardsData({ next_day: 3 })).display).toBe("今日可签到 · 第 3 天（$0.30）")
  expect(hollowApiCheckinWindow(rewardsData({ next_day: 2, telegram_linked: true, in_tg_channel: false })).display)
    .toBe("今日可签到 · 第 2 天（$0.20） · 需绑定 Telegram 并加入 @Hollowapi")
  expect(hollowApiCheckinWindow({
    claimed_today: false, current_streak: 0, next_day: 3, ladder: [],
    telegram_linked: true, in_tg_channel: true,
  }).display).toBe("今日可签到 · 第 3 天")
})

test("HollowAPI 签到成功、已签到、停用与状态读取重试", async () => {
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect(await performHollowApiCheckin({ site, token: "  ", deviceId, ua: "FixtureUA/1" }))
      .toEqual({ outcome: "ineligible", message: "该账号没有 HollowAPI 访问令牌，请使用浏览器登录或填写网页令牌" })
    expect(calls).toHaveLength(0)
  })

  await mockFetch(call => {
    expect(call.url.href).toBe(`${panelBase}${call.method === "POST" ? "/api/user/daily-rewards/claim" : "/api/user/daily-rewards"}`)
    expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-token")
    expect(call.headers.get("x-device-id")).toBe(deviceId)
    expect(call.headers.has("new-api-user")).toBe(false)
    expect(call.headers.has("content-type")).toBe(false)
    expect(call.init.body).toBeUndefined()
    expect(call.init.redirect).toBe("error")
    return call.method === "POST" ? claimReply() : rewardsReply()
  }, async calls => {
    const result = await performHollowApiCheckin({ site, token: " fixture-panel-token ", deviceId, ua: "FixtureUA/1" })
    expect(result).toEqual({
      outcome: "claimed", day: 3, reward: "$0.30", message: "HollowAPI 签到成功 · 第 3 天（$0.30）",
    })
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/user/daily-rewards",
      "POST /api/user/daily-rewards/claim",
    ])
  })

  let generatedIds = []
  await mockFetch(call => {
    generatedIds.push(call.headers.get("x-device-id"))
    if (call.method === "GET") return rewardsReply({ claimed_today: false, current_streak: 0 })
    return claimReply()
  }, async () => {
    const result = await performHollowApiCheckin({ site, token: "panel-token", deviceId: "bad id!", ua: "FixtureUA/1" })
    expect(result).toEqual({ outcome: "claimed", day: 1, message: "HollowAPI 签到成功 · 第 1 天" })
    expect(Object.hasOwn(result, "reward")).toBe(false)
    expect(generatedIds).toHaveLength(2)
    expect(generatedIds[0]).toMatch(/^dev_[0-9a-f]{24}$/)
    expect(generatedIds[1]).toBe(generatedIds[0])
  })

  let attempts = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      attempts++
      if (attempts === 1) throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })
      return rewardsReply()
    }
    return claimReply()
  }, async calls => {
    const result = await performHollowApiCheckin({ site, token: "panel-token", deviceId, ua: "FixtureUA/1" })
    expect(result.outcome).toBe("claimed")
    expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST"])
    expect(calls.every(call => call.headers.get("x-device-id") === deviceId)).toBe(true)
  })

  await mockFetch(() => {
    attempts = 0
    throw Object.assign(new Error("timed out"), { name: "TimeoutError" })
  }, async calls => {
    const result = await performHollowApiCheckin({ site, token: "panel-token", deviceId, ua: "FixtureUA/1" })
    expect(result).toEqual({ outcome: "failed", message: "读取 HollowAPI 签到状态失败：timed out" })
    expect(calls).toHaveLength(1)
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual(["GET /api/user/daily-rewards"])
  })

  await mockFetch(() => {
    throw Object.assign(new Error("aborted"), { name: "AbortError" })
  }, async calls => {
    const result = await performHollowApiCheckin({ site, token: "panel-token", deviceId, ua: "FixtureUA/1" })
    expect(result).toEqual({ outcome: "failed", message: "读取 HollowAPI 签到状态失败：aborted" })
    expect(calls).toHaveLength(1)
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual(["GET /api/user/daily-rewards"])
  })

  await mockFetch(() => {
    throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })
  }, async calls => {
    const result = await performHollowApiCheckin({ site, token: "panel-token", deviceId, ua: "FixtureUA/1" })
    expect(result).toEqual({ outcome: "failed", message: "读取 HollowAPI 签到状态失败：ECONNRESET: socket hang up" })
    expect(calls).toHaveLength(2)
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/user/daily-rewards",
      "GET /api/user/daily-rewards",
    ])
  })

  await mockFetch(() => Response.json({
    success: false, code: "AUTH_UNAUTHORIZED", message: "Unauthorized, invalid access token",
  }, { status: 401 }), async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
      .toEqual({ outcome: "failed", message: HOLLOWAPI_EXPIRED_MESSAGE })
    expect(calls).toHaveLength(1)
  })

  await mockFetch(() => Response.json({ success: false, message: "check-in feature is not enabled" }), async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
      .toEqual({ outcome: "inactive", message: "HollowAPI 当前未开放每日签到" })
    expect(calls).toHaveLength(1)
  })
  await mockFetch(() => Response.json({ success: false, message: "boom" }), async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
      .toEqual({ outcome: "failed", message: "读取 HollowAPI 签到状态失败：boom" })
    expect(calls).toHaveLength(1)
  })
  await mockFetch(() => Response.json({ success: true, data: {} }), async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
      .toEqual({ outcome: "failed", message: "HollowAPI 签到状态格式异常，未执行领取" })
    expect(calls).toHaveLength(1)
  })
  for (const disabledData of [rewardsData({ enabled: false }), { enabled: false }]) {
    await mockFetch(() => rewardsReply(disabledData), async calls => {
      expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
        .toEqual({ outcome: "inactive", message: "HollowAPI 当前未开放每日签到" })
      expect(calls).toHaveLength(1)
      expect(calls[0].method).toBe("GET")
    })
  }
  await mockFetch(() => rewardsReply(rewardsData({ claimed_today: true, current_streak: 4 })), async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
      .toEqual({ outcome: "done", streak: 4, message: "HollowAPI 今天已经签到" })
    expect(calls).toHaveLength(1)
  })
})

test("HollowAPI 签到领取的已领取、停用、Turnstile 与 Telegram 分支", async () => {
  for (const [claim, expected] of [
    [
      { success: false, message: "Already claimed today" },
      { outcome: "done", streak: 3, message: "HollowAPI 今天已经签到" },
    ],
    [
      { success: false, message: "今日已签到" },
      { outcome: "done", streak: 3, message: "HollowAPI 今天已经签到" },
    ],
    [
      { success: false, message: "Daily rewards disabled" },
      { outcome: "inactive", message: "HollowAPI 当前未开放每日签到" },
    ],
    [
      { success: false, message: "Turnstile verification required" },
      { outcome: "failed", message: "HollowAPI 要求完成 Turnstile 人机验证，插件不会绕过验证码，请在网站手动签到" },
    ],
    [
      { success: false, message: "Please join Telegram channel first" },
      { outcome: "failed", message: "HollowAPI 签到失败：Please join Telegram channel first（请先在网站绑定 Telegram 并加入 @Hollowapi）" },
    ],
  ]) {
    await mockFetch(call => call.method === "POST" ? Response.json(claim) : rewardsReply(), async calls => {
      expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId })).toEqual(expected)
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    })
  }
  await mockFetch(call => call.method === "POST"
    ? Response.json({ success: false, code: "AUTH_UNAUTHORIZED", message: "Unauthorized" }, { status: 401 })
    : rewardsReply(), async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
      .toEqual({ outcome: "failed", message: HOLLOWAPI_EXPIRED_MESSAGE })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })
})

test("HollowAPI 签到结果有歧义时只复查 GET，绝不重复发送领取请求", async () => {
  let ambiguousReads = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      ambiguousReads++
      return ambiguousReads === 1 ? rewardsReply() : rewardsReply(rewardsData({ claimed_today: true, current_streak: 3 }))
    }
    return Response.json({ success: false, message: "internal error" })
  }, async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
      .toEqual({ outcome: "done", streak: 3, message: "HollowAPI 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  const followUpCases = [
    [() => rewardsReply(), { outcome: "failed", message: "HollowAPI 签到失败：internal error；未重复发送领取请求" }],
    [() => rewardsReply(rewardsData({ claimed_today: true })), { outcome: "done", streak: 2, message: "HollowAPI 今天已经签到" }],
    [() => Response.json({ success: false, message: "after boom" }), { outcome: "failed", message: "HollowAPI 签到失败：internal error；未重复发送领取请求" }],
    [() => Response.json({ success: true, data: {} }), { outcome: "failed", message: "HollowAPI 签到失败：internal error；未重复发送领取请求" }],
  ]
  for (const [followUp, expected] of followUpCases) {
    let followUpReads = 0
    await mockFetch(call => {
      if (call.method === "GET") {
        followUpReads++
        return followUpReads === 1 ? rewardsReply() : followUp()
      }
      return Response.json({ success: false, message: "internal error" })
    }, async calls => {
      expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId })).toEqual(expected)
      expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
      expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
    })
  }

  let ambiguousExpiredReads = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      ambiguousExpiredReads++
      return ambiguousExpiredReads === 1 ? rewardsReply() : Response.json({ success: false, code: "AUTH_UNAUTHORIZED", message: "Unauthorized" }, { status: 401 })
    }
    return Response.json({ success: false, message: "internal error" })
  }, async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
      .toEqual({ outcome: "failed", message: HOLLOWAPI_EXPIRED_MESSAGE })
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
})

test("HollowAPI 签到领取连接异常后只复查确认，不重复 POST", async () => {
  await mockFetch(call => {
    if (call.method === "GET") return rewardsReply()
    throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })
  }, async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId })).toEqual({
      outcome: "failed",
      message: "HollowAPI 领取连接中断：ECONNRESET: socket hang up；领取结果尚未确认，未重复发送领取请求",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  await mockFetch(call => {
    if (call.method === "GET") return rewardsReply()
    throw Error("network down")
  }, async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId })).toEqual({
      outcome: "failed",
      message: "HollowAPI 领取请求异常：network down；领取结果尚未确认，未重复发送领取请求",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  let interruptedDoneReads = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      interruptedDoneReads++
      return interruptedDoneReads === 1 ? rewardsReply() : rewardsReply(rewardsData({ claimed_today: true, current_streak: 5 }))
    }
    throw Error("network down")
  }, async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId }))
      .toEqual({ outcome: "done", streak: 5, message: "HollowAPI 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })

  let afterNetworkReads = 0
  await mockFetch(call => {
    if (call.method === "POST") throw Error("network down")
    afterNetworkReads++
    if (afterNetworkReads === 1) return rewardsReply()
    throw Error("after network down")
  }, async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId })).toEqual({
      outcome: "failed",
      message: "HollowAPI 签到结果尚未确认；复查签到状态失败：after network down；未重复发送领取请求",
    })
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })

  await mockFetch(call => {
    if (call.method === "GET") return rewardsReply()
    throw Object.assign(new Error("timed out"), { name: "TimeoutError" })
  }, async () => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId })).toEqual({
      outcome: "failed",
      message: "HollowAPI 领取请求异常：timed out；领取结果尚未确认，未重复发送领取请求",
    })
  })

  const aborted = new AbortController()
  aborted.abort(new Error("stopped"))
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect(await performHollowApiCheckin({ site, token: "panel-token", deviceId, signal: aborted.signal }))
      .toEqual({ outcome: "failed", message: "HollowAPI 签到请求失败：stopped" })
    expect(calls).toHaveLength(0)
  })
})

test("HollowAPI 面板用量读取余额、累计使用、请求次数与签到窗口", async () => {
  const auth = authOf()
  const controller = new AbortController()
  await mockFetch(call => {
    expect(call.url.origin).toBe(origin)
    expect(call.method).toBe("GET")
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-token")
    expect(call.headers.get("x-device-id")).toBe(deviceId)
    expect(call.headers.has("new-api-user")).toBe(false)
    expect(call.headers.get("user-agent")).toBe("FixtureUA/1")
    expect(call.init.redirect).toBe("error")
    expect(call.init.signal).toBe(controller.signal)
    if (call.url.pathname === "/api/user/self") {
      return Response.json({ success: true, data: { ...profile, quota: 1250000, used_quota: 500000, request_count: 7 } })
    }
    if (call.url.pathname === "/api/user/daily-rewards") return rewardsReply()
    throw Error(`unexpected ${call.url.pathname}`)
  }, async calls => {
    const reading = await hollowApiUsage(site, auth, "FixtureUA/1", controller.signal)
    expect(reading.balance).toBe("2.5 USD")
    expect(reading.error).toBeUndefined()
    expect(reading.windows.map(window => window.name)).toEqual(["账户余额", "累计使用", "请求次数", "每日签到"])
    expect(reading.windows[0]).toEqual({ name: "账户余额", display: "2.5 USD", aside: true })
    expect(reading.windows[1]).toEqual({ name: "累计使用", display: "1 USD", aside: true })
    expect(reading.windows[2]).toEqual({ name: "请求次数", display: "7 次", aside: true })
    expect(reading.windows[3]).toMatchObject({ name: "每日签到", display: "今日可签到 · 第 3 天（$0.30）", aside: true })
    expect(calls.map(call => `GET ${call.url.pathname}`).sort()).toEqual([
      "GET /api/user/daily-rewards", "GET /api/user/self",
    ])
  })

  await mockFetch(call => call.url.pathname === "/api/user/self"
    ? Response.json({ success: true, data: { ...profile, quota: 500000 } })
    : rewardsReply(), async () => {
    const reading = await hollowApiUsage(site, auth, "FixtureUA/1")
    expect(reading.balance).toBe("1 USD")
    expect(reading.windows.map(window => window.name)).toEqual(["账户余额", "每日签到"])
  })

  const fallbackCases = [
    [
      () => Response.json({ success: false, message: "Unauthorized" }, { status: 401 }),
      HOLLOWAPI_EXPIRED_MESSAGE,
    ],
    [
      () => Response.json({ success: false, message: "profile failed" }),
      "读取 HollowAPI 余额失败：profile failed",
    ],
    [
      () => Response.json({ success: true, data: {} }),
      "读取 HollowAPI 余额失败：HTTP 200",
    ],
    [
      () => { throw Error("profile network down") },
      "读取 HollowAPI 余额失败：请求失败",
    ],
    [
      () => ({
        ok: true,
        status: 200,
        text: async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) },
      }),
      "读取 HollowAPI 余额失败：请求失败",
    ],
  ]
  for (const [profileHandler, expectedError] of fallbackCases) {
    await mockFetch(call => call.url.pathname === "/api/user/self" ? profileHandler() : rewardsReply(), async () => {
      const reading = await hollowApiUsage(site, auth, "FixtureUA/1")
      expect(reading.error).toBe(expectedError)
      expect(reading.balance).toBeUndefined()
      expect(reading.windows).toHaveLength(1)
      expect(reading.windows[0]).toMatchObject({
        name: "每日签到", display: "今日可签到 · 第 3 天（$0.30）", aside: true,
      })
    })
  }

  const checkinFallbackCases = [
    [
      () => Response.json({ success: false, message: "daily rewards disabled" }),
      { name: "每日签到", display: "当前未开放", aside: true },
    ],
    [
      () => Response.json({ success: false, message: "Unauthorized" }, { status: 401 }),
      { name: "每日签到", display: "访问令牌已失效，请重新登录", aside: true },
    ],
    [
      () => Response.json({ success: true, data: {} }),
      { name: "每日签到", display: "签到状态读取失败", aside: true },
    ],
    [
      () => { throw Error("checkin network down") },
      { name: "每日签到", display: "签到状态读取失败", aside: true },
    ],
  ]
  for (const [checkinHandler, expectedWindow] of checkinFallbackCases) {
    await mockFetch(call => call.url.pathname === "/api/user/self"
      ? Response.json({ success: true, data: { ...profile, quota: 500000 } })
      : checkinHandler(), async () => {
      const reading = await hollowApiUsage(site, auth, "FixtureUA/1")
      expect(reading.balance).toBe("1 USD")
      expect(reading.windows).toHaveLength(2)
      expect(reading.windows[1]).toMatchObject(expectedWindow)
    })
  }

  await mockFetch(call => call.url.pathname === "/api/user/self"
    ? Response.json({ success: true, data: { ...profile, quota: 500000 } })
    : rewardsReply(rewardsData({ enabled: false })), async () => {
    const reading = await hollowApiUsage(site, auth, "FixtureUA/1")
    expect(reading.windows[1]).toMatchObject({ name: "每日签到", display: "当前未开放", aside: true })
    expect(Date.parse(reading.windows[1].resetsAt)).toBeGreaterThan(Date.now())
  })

  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect(await hollowApiUsage(site, { type: "api", key: "" }, "FixtureUA/1"))
      .toEqual({ windows: [], error: "没有登录 HollowAPI" })
    expect(calls).toHaveLength(0)
  })
})

test("HollowAPI 密钥用量读取 /api/usage/token/，区分限额与不限额密钥", async () => {
  const apiAuth = { type: "api", key: apiKey, metadata: { sitePreset: "hollowapi", baseUrl: site.baseUrl, panelBaseUrl: site.panelBaseUrl } }
  const controller = new AbortController()
  await mockFetch(call => {
    expect(call.url.href).toBe("https://hollowapi.cv/api/usage/token/")
    expect(call.method).toBe("GET")
    expect(call.headers.get("authorization")).toBe("Bearer fixture-api-key")
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.headers.get("user-agent")).toBe("FixtureUA/1")
    expect(call.headers.get("x-route")).toBe("route-a")
    expect(call.headers.has("new-api-user")).toBe(false)
    expect(call.headers.has("x-device-id")).toBe(false)
    expect(call.init.redirect).toBe("error")
    expect(call.init.signal).toBe(controller.signal)
    return Response.json({ code: true, message: "ok", data: {
      object: "token_usage",
      name: "magpie",
      total_granted: 1500000,
      total_used: 500000,
      total_available: 1000000,
      unlimited_quota: false,
      expires_at: 0,
    } })
  }, async calls => {
    const reading = await hollowApiUsage(site, apiAuth, "FixtureUA/1", controller.signal, {
      "x-route": "route-a",
      authorization: "Bearer attacker-token",
      Authorization: "Bearer attacker-token",
    })
    expect(reading.balance).toBe("2 USD")
    expect(reading.error).toBeUndefined()
    expect(reading.windows).toHaveLength(1)
    expect(reading.windows[0]).toMatchObject({
      name: "密钥额度", amount: 1, limit: 3, unit: "USD",
      display: "已用 1 USD · 剩余 2 USD",
    })
    expect(reading.windows[0].used).toBeCloseTo(100 / 3)
    expect(calls).toHaveLength(1)
  })

  for (const data of [
    { object: "token_usage", total_used: 250000, total_available: 0, unlimited_quota: true },
    { object: "token_usage", total_used: 0, unlimited_quota: true },
  ]) {
    await mockFetch(() => Response.json({ code: true, data }), async () => {
      const reading = await hollowApiUsage(site, apiAuth, "FixtureUA/1")
      expect(reading).toEqual({
        windows: [{ name: "密钥额度", display: `不限额 · 已用 ${formatHollowApiQuota(data.total_used)} USD` }],
      })
      expect(Object.hasOwn(reading, "balance")).toBe(false)
    })
  }

  await mockFetch(call => {
    expect(call.url.href).toBe("https://gateway.example.test/prefix/api/usage/token/")
    expect(call.headers.get("authorization")).toBe("Bearer fixture-api-key")
    return Response.json({ code: true, data: { total_used: 500000, total_available: 1000000, unlimited_quota: false } })
  }, async () => {
    const reading = await hollowApiUsage({ baseUrl: "https://gateway.example.test/prefix/v1" }, apiAuth, "FixtureUA/1")
    expect(reading.balance).toBe("2 USD")
    expect(reading.error).toBeUndefined()
  })

  await mockFetch(call => {
    expect(call.headers.get("authorization")).toBe("Bearer fixture-meta-key")
    return Response.json({ code: true, data: { total_used: 500000, total_available: 1000000, unlimited_quota: false } })
  }, async () => {
    const reading = await hollowApiUsage(site, { type: "api", metadata: { apiKey: "  fixture-meta-key  " } }, "FixtureUA/1")
    expect(reading.balance).toBe("2 USD")
  })

  for (const badKey of ["bad\nsecret", "bad\r\nsecret", "bad\x00secret", "bad secret", "bad\x7fsecret"]) {
    await mockFetch(() => { throw Error("must not fetch") }, async calls => {
      const reading = await hollowApiUsage(site, { type: "api", key: badKey }, "FixtureUA/1")
      expect(reading).toEqual({ windows: [], error: "读取 HollowAPI 密钥用量失败：HollowAPI API key 格式无效" })
      expect(reading.error).not.toContain("secret")
      expect(calls).toHaveLength(0)
    })
  }
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    const reading = await hollowApiUsage(site, apiAuth, "FixtureUA/1", undefined, { "x-test": "bad\nvalue" })
    expect(reading.windows).toEqual([])
    expect(reading.error.startsWith("读取 HollowAPI 密钥用量失败：")).toBe(true)
    expect(calls).toHaveLength(0)
  })

  for (const data of [
    {},
    { total_used: 0, unlimited_quota: false },
    { total_available: 100, unlimited_quota: false },
    { total_used: -1, total_available: 100, unlimited_quota: false },
  ]) {
    await mockFetch(() => Response.json({ code: true, data }), async () => {
      expect(await hollowApiUsage(site, apiAuth, "FixtureUA/1")).toEqual({
        windows: [], error: "HollowAPI 未返回有效的密钥用量",
      })
    })
  }

  for (const [reply, expected] of [
    [() => Response.json({ success: false, message: "bad key" }, { status: 401 }), "读取 HollowAPI 密钥用量失败：bad key"],
    [() => Response.json({ code: false, message: "bad code" }), "读取 HollowAPI 密钥用量失败：bad code"],
    [() => Response.json({ code: true, success: false, message: "bad success" }), "读取 HollowAPI 密钥用量失败：bad success"],
    [() => new Response("<html>error</html>", { status: 502 }), "读取 HollowAPI 密钥用量失败：HTTP 502"],
  ]) {
    await mockFetch(reply, async () => {
      expect(await hollowApiUsage(site, apiAuth, "FixtureUA/1")).toEqual({ windows: [], error: expected })
    })
  }
  await mockFetch(() => { throw Error("network down") }, async () => {
    expect(await hollowApiUsage(site, apiAuth, "FixtureUA/1"))
      .toEqual({ windows: [], error: "读取 HollowAPI 密钥用量失败：network down" })
  })
  await mockFetch(() => ({
    ok: true,
    status: 200,
    text: async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) },
  }), async () => {
    expect(await hollowApiUsage(site, apiAuth, "FixtureUA/1"))
      .toEqual({ windows: [], error: "读取 HollowAPI 密钥用量失败：socket hang up" })
  })

  expect(usageEndpoint("https://hollowapi.cv/v1").href).toBe("https://hollowapi.cv/api/usage/token/")
  expect(usageEndpoint("https://hollowapi.cv/v1/").href).toBe("https://hollowapi.cv/api/usage/token/")
  expect(usageEndpoint("https://gateway.example.test/prefix/v1/").href)
    .toBe("https://gateway.example.test/prefix/api/usage/token/")
  expect(usageEndpoint("https://gateway.example.test/prefix/v1//").href)
    .toBe("https://gateway.example.test/prefix/api/usage/token/")
  expect(usageEndpoint("https://hollowapi.cv/v1//").href)
    .toBe("https://hollowapi.cv/api/usage/token/")
  expect(usageEndpoint("https://gateway.example.test/prefix").href)
    .toBe("https://gateway.example.test/prefix/api/usage/token/")
  for (const base of [
    "http://hollowapi.cv/v1",
    "ftp://hollowapi.cv/v1",
    "https://user:pass@hollowapi.cv/v1",
    "https://hollowapi.cv/v1?x=1",
    "https://hollowapi.cv/v1#x",
  ]) {
    expect(() => usageEndpoint(base))
      .toThrow("HollowAPI 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
  }
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    for (const base of ["http://hollowapi.cv/v1", "https://user:pass@hollowapi.cv/v1", "https://hollowapi.cv/v1#x"]) {
      const reading = await hollowApiUsage({ baseUrl: base }, apiAuth, "FixtureUA/1")
      expect(reading.windows).toEqual([])
      expect(reading.error).toContain("读取 HollowAPI 密钥用量失败：HollowAPI 地址必须是 HTTPS URL")
    }
    expect(calls).toHaveLength(0)
  })
})

test("HollowAPI 用量把调用方 AbortSignal 传入 fetch，并正确处理中止与响应体中断", async () => {
  const apiAuth = { type: "api", key: apiKey }
  const panelAuth = authOf()
  const preAborted = new AbortController()
  preAborted.abort(new Error("fixture usage pre-aborted"))
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    await expect(hollowApiUsage(site, panelAuth, "FixtureUA/1", preAborted.signal)).rejects.toThrow("fixture usage pre-aborted")
    await expect(hollowApiUsage(site, apiAuth, "FixtureUA/1", preAborted.signal)).rejects.toThrow("fixture usage pre-aborted")
    expect(calls).toHaveLength(0)
  })

  const panelAbort = new AbortController()
  const panelReason = new Error("fixture panel usage abort")
  await mockFetch(call => {
    expect(call.init.signal).toBe(panelAbort.signal)
    if (call.url.pathname === "/api/user/self") {
      queueMicrotask(() => panelAbort.abort(panelReason))
      return new Promise((_, reject) => panelAbort.signal.addEventListener("abort", () => reject(panelReason), { once: true }))
    }
    return new Promise((_, reject) => panelAbort.signal.addEventListener("abort", () => reject(panelReason), { once: true }))
  }, async calls => {
    await expect(hollowApiUsage(site, panelAuth, "FixtureUA/1", panelAbort.signal)).rejects.toThrow("fixture panel usage abort")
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
    await expect(hollowApiUsage(site, apiAuth, "FixtureUA/1", keyAbort.signal)).rejects.toThrow("fixture key usage abort")
    expect(calls).toHaveLength(1)
  })

  const bodyAbort = new AbortController()
  const bodyReason = new Error("fixture key body abort")
  await mockFetch(() => ({
    ok: true,
    status: 200,
    text: async () => {
      bodyAbort.abort(bodyReason)
      throw bodyReason
    },
  }), async calls => {
    await expect(hollowApiUsage(site, apiAuth, "FixtureUA/1", bodyAbort.signal)).rejects.toThrow("fixture key body abort")
    expect(calls).toHaveLength(1)
    expect(calls[0].init.signal).toBe(bodyAbort.signal)
  })
})

test("HollowAPI 插件用量为面板账号添加签到调度，API key 账号只应用网关规则", async () => {
  const hooks = await HollowApiPlugin({}, {})
  const panelAuth = authOf({
    requestHeaders: { "X-Account": "private" },
    modelApiHeaders: { models: { fixture: { "X-Model": "private" } } },
  })
  await mockFetch(call => {
    expect(call.url.origin).toBe(origin)
    expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-token")
    expect(call.headers.get("x-device-id")).toBe(deviceId)
    expect(call.headers.has("new-api-user")).toBe(false)
    expect(call.headers.has("x-account")).toBe(false)
    expect(call.headers.has("x-model")).toBe(false)
    if (call.url.pathname === "/api/user/self") {
      return Response.json({ success: true, data: { ...profile, quota: 1250000, used_quota: 500000, request_count: 7 } })
    }
    if (call.url.pathname === "/api/user/daily-rewards") return rewardsReply()
    throw Error(`unexpected ${call.url.pathname}`)
  }, async calls => {
    const reading = await hooks.auth.usage(async () => panelAuth)
    expect(reading.balance).toBe("2.5 USD")
    expect(reading.windows.map(window => window.name)).toEqual([
      "账户余额", "累计使用", "请求次数", "每日签到", "每日自动签到调度",
    ])
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/user/self", "GET /api/user/daily-rewards",
    ])
  })

  const originalTimeout = AbortSignal.timeout
  try {
    for (const name of ["TimeoutError", "AbortError"]) {
      AbortSignal.timeout = () => AbortSignal.abort(Object.assign(new Error(`fixture ${name}`), { name }))
      await mockFetch(() => { throw Error("must not fetch") }, async calls => {
        const panelReading = await hooks.auth.usage(async () => panelAuth)
        expect(panelReading.error).toBe("读取 HollowAPI 用量超时，请稍后重试")
        expect(panelReading.balance).toBeUndefined()
        expect(panelReading.windows.map(window => window.name)).toEqual(["每日自动签到调度"])
        const keyReading = await hooks.auth.usage(async () => ({ type: "api", key: apiKey }))
        expect(keyReading).toEqual({ windows: [], error: "读取 HollowAPI 用量超时，请稍后重试" })
        expect(calls).toHaveLength(0)
      })
    }
  } finally {
    AbortSignal.timeout = originalTimeout
  }

  const gatewayHooks = await HollowApiPlugin({}, {
    apiKeyHeaders: { "fixture-api-key": { "X-Key-Route": "key" } },
    modelApiHeaders: { apis: { "GET /api/usage/token/": { "X-Usage-Route": "usage" } } },
  })
  const keyAuth = {
    type: "api",
    key: apiKey,
    metadata: {
      sitePreset: "hollowapi", baseUrl: site.baseUrl, panelBaseUrl: site.panelBaseUrl,
      requestHeaders: { "X-Account": "account" },
    },
  }
  await mockFetch(call => {
    expect(call.url.href).toBe("https://hollowapi.cv/api/usage/token/")
    expect(call.method).toBe("GET")
    expect(call.headers.get("authorization")).toBe("Bearer fixture-api-key")
    expect(call.headers.get("x-key-route")).toBe("key")
    expect(call.headers.get("x-account")).toBe("account")
    expect(call.headers.get("x-usage-route")).toBe("usage")
    expect(call.headers.has("x-device-id")).toBe(false)
    return Response.json({ code: true, data: { total_used: 500000, total_available: 1000000, unlimited_quota: false } })
  }, async calls => {
    const reading = await gatewayHooks.auth.usage(async () => keyAuth)
    expect(reading.balance).toBe("2 USD")
    expect(reading.windows.map(window => window.name)).toEqual(["密钥额度"])
    expect(calls).toHaveLength(1)
  })

  const prefixHooks = await HollowApiPlugin({}, {
    sites: { hollowapi: { baseUrl: "https://gateway.example.test/prefix/v1" } },
    modelApiHeaders: { apis: { "GET /prefix/api/usage/token/": { "X-Prefix-Route": "prefix" } } },
  })
  const prefixAuth = {
    type: "api",
    key: apiKey,
    metadata: {
      sitePreset: "hollowapi",
      baseUrl: "https://gateway.example.test/prefix/v1",
      panelBaseUrl: "https://gateway.example.test/prefix",
    },
  }
  await mockFetch(call => {
    expect(call.url.href).toBe("https://gateway.example.test/prefix/api/usage/token/")
    expect(call.headers.get("x-prefix-route")).toBe("prefix")
    return Response.json({ code: true, data: { total_used: 500000, total_available: 1000000, unlimited_quota: false } })
  }, async calls => {
    const reading = await prefixHooks.auth.usage(async () => prefixAuth)
    expect(reading.balance).toBe("2 USD")
    expect(calls).toHaveLength(1)
  })
})

test("HollowAPI 网页令牌登录把访问令牌、设备 ID 与模型 API key 分开保存", async () => {
  const hooks = await HollowApiPlugin({}, {})
  const deviceIds = []
  await mockFetch(call => {
    deviceIds.push(call.headers.get("x-device-id"))
    expect(call.url.origin).toBe(origin)
    expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-token")
    expect(call.headers.has("new-api-user")).toBe(false)
    expect(call.headers.has("x-model-private")).toBe(false)
    expect(call.init.redirect).toBe("error")
    if (call.url.pathname === "/api/user/self") return profileReply()
    if (call.url.pathname === "/api/token/") {
      return listReply([tokenRow()])
    }
    if (call.url.pathname === "/api/token/7/key") return Response.json({ success: true, data: "raw-key" })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const saved = await hooks.auth.methods[2].authorize({
      accessToken: "fixture-panel-token",
      requestHeaders: JSON.stringify({ "X-Model-Private": "private" }),
      modelApiHeaders: JSON.stringify({ models: { "hollow-model": { "X-Model": "one" } } }),
    })
    expect(saved.type).toBe("success")
    expect(saved.key).toBe("sk-raw-key")
    expect(saved.metadata).toMatchObject({
      sitePreset: "hollowapi",
      baseUrl: site.baseUrl,
      panelBaseUrl: site.panelBaseUrl,
      email: "fixture@example.test",
      username: "hollow-user",
      uid: "42",
      userId: 42,
      panelToken: "fixture-panel-token",
      panelExpiresAt: 0,
      requestHeaders: { "x-model-private": "private" },
      modelApiHeaders: { apis: {}, models: { "hollow-model": { "x-model": "one" } } },
    })
    expect(saved.metadata.deviceId).toMatch(/^dev_[0-9a-f]{24}$/)
    expect(deviceIds).toHaveLength(3)
    expect(deviceIds.every(id => id === saved.metadata.deviceId)).toBe(true)
    expect(saved.access).toBeUndefined()
    expect(saved.refresh).toBeUndefined()
    expect(saved.metadata.refreshToken).toBeUndefined()
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/user/self", "GET /api/token/", "POST /api/token/7/key",
    ])
  })

  const explicitDeviceIds = []
  await mockFetch(call => {
    explicitDeviceIds.push(call.headers.get("x-device-id"))
    expect(call.url.pathname).toBe("/api/user/self")
    return Response.json({ success: true, data: { id: 52, username: "no-email-user" } })
  }, async calls => {
    const saved = await hooks.auth.methods[2].authorize({
      accessToken: "explicit-token",
      apiKey: "  fixture-explicit-key  ",
    })
    expect(saved).toMatchObject({
      type: "success",
      key: "fixture-explicit-key",
      metadata: {
        uid: "52", userId: 52, email: "no-email-user", username: "no-email-user",
        panelToken: "explicit-token", panelExpiresAt: 0,
      },
    })
    expect(saved.metadata.deviceId).toMatch(/^dev_[0-9a-f]{24}$/)
    expect(explicitDeviceIds).toEqual([saved.metadata.deviceId])
    expect(calls).toHaveLength(1)
  })

  expect(_internal.parseTokenInput(JSON.stringify({
    success: true,
    data: { access_token: " nested-token ", refresh_token: " nested-refresh " },
  }))).toEqual({ accessToken: "nested-token", refreshToken: "nested-refresh" })
  expect(_internal.parseTokenInput(JSON.stringify({
    success: true,
    data: { accessToken: "camel-nested-token" },
  }))).toEqual({ accessToken: "camel-nested-token", refreshToken: "" })
  expect(_internal.parseTokenInput(JSON.stringify({
    access_token: " top-token ",
    refresh_token: " top-refresh ",
  }))).toEqual({ accessToken: "top-token", refreshToken: "top-refresh" })
  for (const invalidTokenJson of [
    JSON.stringify({ success: false, data: { access_token: "ignored" } }),
    JSON.stringify({ data: { access_token: "not-success" } }),
    JSON.stringify({ success: true, data: [] }),
    JSON.stringify({ success: true, data: { access_token: "   " } }),
  ]) {
    expect(_internal.parseTokenInput(invalidTokenJson)).toEqual({ accessToken: "", refreshToken: "" })
  }

  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect(await hooks.auth.methods[2].authorize({ accessToken: "" }))
      .toEqual({ type: "failed", error: "缺少 access_token" })
    expect((await hooks.auth.methods[2].authorize({ accessToken: "fixture-panel-token", requestHeaders: '{"Host":"x"}' })).type)
      .toBe("failed")
    expect((await hooks.auth.methods[2].authorize({ accessToken: "fixture-panel-token", modelApiHeaders: '{"bad":{}}' })).type)
      .toBe("failed")
    expect(calls).toHaveLength(0)
  })
  await mockFetch(() => Response.json({ success: false, message: "Unauthorized, invalid access token" }), async calls => {
    const failed = await hooks.auth.methods[2].authorize({ accessToken: "expired-token" })
    expect(failed.type).toBe("failed")
    expect(failed.error).toContain("HollowAPI 访问令牌已失效")
    expect(calls).toHaveLength(1)
  })
  await mockFetch(() => Response.json({ success: true, data: {} }), async calls => {
    const failed = await hooks.auth.methods[2].authorize({ accessToken: "fixture-panel-token" })
    expect(failed).toEqual({ type: "failed", error: "HollowAPI 账号资料格式异常" })
    expect(calls).toHaveLength(1)
  })
})

test("HollowAPI 插件签到只发送访问令牌与设备 ID，模型刷新只读取 /v1/models", async () => {
  const hooks = await HollowApiPlugin({}, { modelApiHeaders: { apis: { "GET /v1/models": { "X-Route": "models" } } } })
  const auth = authOf({ requestHeaders: { "X-Account": "private" } })
  await mockFetch(call => {
    expect(call.url.href).toBe(`${panelBase}${call.method === "POST" ? "/api/user/daily-rewards/claim" : "/api/user/daily-rewards"}`)
    expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-token")
    expect(call.headers.get("x-device-id")).toBe(deviceId)
    expect(call.headers.has("new-api-user")).toBe(false)
    expect(call.headers.has("x-account")).toBe(false)
    expect(call.headers.has("x-route")).toBe(false)
    expect(call.headers.has("content-type")).toBe(false)
    expect(call.init.body).toBeUndefined()
    return call.method === "POST" ? claimReply() : rewardsReply()
  }, async calls => {
    const result = await hooks.auth.checkin(async () => auth)
    expect(result).toEqual({
      outcome: "claimed", day: 3, reward: "$0.30", message: "HollowAPI 签到成功 · 第 3 天（$0.30）",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })

  const modelAuth = {
    type: "api",
    key: apiKey,
    metadata: {
      sitePreset: "hollowapi", baseUrl: site.baseUrl, panelBaseUrl: site.panelBaseUrl,
      requestHeaders: { "X-Account": "private" },
    },
  }
  await mockFetch(call => {
    expect(call.url.href).toBe("https://hollowapi.cv/v1/models")
    expect(call.method).toBe("GET")
    expect(call.headers.get("authorization")).toBe("Bearer fixture-api-key")
    expect(call.headers.get("x-route")).toBe("models")
    expect(call.headers.get("x-account")).toBe("private")
    expect(call.headers.has("x-device-id")).toBe(false)
    return Response.json({ data: [{ id: "hollow-model", display_name: "Fixture model" }] })
  }, async calls => {
    const models = await hooks.provider.models({ models: {} }, { auth: modelAuth })
    expect(Object.keys(models)).toEqual(["hollow-model"])
    expect(models["hollow-model"].api.url).toBe(site.baseUrl)
    expect(calls).toHaveLength(1)
  })
})

test("HollowAPI 站点绑定变化后拒绝复用旧凭据，不发送请求", async () => {
  const hooks = await HollowApiPlugin({}, { sites: { hollowapi: { baseUrl: "https://hollow-custom.example.test/v1" } } })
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

test("HollowAPI 浏览器登录回调使用精确登录链接，提示账号登录，并在成功或失败后关闭会话", () => {
  const code = `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    let opened = 0, closed = 0, mode = "ok";
    const expectedUrl = "https://hollowapi.cv/sign-up?aff=132m";
    const deviceId = "dev_0123456789abcdef01234567";
    const browser = async (url, options) => {
      assert.equal(url, expectedUrl);
      assert.equal(options.targetPrefix, "https://hollowapi.cv/");
      assert.equal(options.sessionKind, "hollowapi");
      opened++;
      return {
        session: async (timeoutMs) => {
          assert.equal(timeoutMs, 300000);
          if (mode === "empty-null") return null;
          if (mode === "empty-undefined") return undefined;
          if (mode === "empty-object") return {};
          if (mode === "session-error") throw Error("读取 HollowAPI 会话失败：fixture");
          return {
            accessToken: "fixture-panel-token",
            refreshToken: "",
            email: "fixture@example.test",
            expiresAt: 1893456000000,
            uid: "42",
            userId: "42",
            username: "hollow-user",
            deviceId,
          };
        },
        close: async () => { closed++; },
      };
    };
    mock.module("./browser.mjs", () => ({ openBrowserSession: browser }));
    assert.equal((await import("./browser.mjs")).openBrowserSession, browser);
    globalThis.WebSocket = class { constructor() { throw Error("Unexpected live WebSocket"); } };
    let requestCount = 0;
    globalThis.fetch = async (input, init) => {
      requestCount++;
      const url = new URL(input?.url ?? String(input));
      assert.equal(url.origin, "https://hollowapi.cv");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("authorization"), "Bearer fixture-panel-token");
      assert.equal(headers.get("x-device-id"), deviceId);
      assert.equal(headers.has("new-api-user"), false);
      assert.equal(headers.get("accept"), "application/json");
      assert.equal(init.redirect, "error");
      if (mode === "fail") {
        return Response.json({ success: false, code: "AUTH_UNAUTHORIZED", message: "Unauthorized, invalid access token" }, { status: 401 });
      }
      if (url.pathname === "/api/user/self") {
        assert.equal(init.method ?? "GET", "GET");
        return Response.json({ success: true, data: { id: 42, username: "hollow-user", email: "fixture@example.test" } });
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
    const { HollowApiPlugin } = await import("./index.mjs");
    const hooks = await HollowApiPlugin({}, {});
    const start = await hooks.auth.methods[0].authorize();
    assert.equal(start.opened, true);
    assert.equal(start.method, "auto");
    assert.ok(start.instructions.includes("HollowAPI"));
    assert.ok(start.instructions.includes("hollowapi.cv"));
    assert.ok(start.instructions.includes("登录或注册"));
    const saved = await start.callback();
    assert.equal(saved.type, "success");
    assert.equal(saved.key, "sk-fixture-raw-key");
    assert.equal(saved.access, undefined);
    assert.equal(saved.refresh, undefined);
    assert.equal(saved.metadata.sitePreset, "hollowapi");
    assert.equal(saved.metadata.baseUrl, "https://hollowapi.cv/v1");
    assert.equal(saved.metadata.panelBaseUrl, "https://hollowapi.cv");
    assert.equal(saved.metadata.email, "fixture@example.test");
    assert.equal(saved.metadata.username, "hollow-user");
    assert.equal(saved.metadata.uid, "42");
    assert.equal(saved.metadata.userId, 42);
    assert.equal(saved.metadata.panelToken, "fixture-panel-token");
    assert.equal(saved.metadata.panelExpiresAt, 1893456000000);
    assert.equal(saved.metadata.deviceId, deviceId);
    assert.equal(saved.metadata.refreshToken, undefined);
    assert.equal(requestCount, 3);
    assert.equal(opened, 1);
    assert.equal(closed, 1);

    mode = "fail";
    const before = requestCount;
    const retry = await hooks.auth.methods[0].authorize();
    const failed = await retry.callback();
    assert.equal(failed.type, "failed");
    assert.ok(failed.error.includes("HollowAPI 访问令牌已失效"));
    assert.equal(requestCount, before + 1);
    assert.equal(opened, 2);
    assert.equal(closed, 2);

    mode = "session-error";
    const sessionError = await hooks.auth.methods[0].authorize();
    const sessionErrorResult = await sessionError.callback();
    assert.equal(sessionErrorResult.type, "failed");
    assert.equal(sessionErrorResult.error, "读取 HollowAPI 会话失败：fixture");
    assert.equal(opened, 3);
    assert.equal(closed, 3);

    for (const emptyMode of ["empty-null", "empty-undefined", "empty-object"]) {
      mode = emptyMode;
      const beforeRequests = requestCount;
      const openedBefore = opened;
      const closedBefore = closed;
      const empty = await hooks.auth.methods[0].authorize();
      const result = await empty.callback();
      assert.equal(result.type, "failed");
      assert.equal(result.error, "登录超时了，请重新发起登录");
      assert.equal(requestCount, beforeRequests);
      assert.equal(opened, openedBefore + 1);
      assert.equal(closed, closedBefore + 1);
    }
    console.log("offline-hollowapi-browser-callback-ok");
  `
  const result = spawnSync(process.execPath, ["-e", code], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, XINGCHI_BROWSER: process.execPath },
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
  })
  expect(result.error).toBeUndefined()
  expect(result.stderr).toBe("")
  expect(result.status).toBe(0)
  expect(result.stdout.trim()).toBe("offline-hollowapi-browser-callback-ok")
})
