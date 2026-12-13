import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { NineKPlugin } from "../index.mjs"
import { SITE_PRESETS } from "../site-presets.mjs"

const site = SITE_PRESETS.ninek
const modelKey = "fixture-ninek-model-key"
const panelToken = "fixture-ninek-website-session"
const profile = { id: 17, username: "fixture-user", email: "fixture@example.test", balance: 12.5, giftBalance: 1.25 }
const authOf = metadata => ({
  type: "api", key: modelKey,
  metadata: { sitePreset: "ninek", baseUrl: site.baseUrl, panelBaseUrl: site.panelBaseUrl, panelToken, ...metadata },
})
const checkinState = done => ({ enabled: true, checkedIn: done, minAmount: 0.1, maxAmount: 0.5, ...(done ? { rewardAmount: 0.25 } : {}) })
const panelResponse = data => Response.json({ code: 200, data })

async function withFetch(handler, run) {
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

test("NineK 预设注册独立供应商、GitHub 登录和显式签到开关，模型使用 /api/v1", async () => {
  const hooks = await NineKPlugin({}, {})
  const config = {}
  await hooks.config(config)
  expect(config.provider.ninek.api).toBe("https://ninek.eu.cc/api/v1")
  expect(hooks.auth.provider).toBe("ninek")
  expect(hooks.auth.icon).toBe(site.icon)
  expect(hooks.auth.methods[0]).toMatchObject({ type: "oauth" })
  expect(hooks.auth.methods[0].label).toContain("GitHub")
  expect(hooks.auth.options.find(option => option.key === "auto-checkin")).toBeDefined()
  expect(hooks.auth.methods[2].prompts.some(prompt => prompt.key === "refreshToken")).toBe(false)
  expect(hooks.auth.refresh).toBeUndefined()
  expect(hooks.auth.refreshLead).toBeUndefined()
})

test("NineK 网页令牌登录把网站 JWT 与模型 API key 分开保存，API 请求头不进入面板请求", async () => {
  const hooks = await NineKPlugin({}, {})
  await withFetch(call => {
    expect(call.headers.get("authorization")).toBe(`Bearer ${panelToken}`)
    expect(call.headers.has("x-model-private")).toBe(false)
    expect(call.init.redirect).toBe("error")
    if (call.url.pathname === "/api/user/me") return panelResponse(profile)
    if (call.url.pathname === "/api/relay/overview") {
      expect(call.url.searchParams.get("section")).toBe("keys")
      return panelResponse({ tokens: [{ id: 4, name: "magpie", enabled: true, quota: 0 }] })
    }
    if (call.url.pathname === "/api/relay/tokens/4/secret") return panelResponse(modelKey)
    throw Error(`意外请求 ${call.url.pathname}`)
  }, async calls => {
    const saved = await hooks.auth.methods[2].authorize({
      accessToken: panelToken,
      requestHeaders: JSON.stringify({ Authorization: "Bearer fixture-model-header", "X-Model-Private": "private" }),
      modelApiHeaders: JSON.stringify({ models: { "fixture-model": { "X-Model": "one" } } }),
    })
    expect(saved).toMatchObject({ type: "success", key: modelKey, metadata: { panelToken, userId: 17, email: profile.email } })
    expect(saved.metadata.requestHeaders).toEqual({ authorization: "Bearer fixture-model-header", "x-model-private": "private" })
    expect(saved.metadata.modelApiHeaders.models["fixture-model"]).toEqual({ "x-model": "one" })
    expect(saved.access).toBeUndefined()
    expect(saved.refresh).toBeUndefined()
    expect(saved.metadata.accessToken).toBeUndefined()
    expect(calls).toHaveLength(3)
    expect(calls.every(call => call.method === "GET")).toBe(true)
  })
})

test("NineK 网页令牌登录支持显式模型 key，网站会话无效时不能创建或保存 key", async () => {
  const hooks = await NineKPlugin({}, {})
  await withFetch(() => panelResponse(profile), async calls => {
    const saved = await hooks.auth.methods[2].authorize({ accessToken: panelToken, apiKey: modelKey })
    expect(saved).toMatchObject({ type: "success", key: modelKey, metadata: { panelToken } })
    expect(calls.map(call => call.url.pathname)).toEqual(["/api/user/me"])
  })
  await withFetch(() => Response.json({ code: 401, message: "expired" }, { status: 401 }), async calls => {
    const failed = await hooks.auth.methods[2].authorize({ accessToken: panelToken, apiKey: modelKey })
    expect(failed.type).toBe("failed")
    expect(failed.error).toContain("重新")
    expect(calls.map(call => call.url.pathname)).toEqual(["/api/user/me"])
  })
})

test("NineK 纯 API key 读取密钥余额并应用 API 请求头，不显示签到操作或尝试面板签到", async () => {
  const hooks = await NineKPlugin({}, {})
  const saved = await hooks.auth.methods[1].authorize({
    apiKey: modelKey,
    requestHeaders: JSON.stringify({ "X-Key-Route": "key" }),
    modelApiHeaders: JSON.stringify({ apis: { "GET /api/v1/user/balance": { "X-API-Route": "balance" } } }),
  })
  const auth = { ...saved, type: "api" }
  expect(auth.metadata.panelToken).toBeUndefined()
  await withFetch(call => {
    expect(call.url.href).toBe("https://ninek.eu.cc/api/v1/user/balance")
    expect(call.headers.get("authorization")).toBe(`Bearer ${modelKey}`)
    expect(call.headers.get("x-key-route")).toBe("key")
    expect(call.headers.get("x-api-route")).toBe("balance")
    return Response.json({ balance: 5.125, todayCost: 0.25, todayRequests: 3, unit: "USD" })
  }, async calls => {
    const reading = await hooks.auth.usage(async () => auth)
    expect(reading.balance).toBe("5.125000 USD")
    expect(reading.actions).toBeUndefined()
    expect(reading.windows.some(window => window.name === "本账号自动签到")).toBe(false)
    expect((await hooks.auth.checkin(async () => auth)).outcome).toBe("ineligible")
    await expect(hooks.auth.action(async () => auth, {}, { id: "checkin-now" })).rejects.toThrow("网页会话令牌")
    expect(calls).toHaveLength(1)
  })
})

test("NineK 模型刷新只读取 /api/v1/models，不请求 Sub2API 分组或发送探测消息", async () => {
  const hooks = await NineKPlugin({}, { modelApiHeaders: { apis: { "GET /api/v1/models": { "X-Route": "models" } } } })
  await withFetch(call => {
    expect(call.url.pathname).toBe("/api/v1/models")
    expect(call.headers.get("authorization")).toBe(`Bearer ${modelKey}`)
    expect(call.headers.get("x-route")).toBe("models")
    return Response.json({ data: [{ id: "fixture-ninek-model", display_name: "Fixture model" }] })
  }, async calls => {
    const models = await hooks.provider.models({ models: {} }, { auth: authOf() })
    expect(Object.keys(models)).toEqual(["fixture-ninek-model"])
    expect(models["fixture-ninek-model"].api.url).toBe(site.baseUrl)
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe("GET")
  })
})

test("NineK 模型请求逐层合并 key、API 与模型请求头，外站请求移除这些凭据", async () => {
  const hooks = await NineKPlugin({}, {
    apiKeyHeaders: { [modelKey]: { "X-Key-Only": "key", "X-Layer": "key" } },
    modelApiHeaders: {
      apis: { "POST /api/v1/responses": { "X-API-Only": "api", "X-Layer": "api" } },
      models: { "fixture-model": { "X-Model-Only": "model", "X-Layer": "model" } },
    },
  })
  const auth = authOf({
    requestHeaders: { "X-Account-Only": "account", "X-Layer": "account" },
    modelApiHeaders: { models: { "fixture-model": { "X-Layer": "account-model" } } },
  })
  const loader = await hooks.auth.loader(async () => auth)
  expect(loader.baseURL).toBe(site.baseUrl)
  expect(loader.apiKey).toBe(modelKey)
  await withFetch(() => Response.json({ status: "completed" }), async calls => {
    await loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: JSON.stringify({ model: "fixture-model", input: "fixture" }) })
    const headers = calls[0].headers
    expect(headers.get("authorization")).toBe(`Bearer ${modelKey}`)
    expect(headers.get("x-key-only")).toBe("key")
    expect(headers.get("x-account-only")).toBe("account")
    expect(headers.get("x-api-only")).toBe("api")
    expect(headers.get("x-model-only")).toBe("model")
    expect(headers.get("x-layer")).toBe("account-model")
    expect(calls[0].init.redirect).toBe("manual")
    await loader.fetch("https://unrelated.example.test/api/v1/responses", { method: "POST", headers, body: JSON.stringify({ model: "fixture-model", input: "fixture" }) })
    for (const name of ["authorization", "x-key-only", "x-account-only", "x-api-only", "x-model-only", "x-layer"]) {
      expect(calls[1].headers.has(name)).toBe(false)
    }
    expect(calls).toHaveLength(2)
  })
})

