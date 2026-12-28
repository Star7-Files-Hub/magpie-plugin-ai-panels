import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import {
  ARCABOX_CHECKIN_PATH,
  ARCABOX_EXPIRED_MESSAGE,
  arcaboxCheckinWindow,
  arcaboxExpired,
  arcaboxRequest,
  normalizeArcaboxCheckin,
  performArcaboxCheckin,
} from "../arcabox.mjs"
import { ArcaboxPlugin } from "../index.mjs"
import { SITE_PRESETS, resolveSitePreset } from "../site-presets.mjs"

const origin = "https://arcabox.org"
const panelBase = origin
const site = SITE_PRESETS.arcabox
const profile = { email: "arcabox@example.test", balance: 12.5, dedicated_balance: 3.25 }
const authOf = (metadata = {}) => ({
  type: "api", key: "arcabox-model-key", accountId: "arcabox@example.test",
  metadata: {
    sitePreset: "arcabox", baseUrl: site.baseUrl, panelBaseUrl: site.panelBaseUrl,
    panelToken: "arcabox-access", refreshToken: "arcabox-refresh", ...metadata,
  },
})
const stateData = (overrides = {}) => ({
  enabled: true, eligible: true, checked_in: false,
  date: "2026-12-28", registered_date: "2026-12-01",
  entries: [{ date: "2026-12-27", amount: 0.5 }],
  monthly_count: 2, cards: 0, invited: 1, legacy_access: false,
  recharge_required: 0, qualifying_recharge: 0, invitation_enabled: true,
  ...overrides,
})
const statusReply = data => Response.json({ code: 0, message: "success", data })
const claimReply = (overrides = {}) => statusReply(stateData({
  checked_in: true,
  entries: [{ date: "2026-12-27", amount: 0.5 }, { date: "2026-12-28", amount: 1.25 }],
  monthly_count: 3,
  ...overrides,
}))
const reset = () => Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })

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

test("Arcabox 预设注册方舟Ai 站点、精确邀请注册链接、三种登录方式与原生签到", async () => {
  const preset = resolveSitePreset("arcabox")
  expect(preset).toMatchObject({
    id: "arcabox", name: "方舟Ai", label: "方舟Ai",
    baseUrl: "https://arcabox.org/v1", panelBaseUrl: "https://arcabox.org",
    loginUrl: "https://arcabox.org/register?aff=9JFMYW6PEDWA",
    checkin: "arcabox", lottery: false, gatewayCompatibility: false,
  })
  expect(preset.panelKind).toBeUndefined()
  expect(preset.icon).toMatch(/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/)
  expect(Buffer.from(preset.icon.split(",")[1], "base64").toString("utf8")).toContain("<svg")

  const hooks = await ArcaboxPlugin({}, {})
  const config = {}
  await hooks.config(config)
  expect(config.provider.arcabox).toMatchObject({
    name: "方舟Ai", npm: "@ai-sdk/openai", api: "https://arcabox.org/v1",
  })
  expect(hooks.provider.id).toBe("arcabox")
  expect(hooks.auth.provider).toBe("arcabox")
  expect(hooks.auth.icon).toBe(preset.icon)
  expect(hooks.auth.options).toEqual([])
  expect(hooks.auth.methods.map(method => method.type)).toEqual(["oauth", "api", "api"])
  expect(hooks.auth.methods[0].label).toBe("方舟Ai 浏览器登录（可自动签到）")
  expect(hooks.auth.methods[1].label).toBe("方舟Ai API key")
  expect(hooks.auth.methods[2].label).toBe("方舟Ai 网页令牌（可自动签到）")
  expect(hooks.auth.methods[2].prompts.map(prompt => prompt.key)).toEqual([
    "accessToken", "refreshToken", "apiKey", "requestHeaders", "modelApiHeaders",
  ])
  expect(hooks.auth.methods[2].prompts[0].placeholder).toBe("localStorage 的 auth_token")
  expect(hooks.auth.methods[2].prompts[1].placeholder).toBe("localStorage 的 refresh_token")
  expect(typeof hooks.auth.refresh).toBe("function")
  expect(hooks.auth.refreshLead).toBe(300000)
  expect(typeof hooks.auth.checkin).toBe("function")

  expect(resolveSitePreset("arcabox").loginUrl).toBe("https://arcabox.org/register?aff=9JFMYW6PEDWA")
  expect(resolveSitePreset("arcabox", { sites: { arcabox: { baseUrl: "https://gateway.example.test/v1/" } } })).toMatchObject({
    baseUrl: "https://gateway.example.test/v1", panelBaseUrl: "https://gateway.example.test",
    loginUrl: "https://gateway.example.test/login",
  })
  expect(resolveSitePreset("arcabox", { sites: { arcabox: { loginUrl: "https://login.test/register?aff=fixture" } } }).loginUrl)
    .toBe("https://login.test/register?aff=fixture")
  expect(() => resolveSitePreset("arcabox", { sites: { arcabox: { loginUrl: "https://login.test/register?aff=fixture#fragment" } } })).toThrow()
})

test("Arcabox 面板请求发送 Bearer 与 X-User-UI-Request，严格校验地址和路径", async () => {
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    await expect(arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token: "  " })).rejects.toThrow("缺少 Arcabox 访问令牌")
    for (const token of ["bad token", "bad\r\nX-Leak: arcabox-access", "arcabox-access令牌", "bad\x00token"]) {
      const failure = await arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token }).then(() => null, error => error)
      expect(failure).toBeInstanceOf(TypeError)
      expect(failure.message).toBe("Arcabox 访问令牌格式无效")
      expect(failure.message).not.toContain(token.trim())
    }
    for (const base of [
      "http://arcabox.org", "ftp://arcabox.org",
      `https://user:${"pw"}@arcabox.org`,
      "https://arcabox.org?x=1", "https://arcabox.org#x",
      "https://arcabox.org?", "https://arcabox.org#",
      "https://arcabox.org/api/%2e%2e/evil",
    ]) {
      await expect(arcaboxRequest(base, ARCABOX_CHECKIN_PATH, { token: "arcabox-access" }))
        .rejects.toThrow("Arcabox 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
    }
    for (const path of [
      "api/v1/user/checkin", "//evil.test/api", "/api\\evil", "/../evil", "/api/../evil",
      "/api/v1?x=1", "/api/v1#x", "/api/v1?", "/api/v1#", "https://evil.test/api", "",
      "/api/%2e%2e/evil", "/api/%2E%2E/evil", "/api%2f..%2fevil", "/api/%5c..%5cevil",
      "/api/%00evil", "/api/%0aevil", "/api/evil\x00", "/api/evil\n",
    ]) {
      await expect(arcaboxRequest(panelBase, path, { token: "arcabox-access" }))
        .rejects.toThrow("Arcabox 接口路径无效")
    }
    const aborted = new AbortController()
    aborted.abort(new Error("stopped"))
    await expect(arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token: "arcabox-access", signal: aborted.signal }))
      .rejects.toThrow("stopped")
    expect(calls).toHaveLength(0)
  })

  const controller = new AbortController()
  await mockFetch(call => {
    expect(call.url.href).toBe("https://arcabox.org/api/v1/user/checkin")
    expect(call.method).toBe("POST")
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.headers.get("authorization")).toBe("Bearer arcabox-access")
    expect(call.headers.get("x-user-ui-request")).toBe("1")
    expect(call.headers.get("user-agent")).toBe("FixtureUA/1")
    expect(call.headers.get("content-type")).toBe("application/json")
    expect(call.init.body).toBe('{"probe":true}')
    expect(call.init.redirect).toBe("error")
    expect(call.init.signal).toBe(controller.signal)
    return Response.json({ code: 0, message: "success", data: { enabled: true } })
  }, async calls => {
    const result = await arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, {
      token: " arcabox-access ", method: "POST", body: { probe: true }, ua: "FixtureUA/1", signal: controller.signal,
    })
    expect(result).toEqual({
      ok: true, status: 200, code: 0, reason: undefined, data: { enabled: true }, message: "success",
    })
    expect(calls).toHaveLength(1)
  })

  await mockFetch(call => {
    expect(call.url.href).toBe("https://arcabox.org/api/v1/user/checkin")
    expect(call.method).toBe("GET")
    expect(call.headers.has("content-type")).toBe(false)
    expect(call.init.body).toBeUndefined()
    return Response.json({ value: 1 })
  }, async () => {
    const result = await arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token: "arcabox-access" })
    expect(result).toMatchObject({ ok: true, status: 200, code: undefined, data: { value: 1 }, message: "HTTP 200" })
  })

  await mockFetch(() => Response.json({ code: 401, message: "Unauthorized", reason: "TOKEN_EXPIRED" }, { status: 401 }), async () => {
    const result = await arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token: "arcabox-access" })
    expect(result).toMatchObject({ ok: false, status: 401, code: 401, reason: "TOKEN_EXPIRED", message: "Unauthorized" })
    expect(arcaboxExpired(result)).toBe(true)
  })
  await mockFetch(() => Response.json({ success: false, message: "nope" }), async () => {
    expect(await arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token: "arcabox-access" }))
      .toMatchObject({ ok: false, status: 200, message: "nope" })
  })
  await mockFetch(() => Response.json({ error: "server exploded" }), async () => {
    expect(await arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token: "arcabox-access" }))
      .toMatchObject({ ok: false, status: 200, message: "server exploded" })
  })
  await mockFetch(() => new Response("<html>login</html>", { status: 502 }), async () => {
    const result = await arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token: "arcabox-access" })
    expect(result).toMatchObject({ ok: false, status: 502, message: "HTTP 502" })
    expect(result.data).toBeUndefined()
  })
  await mockFetch(() => ({
    ok: true, status: 200,
    text: async () => { throw reset() },
  }), async () => {
    await expect(arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token: "arcabox-access" }))
      .rejects.toMatchObject({ message: "socket hang up", code: "ECONNRESET" })
  })
  const late = new AbortController()
  await mockFetch(() => ({
    ok: true, status: 200,
    text: async () => { late.abort(new Error("late abort")); return "{}" },
  }), async () => {
    await expect(arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token: "arcabox-access", signal: late.signal }))
      .rejects.toThrow("late abort")
  })

  for (const result of [
    { status: 401 }, { status: 401, message: "Turnstile required" },
    { status: 401, reason: "CAPTCHA_REQUIRED", message: "captcha token expired" },
    { code: "UNAUTHORIZED" }, { code: "UNAUTHENTICATED" }, { code: "TOKEN_EXPIRED" },
    { code: "INVALID_TOKEN" }, { code: "AUTH_REQUIRED" },
    { status: 200, reason: "TOKEN_EXPIRED" }, { code: 1, reason: "INVALID_TOKEN" },
    { status: 200, reason: "AUTH_REQUIRED" }, { status: 403, reason: "TOKEN_EXPIRED", message: "denied" },
    { message: "Unauthorized" }, { message: "invalid access token" }, { message: "invalid token" },
    { message: "token expired" }, { message: "not logged in" }, { message: "missing authorization header" },
  ]) expect(arcaboxExpired(result)).toBe(true)
  for (const result of [
    null, {}, { status: 403, message: "Forbidden" }, { status: 200, code: 0, message: "success" },
    { status: 200, message: "Already checked in today" }, { status: 200, message: "Turnstile required" },
    { status: 200, message: "Turnstile token expired" }, { status: 400, reason: "CAPTCHA_TOKEN_EXPIRED", message: "captcha token expired" },
    { status: 200, code: "TURNSTILE_TOKEN_EXPIRED", message: "verification failed" },
    { status: 200, reason: "TOKEN_EXPIRED", message: "Turnstile required" },
    { status: 200, reason: "TOKEN_EXPIRED", message: "captcha token expired" },
    { status: 200, code: "TURNSTILE_TOKEN_EXPIRED", message: "token expired" },
    { status: 200, code: "CAPTCHA_REQUIRED", message: "invalid token" },
  ]) expect(arcaboxExpired(result)).toBe(false)
})

