import { expect, test } from "bun:test"
import { FreeGGPlugin, XingchiPlugin } from "../index.mjs"

const key = "fixture-freegg-key"
const apiAuth = { type: "api", key }
const usageBody = extra => ({
  code: true,
  data: {
    object: "token_usage", total_granted: 1_500_000, total_used: 500_000,
    total_available: 1_000_000, unlimited_quota: false, ...extra,
  },
})

async function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const call = {
      url: new URL(input?.url ?? String(input)),
      method: String(init.method ?? input?.method ?? "GET").toUpperCase(),
      headers: new Headers(init.headers ?? input?.headers),
    }
    calls.push(call)
    return handler(call)
  }
  try { return await run(calls) } finally { globalThis.fetch = original }
}

test("FreeGG 仅提供 API key 登录，凭据绑定原站点，地址变更后不发起请求", async () => {
  const hooks = await FreeGGPlugin({}, {})
  const config = {}
  await hooks.config(config)
  expect(config.provider.freegg.api).toBe("https://freegg.app/v1")
  expect(hooks.auth.provider).toBe("freegg")
  expect(hooks.auth.methods).toHaveLength(1)
  const [method] = hooks.auth.methods
  expect(method.type).toBe("api")
  expect(method.prompts.map(prompt => prompt.key)).toEqual(["apiKey", "requestHeaders", "modelApiHeaders"])
  for (const name of ["refresh", "refreshLead", "checkin", "action"]) expect(hooks.auth[name]).toBeUndefined()

  const saved = await method.authorize({ apiKey: key })
  expect(saved).toMatchObject({
    type: "success", key,
    metadata: { sitePreset: "freegg", baseUrl: "https://freegg.app/v1", panelBaseUrl: "https://freegg.app" },
  })
  const auth = { ...saved, type: "api" }
  const moved = await FreeGGPlugin({}, { sites: { freegg: { baseUrl: "https://other.example.test/v1" } } })
  await withFetch(() => Response.error(), async calls => {
    await expect(moved.auth.loader(async () => auth)).rejects.toThrow("重新登录")
    expect((await moved.auth.usage(async () => auth)).error).toContain("重新登录")
    const fallback = { preserved: { id: "preserved" } }
    expect(await moved.provider.models({ models: fallback }, { auth })).toBe(fallback)
    expect(calls).toHaveLength(0)
  })
})

test("FreeGG 的用量和模型请求分别匹配路径与模型规则，外站不发送凭据", async () => {
  const hooks = await FreeGGPlugin({}, { apiKeyHeaders: { [key]: { "X-Key": "fixture-key" } } })
  const saved = await hooks.auth.methods[0].authorize({
    apiKey: key,
    requestHeaders: JSON.stringify({ "X-Account": "fixture-account" }),
    modelApiHeaders: JSON.stringify({
      apis: {
        "GET /api/usage/token/": { "X-Route": "usage" },
        "POST /v1/responses": { "X-Route": "responses" },
      },
      models: { "fixture-model": { "X-Model": "matched" } },
    }),
  })
  const auth = { ...saved, type: "api" }
  const loader = await hooks.auth.loader(async () => auth)
  expect(loader.baseURL).toBe("https://freegg.app/v1")
  expect(loader.apiKey).toBe(key)
  await withFetch(call => call.method === "GET" ? Response.json(usageBody()) : Response.json({ status: "completed" }), async calls => {
    const reading = await hooks.auth.usage(async () => auth)
    expect(reading.balance).toBe("2.00 USD")
    expect(reading.windows).toContainEqual(expect.objectContaining({ amount: 1, limit: 3, unit: "USD" }))
    const init = { method: "POST", body: JSON.stringify({ model: "fixture-model", input: "offline" }) }
    await loader.fetch("https://freegg.app/v1/responses", init)
    await loader.fetch("https://outside.example.test/v1/responses", { ...init, headers: calls[1].headers })
    expect(calls).toHaveLength(3)
    const [usage, model, outside] = calls
    expect(usage.url.href).toBe("https://freegg.app/api/usage/token/")
    expect(usage.method).toBe("GET")
    expect(usage.headers.get("x-route")).toBe("usage")
    expect(usage.headers.has("x-model")).toBe(false)
    expect(model.headers.get("x-route")).toBe("responses")
    expect(model.headers.get("x-model")).toBe("matched")
    for (const call of [usage, model]) {
      expect(call.headers.get("authorization")).toBe("Bearer " + key)
      expect(call.headers.get("x-key")).toBe("fixture-key")
      expect(call.headers.get("x-account")).toBe("fixture-account")
    }
    for (const name of ["authorization", "x-key", "x-account", "x-route", "x-model"]) {
      expect(outside.headers.has(name)).toBe(false)
    }
  })
})

