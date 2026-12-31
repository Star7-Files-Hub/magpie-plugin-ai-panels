import { expect, test } from "bun:test"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import * as plugins from "../index.mjs"
import { SITE_PRESETS, resolveSitePreset } from "../site-presets.mjs"
import { SITE_ICONS } from "../site-icons.mjs"
import { CHECKIN_PATHS } from "../site-checkin.mjs"
import { normalizeApiKeyHeaders, normalizeRequestHeaders, requestHeadersForKey } from "../request-headers.mjs"

const factories = {
  xingchi: plugins.XingchiPlugin, openminds: plugins.OpenMindsPlugin, omniai: plugins.OmniAIPlugin,
  qingxiang: plugins.QingxiangPlugin, yonghe: plugins.YonghePlugin,
}
const checkinFactories = { ...factories, nbapi: plugins.NbapiPlugin }
const legacyFactories = { ...factories, ninek: plugins.NineKPlugin }
const allFactories = { ...legacyFactories, nbapi: plugins.NbapiPlugin, elysia: plugins.ElysiaPlugin, hollowapi: plugins.HollowApiPlugin, arcabox: plugins.ArcaboxPlugin }
const until = new Date(Date.now() + 86400000).toISOString()
const stateOf = id => id === "omniai"
  ? { enabled: true, checked_in: false, can_checkin: true, amount: "30.00", streak: 2, next_reset_at: until }
  : id === "openminds" ? { enabled: true, claimed_today: false, available: 30 }
    : id === "qingxiang" ? { enabled: true, checked_in_today: false, today_reward: 30, current_streak: 2 }
        : id === "yonghe" ? { enabled: true, checked: false, today_amount: 30, streak: 2, month_total: 30 }
          : id === "nbapi" ? { checked_in: false, min_reward: 5, max_reward: 20, next_reset_at: until }
        : { enabled: true, claimed_today: false, amount: 30, total_count: 2, next_claim_at: until }
const wrap = (id, data) => Response.json(id === "openminds" || id === "yonghe" ? data : { code: 0, data })
const doneStateOf = id => id === "omniai" ? { ...stateOf(id), checked_in: true }
  : id === "qingxiang" ? { ...stateOf(id), checked_in_today: true }
    : id === "yonghe" ? { ...stateOf(id), checked: true }
      : id === "nbapi" ? { ...stateOf(id), checked_in: true }
      : { ...stateOf(id), claimed_today: true }
const claimOf = id => id === "qingxiang" ? { reward_amount: 30, current_streak: 3 }
  : id === "yonghe" ? { amount: 30, streak: 3, month_total: 33, balance: 60 }
    : id === "nbapi" ? { claimed: true, reward: 10 }
    : { amount: 30, streak: 3, status: { total_count: 3 } }
const authOf = (id, metadata = {}) => ({ type: "api", key: `fixture-${id}`, accountId: "same@example.test",
  metadata: { panelToken: `session-${id}`, refreshToken: "refresh-1", ...metadata } })

async function mockFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: new URL(url?.url ?? String(url)), method: init.method ?? url?.method ?? "GET", headers: new Headers(init.headers), init }
    calls.push(call)
    return handler(call, calls)
  }
  try { return await run(calls) } finally { globalThis.fetch = original }
}