test("Arcabox 签到状态解析与用量窗口严格校验字段与日期", () => {
  expect(normalizeArcaboxCheckin(stateData({
    entries: [{ date: "2026-12-27", amount: 0.5 }, { date: "2026-12-28", amount: "1.5" }],
  }))).toEqual({
    enabled: true, eligible: true, done: false, canClaim: true,
    date: "2026-12-28", registeredDate: "2026-12-01",
    entries: [{ date: "2026-12-27", amount: 0.5 }, { date: "2026-12-28", amount: 1.5 }],
    todayAmount: 1.5, monthlyCount: 2, invited: 1, legacyAccess: false,
    rechargeRequired: 0, qualifyingRecharge: 0, cards: 0, invitationEnabled: true,
  })
  expect(normalizeArcaboxCheckin(stateData({ checked_in: true }))).toMatchObject({
    enabled: true, eligible: true, done: true, canClaim: false,
  })
  expect(normalizeArcaboxCheckin(stateData({ eligible: false, recharge_required: 10, qualifying_recharge: 2 }))).toMatchObject({
    enabled: true, eligible: false, done: false, canClaim: false,
    rechargeRequired: 10, qualifyingRecharge: 2,
  })
  const disabled = normalizeArcaboxCheckin({ enabled: false })
  expect(disabled).toEqual({
    enabled: false, eligible: false, done: false, canClaim: false,
    date: undefined, registeredDate: undefined, entries: [], todayAmount: undefined,
    monthlyCount: undefined, invited: undefined, legacyAccess: undefined,
    rechargeRequired: undefined, qualifyingRecharge: undefined, cards: undefined,
    invitationEnabled: undefined,
  })
  expect(normalizeArcaboxCheckin({
    enabled: false, entries: null, date: null, eligible: null, checked_in: null,
  })).toEqual(disabled)
  expect(normalizeArcaboxCheckin({
    enabled: false, date: "", registered_date: "", cards: "bad", entries: "bad", eligible: "yes",
  })).toEqual(disabled)
  expect(normalizeArcaboxCheckin(stateData({ monthly_count: "3", cards: "2", invited: "4" })))
    .toMatchObject({ monthlyCount: 3, cards: 2, invited: 4 })
  expect(normalizeArcaboxCheckin(stateData({ registered_date: "" })).registeredDate).toBeUndefined()
  const zeroDate = normalizeArcaboxCheckin(stateData({ date: "" }))
  expect(zeroDate).toMatchObject({ enabled: true, eligible: true, done: false, canClaim: true })
  expect(zeroDate.date).toBeUndefined()
  expect(zeroDate.registeredDate).toBe("2026-12-01")
  expect(zeroDate.todayAmount).toBeUndefined()
  const degraded = normalizeArcaboxCheckin(stateData({
    monthly_count: "x", invited: -1, cards: 1.5, legacy_access: "false",
    recharge_required: -1, qualifying_recharge: "x", invitation_enabled: 1,
  }))
  expect(degraded).toMatchObject({ enabled: true, date: "2026-12-28", todayAmount: undefined })
  expect(degraded.monthlyCount).toBeUndefined()
  expect(degraded.invited).toBeUndefined()
  expect(degraded.cards).toBeUndefined()
  expect(degraded.legacyAccess).toBeUndefined()
  expect(degraded.rechargeRequired).toBeUndefined()
  expect(degraded.qualifyingRecharge).toBeUndefined()
  expect(degraded.invitationEnabled).toBeUndefined()

  for (const invalid of [
    null, [], {}, { enabled: "true" },
    stateData({ eligible: undefined }), stateData({ eligible: "yes" }), stateData({ eligible: null }),
    stateData({ checked_in: undefined }), stateData({ checked_in: 1 }), stateData({ checked_in: null }),
    stateData({ date: undefined }), stateData({ date: "2026-02-30" }), stateData({ date: "2026-2-3" }),
    stateData({ registered_date: "2026-13-01" }), stateData({ entries: undefined }), stateData({ entries: null }),
    stateData({ entries: {} }), stateData({ entries: [null] }), stateData({ entries: [{ date: "x", amount: 1 }] }),
    stateData({ entries: [{ date: "2026-12-28", amount: -1 }] }),
    stateData({ entries: [{ date: "2026-12-28", amount: "abc" }] }),
    stateData({ entries: [{ date: "2026-12-28", amount: "" }] }),
    stateData({ entries: [{ date: "2026-12-28", amount: 1 }, { date: "2026-12-28", amount: 2 }] }),
  ]) expect(normalizeArcaboxCheckin(invalid)).toBe(null)

  const before = Date.now()
  const claimWindow = arcaboxCheckinWindow(stateData())
  expect(claimWindow).toMatchObject({ name: "每日签到", display: "今日可签到", aside: true })
  expect(Date.parse(claimWindow.resetsAt)).toBeGreaterThan(before)
  expect(Date.parse(claimWindow.resetsAt)).toBeLessThanOrEqual(before + 86400000 + 1000)
  expect(new Date(claimWindow.resetsAt).toISOString()).toMatch(/T16:00:00\.000Z$/)
  expect(arcaboxCheckinWindow(stateData({ checked_in: true, monthly_count: 5 })).display).toBe("今日已签到 · 本月 5 天")
  expect(arcaboxCheckinWindow(stateData({ checked_in: true, monthly_count: undefined })).display).toBe("今日已签到")
  expect(arcaboxCheckinWindow(stateData({ eligible: false })).display).toBe("当前暂不可签到")
  expect(arcaboxCheckinWindow({ enabled: false })).toMatchObject({ name: "每日签到", display: "当前未开放", aside: true })
  expect(arcaboxCheckinWindow({ enabled: true })).toBe(null)
})