test("FreeGG 用量请求始终与密钥网关同源，单独设置的面板地址收不到密钥", async () => {
  const hooks = await FreeGGPlugin({}, { sites: { freegg: {
    baseUrl: "https://gateway.example.test/v1", panelBaseUrl: "https://panel.example.test",
  } } })
  const saved = await hooks.auth.methods[0].authorize({ apiKey: key })
  await withFetch(() => Response.json(usageBody()), async calls => {
    expect((await hooks.auth.usage(async () => ({ ...saved, type: "api" }))).balance).toBe("2.00 USD")
    expect(calls.map(call => call.url.href)).toEqual(["https://gateway.example.test/api/usage/token/"])
  })
})

test("FreeGG 优先展示账户可用额度，不限额的密钥不会伪报零余额", async () => {
  const hooks = await FreeGGPlugin({}, {})
  const read = extra => withFetch(() => Response.json(usageBody(extra)), () => hooks.auth.usage(async () => apiAuth))
  const limited = await read({ user_quota: { total_available: 750_000 } })
  expect(limited.balance).toBe("1.50 USD")
  const unlimited = { unlimited_quota: true, total_available: 0 }
  expect((await read({ ...unlimited, user_quota: { total_available: 0 } })).balance).toBe("0.00 USD")
  const unknown = await read(unlimited)
  expect(unknown.balance).toBeUndefined()
  expect(unknown.windows[0].display).toContain("不限额")
  expect(unknown.windows[0].display).toContain("1.00 USD")
})

test("FreeGG 用量失败时只返回错误，不尝试网页登录或其他余额接口", async () => {
  const hooks = await FreeGGPlugin({}, {})
  await withFetch(() => Response.json({ code: false, data: usageBody().data }), async calls => {
    const reading = await hooks.auth.usage(async () => apiAuth)
    expect(reading.error).toBeTruthy()
    expect(reading.balance).toBeUndefined()
    expect(calls.map(call => call.url.pathname)).toEqual(["/api/usage/token/"])
  })
})

test("FreeGG 只拉取密钥的模型清单，限制大窗口并保留较小的实时和静态窗口", async () => {
  const hooks = await FreeGGPlugin({}, { modelApiHeaders: { apis: { "GET /v1/models": { "X-Route": "models" } } } })
  const rows = [
    { id: "gpt-6.1-sol" }, { id: "claude-opus-5" }, { id: "gpt-5.3-codex-spark" },
    { id: "fixture-wide", context_window: 512_000 },
    { id: "fixture-short", context_length: 65_536 },
    { id: "fixture-chat", context_length: 160_000, supported_endpoint_types: ["openai"] },
  ]
  await withFetch(() => Response.json({ data: rows }), async calls => {
    const models = await hooks.provider.models({ models: {} }, { auth: apiAuth })
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe("GET")
    expect(calls[0].url.href).toBe("https://freegg.app/v1/models")
    expect(calls[0].headers.get("authorization")).toBe("Bearer " + key)
    expect(calls[0].headers.get("x-route")).toBe("models")
    for (const id of ["gpt-6.1-sol", "claude-opus-5"]) {
      expect(models[id].limit).toMatchObject({ context: 180_000, output: 128_000 })
    }
    expect(models["gpt-5.3-codex-spark"].limit).toMatchObject({ context: 128_000, output: 32_000 })
    expect(models["fixture-wide"].limit.context).toBe(180_000)
    expect(models["fixture-short"].limit.context).toBe(65_536)
    expect(models["fixture-chat"].limit.context).toBe(160_000)
    expect(models["fixture-chat"].api.npm).toBe("@ai-sdk/openai-compatible")
  })
})

test("FreeGG 刷新成功也保留更小的配置和输入输出限制，忽略无效数值", async () => {
  const hooks = await FreeGGPlugin({}, {})
  const models = {
    "gpt-6": { limit: { context: 64_000, input: 48_000, output: 16_000 } },
    custom: { limit: { context: 96_000, input: 250_000, output: -1 } },
    invalid: { limit: null },
  }
  const rows = [
    { id: "gpt-6", context_window: 512_000, max_input_tokens: 128_000 },
    { id: "custom", context_window: 512_000, max_output_tokens: 8_192 },
    { id: "invalid", context_length: 0, limit: { input: -1, output: null } },
    { id: "small", limit: { context: 8_192, input: 64_000 } },
  ]
  await withFetch(() => Response.json({ data: rows }), async () => {
    const fresh = await hooks.provider.models({ models }, { auth: apiAuth })
    expect(fresh["gpt-6"].limit).toEqual({ context: 64_000, input: 48_000, output: 16_000 })
    expect(fresh.custom.limit).toEqual({ context: 96_000, input: 96_000, output: 8_192 })
    expect(fresh.invalid.limit).toEqual({ context: 128_000, output: 32_768 })
    expect(fresh.small.limit).toEqual({ context: 8_192, input: 8_192, output: 8_192 })
  })
})