test("主入口注册十个供应商，预设可选，旧顶层站点选项只作用于星驰", async () => {
  expect(Object.values(plugins).filter(fn => typeof fn === "function")).toHaveLength(10)
  const config = {}
  for (const [id, factory] of Object.entries(allFactories)) {
    const hooks = await factory({}, {})
    await hooks.config(config)
    expect(hooks.auth.provider).toBe(id)
    expect(hooks.auth.icon).toBe(SITE_PRESETS[id].icon)
    expect(hooks.auth.icon).toMatch(/^data:image\/(?:svg\+xml|png);base64,[A-Za-z0-9+/=]+$/)
    expect(hooks.provider.id).toBe(id)
    expect(hooks.auth.methods).toHaveLength(3)
    expect(typeof hooks.auth.checkin).toBe("function")
    expect(hooks.auth.options).toEqual([])
  }
  expect(Object.keys(config.provider)).toEqual(["xingchi", "openminds", "omniai", "qingxiang", "yonghe", "ninek", "nbapi", "elysia", "hollowapi", "arcabox"])
  expect(new Set(Object.values(SITE_PRESETS).map(site => site.icon)).size).toBeGreaterThan(1)
  const existingProvider = { name: "用户自定义的轻享名称", api: "https://custom.example.test/v1" }
  const existingConfig = { provider: { qingxiang: existingProvider } }
  const qingxiang = await plugins.QingxiangPlugin({}, {})
  await qingxiang.config(existingConfig)
  expect(existingConfig.provider.qingxiang).toBe(existingProvider)
  expect(qingxiang.auth.icon).toBe(SITE_PRESETS.qingxiang.icon)
  expect(qingxiang.auth.icon).not.toBe(SITE_PRESETS.xingchi.icon)
  expect(await plugins.XingchiPlugin({}, { presets: ["omniai"] })).toEqual({})
  expect(await plugins.OpenMindsPlugin({}, { sites: { openminds: { enabled: false } } })).toEqual({})
  const options = { baseUrl: "https://legacy.test/v1", apiKeyHeaders: { "fixture-key": { "x-scope": "legacy" } } }
  expect(resolveSitePreset("xingchi", options).baseUrl).toBe("https://legacy.test/v1")
  expect(resolveSitePreset("openminds", options).baseUrl).toBe(SITE_PRESETS.openminds.baseUrl)
  expect(resolveSitePreset("openminds", options).settings.apiKeyHeaders).toEqual({ "fixture-key": { "x-scope": "legacy" } })
  expect(resolveSitePreset("qingxiang").baseUrl).toBe("https://gogo.aiqingxiang.xyz/v1")
  expect(resolveSitePreset("yonghe").baseUrl).toBe("https://a.12300.top/v1")
  expect(resolveSitePreset("ninek").baseUrl).toBe("https://ninek.eu.cc/api/v1")
  expect(resolveSitePreset("ninek").panelKind).toBe("ninek")
  expect(resolveSitePreset("nbapi")).toMatchObject({
    baseUrl: "https://nbapi.moyuhut.top/v1", panelBaseUrl: "https://nbapi.moyuhut.top",
    panelKind: "newapi", checkin: "nbapi",
  })
  expect(resolveSitePreset("elysia")).toMatchObject({
    baseUrl: "https://elysia.h-e.top/v1", panelBaseUrl: "https://elysia.h-e.top",
    loginUrl: "https://elysia.h-e.top/sign-up?aff=qNIM",
    panelKind: "elysia", checkin: "elysia",
  })
  expect(resolveSitePreset("arcabox")).toMatchObject({
    baseUrl: "https://arcabox.org/v1", panelBaseUrl: "https://arcabox.org",
    loginUrl: "https://arcabox.org/register?aff=9JFMYW6PEDWA",
    checkin: "arcabox",
  })
  expect(resolveSitePreset("arcabox").panelKind).toBeUndefined()
  expect(resolveSitePreset("arcabox", { sites: { arcabox: { baseUrl: "https://arcabox.example.test/v1/" } } })).toMatchObject({
    panelBaseUrl: "https://arcabox.example.test", loginUrl: "https://arcabox.example.test/login",
  })
  expect(resolveSitePreset("ninek", { sites: { ninek: { baseUrl: "https://ninek.example.test/api/v1" } } }).panelBaseUrl).toBe("https://ninek.example.test")
  expect(resolveSitePreset("elysia", { sites: { elysia: { baseUrl: "https://elysia.example.test/v1/" } } })).toMatchObject({
    panelBaseUrl: "https://elysia.example.test", loginUrl: "https://elysia.example.test/login",
  })
  expect(resolveSitePreset("hollowapi")).toMatchObject({
    baseUrl: "https://hollowapi.cv/v1", panelBaseUrl: "https://hollowapi.cv",
    loginUrl: "https://hollowapi.cv/sign-up?aff=132m",
    panelKind: "hollowapi", checkin: "hollowapi",
  })
  expect(resolveSitePreset("hollowapi").loginUrl).toBe("https://hollowapi.cv/sign-up?aff=132m")
  expect(resolveSitePreset("hollowapi", { sites: { hollowapi: { baseUrl: "https://hollowapi.example.test/v1/" } } })).toMatchObject({
    panelBaseUrl: "https://hollowapi.example.test", loginUrl: "https://hollowapi.example.test/login",
  })
  expect(() => resolveSitePreset("omniai", { presets: ["omnai"] })).toThrow()
  expect(() => resolveSitePreset("omniai", { sites: { omniai: { baseUrl: "https://user:password@example.test" } } })).toThrow()
})

test("NBAPI 支持面板登录、API key 和 Magpie 原生签到", async () => {
  const hooks = await plugins.NbapiPlugin({}, {})
  expect(hooks.auth.methods).toHaveLength(3)
  expect(hooks.auth.methods.map(method => method.type)).toEqual(["oauth", "api", "api"])
  expect(hooks.auth.methods[0].label).toContain("可自动签到")
  expect(hooks.auth.methods[2].label).toContain("可自动签到")
  expect(typeof hooks.auth.checkin).toBe("function")
  expect(typeof hooks.auth.refresh).toBe("function")
  const saved = hooks.auth.methods[1].authorize({ apiKey: "fixture-nbapi-key" })
  expect(saved.metadata).toMatchObject({ sitePreset: "nbapi", baseUrl: "https://nbapi.moyuhut.top/v1" })
  const auth = { ...saved, type: "api" }
  await mockFetch(call => {
    expect(call.url.origin).toBe("https://nbapi.moyuhut.top")
    expect(call.headers.get("authorization")).toBe("Bearer " + auth.key)
    if (call.url.pathname === "/v1/models") return Response.json({ data: [{ id: "fixture-model" }] })
    if (call.url.pathname === "/v1/usage") return Response.json({ balance: 7 })
    throw Error("unexpected " + call.url.pathname)
  }, async calls => {
    const models = await hooks.provider.models({ models: {} }, { auth })
    expect(models["fixture-model"].api.url).toBe("https://nbapi.moyuhut.top/v1")
    expect((await hooks.auth.usage(async () => auth)).balance).toBe("7.00 USD")
    expect(calls.map(call => call.url.pathname)).toEqual(["/v1/models", "/v1/usage"])
  })
  await mockFetch(call => {
    if (call.url.pathname === "/api/v1/auth/me") return Response.json({ code: 0, data: { email: "nbapi@example.test" } })
    if (call.url.pathname === "/api/v1/keys") return Response.json({ code: 0, data: { items: [{ id: 1, key: "fixture-panel-key", group_id: 3, status: "active" }] } })
    if (call.url.pathname === "/api/v1/groups/available") return Response.json({ code: 0, data: [{ id: 3 }] })
    if (call.url.pathname === "/v1/models") {
      expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-key")
      return Response.json({ data: [{ id: "fixture-panel-model" }] })
    }
    throw Error("unexpected " + call.url.pathname)
  }, async calls => {
    const panel = await hooks.auth.methods[2].authorize({ accessToken: "fixture-panel-session" })
    expect(panel.type).toBe("success")
    expect(panel.key).toBe("fixture-panel-key")
    expect(panel.accountId).toBe("nbapi@example.test")
    expect(panel.metadata).toMatchObject({
      sitePreset: "nbapi", accessToken: "fixture-panel-session",
      groupKeys: { 3: "fixture-panel-key" },
    })
    const auth = { ...panel, type: "api", key: panel.key, panelToken: panel.metadata.accessToken }
    const models = await hooks.provider.models({ models: {} }, { auth })
    expect(models["fixture-panel-model"]).toBeDefined()
    expect(calls.every(call => call.method === "GET")).toBe(true)
    expect(calls.filter(call => call.url.pathname.startsWith("/api/v1/")).every(call => call.headers.get("authorization") === "Bearer fixture-panel-session")).toBe(true)
  })
})