test("Arcabox 签到先读状态再领取一次，按今日条目差值计算奖励且不猜测额度", async () => {
  const requestSite = { label: "方舟Ai", panelBaseUrl: panelBase }
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "" })).toEqual({
      outcome: "ineligible",
      message: "该账号没有方舟Ai 网页会话令牌，请用「方舟Ai 浏览器登录」或「网页令牌」方式登录。",
    })
    expect(calls).toHaveLength(0)
  })

  await mockFetch(call => {
    expect(call.url.href).toBe("https://arcabox.org/api/v1/user/checkin")
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.headers.get("authorization")).toBe("Bearer arcabox-access")
    expect(call.headers.get("x-user-ui-request")).toBe("1")
    expect(call.headers.get("user-agent")).toBe("FixtureUA/1")
    expect(call.init.redirect).toBe("error")
    if (call.method === "GET") {
      expect(call.headers.has("content-type")).toBe(false)
      expect(call.init.body).toBeUndefined()
      return statusReply(stateData())
    }
    expect(call.headers.get("content-type")).toBe("application/json")
    expect(call.init.body).toBe("{}")
    return claimReply()
  }, async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access", ua: "FixtureUA/1" })
    expect(result).toEqual({ outcome: "claimed", credit: 1.25, message: "Arcabox 签到成功，获得 1.25 额度" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })

  await mockFetch(call => call.method === "GET"
    ? statusReply(stateData({ entries: [{ date: "2026-12-28", amount: 0.5 }] }))
    : claimReply({ entries: [{ date: "2026-12-28", amount: 1.75 }] }), async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
    expect(result).toEqual({ outcome: "claimed", credit: 1.25, message: "Arcabox 签到成功，获得 1.25 额度" })
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })

  await mockFetch(call => call.method === "GET" ? statusReply(stateData()) : claimReply({ entries: [], date: "2026-12-28" }), async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
    expect(result).toEqual({ outcome: "claimed", message: "Arcabox 签到成功" })
    expect(calls).toHaveLength(2)
  })

  await mockFetch(call => call.method === "GET"
    ? statusReply(stateData({ entries: [{ date: "2026-12-28", amount: 2 }] }))
    : claimReply({ entries: [{ date: "2026-12-28", amount: 2 }] }), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "claimed", message: "Arcabox 签到成功" })
    expect(calls).toHaveLength(2)
  })

  await mockFetch(call => call.method === "GET"
    ? statusReply(stateData({ entries: [{ date: "2026-12-28", amount: 2 }] }))
    : claimReply({ entries: [{ date: "2026-12-28", amount: 1 }] }), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "claimed", message: "Arcabox 签到成功" })
    expect(calls).toHaveLength(2)
  })

  await mockFetch(call => call.method === "GET" ? statusReply(stateData()) : statusReply(stateData({
    checked_in: true, entries: [{ date: "2026-12-28", amount: 2 }],
  })), async () => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "claimed", credit: 2, message: "Arcabox 签到成功，获得 2 额度" })
  })
})

test("Arcabox 签到已签、未开放、不满足条件与无效状态不会发送领取请求", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  await mockFetch(() => statusReply(stateData({ checked_in: true })), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "done", message: "Arcabox 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  await mockFetch(() => statusReply({ enabled: false }), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "inactive", message: "Arcabox 当前未开放每日签到" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  await mockFetch(() => statusReply(stateData({ eligible: false })), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "ineligible", message: "Arcabox 当前账号不满足签到条件，未执行签到" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  await mockFetch(() => statusReply(stateData({
    eligible: false, recharge_required: 10, qualifying_recharge: 2,
  })), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({
        outcome: "ineligible",
        message: "Arcabox 当前账号不满足签到条件（需邀请或完成合格充值 2/10），未执行签到",
      })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  for (const reply of [
    () => Response.json({ code: 403, message: "签到功能未开启" }),
    () => Response.json({ code: 403, message: "签到功能未开放" }),
    () => Response.json({ code: "CHECKIN_DISABLED", message: "balance check-in is not enabled" }),
    () => Response.json({ code: 1, reason: "CHECKIN_DISABLED", message: "unavailable" }),
    () => Response.json({ success: false, reason: "DISABLED", message: "check-in is disabled" }),
  ]) {
    await mockFetch(reply, async calls => {
      expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
        .toEqual({ outcome: "inactive", message: "Arcabox 当前未开放每日签到" })
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
})

test("Arcabox 读取签到状态区分会话过期、业务失败、格式异常与连接重试", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  for (const reply of [
    () => Response.json({ code: 401, message: "Unauthorized" }, { status: 401 }),
    () => Response.json({ code: "UNAUTHORIZED", message: "Unauthorized" }),
    () => Response.json({ code: "TOKEN_EXPIRED", message: "token expired" }),
    () => Response.json({ success: false, message: "invalid access token" }),
  ]) {
    await mockFetch(reply, async calls => {
      expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
        .toEqual({ outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE })
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
  await mockFetch(() => Response.json({ code: 500, message: "boom" }), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "failed", message: "读取 Arcabox 签到状态失败：boom" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  await mockFetch(() => new Response("<html>login</html>", { status: 502 }), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "failed", message: "读取 Arcabox 签到状态失败：HTTP 502" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  for (const data of [{ enabled: true }, stateData({ entries: [{ date: "x", amount: 1 }] })]) {
    await mockFetch(() => statusReply(data), async calls => {
      expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
        .toEqual({ outcome: "failed", message: "Arcabox 签到状态格式异常，未执行领取" })
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }

  let reads = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      reads++
      if (reads === 1) throw reset()
      return statusReply(stateData())
    }
    return claimReply()
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toMatchObject({ outcome: "claimed", credit: 1.25 })
    expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST"])
  })
  await mockFetch(() => {
    throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" })
  }, async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("The operation timed out")
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  await mockFetch(() => { throw new Error("network down") }, async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
    expect(result).toEqual({ outcome: "failed", message: "读取 Arcabox 签到状态失败：network down" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  await mockFetch(() => { throw reset() }, async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
    expect(result).toEqual({ outcome: "failed", message: "读取 Arcabox 签到状态失败：ECONNRESET: socket hang up" })
    expect(calls.map(call => call.method)).toEqual(["GET", "GET"])
  })
})

test("Arcabox 初始读取遇到 HTTP 200 未开放签到线索时按未开放处理而非格式异常", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  for (const reply of [
    () => Response.json({ reason: "CHECKIN_DISABLED" }),
    () => Response.json({ message: "balance check-in is not enabled" }),
    () => Response.json({ reason: "CHECKIN_DISABLED", message: "unavailable" }),
  ]) {
    await mockFetch(reply, async calls => {
      expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
        .toEqual({ outcome: "inactive", message: "Arcabox 当前未开放每日签到" })
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
  await mockFetch(() => Response.json({ message: "unexpected payload" }), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "failed", message: "Arcabox 签到状态格式异常，未执行领取" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
})

test("Arcabox 领取成功响应优先按结构化状态判断，未开放直接返回且不复查", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  await mockFetch(call => call.method === "POST"
    ? statusReply({ enabled: false })
    : statusReply(stateData()), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "inactive", message: "Arcabox 当前未开放每日签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    expect(calls.filter(call => call.method === "GET")).toHaveLength(1)
  })

  for (const message of ["check-in is disabled", "签到功能未开启"]) {
    await mockFetch(call => call.method === "POST"
      ? Response.json({
        code: 0, message,
        data: stateData({
          checked_in: true,
          entries: [{ date: "2026-12-27", amount: 0.5 }, { date: "2026-12-28", amount: 1.25 }],
        }),
      })
      : statusReply(stateData()), async calls => {
      const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
      expect(result).toEqual({ outcome: "claimed", credit: 1.25, message: "Arcabox 签到成功，获得 1.25 额度" })
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    })
  }
})

test("Arcabox 会话过期时只续期一次并在重试时使用新令牌", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  let refreshCalls = 0
  const refresh = async () => { refreshCalls++; return "arcabox-fresh" }

  const seen = []
  await mockFetch(call => {
    const auth = call.headers.get("authorization")
    seen.push(auth)
    if (call.method === "GET" && seen.length === 1) return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
    if (call.method === "GET") return statusReply(stateData())
    return claimReply()
  }, async () => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-stale", refresh })
    expect(result).toMatchObject({ outcome: "claimed", credit: 1.25 })
    expect(refreshCalls).toBe(1)
    expect(seen).toEqual(["Bearer arcabox-stale", "Bearer arcabox-fresh", "Bearer arcabox-fresh"])
  })

  refreshCalls = 0
  const postSeen = []
  await mockFetch(call => {
    const auth = call.headers.get("authorization")
    postSeen.push(`${call.method} ${auth}`)
    if (call.method === "GET") return statusReply(stateData())
    if (auth === "Bearer arcabox-stale") return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
    return claimReply()
  }, async () => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-stale", refresh })
    expect(result).toMatchObject({ outcome: "claimed", credit: 1.25 })
    expect(refreshCalls).toBe(1)
    expect(postSeen).toEqual([
      "GET Bearer arcabox-stale", "POST Bearer arcabox-stale", "POST Bearer arcabox-fresh",
    ])
  })

  refreshCalls = 0
  await mockFetch(() => Response.json({ code: 401, message: "Unauthorized" }, { status: 401 }), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-stale", refresh: async () => { refreshCalls++; return "" } }))
      .toEqual({ outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE })
    expect(refreshCalls).toBe(1)
    expect(calls).toHaveLength(1)
  })

  refreshCalls = 0
  await mockFetch(() => Response.json({ code: 401, message: "Unauthorized" }, { status: 401 }), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-stale", refresh }))
      .toEqual({ outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE })
    expect(refreshCalls).toBe(1)
    expect(calls.map(call => `${call.method} ${call.headers.get("authorization")}`)).toEqual([
      "GET Bearer arcabox-stale", "GET Bearer arcabox-fresh",
    ])
  })

  refreshCalls = 0
  let gets = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      gets++
      if (gets === 1) return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
      return statusReply(stateData())
    }
    return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-stale", refresh }))
      .toEqual({ outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE })
    expect(refreshCalls).toBe(1)
    expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST"])
  })

  for (const [refreshError, failure] of [
    [new Error("refresh down"), "refresh down"],
    [reset(), "ECONNRESET: socket hang up"],
  ]) {
    await mockFetch(() => Response.json({ code: 401, message: "Unauthorized" }, { status: 401 }), async calls => {
      expect(await performArcaboxCheckin({
        site: requestSite, token: "arcabox-stale", refresh: async () => { throw refreshError },
      })).toEqual({ outcome: "failed", message: `读取 Arcabox 签到状态失败：刷新 Arcabox 会话失败：${failure}` })
      expect(calls).toHaveLength(1)
    })
  }

  refreshCalls = 0
  await mockFetch(() => Response.json({ code: 401, message: "Unauthorized" }, { status: 401 }), async calls => {
    expect(await performArcaboxCheckin({
      site: requestSite, token: "arcabox-stale", refresh: async () => { refreshCalls++; return "arcabox-stale" },
    })).toEqual({ outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE })
    expect(refreshCalls).toBe(1)
    expect(calls).toHaveLength(1)
  })

  refreshCalls = 0
  const postTokenSeen = []
  await mockFetch(call => {
    postTokenSeen.push(`${call.method} ${call.headers.get("authorization")}`)
    if (call.method === "GET") return statusReply(stateData())
    return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
  }, async calls => {
    expect(await performArcaboxCheckin({
      site: requestSite, token: "arcabox-stale",
      refresh: async () => { refreshCalls++; return "arcabox-stale" },
    })).toEqual({ outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE })
    expect(refreshCalls).toBe(1)
    expect(postTokenSeen).toEqual([
      "GET Bearer arcabox-stale", "POST Bearer arcabox-stale",
    ])
    expect(calls).toHaveLength(2)
  })

  for (const [refreshError, failure] of [
    [new Error("refresh boom"), "refresh boom"],
    [reset(), "ECONNRESET: socket hang up"],
  ]) {
    refreshCalls = 0
    const postMethods = []
    await mockFetch(call => {
      postMethods.push(call.method)
      if (call.method === "GET") return statusReply(stateData())
      return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
    }, async calls => {
      expect(await performArcaboxCheckin({
        site: requestSite, token: "arcabox-stale",
        refresh: async () => { refreshCalls++; throw refreshError },
      })).toEqual({ outcome: "failed", message: `刷新 Arcabox 会话失败：${failure}；未重复发送领取请求` })
      expect(refreshCalls).toBe(1)
      expect(postMethods).toEqual(["GET", "POST"])
      expect(calls).toHaveLength(2)
    })
  }
})