test("FreeGG 不让 Magpie 忽略过小的窗口并回退到模型默认的大窗口，保留有效的短输出", async () => {
  const hooks = await FreeGGPlugin({}, {})
  const models = { "gpt-6": { limit: { context: 512, output: 512 } } }
  const config = { provider: { freegg: { models } } }
  await hooks.config(config)
  expect(models["gpt-6"].limit).toEqual({ context: 180_000, output: 512 })
  const data = [
    { id: "gpt-6", context_window: 512, max_context_window: 1_050_000 },
    { id: "claude-opus-5", context_length: 2_047, limit: { context: 512 } },
    { id: "unknown", context_window: 512 },
    { id: "minimum", context_window: 2_048, max_output_tokens: 256 },
    { id: "limited", context_window: 0, max_context_window: 48_000 },
  ]
  await withFetch(() => Response.json({ data }), async () => {
    const fresh = await hooks.provider.models({ models }, { auth: apiAuth })
    expect(fresh["gpt-6"].limit).toEqual({ context: 180_000, output: 512 })
    expect(fresh["claude-opus-5"].limit.context).toBe(180_000)
    expect(fresh.unknown.limit.context).toBe(128_000)
    expect(fresh.minimum.limit).toEqual({ context: 2_048, output: 256 })
    expect(fresh.limited.limit.context).toBe(48_000)
  })
})

test("FreeGG 按模型声明的协议选择主接口和备选接口，跳过仅图片或向量的模型", async () => {
  const hooks = await FreeGGPlugin({}, {})
  const supported_endpoint_types = ["anthropic", "openai", "openai-response"]
  const data = [
    { id: "gpt-6", supported_endpoint_types }, { id: "claude-opus-5", supported_endpoint_types },
    { id: "messages", supported_endpoint_types: ["anthropic"] },
    { id: "image", supported_endpoint_types: ["image-generation"] },
    { id: "embedding", supported_endpoint_types: ["embeddings"] },
  ]
  await withFetch(() => Response.json({ data }), async () => {
    const models = await hooks.provider.models({ models: {} }, { auth: apiAuth })
    expect(Object.keys(models)).toEqual(["gpt-6", "claude-opus-5", "messages"])
    expect(models["gpt-6"].api.npm).toBe("@ai-sdk/openai")
    expect(models["gpt-6"].also).toEqual(["@ai-sdk/anthropic", "@ai-sdk/openai-compatible"])
    expect(models["claude-opus-5"].api.npm).toBe("@ai-sdk/anthropic")
    expect(models["claude-opus-5"].also).toEqual(["@ai-sdk/openai", "@ai-sdk/openai-compatible"])
    expect(models.messages.api.npm).toBe("@ai-sdk/anthropic")
  })
})

test("FreeGG 刷新失败时保留 Magpie 兜底对象引用，已有配置也受上限约束且不影响星驰", async () => {
  const hooks = await FreeGGPlugin({}, {})
  const fallback = {
    wide: { limit: { context: 500_000, input: 400_000, output: 128_000 } },
    short: { limit: { context: 128_000, output: 32_000 } },
    "gpt-5.3-codex-spark": { limit: null },
    invalid: { limit: { context: -100, input: null, output: 0 } },
  }
  const config = { provider: { freegg: { models: structuredClone(fallback) } } }
  await withFetch(() => Response.json({ error: "offline" }, { status: 503 }), async calls => {
    const models = await hooks.provider.models({ models: fallback }, { auth: apiAuth })
    expect(models).toBe(fallback)
    expect(calls).toHaveLength(1)
  })
  await hooks.config(config)
  for (const models of [fallback, config.provider.freegg.models]) {
    expect(models.wide.limit).toEqual({ context: 180_000, input: 180_000, output: 128_000 })
    expect(models.short.limit).toMatchObject({ context: 128_000, output: 32_000 })
    expect(models["gpt-5.3-codex-spark"].limit).toEqual({ context: 128_000, output: 32_000 })
    expect(models.invalid.limit).toEqual({ context: 180_000 })
  }
  const xingchi = await XingchiPlugin({}, {})
  await xingchi.config(config)
  expect(config.provider.xingchi.models["gpt-6.1-sol"].limit.context).toBe(1_050_000)
})