test("移除 AgentRouter 导出、预设和图标后，旧配置仍能加载六站并保留账号和请求头", async () => {
  expect(plugins.AgentRouterPlugin).toBeUndefined()
  expect(SITE_PRESETS.agentrouter).toBeUndefined()
  expect(SITE_ICONS.agentrouter).toBeUndefined()
  expect(() => resolveSitePreset("agentrouter")).toThrow("未知站点预设")
  const options = {
    presets: ["xingchi", "openminds", "omniai", "qingxiang", "yonghe", "agentrouter", "ninek"],
    sites: { agentrouter: { baseUrl: "retired-invalid-url", apiKeyHeaders: "retired-invalid-json" } },
    apiKeyHeaders: { "fixture-existing-key": { "X-Key": "existing" } },
    modelApiHeaders: { models: { "fixture-model": { "X-Model": "existing" } } },
  }
  const originalOptions = structuredClone(options)
  const config = {}
  await mockFetch(() => Response.json({ status: "completed" }), async calls => {
    for (const [id, factory] of Object.entries(legacyFactories)) {
      const hooks = await factory({}, options)
      await hooks.config(config)
      const auth = authOf(id, { autoCheckin: false, requestHeaders: { "X-Account": "existing" } })
      auth.key = "fixture-existing-key"
      const originalAuth = structuredClone(auth)
      const loader = await hooks.auth.loader(async () => auth)
      expect(loader.baseURL).toBe(SITE_PRESETS[id].baseUrl)
      await loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: '{"model":"fixture-model","input":"offline"}' })
      const headers = calls.at(-1).headers
      expect(headers.get("authorization")).toBe("Bearer fixture-existing-key")
      expect(headers.get("x-key")).toBe("existing")
      expect(headers.get("x-model")).toBe("existing")
      expect(headers.get("x-account")).toBe("existing")
      expect((await hooks.auth.checkin(async () => auth)).outcome).toBe("inactive")
      expect(auth).toEqual(originalAuth)
    }
    expect(calls).toHaveLength(6)
    expect(calls.every(call => call.url.hostname !== "agentrouter.org")).toBe(true)
  })
  expect(Object.keys(config.provider)).toEqual(Object.keys(legacyFactories))
  expect(options).toEqual(originalOptions)
})

test("移除 FreeGG 导出、预设和图标后，旧配置中的 freegg 条目被忽略且不影响其他站点", async () => {
  expect(plugins.FreeGGPlugin).toBeUndefined()
  expect(SITE_PRESETS.freegg).toBeUndefined()
  expect(SITE_ICONS.freegg).toBeUndefined()
  expect(() => resolveSitePreset("freegg")).toThrow("未知站点预设")
  const options = { presets: ["freegg", "openminds"], sites: { freegg: { baseUrl: "retired-invalid-url" } } }
  for (const [id, factory] of Object.entries(allFactories)) {
    const hooks = await factory({}, options)
    if (id === "openminds") expect(hooks.auth.provider).toBe(id)
    else expect(hooks).toEqual({})
    expect(await factory({}, { presets: ["freegg"], sites: { freegg: "retired" } })).toEqual({})
  }
  expect(() => resolveSitePreset("openminds", { presets: ["freegg", "unknown"] })).toThrow()
  expect(() => resolveSitePreset("openminds", { sites: { freegg: {}, unknown: {} } })).toThrow()
  expect(resolveSitePreset("ninek", { sites: { freegg: false } }).enabled).toBe(true)
})

test("忽略旧 AgentRouter 条目不会重新启用未选择的站点，也不容忍其他未知预设", async () => {
  const options = { presets: ["agentrouter", "openminds"], sites: { agentrouter: null } }
  for (const [id, factory] of Object.entries(allFactories)) {
    const hooks = await factory({}, options)
    if (id === "openminds") expect(hooks.auth.provider).toBe(id)
    else expect(hooks).toEqual({})
    expect(await factory({}, { presets: ["agentrouter"], sites: { agentrouter: "retired" } })).toEqual({})
  }
  expect(() => resolveSitePreset("openminds", { presets: ["agentrouter", "unknown"] })).toThrow()
  expect(() => resolveSitePreset("openminds", { sites: { agentrouter: {}, unknown: {} } })).toThrow()
  expect(resolveSitePreset("ninek", { sites: { agentrouter: false } }).enabled).toBe(true)
})