test("Arcabox 领取结果不明确时只读复查，绝不重复 POST", async () => {
  const requestSite = { panelBaseUrl: panelBase }

  let gets = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      gets++
      return gets === 1 ? statusReply(stateData()) : statusReply(stateData({ checked_in: true }))
    }
    return statusReply(stateData())
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "done", message: "Arcabox 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })

  await mockFetch(call => call.method === "POST"
    ? statusReply(stateData({ checked_in: true, entries: [] }))
    : statusReply(stateData()), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toMatchObject({ outcome: "claimed", message: "Arcabox 签到成功" })
    expect(calls).toHaveLength(2)
  })

  await mockFetch(call => call.method === "POST"
    ? statusReply({ checked_in: true })
    : statusReply(stateData()), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })).toEqual({
      outcome: "failed",
      message: "Arcabox 签到失败：领取结果格式异常；未重复发送领取请求",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  let malformedReads = 0
  await mockFetch(call => {
    if (call.method === "POST") return Response.json({ code: 500, message: "Check-in failed" })
    malformedReads++
    return malformedReads === 1 ? statusReply(stateData()) : statusReply({ enabled: true })
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })).toEqual({
      outcome: "failed",
      message: "Arcabox 签到结果尚未确认：Check-in failed；复查结果异常：签到状态格式异常；未重复发送领取请求",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  await mockFetch(call => call.method === "POST"
    ? Response.json({ code: 500, message: "Check-in failed" })
    : statusReply(stateData()), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })).toEqual({
      outcome: "failed",
      message: "Arcabox 签到失败：Check-in failed；未重复发送领取请求",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })

  await mockFetch(call => call.method === "POST"
    ? new Response("<html>Bad Gateway</html>", { status: 502, headers: { "content-type": "text/html" } })
    : statusReply(stateData()), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })).toEqual({
      outcome: "failed",
      message: "Arcabox 签到失败：HTTP 502；未重复发送领取请求",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  let stateReads = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      stateReads++
      return stateReads === 1 ? statusReply(stateData()) : statusReply({ enabled: false })
    }
    return Response.json({ code: 500, message: "Check-in failed" })
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "inactive", message: "Arcabox 当前未开放每日签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  stateReads = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      stateReads++
      return stateReads === 1
        ? statusReply(stateData())
        : Response.json({ code: 1, reason: "CHECKIN_DISABLED", message: "check-in is disabled" })
    }
    return Response.json({ code: 500, message: "Check-in failed" })
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "inactive", message: "Arcabox 当前未开放每日签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  stateReads = 0
  await mockFetch(call => {
    if (call.method === "GET") {
      stateReads++
      return stateReads === 1
        ? statusReply(stateData())
        : Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
    }
    return Response.json({ code: 500, message: "Check-in failed" })
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  await mockFetch(call => {
    if (call.method === "POST") throw reset()
    return statusReply(stateData())
  }, async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("领取连接中断")
    expect(result.message).toContain("socket hang up")
    expect(result.message).toContain("领取结果尚未确认，未重复发送领取请求")
    expect(result.message).not.toContain("连接中断：领取连接中断")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })

  stateReads = 0
  await mockFetch(call => {
    if (call.method === "POST") throw reset()
    stateReads++
    return stateReads === 1 ? statusReply(stateData()) : statusReply(stateData({ checked_in: true }))
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "done", message: "Arcabox 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })

  await mockFetch(call => {
    if (call.method === "POST") throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" })
    return statusReply(stateData())
  }, async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
    expect(result).toEqual({
      outcome: "failed",
      message: "Arcabox 领取请求异常：The operation timed out；领取结果尚未确认，未重复发送领取请求",
    })
    expect(result.message).not.toContain("领取连接中断")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  const bodyReset = () => ({
    ok: true, status: 200,
    text: async () => { throw reset() },
  })
  await mockFetch(call => call.method === "POST" ? bodyReset() : statusReply(stateData()), async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("领取连接中断")
    expect(result.message).toContain("socket hang up")
    expect(result.message).toContain("未重复发送领取请求")
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })

  stateReads = 0
  await mockFetch(call => {
    if (call.method === "POST") return Response.json({ code: 500, message: "Check-in failed" })
    stateReads++
    if (stateReads === 1) return statusReply(stateData())
    throw new Error("recheck down")
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })).toEqual({
      outcome: "failed",
      message: "Arcabox 签到结果尚未确认；复查签到状态失败：recheck down；未重复发送领取请求",
    })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })

  await mockFetch(call => call.method === "POST"
    ? Response.json({ code: 409, message: "Already checked in today" })
    : statusReply(stateData()), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "done", message: "Arcabox 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })

  await mockFetch(call => call.method === "POST"
    ? Response.json({ code: 0, message: "今日已签到成功", data: stateData({
      checked_in: true, entries: [{ date: "2026-12-28", amount: 0.3 }],
    }) })
    : statusReply(stateData({ entries: [{ date: "2026-12-28", amount: 0.1 }] })), async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "claimed", credit: 0.2, message: "Arcabox 签到成功，获得 0.2 额度" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })

  let negativeReads = 0
  await mockFetch(call => {
    if (call.method === "POST") return Response.json({ code: 500, message: "未能已签到" })
    negativeReads++
    return negativeReads === 1 ? statusReply(stateData()) : statusReply(stateData({ checked_in: true }))
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "done", message: "Arcabox 今天已经签到" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })

  for (const [reply, expected] of [
    [Response.json({ code: 409, message: "already claimed" }), "done"],
    [Response.json({ code: "ALREADY_CHECKED_IN", message: "duplicate request" }), "done"],
    [Response.json({ code: 1, reason: "ALREADY_CHECKED_IN", message: "duplicate request" }), "done"],
    [Response.json({ code: "ALREADY_CLAIMED", message: "duplicate request" }), "done"],
    [Response.json({ code: 1, reason: "ALREADY_CLAIMED", message: "duplicate request" }), "done"],
    [Response.json({ code: "CAPTCHA_REQUIRED", message: "verification required" }), "failed"],
    [Response.json({ code: 1, reason: "TURNSTILE_REQUIRED", message: "verification required" }), "failed"],
  ]) {
    await mockFetch(call => call.method === "POST" ? reply.clone() : statusReply(stateData()), async calls => {
      const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
      expect(result.outcome).toBe(expected)
      expect(result.message).toBe(expected === "done"
        ? "Arcabox 今天已经签到"
        : "Arcabox 要求完成人机验证，插件不会绕过验证码，请在网站手动签到")
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    })
  }

  for (const message of ["Turnstile verification failed", "需要完成人机验证", "captcha required"]) {
    await mockFetch(call => call.method === "POST"
      ? Response.json({ code: 400, message })
      : statusReply(stateData()), async calls => {
      const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
      expect(result).toEqual({
        outcome: "failed",
        message: "Arcabox 要求完成人机验证，插件不会绕过验证码，请在网站手动签到",
      })
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    })
  }

  for (const [reply, expected] of [
    [() => Response.json({ code: 403, message: "签到功能未开启" }), "inactive"],
    [() => Response.json({ code: 403, message: "签到功能未开放" }), "inactive"],
    [() => Response.json({ code: 401, message: "Unauthorized" }, { status: 401 }), "failed"],
  ]) {
    await mockFetch(call => call.method === "POST" ? reply() : statusReply(stateData()), async calls => {
      const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
      expect(result.outcome).toBe(expected)
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    })
  }

  stateReads = 0
  await mockFetch(call => {
    if (call.method === "POST") return new Response("<html>Bad Gateway</html>", { status: 502 })
    stateReads++
    return stateReads === 1 ? statusReply(stateData()) : Response.json({ code: 500, message: "recheck nope" })
  }, async calls => {
    expect(await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" }))
      .toEqual({ outcome: "failed", message: "Arcabox 签到结果尚未确认：HTTP 502；复查结果异常：recheck nope；未重复发送领取请求" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})

test("Arcabox Turnstile/captcha 线索优先于过期标记且不触发续期", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  for (const [payload, message] of [
    [{ reason: "TOKEN_EXPIRED", message: "Turnstile required" }, "Turnstile required"],
    [{ reason: "TOKEN_EXPIRED", message: "captcha token expired" }, "captcha token expired"],
    [{ code: "TURNSTILE_TOKEN_EXPIRED", message: "token expired" }, "token expired"],
    [{ code: "CAPTCHA_REQUIRED", message: "invalid token" }, "invalid token"],
  ]) {
    let refreshCalls = 0
    await mockFetch(() => Response.json({ code: 1, ...payload }), async calls => {
      const result = await performArcaboxCheckin({
        site: requestSite, token: "arcabox-access",
        refresh: async () => { refreshCalls++; return "arcabox-fresh" },
      })
      expect(result).toEqual({ outcome: "failed", message: `读取 Arcabox 签到状态失败：${message}` })
      expect(refreshCalls).toBe(0)
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
})

test("Arcabox 英文否定短语不会误判已签并进入只读复查", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  const phrases = [
    "not-already-checked-in",
    "failed to already-check-in",
    "failed-to-already-check-in",
    "failed-to-already-checked-in",
    "not already checked in",
  ]
  for (const phrase of phrases) {
    await mockFetch(call => call.method === "POST"
      ? Response.json({ code: 500, message: phrase })
      : statusReply(stateData()), async calls => {
      const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
      expect(result).toEqual({ outcome: "failed", message: `Arcabox 签到失败：${phrase}；未重复发送领取请求` })
      expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
      expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
    })
  }
  for (const phrase of phrases) {
    let reads = 0
    await mockFetch(call => {
      if (call.method === "POST") return Response.json({ code: 500, message: phrase })
      reads++
      return reads === 1 ? statusReply(stateData()) : Response.json({ code: 500, message: "recheck failed" })
    }, async calls => {
      const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
      expect(result).toEqual({
        outcome: "failed",
        message: `Arcabox 签到结果尚未确认：${phrase}；复查结果异常：recheck failed；未重复发送领取请求`,
      })
      expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
      expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
    })
  }
})

test("Arcabox 领取成功分支优先于消息关键词且零额度不输出 credit", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  for (const message of ["您今天已经签到", "Turnstile verification passed"]) {
    await mockFetch(call => call.method === "POST"
      ? Response.json({
        code: 0, message,
        data: stateData({
          checked_in: true,
          entries: [{ date: "2026-12-27", amount: 0.5 }, { date: "2026-12-28", amount: 1.25 }],
        }),
      })
      : statusReply(stateData()), async calls => {
      const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
      expect(result).toEqual({ outcome: "claimed", credit: 1.25, message: "Arcabox 签到成功，获得 1.25 额度" })
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    })
  }
  await mockFetch(call => call.method === "POST"
    ? statusReply(stateData({ checked_in: true, entries: [{ date: "2026-12-28", amount: 0 }] }))
    : statusReply(stateData({ entries: [] })), async calls => {
    const result = await performArcaboxCheckin({ site: requestSite, token: "arcabox-access" })
    expect(result).toEqual({ outcome: "claimed", message: "Arcabox 签到成功" })
    expect(result.credit).toBeUndefined()
    expect("credit" in result).toBe(false)
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })
})

test("Arcabox 签到遇到 AbortSignal 中止时停止重试、领取与复查", async () => {
  const requestSite = { panelBaseUrl: panelBase }
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    const result = await performArcaboxCheckin({
      site: requestSite, token: "arcabox-access", signal: AbortSignal.abort(new Error("fixture already aborted")),
    })
    expect(result).toEqual({ outcome: "failed", message: "Arcabox 签到请求失败：fixture already aborted" })
    expect(calls).toHaveLength(0)
  })

  const retryController = new AbortController()
  let reads = 0
  await mockFetch(() => {
    reads++
    setTimeout(() => retryController.abort(new Error("fixture abort during retry")), 10)
    throw reset()
  }, async calls => {
    const result = await performArcaboxCheckin({
      site: requestSite, token: "arcabox-access", signal: retryController.signal,
    })
    expect(result).toEqual({ outcome: "failed", message: "Arcabox 签到请求失败：fixture abort during retry" })
    expect(calls.map(call => call.method)).toEqual(["GET"])
    expect(reads).toBe(1)
  })

  const claimController = new AbortController()
  await mockFetch(call => {
    if (call.method === "POST") {
      claimController.abort(new Error("fixture abort during claim"))
      throw claimController.signal.reason
    }
    return statusReply(stateData())
  }, async calls => {
    const result = await performArcaboxCheckin({
      site: requestSite, token: "arcabox-access", signal: claimController.signal,
    })
    expect(result).toEqual({ outcome: "failed", message: "Arcabox 签到请求失败：fixture abort during claim" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })

  const recheckController = new AbortController()
  reads = 0
  await mockFetch(call => {
    if (call.method === "POST") return Response.json({ code: 500, message: "Check-in failed" })
    reads++
    if (reads === 1) return statusReply(stateData())
    recheckController.abort(new Error("fixture abort during recheck"))
    throw recheckController.signal.reason
  }, async calls => {
    const result = await performArcaboxCheckin({
      site: requestSite, token: "arcabox-access", signal: recheckController.signal,
    })
    expect(result).toEqual({ outcome: "failed", message: "Arcabox 签到请求失败：fixture abort during recheck" })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
})

test("Arcabox 插件签到复用网页令牌并续期保存，不发送模型请求头；绑定变化后拒绝请求", async () => {
  const hooks = await ArcaboxPlugin({}, {
    modelApiHeaders: { apis: { "GET /v1/models": { "X-Route": "models" } } },
  })
  const auth = authOf({ requestHeaders: { "X-Account": "private" } })
  await mockFetch(call => {
    expect(call.url.href).toBe("https://arcabox.org/api/v1/user/checkin")
    expect(call.headers.get("authorization")).toBe("Bearer arcabox-access")
    expect(call.headers.get("x-user-ui-request")).toBe("1")
    expect(call.headers.has("x-account")).toBe(false)
    expect(call.headers.has("x-route")).toBe(false)
    expect(call.init.redirect).toBe("error")
    return call.method === "POST" ? claimReply() : statusReply(stateData())
  }, async calls => {
    const result = await hooks.auth.checkin(async () => auth)
    expect(result).toMatchObject({ outcome: "claimed", credit: 1.25 })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })

  const noToken = authOf({ panelToken: undefined, accessToken: undefined })
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    const result = await hooks.auth.checkin(async () => noToken)
    expect(result.outcome).toBe("ineligible")
    expect(result.message).toContain("没有方舟Ai 网页会话令牌")
    expect(calls).toHaveLength(0)
  })

  const saved = []
  const input = { client: { auth: { set: async payload => { saved.push(payload) } } } }
  const refreshing = await ArcaboxPlugin(input, {})
  const refreshAuth = authOf()
  await mockFetch(call => {
    if (call.url.pathname === "/api/v1/auth/refresh") {
      expect(call.method).toBe("POST")
      expect(call.headers.has("authorization")).toBe(false)
      expect(call.headers.has("x-user-ui-request")).toBe(false)
      expect(call.headers.get("content-type")).toBe("application/json")
      expect(JSON.parse(call.init.body)).toEqual({ refresh_token: "arcabox-refresh" })
      return Response.json({
        code: 0, message: "success",
        data: { access_token: "arcabox-fresh", refresh_token: "arcabox-refresh-2", expires_in: 3600 },
      })
    }
    if (call.method === "GET") {
      if (call.headers.get("authorization") === "Bearer arcabox-access") {
        return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
      }
      expect(call.headers.get("authorization")).toBe("Bearer arcabox-fresh")
      return statusReply(stateData())
    }
    expect(call.headers.get("authorization")).toBe("Bearer arcabox-fresh")
    return statusReply(stateData({
      checked_in: true, entries: [{ date: "2026-12-28", amount: 0.75 }],
    }))
  }, async calls => {
    const result = await refreshing.auth.checkin(async () => refreshAuth)
    expect(result).toMatchObject({ outcome: "claimed", credit: 0.75 })
    expect(saved).toHaveLength(1)
    expect(saved[0].path).toEqual({ id: "arcabox" })
    expect(saved[0].body).toMatchObject({
      type: "api", key: "arcabox-model-key", accountId: "arcabox@example.test",
      metadata: {
        sitePreset: "arcabox", accessToken: "arcabox-fresh",
        panelToken: "arcabox-fresh", refreshToken: "arcabox-refresh-2",
      },
    })
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/v1/user/checkin", "POST /api/v1/auth/refresh",
      "GET /api/v1/user/checkin", "POST /api/v1/user/checkin",
    ])
  })

  const noRefresh = await ArcaboxPlugin({}, {})
  await mockFetch(() => Response.json({ code: 401, message: "Unauthorized" }, { status: 401 }), async calls => {
    expect(await noRefresh.auth.checkin(async () => authOf({ refreshToken: undefined })))
      .toEqual({ outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE })
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual(["GET /api/v1/user/checkin"])
  })

  const custom = await ArcaboxPlugin({}, { sites: { arcabox: { baseUrl: "https://arcabox-custom.example.test/v1" } } })
  await mockFetch(() => { throw Error("绑定变更后不应发送凭据") }, async calls => {
    const result = await custom.auth.checkin(async () => auth)
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("重新登录")
    expect(await custom.auth.refresh(auth)).toEqual({})
    await expect(custom.auth.loader(async () => auth)).rejects.toThrow("重新登录")
    expect((await custom.auth.usage(async () => auth)).error).toContain("重新登录")
    const existing = { "existing-model": { id: "existing-model" } }
    expect(await custom.provider.models({ models: existing }, { auth })).toBe(existing)
    expect(calls).toHaveLength(0)
  })
})

test("Arcabox 插件会话续期只更新面板令牌并保留模型 API key", async () => {
  const hooks = await ArcaboxPlugin({}, {})
  const auth = authOf()
  await mockFetch(call => {
    expect(call.url.href).toBe("https://arcabox.org/api/v1/auth/refresh")
    expect(call.method).toBe("POST")
    expect(call.headers.has("authorization")).toBe(false)
    expect(call.headers.has("x-user-ui-request")).toBe(false)
    expect(call.headers.get("content-type")).toBe("application/json")
    expect(call.headers.get("user-agent")).toBe("opencode/1.19.6")
    expect(JSON.parse(call.init.body)).toEqual({ refresh_token: "arcabox-refresh" })
    return Response.json({
      code: 0, message: "success",
      data: { access_token: "arcabox-next", refresh_token: "arcabox-next-refresh", expires_in: 600 },
    })
  }, async calls => {
    const renewed = await hooks.auth.refresh(auth)
    expect(renewed).toMatchObject({
      access: "arcabox-model-key", refresh: "arcabox-next-refresh",
      panelToken: "arcabox-next",
      metadata: {
        sitePreset: "arcabox", panelToken: "arcabox-next",
        accessToken: "arcabox-next", refreshToken: "arcabox-next-refresh",
      },
    })
    expect(renewed.expires).toBeGreaterThan(Date.now())
    expect(calls).toHaveLength(1)
  })
  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect(await hooks.auth.refresh(authOf({ refreshToken: undefined }))).toEqual({})
    expect(calls).toHaveLength(0)
  })
  await mockFetch(() => Response.json({ code: 401, message: "Unauthorized" }, { status: 401 }), async () => {
    expect(await hooks.auth.refresh(auth)).toEqual({})
  })
})