test("NineK 面板余额和签到状态仅使用网站 JWT，附带账号开关及真实调度提示", async () => {
  const hooks = await NineKPlugin({}, { modelApiHeaders: { apis: { "GET /api/user/me": { "X-Model-Only": "private" } } } })
  const auth = authOf({ autoCheckin: false, requestHeaders: { Authorization: "Bearer fixture-api-override", "X-Account-Only": "private" } })
  await withFetch(call => {
    expect(call.headers.get("authorization")).toBe(`Bearer ${panelToken}`)
    expect(call.headers.has("x-account-only")).toBe(false)
    expect(call.headers.has("x-model-only")).toBe(false)
    if (call.url.pathname === "/api/user/me") return panelResponse(profile)
    if (call.url.pathname === "/api/user/check-in") return panelResponse(checkinState(false))
    throw Error(`意外请求 ${call.url.pathname}`)
  }, async calls => {
    const reading = await hooks.auth.usage(async () => auth)
    expect(reading.balance).toBe("12.500000 USD")
    expect(reading.actions.map(action => action.id)).toEqual(["checkin-now", "enable-account-checkin"])
    expect(reading.windows.find(window => window.name === "本账号自动签到").display).toBe("已关闭")
    expect(reading.windows.find(window => window.name === "每日自动签到调度").display).toContain("本账号签到开关已关闭")
    expect(calls).toHaveLength(2)
    expect(calls.every(call => call.method === "GET")).toBe(true)
  })
})