test("全局与站点 API key 头按 key 和头名合并，站点覆盖同名头并保留其他全局规则", () => {
  const options = {
    apiKeyHeaders: JSON.stringify({
      "fixture-shared-key": { "X-Shared": "global", "X-Global": "kept" },
      "fixture-global-key": { "X-Global-Only": "kept" },
    }),
    sites: { openminds: { apiKeyHeaders: JSON.stringify({
      "fixture-shared-key": { "x-shared": "site", "X-Site": "local" },
      "fixture-site-key": { "X-Site-Only": "local" },
    }) } },
  }
  expect(resolveSitePreset("openminds", options).settings.apiKeyHeaders).toEqual({
    "fixture-shared-key": { "x-shared": "site", "x-global": "kept", "x-site": "local" },
    "fixture-global-key": { "x-global-only": "kept" },
    "fixture-site-key": { "x-site-only": "local" },
  })
  expect(resolveSitePreset("omniai", options).settings.apiKeyHeaders).toEqual({
    "fixture-shared-key": { "x-shared": "global", "x-global": "kept" },
    "fixture-global-key": { "x-global-only": "kept" },
  })
})

for (const [id, factory] of Object.entries(allFactories)) {
  test(`${id} 顶层 key 专属头只匹配实际 key，跨域请求剥离这些头`, async () => {
    const hooks = await factory({}, {
      apiKeyHeaders: { "fixture-global-key": { "X-Key-Route": "global-route" } },
      sites: { [id]: { probeTools: false } },
    })
    const matching = await hooks.auth.loader(async () => ({ type: "api", key: "fixture-global-key" }))
    const other = await hooks.auth.loader(async () => ({ type: "api", key: "fixture-other-key" }))
    await mockFetch(() => Response.json({ status: "completed" }), async calls => {
      const init = { method: "POST", body: '{"model":"fixture-model","input":"offline"}' }
      await matching.fetch(`${matching.baseURL}/responses`, init)
      await other.fetch(`${other.baseURL}/responses`, init)
      await matching.fetch("https://outside.example.test/v1/responses", {
        ...init,
        headers: { authorization: "Bearer fixture-global-key", "X-Key-Route": "global-route" },
      })
      expect(calls).toHaveLength(3)
      expect(calls[0].headers.get("x-key-route")).toBe("global-route")
      expect(calls[0].headers.get("authorization")).toBe("Bearer fixture-global-key")
      expect(calls[0].init.redirect).toBe("manual")
      expect(calls[1].headers.has("x-key-route")).toBe(false)
      expect(calls[1].headers.get("authorization")).toBe("Bearer fixture-other-key")
      expect(calls[2].headers.has("x-key-route")).toBe(false)
      expect(calls[2].headers.has("authorization")).toBe(false)
    })
  })
}

test("新安装、设置不可读或仅其他站点曾关闭时，未声明的旧选项不会阻止 Magpie 签到", async () => {
  const directory = await mkdtemp(join(tmpdir(), "panel-checkin-"))
  const file = join(directory, "settings.json")
  const input = { directory, project: { id: "magpie" }, magpie: { option: () => false } }
  const otherDisabled = JSON.stringify({ pluginOptions: { xingchi: { "auto-checkin": false }, openminds: {} } })
  try {
    await mockFetch(() => wrap("openminds", doneStateOf("openminds")), async calls => {
      for (const settings of [undefined, "{", otherDisabled]) {
        if (settings !== undefined) await writeFile(file, settings)
        const hooks = await plugins.OpenMindsPlugin(input, {})
        expect(hooks.auth.options).toEqual([])
        expect((await hooks.auth.checkin(async () => authOf("openminds"))).outcome).toBe("done")
        if (settings === undefined) expect(await readdir(directory)).not.toContain("settings.json")
        else expect(await readFile(file, "utf8")).toBe(settings)
      }
      expect(calls.map(call => call.method)).toEqual(["GET", "GET", "GET"])
    })
  } finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !directory.startsWith(join(tmpdir(), "panel-checkin-"))) throw Error("Unexpected test directory")
    await rm(directory, { recursive: true, force: true })
  }
})

for (const [id, factory] of Object.entries(legacyFactories)) {
  test(`${id} 仅旧版明确关闭时展示恢复选项，恢复后原生调度生效且不改写宿主配置`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "panel-checkin-"))
    const file = join(directory, "settings.json")
    const settings = { pluginCheckins: { [id]: true }, pluginOptions: { [id]: { "auto-checkin": false } } }
    const input = { directory, project: { id: "magpie" }, magpie: { option: (provider, key) => settings.pluginOptions[provider]?.[key] === true } }
    const done = () => id === "ninek" ? Response.json({ code: 200, data: { enabled: true, checkedIn: true, rewardAmount: 0.25 } }) : wrap(id, doneStateOf(id))
    try {
      const disabled = "\uFEFF" + JSON.stringify(settings)
      await writeFile(file, disabled)
      await mockFetch(done, async calls => {
        const hooks = await factory(input, {})
        expect(hooks.auth.options).toEqual([expect.objectContaining({ key: "auto-checkin", default: false })])
        expect((await hooks.auth.checkin(async () => authOf(id))).outcome).toBe("inactive")
        const noOptionApi = await factory({ directory, magpie: {} }, {})
        expect((await noOptionApi.auth.checkin(async () => authOf(id))).outcome).toBe("inactive")
        expect(calls).toHaveLength(0)
        expect(await readFile(file, "utf8")).toBe(disabled)

        settings.pluginOptions[id]["auto-checkin"] = true
        const restored = JSON.stringify(settings)
        await writeFile(file, restored)
        expect((await hooks.auth.checkin(async () => authOf(id))).outcome).toBe("done")
        const reloaded = await factory(input, {})
        expect(reloaded.auth.options).toEqual([])
        // The actual host returns false for every key the plugin no longer declares.
        input.magpie.option = () => false
        expect((await reloaded.auth.checkin(async () => authOf(id))).outcome).toBe("done")
        expect(await readFile(file, "utf8")).toBe(restored)
        expect(calls.filter(call => call.url.pathname !== "/api/v1/lottery").map(call => call.method)).toEqual(["GET", "GET"])
        expect(calls.filter(call => call.url.pathname === "/api/v1/lottery")).toHaveLength(id === "xingchi" ? 2 : 0)
      })
    } finally {
      if (dirname(resolve(directory)) !== resolve(tmpdir()) || !directory.startsWith(join(tmpdir(), "panel-checkin-"))) throw Error("Unexpected test directory")
      await rm(directory, { recursive: true, force: true })
    }
  })
}