test("Arcabox 网页令牌登录验证会话、自动复用面板密钥并把访问与刷新令牌分开保存", async () => {
  const hooks = await ArcaboxPlugin({}, {})
  const uiHeaders = JSON.stringify({ "X-Model-Private": "private" })
  const modelHeaders = JSON.stringify({ models: { "arcabox-model": { "X-Model": "one" } } })

  await mockFetch(call => {
    expect(call.url.origin).toBe(origin)
    expect(call.init.redirect).toBe("error")
    expect(call.headers.get("accept")).toBe("application/json")
    expect(call.headers.get("authorization")).toBe("Bearer arcabox-access")
    expect(call.headers.get("x-user-ui-request")).toBe("1")
    expect(call.headers.get("user-agent")).toBe("opencode/1.19.6")
    expect(call.headers.has("x-model-private")).toBe(false)
    if (call.url.pathname === "/api/v1/auth/me") {
      expect(call.method).toBe("GET")
      return Response.json({ code: 0, message: "success", data: profile })
    }
    if (call.url.pathname === "/api/v1/keys") {
      expect(call.method).toBe("GET")
      expect(call.url.searchParams.get("page")).toBe("1")
      expect(call.url.searchParams.get("page_size")).toBe("100")
      return Response.json({
        code: 0, message: "success",
        data: {
          items: [{ id: 11, key: "arcabox-panel-key", group_id: 3, status: "active" }],
          page: 1, page_size: 100, total: 1, pages: 1,
        },
      })
    }
    if (call.url.pathname === "/api/v1/groups/available") {
      expect(call.method).toBe("GET")
      return Response.json({ code: 0, message: "success", data: [{ id: 3, name: "Default", rate_multiplier: 1 }] })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const saved = await hooks.auth.methods[2].authorize({
      accessToken: "arcabox-access",
      refreshToken: "arcabox-refresh",
      requestHeaders: uiHeaders,
      modelApiHeaders: modelHeaders,
    })
    expect(saved).toMatchObject({
      type: "success", key: "arcabox-panel-key",
      metadata: {
        sitePreset: "arcabox", baseUrl: "https://arcabox.org/v1", panelBaseUrl: "https://arcabox.org",
        email: "arcabox@example.test", accessToken: "arcabox-access", refreshToken: "arcabox-refresh",
        requestHeaders: { "x-model-private": "private" },
        modelApiHeaders: { models: { "arcabox-model": { "x-model": "one" } } },
        groupKeys: { 3: "arcabox-panel-key" }, primaryGroup: 3,
      },
    })
    expect(saved.access).toBeUndefined()
    expect(saved.refresh).toBeUndefined()
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/v1/auth/me", "GET /api/v1/keys",
      "GET /api/v1/groups/available", "GET /api/v1/keys",
    ])
  })

  await mockFetch(call => {
    expect(call.url.origin).toBe(origin)
    expect(call.headers.get("authorization")).toBe("Bearer arcabox-json-access")
    expect(call.headers.get("x-user-ui-request")).toBe("1")
    if (call.url.pathname === "/api/v1/auth/me") {
      return Response.json({ code: 0, message: "success", data: { email: "json@example.test" } })
    }
    if (call.url.pathname === "/api/v1/groups/available") {
      return Response.json({ code: 0, message: "success", data: [{ id: 3, name: "Default" }] })
    }
    if (call.url.pathname === "/api/v1/keys") {
      return Response.json({
        code: 0, message: "success",
        data: {
          items: [{ id: 11, key: "explicit-key", group_id: 3, status: "active" }],
          page: 1, page_size: 100, total: 1, pages: 1,
        },
      })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const saved = await hooks.auth.methods[2].authorize({
      accessToken: JSON.stringify({ access_token: "arcabox-json-access", refresh_token: "arcabox-json-refresh" }),
      apiKey: "explicit-key",
    })
    expect(saved).toMatchObject({
      type: "success", key: "explicit-key",
      metadata: {
        email: "json@example.test", accessToken: "arcabox-json-access",
        refreshToken: "arcabox-json-refresh", groupKeys: { 3: "explicit-key" }, primaryGroup: 3,
      },
    })
    expect(saved.metadata.requestHeaders).toBeUndefined()
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/v1/auth/me", "GET /api/v1/groups/available", "GET /api/v1/keys",
    ])
  })

  await mockFetch(() => { throw Error("must not fetch") }, async calls => {
    expect(await hooks.auth.methods[2].authorize({})).toEqual({ type: "failed", error: "缺少 access_token" })
    expect((await hooks.auth.methods[2].authorize({ accessToken: "   " })).type).toBe("failed")
    expect((await hooks.auth.methods[2].authorize({ accessToken: "arcabox-access", requestHeaders: '{"Host":"x"}' })).type).toBe("failed")
    expect(calls).toHaveLength(0)
  })

  await mockFetch(() => Response.json({ code: 401, message: "Unauthorized" }, { status: 401 }), async calls => {
    const failed = await hooks.auth.methods[2].authorize({ accessToken: "arcabox-access" })
    expect(failed).toEqual({ type: "failed", error: "网页令牌无效：Unauthorized" })
    expect(calls).toHaveLength(1)
  })
  await mockFetch(() => { throw new Error("network down") }, async () => {
    expect(await hooks.auth.methods[2].authorize({ accessToken: "arcabox-access" }))
      .toEqual({ type: "failed", error: "无法访问面板：network down" })
  })
  await mockFetch(call => {
    if (call.url.pathname === "/api/v1/auth/me") {
      return Response.json({ code: 0, message: "success", data: { email: "arcabox@example.test" } })
    }
    if (call.url.pathname === "/api/v1/keys") {
      return Response.json({
        code: 0, message: "success",
        data: { items: [], page: 1, page_size: 100, total: 0, pages: 0 },
      })
    }
    if (call.url.pathname === "/api/v1/groups/available") {
      return Response.json({ code: 0, message: "success", data: [] })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const failed = await hooks.auth.methods[2].authorize({ accessToken: "arcabox-access" })
    expect(failed).toEqual({
      type: "failed",
      error: "未能确认可用的 API key，请重试登录或使用面板中已绑定分组的 key",
    })
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /api/v1/auth/me", "GET /api/v1/keys", "GET /api/v1/groups/available",
    ])
  })
})