test("NineK 自动签到使用网站 JWT 执行 GET 后 POST，不带模型 API 的请求头", async () => {
  const hooks = await NineKPlugin({}, {})
  const auth = authOf({ requestHeaders: { Authorization: "Bearer fixture-api-override", "X-Account-Only": "private" } })
  await withFetch(call => {
    expect(call.url.pathname).toBe("/api/user/check-in")
    expect(call.headers.get("authorization")).toBe(`Bearer ${panelToken}`)
    expect(call.headers.has("x-account-only")).toBe(false)
    return panelResponse(checkinState(call.method === "POST"))
  }, async calls => {
    const result = await hooks.auth.checkin(async () => auth)
    expect(result).toMatchObject({ outcome: "claimed", credit: 0.25 })
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })
})

test("NineK 站点与账号关闭时自动签到不发请求，手动签到仍可使用且并发只领取一次", async () => {
  const auth = authOf({ autoCheckin: false })
  const providerOff = await NineKPlugin({ magpie: { option: () => false } }, {})
  const accountOff = await NineKPlugin({}, {})
  let done = false
  await withFetch(call => {
    expect(call.url.pathname).toBe("/api/user/check-in")
    if (call.method === "POST") done = true
    return panelResponse(checkinState(done))
  }, async calls => {
    expect((await providerOff.auth.checkin(async () => authOf())).outcome).toBe("inactive")
    expect((await accountOff.auth.checkin(async () => auth)).outcome).toBe("inactive")
    expect(calls).toHaveLength(0)
    const results = await Promise.all([
      providerOff.auth.action(async () => auth, {}, { id: "checkin-now" }),
      providerOff.auth.action(async () => auth, {}, { id: "checkin-now" }),
    ])
    expect(results.every(result => typeof result.message === "string")).toBe(true)
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
    expect(auth.metadata.autoCheckin).toBe(false)
  })
})

test("NineK 账号签到开关独立保存，并保留网站 JWT、模型 key 和请求头", async () => {
  const accounts = {
    first: authOf({ requestHeaders: { "X-Account": "first" } }),
    second: { ...authOf(), key: "fixture-ninek-second-key" },
  }
  let slot = "first"
  const hooks = await NineKPlugin({
    magpie: { account: () => `ninek#${slot}` },
    client: { auth: {
      lock: async (_opts, run) => run(accounts[slot]),
      set: async ({ path, body }) => {
        expect(path.id).toBe("ninek")
        accounts[slot] = body
      },
    } },
  }, {})
  const getAuth = async () => structuredClone(accounts[slot])
  await withFetch(() => { throw Error("保存开关不应请求网络") }, async calls => {
    await hooks.auth.action(getAuth, {}, { id: "disable-account-checkin" })
    expect(accounts.first.metadata.autoCheckin).toBe(false)
    expect(accounts.second.metadata.autoCheckin).toBeUndefined()
    expect(accounts.first).toMatchObject({ key: modelKey, metadata: { panelToken, requestHeaders: { "X-Account": "first" } } })
    slot = "second"
    await hooks.auth.action(getAuth, {}, { id: "disable-account-checkin" })
    slot = "first"
    await hooks.auth.action(getAuth, {}, { id: "enable-account-checkin" })
    expect(accounts.first.metadata.autoCheckin).toBe(true)
    expect(accounts.second.metadata.autoCheckin).toBe(false)
    expect(calls).toHaveLength(0)
  })
})