test("自定义地址同步到浏览器登录、面板与网关，显式登录 URL 优先", () => {
  const site = resolveSitePreset("openminds", { sites: { openminds: { baseUrl: "https://gateway.test/v1/" } } })
  expect(site.baseUrl).toBe("https://gateway.test/v1")
  expect(site.panelBaseUrl).toBe("https://gateway.test")
  expect(site.loginUrl).toBe("https://gateway.test/login")
  expect(resolveSitePreset("xingchi").loginUrl).toBe("https://xingchiapi.com/register?aff=Q7WG5PLSS9H5")
  expect(resolveSitePreset("elysia").loginUrl).toBe("https://elysia.h-e.top/sign-up?aff=qNIM")
  expect(resolveSitePreset("hollowapi").loginUrl).toBe("https://hollowapi.cv/sign-up?aff=132m")
  expect(resolveSitePreset("xingchi", { sites: { xingchi: { loginUrl: "https://login.test/register?aff=fixture" } } }).loginUrl).toBe("https://login.test/register?aff=fixture")
  expect(() => resolveSitePreset("xingchi", { sites: { xingchi: { loginUrl: "https://login.test/register#fragment" } } })).toThrow()
  expect(() => resolveSitePreset("xingchi", { sites: { xingchi: { baseUrl: "https://gateway.test/v1?query=1" } } })).toThrow()
  expect(resolveSitePreset("omniai", { sites: { omniai: { panelBaseUrl: "https://panel.test", loginUrl: "https://login.test/login" } } }).loginUrl).toBe("https://login.test/login")
  for (const id of Object.keys(SITE_PRESETS)) {
    expect(() => resolveSitePreset(id, { sites: { [id]: { baseUrl: "http://insecure.test/v1" } } }))
      .toThrow(/HTTPS URL（不允许明文 HTTP）/)
    expect(() => resolveSitePreset(id, { sites: { [id]: { baseUrl: "http://127.0.0.1:8080/v1" } } }))
      .toThrow(/HTTPS URL（不允许明文 HTTP）/)
    expect(() => resolveSitePreset(id, { sites: { [id]: { panelBaseUrl: "http://insecure.test" } } }))
      .toThrow(/HTTPS URL（不允许明文 HTTP）/)
    expect(() => resolveSitePreset(id, { sites: { [id]: { loginUrl: "http://insecure.test/login" } } }))
      .toThrow(/HTTPS URL（不允许明文 HTTP）/)
  }
})