test("Arcabox 浏览器登录回调打开精确邀请注册链接，按 Sub2API 会话自动接手并在结束后关闭", () => {
  const code = `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    let opened = 0, closed = 0, evaluated = 0, mode = "ok";
    const fetchCalls = [];
    const browser = async (url, options) => {
      assert.equal(url, "https://arcabox.org/register?aff=9JFMYW6PEDWA");
      assert.equal(options.targetPrefix, "https://arcabox.org/");
      assert.equal(options.sessionKind, undefined);
      opened++;
      return {
        session: async (timeoutMs) => {
          assert.equal(timeoutMs, 300000);
          if (mode === "empty-null") return null;
          if (mode === "empty-undefined") return undefined;
          if (mode === "empty-object") return {};
          if (mode === "throw") throw Error("session boom");
          if (mode === "fail") return { accessToken: "arcabox-access", refreshToken: "arcabox-refresh", email: "arcabox@example.test", expiresAt: 0 };
          return {
            accessToken: "arcabox-access", refreshToken: "arcabox-refresh",
            email: "arcabox@example.test", expiresAt: 1700000000000,
          };
        },
        evaluate: async () => { evaluated++; throw Error("evaluate must not be used"); },
        close: async () => { closed++; },
      };
    };
    mock.module("./browser.mjs", () => ({ openBrowserSession: browser }));
    assert.equal((await import("./browser.mjs")).openBrowserSession, browser);
    globalThis.WebSocket = class { constructor() { throw Error("Unexpected live WebSocket"); } };
    globalThis.fetch = async (input, init) => {
      const url = new URL(input?.url ?? String(input));
      fetchCalls.push(url.pathname);
      assert.equal(url.origin, "https://arcabox.org");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("authorization"), "Bearer arcabox-access");
      assert.equal(headers.get("x-user-ui-request"), "1");
      assert.equal(headers.get("accept"), "application/json");
      assert.equal(headers.get("new-api-user"), null);
      assert.equal(init.redirect, "error");
      if (mode === "fail") {
        return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 });
      }
      if (url.pathname === "/api/v1/keys") {
        assert.equal(init.method ?? "GET", "GET");
        assert.equal(url.searchParams.get("page"), "1");
        assert.equal(url.searchParams.get("page_size"), "100");
        return Response.json({
          code: 0, message: "success",
          data: {
            items: [{ id: 11, key: "arcabox-panel-key", group_id: 3, status: "active" }],
            page: 1, page_size: 100, total: 1, pages: 1,
          },
        });
      }
      if (url.pathname === "/api/v1/groups/available") {
        assert.equal(init.method ?? "GET", "GET");
        return Response.json({ code: 0, message: "success", data: [{ id: 3, name: "Default" }] });
      }
      throw Error("Unexpected request: " + url.pathname);
    };
    const { ArcaboxPlugin } = await import("./index.mjs");
    const hooks = await ArcaboxPlugin({}, {});
    const start = await hooks.auth.methods[0].authorize();
    assert.equal(start.method, "auto");
    assert.equal(start.url, "");
    assert.equal(start.opened, true);
    assert.equal(start.instructions, "在刚打开的浏览器窗口里登录 方舟Ai（arcabox.org），登录完插件会自动接手。");
    const saved = await start.callback();
    assert.equal(saved.type, "success");
    assert.equal(saved.key, undefined);
    assert.equal(saved.access, "arcabox-panel-key");
    assert.equal(saved.refresh, "arcabox-refresh");
    assert.equal(saved.expires, 1700000000000);
    assert.equal(saved.panelToken, "arcabox-access");
    assert.equal(saved.accountId, "arcabox@example.test");
    assert.deepEqual(saved.metadata, {
      sitePreset: "arcabox",
      baseUrl: "https://arcabox.org/v1",
      panelBaseUrl: "https://arcabox.org",
      email: "arcabox@example.test",
      panelToken: "arcabox-access",
      refreshToken: "arcabox-refresh",
      groupKeys: { 3: "arcabox-panel-key" },
      primaryGroup: 3,
    });
    assert.deepEqual(fetchCalls, ["/api/v1/keys", "/api/v1/groups/available", "/api/v1/keys"]);
    assert.equal(evaluated, 0);
    assert.equal(opened, 1);
    assert.equal(closed, 1);

    mode = "fail";
    const failStart = await hooks.auth.methods[0].authorize();
    const failed = await failStart.callback();
    assert.equal(failed.type, "failed");
    assert.equal(failed.error, "未能确认可用的 API key，请重试登录或使用面板中已绑定分组的 key");
    assert.equal(opened, 2);
    assert.equal(closed, 2);

    mode = "throw";
    const throwStart = await hooks.auth.methods[0].authorize();
    const thrown = await throwStart.callback();
    assert.equal(thrown.type, "failed");
    assert.equal(thrown.error, "session boom");
    assert.equal(opened, 3);
    assert.equal(closed, 3);

    for (const emptyMode of ["empty-null", "empty-undefined", "empty-object"]) {
      mode = emptyMode;
      const before = fetchCalls.length;
      const openedBefore = opened;
      const closedBefore = closed;
      const empty = await hooks.auth.methods[0].authorize();
      const emptyResult = await empty.callback();
      assert.equal(emptyResult.type, "failed");
      assert.equal(emptyResult.error, "登录超时了，请重新发起登录");
      assert.equal(fetchCalls.length, before);
      assert.equal(opened, openedBefore + 1);
      assert.equal(closed, closedBefore + 1);
    }
    assert.equal(opened, 6);
    assert.equal(closed, 6);
    assert.equal(evaluated, 0);
    console.log("offline-arcabox-browser-callback-ok");
  `
  const result = spawnSync(process.execPath, ["-e", code], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, XINGCHI_BROWSER: process.execPath },
    encoding: "utf8", windowsHide: true, timeout: 15000,
  })
  expect(result.error).toBeUndefined()
  expect(result.stderr).toBe("")
  expect(result.status).toBe(0)
  expect(result.stdout.trim()).toBe("offline-arcabox-browser-callback-ok")
})