test("NineK 站点绑定不匹配时不发送凭据，不尝试签到或刷新模型", async () => {
  const hooks = await NineKPlugin({}, { sites: { ninek: { baseUrl: "https://ninek-custom.example.test/api/v1" } } })
  const auth = authOf()
  const existing = { "existing-model": { id: "existing-model" } }
  await withFetch(() => { throw Error("绑定变更后不应发送凭据") }, async calls => {
    await expect(hooks.auth.loader(async () => auth)).rejects.toThrow("重新登录")
    expect((await hooks.auth.usage(async () => auth)).error).toContain("重新登录")
    expect((await hooks.auth.checkin(async () => auth)).outcome).toBe("failed")
    await expect(hooks.auth.action(async () => auth, {}, { id: "checkin-now" })).rejects.toThrow("重新登录")
    expect(await hooks.provider.models({ models: existing }, { auth })).toBe(existing)
    expect(calls).toHaveLength(0)
  })
})

test("NineK 网站会话过期会明确提示重新登录，模型 API key 仍可使用且不触发 Sub2API 续期", async () => {
  const hooks = await NineKPlugin({}, {})
  const auth = authOf({ panelExpiresAt: 1 })
  const loader = await hooks.auth.loader(async () => auth)
  await withFetch(call => {
    if (call.url.pathname === "/api/user/check-in") return Response.json({ code: 401, message: "expired" }, { status: 401 })
    expect(call.url.pathname).toBe("/api/v1/responses")
    expect(call.headers.get("authorization")).toBe(`Bearer ${modelKey}`)
    return Response.json({ status: "completed" })
  }, async calls => {
    const checkin = await hooks.auth.checkin(async () => auth)
    expect(checkin.outcome).toBe("failed")
    expect(checkin.message).toContain("GitHub")
    const response = await loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: JSON.stringify({ model: "fixture-model", input: "fixture" }) })
    expect(response.ok).toBe(true)
    expect(calls.map(call => call.url.pathname)).toEqual(["/api/user/check-in", "/api/v1/responses"])
  })
})

test("NineK 浏览器登录回调保存独立模型 key，成功或失败均关闭专用登录会话", () => {
  // Isolate mock.module in a child runtime so browser mocks cannot contaminate
  // the actual CDP tests in the same Bun test process.
  const code = `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    let opened = 0, closed = 0, fail = false;
    const browser = async (url, options) => {
      assert.equal(url, "https://ninek.eu.cc/login");
      assert.equal(options.targetPrefix, "https://ninek.eu.cc/");
      assert.equal(options.sessionKind, "ninek");
      opened++;
      return {
        session: async () => ({ accessToken: "fixture-browser-jwt", email: "fixture@example.test", expiresAt: 123456789 }),
        close: async () => { closed++; },
      };
    };
    mock.module("./browser.mjs", () => ({ openBrowserSession: browser }));
    assert.equal((await import("./browser.mjs")).openBrowserSession, browser);
    globalThis.WebSocket = class { constructor() { throw Error("Unexpected live WebSocket"); } };
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      assert.equal(url.origin, "https://ninek.eu.cc");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer fixture-browser-jwt");
      if (fail) return Response.json({ code: 401 }, { status: 401 });
      if (url.pathname === "/api/user/me") return Response.json({ code: 200, data: { id: 17, username: "fixture-user" } });
      if (url.pathname === "/api/relay/overview") return Response.json({ code: 200, data: { tokens: [{ id: 4, name: "magpie", enabled: true }] } });
      if (url.pathname === "/api/relay/tokens/4/secret") return Response.json({ code: 200, data: "fixture-browser-model-key" });
      throw Error("Unexpected request: " + url.pathname);
    };
    const { NineKPlugin } = await import("./index.mjs");
    const hooks = await NineKPlugin({}, {});
    const start = await hooks.auth.methods[0].authorize();
    assert.equal(start.method, "auto");
    const saved = await start.callback();
    assert.equal(saved.type, "success");
    assert.equal(saved.key, "fixture-browser-model-key");
    assert.equal(saved.metadata.panelToken, "fixture-browser-jwt");
    assert.equal(saved.metadata.panelExpiresAt, 123456789);
    assert.equal(saved.access, undefined);
    assert.equal(saved.refresh, undefined);
    assert.equal(closed, 1);
    fail = true;
    const retry = await hooks.auth.methods[0].authorize();
    assert.equal((await retry.callback()).type, "failed");
    assert.equal(opened, 2);
    assert.equal(closed, 2);
    console.log("offline-browser-callback-ok");
  `
  const result = spawnSync(process.execPath, ["-e", code], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, XINGCHI_BROWSER: process.execPath },
    encoding: "utf8", windowsHide: true, timeout: 10000,
  })
  expect(result.error).toBeUndefined()
  expect(result.stderr).toBe("")
  expect(result.status).toBe(0)
  expect(result.stdout.trim()).toBe("offline-browser-callback-ok")
})