for (const [id, factory] of Object.entries(checkinFactories)) {
  test(`${id} 使用专属签到路由、网页令牌和金额字段，不发送 API key 请求头`, async () => {
    const auth = authOf(id, { requestHeaders: { "x-secret": "gateway-only", authorization: "Bearer gateway-only" } })
    const hooks = await factory({ magpie: { option: () => false } }, {})
    await mockFetch(call => {
      expect(call.url.origin).toBe(new URL(SITE_PRESETS[id].panelBaseUrl).origin)
      expect(call.headers.get("authorization")).toBe(`Bearer session-${id}`)
      expect(call.headers.has("x-secret")).toBe(false)
      expect(call.init.redirect).toBe("error")
      if (id === "nbapi") {
        expect(call.headers.get("x-user-ui-request")).toBe("1")
        expect(call.headers.get("content-type")).toBe("application/json")
        expect(call.init.body).toBeUndefined()
        expect(call.url.searchParams.get("timezone")).toBe(call.method === "GET" ? "Asia/Shanghai" : null)
      }
      return call.method === "POST" ? wrap(id, claimOf(id)) : wrap(id, stateOf(id))
    }, async calls => {
      const result = await hooks.auth.checkin(async () => auth)
      expect(result.outcome).toBe("claimed")
      expect(result.credit).toBe(id === "nbapi" ? 10 : 30)
      expect(calls.map(c => `${c.method} ${c.url.pathname}`)).toEqual([
        `GET ${CHECKIN_PATHS[id].status}`, `POST ${CHECKIN_PATHS[id].claim}`,
        ...(id === "xingchi" ? ["GET /api/v1/lottery"] : []),
      ])
      if (id === "xingchi" || id === "omniai" || id === "nbapi") expect(result.until).toBe(until)
      else expect(result.until).toBeUndefined()
    })
  })

  test(`${id} 已签与无效状态不发 POST，缺网页会话不发请求`, async () => {
    const hooks = await factory({}, {})
    let state = doneStateOf(id)
    await mockFetch(() => wrap(id, state), async calls => {
      expect((await hooks.auth.checkin(async () => authOf(id))).outcome).toBe("done")
      state = id === "nbapi" ? {} : { enabled: false }
      expect((await hooks.auth.checkin(async () => authOf(id))).outcome).toBe(id === "nbapi" ? "failed" : "inactive")
      expect(calls.every(call => call.method === "GET")).toBe(true)
      expect((await hooks.auth.checkin(async () => ({ type: "api", key: "fixture-key" }))).outcome).toBe("ineligible")
      expect(calls.filter(call => call.url.pathname !== "/api/v1/lottery")).toHaveLength(2)
      expect(calls.filter(call => call.url.pathname === "/api/v1/lottery")).toHaveLength(id === "xingchi" ? 1 : 0)
    })
  })

  test(`${id} 非 JSON、错误结构及 HTTP 200 业务失败不会触发签到`, async () => {
    const hooks = await factory({}, {})
    for (const reply of [() => new Response("<html>login</html>"), () => Response.json({}), () => Response.json({ code: 500, message: "failed" })]) {
      await mockFetch(reply, async calls => {
        expect((await hooks.auth.checkin(async () => authOf(id))).outcome).toBe("failed")
        expect(calls).toHaveLength(1)
        expect(calls[0].method).toBe("GET")
      })
    }
  })

  test(`${id} 续期只写回当前供应商并保留 key 请求头和账号数据`, async () => {
    const writes = []
    const auth = authOf(id, { requestHeaders: { "x-user": "one" }, groupKeys: { 1: "fixture-group" } })
    const hooks = await factory({ client: { auth: { set: async write => writes.push(write) } } }, {})
    await mockFetch(call => {
      if (call.url.pathname === "/api/v1/auth/refresh") return Response.json({ code: 0, data: { access_token: "session-new", refresh_token: "refresh-new", expires_in: 3600 } })
      if (call.headers.get("authorization") !== "Bearer session-new") return Response.json({ code: 401 }, { status: 401 })
      return call.method === "POST" ? wrap(id, claimOf(id)) : wrap(id, stateOf(id))
    }, async calls => {
      expect((await hooks.auth.checkin(async () => auth)).outcome).toBe("claimed")
      expect(calls.filter(c => c.url.pathname.endsWith("/auth/refresh"))).toHaveLength(1)
      expect(writes).toHaveLength(1)
      expect(writes[0].path.id).toBe(id)
      expect(writes[0].body.metadata).toMatchObject({ panelToken: "session-new", accessToken: "session-new", requestHeaders: { "x-user": "one" }, groupKeys: { 1: "fixture-group" } })
    })
  })

  test(`${id} API key 登录保存独立请求头并绑定站点，网关、模型和用量均携带`, async () => {
    const hooks = await factory({}, { sites: { [id]: { probeTools: false } } })
    const saved = await hooks.auth.methods[1].authorize({ apiKey: "fixture-key", requestHeaders: '{"User-Agent":"CustomClient/1","X-Route":"route-a"}' })
    expect(saved.type).toBe("success")
    expect(saved.metadata.sitePreset).toBe(id)
    const auth = { ...saved, type: "api" }
    await mockFetch(call => {
      expect(call.headers.get("x-route")).toBe("route-a")
      expect(call.headers.get("user-agent")).toBe("CustomClient/1")
      expect(call.headers.get("authorization")).toBe("Bearer fixture-key")
      if (call.url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture-model" }] })
      if (call.url.pathname.endsWith("/usage")) return Response.json({ balance: 45 })
      return Response.json({ status: "completed" })
    }, async calls => {
      const loader = await hooks.auth.loader(async () => auth)
      await loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: '{"model":"fixture-model","input":"hi"}' })
      const models = await hooks.provider.models({ models: {} }, { auth })
      expect(models["fixture-model"].api.url).toBe(SITE_PRESETS[id].baseUrl)
      expect((await hooks.auth.usage(async () => auth)).balance).toBe("45.00 USD")
      expect(calls).toHaveLength(3)
      expect(calls.every(c => c.url.origin === new URL(SITE_PRESETS[id].baseUrl).origin)).toBe(true)
    })
  })
}

test("OpenMinds 余额已满、OmniAI 不可签时不领取；重复提交按已领取处理", async () => {
  for (const id of ["openminds", "omniai"]) {
    const hooks = await factories[id]({}, {})
    let state = { ...stateOf(id), ...(id === "openminds" ? { available: 0 } : { can_checkin: false }) }
    await mockFetch(call => call.method === "POST"
      ? Response.json({ error: "already claimed" }, { status: 409 }) : wrap(id, state), async calls => {
      expect((await hooks.auth.checkin(async () => authOf(id))).outcome).toBe("ineligible")
      expect(calls).toHaveLength(1)
    })
    let reads = 0
    await mockFetch(call => call.method === "POST" ? Response.json({ error: "already claimed" }, { status: 409 })
      : wrap(id, { ...stateOf(id), ...(reads++ ? { claimed_today: true, checked_in: true } : {}) }), async calls => {
      expect((await hooks.auth.checkin(async () => authOf(id))).outcome).toBe("done")
      expect(calls.filter(c => c.method === "POST")).toHaveLength(1)
    })
  }
})

test("OpenMinds 与 OmniAI 网关用量缺失时回退面板余额，不触发星驰抽奖", async () => {
  for (const id of ["openminds", "omniai"]) {
    const hooks = await factories[id]({}, {})
    await mockFetch(call => {
      if (call.url.pathname === "/v1/usage") return Response.json({ error: "unsupported_endpoint" }, { status: 404 })
      if (call.url.pathname === "/api/v1/auth/me") return Response.json({ code: 0, data: { balance: 18 } })
      if (call.url.pathname === CHECKIN_PATHS[id].status) return wrap(id, stateOf(id))
      throw Error(`unexpected ${call.url.pathname}`)
    }, async calls => {
      const result = await hooks.auth.usage(async () => authOf(id))
      expect(result.balance).toBe("18.00 USD")
      expect(result.windows.map(window => window.name)).toContain("每日自动签到调度")
      expect(result.windows.some(window => window.name === "每日领取" || window.name === "每日签到")).toBe(true)
      expect(calls.every(c => c.method === "GET" && !c.url.pathname.includes("lottery"))).toBe(true)
    })
  }
})