test("Arcabox 模型列表与用量读取网关和面板签到，失败时回退面板余额并按需续期", async () => {
  const hooks = await ArcaboxPlugin({}, {})
  const auth = authOf({
    requestHeaders: { "X-Account": "private" },
    modelApiHeaders: { models: { "arcabox-model": { "X-Model": "private" } } },
  })

  const modelAuth = authOf({ panelToken: undefined, accessToken: undefined })
  await mockFetch(call => {
    expect(call.url.origin).toBe(origin)
    expect(call.method).toBe(call.url.pathname === "/v1/responses" ? "POST" : "GET")
    expect(call.headers.get("authorization")).toBe("Bearer arcabox-model-key")
    expect(call.headers.has("x-user-ui-request")).toBe(false)
    if (call.url.pathname === "/v1/responses") {
      expect(call.init.redirect).toBe("error")
      return Response.json({ output: [] })
    }
    expect(call.url.pathname).toBe("/v1/models")
    return Response.json({ data: [{ id: "arcabox-model", display_name: "Fixture model" }] })
  }, async calls => {
    const models = await hooks.provider.models({ models: {} }, { auth: modelAuth })
    expect(Object.keys(models)).toEqual(["arcabox-model"])
    expect(models["arcabox-model"].api.url).toBe("https://arcabox.org/v1")
    expect(calls.filter(call => call.url.pathname === "/v1/models")).toHaveLength(1)
    expect(calls.every(call => ["/v1/models", "/v1/responses"].includes(call.url.pathname))).toBe(true)
  })

  await mockFetch(call => {
    if (call.url.pathname === "/v1/usage") {
      expect(call.url.href).toBe("https://arcabox.org/v1/usage")
      expect(call.method).toBe("GET")
      expect(call.headers.get("authorization")).toBe("Bearer arcabox-model-key")
      expect(call.headers.get("user-agent")).toBe("opencode/1.19.6")
      return Response.json({
        balance: 12.5, remaining: 12.5, unit: "USD", mode: "unrestricted", planName: "standard",
        usage: {
          today: { requests: 2, total_tokens: 1000, actual_cost: 1.5 },
          total: { actual_cost: 7.5 },
        },
        daily_usage: [{ date: "2026-12-28", actual_cost: 1.5 }],
      })
    }
    if (call.url.pathname === "/api/v1/auth/me" || call.url.pathname === "/api/v1/user/checkin") {
      expect(call.url.origin).toBe(origin)
      expect(call.method).toBe("GET")
      expect(call.headers.get("authorization")).toBe("Bearer arcabox-access")
      expect(call.headers.get("x-user-ui-request")).toBe("1")
      expect(call.headers.get("user-agent")).toBe("opencode/1.19.6")
      expect(call.headers.has("x-account")).toBe(false)
      expect(call.headers.has("x-model")).toBe(false)
      if (call.url.pathname === "/api/v1/auth/me") {
        return Response.json({ code: 0, message: "success", data: profile })
      }
      return statusReply(stateData())
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const reading = await hooks.auth.usage(async () => auth)
    expect(reading.error).toBeUndefined()
    expect(reading.balance).toBe("12.50 USD")
    expect(reading.plan).toBe("standard")
    expect(reading.windows.map(window => window.name)).toEqual([
      "额度", "今日消费", "每日签到", "专属额度", "每日自动签到调度",
    ])
    expect(reading.windows[0]).toMatchObject({
      name: "额度", used: 37.5, amount: 7.5, limit: 20, unit: "USD",
      display: "7.50 / 20.00 USD · 剩余 62.5%",
    })
    expect(reading.windows[1]).toMatchObject({
      name: "今日消费", display: "1.50 USD · 2 次请求 · 1000 tokens", aside: true,
    })
    expect(reading.windows[2]).toMatchObject({ name: "每日签到", display: "今日可签到", aside: true })
    expect(reading.windows[3]).toMatchObject({ name: "专属额度", display: "3.25 额度", aside: true })
    expect(reading.windows[4]).toMatchObject({ name: "每日自动签到调度", aside: true })
    expect(calls.map(call => call.url.pathname).sort()).toEqual([
      "/api/v1/auth/me", "/api/v1/user/checkin", "/v1/usage",
    ])
  })

  await mockFetch(call => {
    if (call.url.pathname === "/v1/usage") return new Response("<html>down</html>", { status: 500 })
    if (call.url.pathname === "/api/v1/auth/me") {
      expect(call.headers.get("authorization")).toBe("Bearer arcabox-access")
      return Response.json({ code: 0, message: "success", data: { balance: 8.25, dedicated_balance: 1.5 } })
    }
    if (call.url.pathname === "/api/v1/user/checkin") {
      return statusReply(stateData({ checked_in: true, monthly_count: 4 }))
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const reading = await hooks.auth.usage(async () => auth)
    expect(reading.error).toBeUndefined()
    expect(reading.balance).toBe("8.25 USD")
    expect(reading.windows.map(window => window.name)).toEqual(["每日签到", "专属额度", "每日自动签到调度"])
    expect(reading.windows[0].display).toBe("今日已签到 · 本月 4 天")
    expect(reading.windows[1].display).toBe("1.50 额度")
    expect(calls.filter(call => call.url.pathname === "/api/v1/user/checkin")).toHaveLength(1)
  })

  await mockFetch(call => {
    if (call.url.pathname === "/v1/usage") return new Response("bad gateway", { status: 502 })
    if (call.url.pathname === "/api/v1/auth/me") {
      return Response.json({ code: 0, message: "success", data: { user: { balance: 6.5 } } })
    }
    if (call.url.pathname === "/api/v1/user/checkin") return statusReply({ enabled: false })
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async () => {
    const reading = await hooks.auth.usage(async () => auth)
    expect(reading.error).toBeUndefined()
    expect(reading.balance).toBe("6.50 USD")
    expect(reading.windows.map(window => window.name)).toEqual(["每日签到", "每日自动签到调度"])
    expect(reading.windows[0].display).toBe("当前未开放")
  })

  await mockFetch(call => {
    if (call.url.pathname === "/v1/usage") return new Response("bad gateway", { status: 502 })
    if (call.url.pathname === "/api/v1/auth/me") {
      return Response.json({ code: 0, message: "success", data: { balance: 4.5, dedicated_balance: 0 } })
    }
    if (call.url.pathname === "/api/v1/user/checkin") {
      return Response.json({ code: 0, message: "success", data: { enabled: true } })
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async () => {
    const reading = await hooks.auth.usage(async () => auth)
    expect(reading.error).toBeUndefined()
    expect(reading.balance).toBe("4.50 USD")
    expect(reading.windows.map(window => window.name)).toEqual(["专属额度", "每日自动签到调度"])
    expect(reading.windows[0].display).toBe("0.00 额度")
  })

  const noPanel = authOf({ panelToken: undefined, accessToken: undefined, refreshToken: undefined })
  await mockFetch(call => {
    expect(call.url.href).toBe("https://arcabox.org/v1/usage")
    return new Response("bad gateway", { status: 502 })
  }, async calls => {
    expect(await hooks.auth.usage(async () => noPanel)).toEqual({
      error: "方舟Ai 用量接口返回 HTTP 502；可通过浏览器或网页令牌登录读取面板余额",
      windows: [],
    })
    expect(calls).toHaveLength(1)
  })

  const saved = []
  const input = { client: { auth: { set: async payload => { saved.push(payload) } } } }
  const refreshHooks = await ArcaboxPlugin(input, {})
  const stale = authOf({ panelToken: "arcabox-stale" })
  await mockFetch(call => {
    if (call.url.pathname === "/v1/usage") return new Response("bad gateway", { status: 502 })
    if (call.url.pathname === "/api/v1/auth/refresh") {
      expect(call.method).toBe("POST")
      expect(call.headers.has("authorization")).toBe(false)
      expect(call.headers.has("x-user-ui-request")).toBe(false)
      expect(JSON.parse(call.init.body)).toEqual({ refresh_token: "arcabox-refresh" })
      return Response.json({
        code: 0, message: "success",
        data: { access_token: "arcabox-new", refresh_token: "arcabox-new-refresh", expires_in: 1200 },
      })
    }
    if (call.url.pathname === "/api/v1/auth/me") {
      if (call.headers.get("authorization") === "Bearer arcabox-stale") {
        return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
      }
      expect(call.headers.get("authorization")).toBe("Bearer arcabox-new")
      expect(call.headers.get("x-user-ui-request")).toBe("1")
      return Response.json({ code: 0, message: "success", data: { balance: 9.5, dedicated_balance: 2 } })
    }
    if (call.url.pathname === "/api/v1/user/checkin") {
      if (call.headers.get("authorization") === "Bearer arcabox-stale") {
        return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 })
      }
      expect(call.headers.get("authorization")).toBe("Bearer arcabox-new")
      expect(call.headers.get("x-user-ui-request")).toBe("1")
      return statusReply(stateData({ checked_in: true, monthly_count: 3 }))
    }
    throw Error(`unexpected ${call.method} ${call.url.pathname}`)
  }, async calls => {
    const reading = await refreshHooks.auth.usage(async () => stale)
    expect(reading.error).toBeUndefined()
    expect(reading.balance).toBe("9.50 USD")
    expect(reading.windows.map(window => window.name)).toEqual(["每日签到", "专属额度", "每日自动签到调度"])
    expect(reading.windows[0].display).toBe("今日已签到 · 本月 3 天")
    expect(reading.windows[1].display).toBe("2.00 额度")
    expect(saved).toHaveLength(1)
    expect(saved[0].path).toEqual({ id: "arcabox" })
    expect(saved[0].body).toMatchObject({
      type: "api", key: "arcabox-model-key",
      metadata: {
        sitePreset: "arcabox", accessToken: "arcabox-new",
        panelToken: "arcabox-new", refreshToken: "arcabox-new-refresh",
      },
    })
    expect(calls.filter(call => call.url.pathname === "/api/v1/auth/refresh")).toHaveLength(1)
    expect(calls.filter(call => call.url.pathname === "/api/v1/auth/me")).toHaveLength(2)
    expect(calls.filter(call => call.url.pathname === "/api/v1/user/checkin")).toHaveLength(2)
  })
})