test("网页令牌登录复用面板 key，避免 OpenMinds 自动选取时出现未定义引用", async () => {
  const hooks = await plugins.OpenMindsPlugin({}, {})
  await mockFetch(call => {
    if (call.url.pathname.endsWith("/auth/me")) return Response.json({ code: 0, data: { email: "fixture@example.test" } })
    if (call.url.pathname.endsWith("/keys")) return Response.json({ code: 0, data: { items: [{ id: 1, key: "fixture-existing", group_id: 3, status: "active" }] } })
    if (call.url.pathname.endsWith("/groups/available")) return Response.json({ code: 0, data: [{ id: 3 }] })
    throw Error(`unexpected ${call.url.pathname}`)
  }, async calls => {
    const result = await hooks.auth.methods[2].authorize({ accessToken: "session", requestHeaders: '{"X-Route":"three"}' })
    expect(result.type).toBe("success")
    expect(result.key).toBe("fixture-existing")
    expect(result.metadata.requestHeaders).toEqual({ "x-route": "three" })
    expect(result.metadata.groupKeys).toEqual({ 3: "fixture-existing" })
    expect(calls.every(c => c.method === "GET")).toBe(true)
  })
})

test("按实际分组 key 选择请求头，不把主 key 的请求头复制给其他 key", async () => {
  const auth = authOf("omniai", { requestHeaders: { "x-route": "primary" }, groupKeys: { 7: "fixture-group" }, modelGroups: { "fixture-model": 7 } })
  const hooks = await plugins.OmniAIPlugin({}, { sites: { omniai: { apiKeyHeaders: { "fixture-group": { "X-Route": "group-seven" } } } } })
  const loader = await hooks.auth.loader(async () => auth)
  await mockFetch(call => {
    expect(call.headers.get("authorization")).toBe("Bearer fixture-group")
    expect(call.headers.get("x-route")).toBe("group-seven")
    return Response.json({ status: "completed" })
  }, () => loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: '{"model":"fixture-model","input":"hi"}' }))
  expect(requestHeadersForKey(auth, "unconfigured-group", new Map())).toEqual({})
})

test("额外头校验不泄露 key；大小写不敏感合并，明确指定的 key 头优先", () => {
  const auth = { key: "fixture-key", metadata: { requestHeaders: { "X-Route": "account", "X-Default": "one" } } }
  const perKey = normalizeApiKeyHeaders({ "fixture-key": { "x-route": "override" } })
  expect(requestHeadersForKey(auth, "fixture-key", perKey)).toEqual({ "x-default": "one", "x-route": "override" })
  for (const input of [[], { Host: "example.test" }, { "x-a": 123 }, { "x-a": "a\r\nb" }, { "Bad Header": "x" }, "not json"]) {
    expect(() => normalizeRequestHeaders(input)).toThrow()
  }
  try { normalizeApiKeyHeaders({ "fixture-secret-key": { Host: "x" } }) } catch (error) {
    expect(error.message).not.toContain("fixture-secret-key")
  }
})

test("工具探测携带 key 专属头，切换请求头后不会沿用旧通道的探测缓存", async () => {
  const hooks = await plugins.OmniAIPlugin({}, { sites: { omniai: { probeTools: true } } })
  const auth = { type: "api", key: "fixture-probe-key", metadata: { requestHeaders: { "x-channel": "first" } } }
  await mockFetch(call => {
    if (call.url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture-probe-model" }] })
    expect(call.url.pathname).toBe("/v1/responses")
    expect(call.headers.get("authorization")).toBe("Bearer fixture-probe-key")
    return call.headers.get("x-channel") === "first" ? Response.json({ status: "completed" })
      : Response.json({ error: { message: "requires Responses for tool calls; this account only supports Chat Completions" } }, { status: 400 })
  }, async calls => {
    expect((await hooks.provider.models({ models: {} }, { auth }))["fixture-probe-model"].tool_call).toBe(true)
    auth.metadata.requestHeaders["x-channel"] = "second"
    expect((await hooks.provider.models({ models: {} }, { auth }))["fixture-probe-model"].tool_call).toBe(false)
    expect(calls.filter(call => call.url.pathname.endsWith("/responses")).map(call => call.headers.get("x-channel"))).toEqual(["first", "second"])
  })
})

test("领取期间令牌过期可续期一次；领取响应格式异常不能误报成功", async () => {
  const hooks = await plugins.OmniAIPlugin({}, {})
  const auth = authOf("omniai")
  let posts = 0
  await mockFetch(call => {
    if (call.url.pathname.endsWith("/auth/refresh")) return Response.json({ code: 0, data: { access_token: "renewed-session" } })
    if (call.method === "POST") {
      posts++
      return call.headers.get("authorization") === "Bearer renewed-session"
        ? wrap("omniai", { amount: 30, streak: 3 }) : Response.json({ code: 401 }, { status: 401 })
    }
    return wrap("omniai", stateOf("omniai"))
  }, async () => {
    expect((await hooks.auth.checkin(async () => auth)).outcome).toBe("claimed")
    expect(posts).toBe(2)
  })
  await mockFetch(call => call.method === "POST" ? Response.json({ code: 0, data: {} }) : wrap("omniai", stateOf("omniai")), async calls => {
    expect((await hooks.auth.checkin(async () => auth)).outcome).toBe("failed")
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  })
})

test("配置域名以外的请求无账号凭据，带 key 请求头的请求禁止自动重定向", async () => {
  const hooks = await plugins.OpenMindsPlugin({}, {})
  const auth = { type: "api", key: "fixture-key", metadata: { requestHeaders: { "X-Secret": "private" } } }
  const loader = await hooks.auth.loader(async () => auth)
  await mockFetch(() => new Response(null, { status: 302, headers: { location: "https://other.test/" } }), async calls => {
    await loader.fetch(`${loader.baseURL}/responses`, { headers: { "x-api-key": "fixture-key" } })
    expect(calls[0].init.redirect).toBe("manual")
    await loader.fetch("https://other.test/responses", { headers: { authorization: "Bearer fixture-key", "x-api-key": "fixture-key", "x-secret": "private" } })
    expect(calls[1].headers.has("authorization")).toBe(false)
    expect(calls[1].headers.has("x-api-key")).toBe(false)
    expect(calls[1].headers.has("x-secret")).toBe(false)
  })
})

test("新站点保留客户端协议字段和 Claude system，默认不运行星驰协议改写", async () => {
  for (const factory of [plugins.OpenMindsPlugin, plugins.OmniAIPlugin]) {
    const hooks = await factory({}, {})
    const loader = await hooks.auth.loader(async () => ({ type: "api", key: "fixture-key" }))
    for (const model of ["claude-opus-5", "vendor-g7"]) {
      const body = JSON.stringify({ model, store: true, previous_response_id: "response-1", system: "custom", input: "hello" })
      await mockFetch(call => {
        expect(call.init.body).toBe(body)
        expect(call.headers.get("user-agent")).toBe("Caller/2")
        return Response.json({ status: "completed" })
      }, () => loader.fetch(`${loader.baseURL}/responses`, { method: "POST", headers: { "user-agent": "Caller/2" }, body }))
    }
  }
})

test("修改站点域名后拒绝复用旧凭据，防止将旧令牌发往新站点", async () => {
  const old = await plugins.OmniAIPlugin({}, {})
  const saved = await old.auth.methods[1].authorize({ apiKey: "fixture-key" })
  const auth = { ...saved, type: "api" }
  const changed = await plugins.OmniAIPlugin({}, { sites: { omniai: { baseUrl: "https://new.test/v1" } } })
  await mockFetch(() => { throw Error("must not send") }, async calls => {
    expect((await changed.auth.checkin(async () => auth)).outcome).toBe("failed")
    expect((await changed.auth.usage(async () => auth)).error).toContain("重新登录")
    await expect(changed.auth.loader(async () => auth)).rejects.toThrow("重新登录")
    expect(await changed.auth.refresh(auth)).toEqual({})
    expect(calls).toHaveLength(0)
  })
})

test("历史账号没有站点元数据时只允许在原预设地址上继续使用", async () => {
  const hooks = await plugins.OpenMindsPlugin({}, {})
  const legacy = { type: "api", key: "fixture-legacy-key", metadata: { accessToken: "legacy-session" } }
  await mockFetch(call => wrap("openminds", call.method === "POST" ? { amount: 30 } : stateOf("openminds")), async calls => {
    expect((await hooks.auth.checkin(async () => legacy)).outcome).toBe("claimed")
    expect(calls.map(call => call.url.pathname)).toEqual([CHECKIN_PATHS.openminds.status, CHECKIN_PATHS.openminds.claim])
  })
  const custom = await plugins.OpenMindsPlugin({}, { sites: { openminds: { baseUrl: "https://custom.test/v1" } } })
  await mockFetch(() => { throw Error("must not send") }, async calls => {
    expect((await custom.auth.checkin(async () => legacy)).outcome).toBe("failed")
    expect(calls).toHaveLength(0)
  })
})

test("并存站点的分组倍率、缓存和模型地址不会相互覆盖", async () => {
  const directory = await mkdtemp(join(tmpdir(), "panel-presets-test-"))
  try {
    await mockFetch(call => {
      const id = Object.keys(SITE_PRESETS).find(key => new URL(SITE_PRESETS[key].baseUrl).origin === call.url.origin)
      const rate = { xingchi: 1, openminds: 2, omniai: 3, qingxiang: 4, yonghe: 5 }[id]
      if (call.url.pathname.endsWith("/groups/available")) return Response.json({ code: 0, data: [{ id: 1, rate_multiplier: rate }] })
      if (call.url.pathname.endsWith("/keys")) return Response.json({ code: 0, data: { items: [{ id: 1, key: `fixture-${id}`, group_id: 1 }] } })
      if (call.url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture-model" }] })
      return Response.json({ code: 0, data: { balance: 10 } })
    }, async () => {
      for (const [id, factory] of Object.entries(factories)) {
        const hooks = await factory({ directory }, { sites: { [id]: { probeTools: false } } })
        await hooks.provider.models({ models: {} }, { auth: authOf(id) })
      }
      for (const [id, factory] of Object.entries(factories)) {
        const hooks = await factory({ directory }, { sites: { [id]: { probeTools: false } } })
        const models = await hooks.provider.models({ models: {} }, { auth: { type: "api", key: `fixture-${id}` } })
        expect(models["fixture-model"].rate).toBe({ xingchi: 1, openminds: 2, omniai: 3, qingxiang: 4, yonghe: 5 }[id])
        expect(models["fixture-model"].api.url).toBe(SITE_PRESETS[id].baseUrl)
      }
      expect((await readdir(directory)).filter(file => file.includes("groups"))).toHaveLength(5)
    })
  } finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir())) throw Error("Unexpected test directory")
    await rm(directory, { recursive: true, force: true })
  }
})
