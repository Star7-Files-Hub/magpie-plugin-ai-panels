import { expect, test } from "bun:test"
import * as plugins from "../index.mjs"
import { SITE_PRESETS } from "../site-presets.mjs"

const providers = {
  xingchi: plugins.XingchiPlugin,
  openminds: plugins.OpenMindsPlugin,
  omniai: plugins.OmniAIPlugin,
  qingxiang: plugins.QingxiangPlugin,
  yonghe: plugins.YonghePlugin,
  ninek: plugins.NineKPlugin,
  freegg: plugins.FreeGGPlugin,
  nbapi: plugins.NbapiPlugin,
  elysia: plugins.ElysiaPlugin,
  hollowapi: plugins.HollowApiPlugin,
  arcabox: plugins.ArcaboxPlugin,
}

async function mockFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input?.url ?? String(input))
    const call = {
      url,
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

const apiBody = model => JSON.stringify({ model, input: "offline fixture" })
const apiAuth = metadata => ({ type: "api", key: "fixture-primary-key", metadata: metadata ?? {} })

test("全局模型/API 规则覆盖 OpenMinds 等非星驰 provider，按路径、方法和模型合并", async () => {
  const hooks = await plugins.OpenMindsPlugin({}, {
    apiKeyHeaders: { "fixture-primary-key": { "X-Layer": "key" } },
    modelApiHeaders: {
      apis: {
        "/v1/responses": { "X-Path": "responses", "X-Layer": "path" },
        "POST /v1/responses": { "X-Method": "post", "X-Layer": "method" },
        "GET /v1/responses": { "X-Method": "get" },
        "POST /v1/chat/completions": { "X-Path": "chat" },
        "POST /v1/messages": { "X-Path": "messages" },
      },
      models: {
        "fixture-model": { "X-Model": "global-model", "X-Layer": "global-model" },
      },
    },
  })
  const auth = apiAuth({
    requestHeaders: { "X-Layer": "account", "X-Account": "base" },
    modelApiHeaders: {
      apis: { "POST /v1/responses": { "X-Account-API": "account-api", "X-Layer": "account-api" } },
      models: { "fixture-model": { "X-Account-Model": "account-model", "X-Layer": "account-model" } },
    },
  })
  const loader = await hooks.auth.loader(async () => auth)
  const requests = [
    ["responses", `${loader.baseURL}/responses`, { method: "POST", headers: { "X-Layer": "caller" }, body: apiBody("fixture-model") }],
    ["chat", `${loader.baseURL}/chat/completions`, { method: "POST", body: apiBody("fixture-model") }],
    ["messages", `${loader.baseURL}/messages`, { method: "POST", body: apiBody("fixture-model") }],
  ]

  await mockFetch(call => Response.json({ status: "completed" }), async calls => {
    for (const [label, url, init] of requests) await loader.fetch(url, init)
    const byPath = new Map(calls.map(call => [call.url.pathname, call]))
    const responses = byPath.get("/v1/responses").headers
    expect(responses.get("x-path")).toBe("responses")
    expect(responses.get("x-method")).toBe("post")
    expect(responses.get("x-account-api")).toBe("account-api")
    expect(responses.get("x-account")).toBe("base")
    expect(responses.get("x-model")).toBe("global-model")
    expect(responses.get("x-account-model")).toBe("account-model")
    expect(responses.get("x-layer")).toBe("account-model")
    expect(byPath.get("/v1/chat/completions").headers.get("x-path")).toBe("chat")
    expect(byPath.get("/v1/chat/completions").headers.get("x-model")).toBe("global-model")
    expect(byPath.get("/v1/messages").headers.get("x-path")).toBe("messages")
    expect(byPath.get("/v1/messages").headers.get("x-model")).toBe("global-model")
    expect(calls.map(call => call.url.pathname)).toEqual([
      "/v1/responses", "/v1/chat/completions", "/v1/messages",
    ])
  })
})

test("Request 输入和 init 方法均能匹配 API 规则，模型规则只覆盖精确模型 ID", async () => {
  const hooks = await plugins.OmniAIPlugin({}, {
    modelApiHeaders: {
      apis: { "POST /v1/responses": { "X-Route": "post" }, "GET /v1/responses": { "X-Route": "get" } },
      models: { "fixture-model": { "X-Model": "matched" } },
    },
  })
  const loader = await hooks.auth.loader(async () => apiAuth())
  await mockFetch(() => Response.json({ status: "completed" }), async calls => {
    const request = new Request(`${loader.baseURL}/responses`, { method: "GET" })
    await loader.fetch(request, { method: "POST", body: apiBody("fixture-model") })
    await loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: apiBody("other-model") })
    expect(calls[0].method).toBe("POST")
    expect(calls[0].headers.get("x-route")).toBe("post")
    expect(calls[0].headers.get("x-model")).toBe("matched")
    expect(calls[1].headers.get("x-route")).toBe("post")
    expect(calls[1].headers.has("x-model")).toBe(false)
  })
})

test("API 密钥请求头覆盖入站头和星驰自动 UA；旧 Codex UA 原样发出并由网关返回错误", async () => {
  const hooks = await plugins.XingchiPlugin({}, {
    apiKeyHeaders: {
      "fixture-primary-key": {
        originator: "codex_cli_rs",
        "user-agent": "codex_cli_rs/0.167.0 (Mac OS)",
      },
    },
  })
  const loader = await hooks.auth.loader(async () => apiAuth())
  await mockFetch(call => {
    expect(call.headers.get("authorization")).toBe("Bearer fixture-primary-key")
    expect(call.headers.get("originator")).toBe("codex_cli_rs")
    expect(call.headers.get("user-agent")).toBe("codex_cli_rs/0.167.0 (Mac OS)")
    return Response.json({ error: { message: "upgrade client" } }, { status: 403 })
  }, async calls => {
    const response = await loader.fetch(`${loader.baseURL}/responses`, {
      method: "POST",
      body: apiBody("gpt-6.1-sol"),
    })
    expect(response.status).toBe(403)
    expect(calls).toHaveLength(1)
  })
})

test("模型列表、用量与工具探测分别匹配 API 路径；探测缓存随模型请求头变化", async () => {
  const hooks = await plugins.OmniAIPlugin({}, {
    modelApiHeaders: {
      apis: {
        "GET /v1/models": { "X-Endpoint": "models" },
        "GET /v1/usage": { "X-Endpoint": "usage" },
        "POST /v1/responses": { "X-Endpoint": "probe" },
      },
    },
    sites: { omniai: { probeTools: true } },
  })
  const auth = apiAuth({ modelApiHeaders: { models: { "fixture-header-probe": { "X-Model": "first" } } } })
  let probeCount = 0
  await mockFetch(call => {
    if (call.url.pathname === "/v1/models") {
      expect(call.method).toBe("GET")
      expect(call.headers.get("x-endpoint")).toBe("models")
      expect(call.headers.has("x-model")).toBe(false)
      return Response.json({ data: [{ id: "fixture-header-probe" }] })
    }
    if (call.url.pathname === "/v1/usage") {
      expect(call.method).toBe("GET")
      expect(call.headers.get("x-endpoint")).toBe("usage")
      return Response.json({ balance: 5 })
    }
    expect(call.url.pathname).toBe("/v1/responses")
    expect(call.method).toBe("POST")
    expect(call.headers.get("x-endpoint")).toBe("probe")
    expect(call.headers.get("x-model")).toBe(probeCount === 0 ? "first" : "second")
    probeCount++
    return probeCount === 1
      ? Response.json({ status: "completed" })
      : Response.json({ error: { message: "this model does not support tool calls" } }, { status: 400 })
  }, async calls => {
    const first = await hooks.provider.models({ models: {} }, { auth })
    expect(first["fixture-header-probe"].tool_call).toBe(true)
    await hooks.auth.usage(async () => auth)
    auth.metadata.modelApiHeaders = { models: { "fixture-header-probe": { "X-Model": "second" } } }
    const second = await hooks.provider.models({ models: {} }, { auth })
    expect(second["fixture-header-probe"].tool_call).toBeDefined()
    expect(calls.filter(call => call.url.pathname === "/v1/models")).toHaveLength(2)
    expect(calls.filter(call => call.url.pathname === "/v1/responses").map(call => call.headers.get("x-model"))).toEqual(["first", "second"])
    expect(calls.filter(call => call.url.pathname === "/v1/usage")).toHaveLength(1)
  })
})

test("分组路由后仍应用模型/API 规则，只带实际分组 key 的 key 专属头", async () => {
  const hooks = await plugins.OmniAIPlugin({}, {
    sites: { omniai: { apiKeyHeaders: {
      "fixture-primary-key": { "X-Key-Only": "primary" },
      "fixture-group-key": { "X-Key-Only": "group" },
    } } },
    modelApiHeaders: {
      apis: { "POST /v1/responses": { "X-Endpoint": "responses" } },
      models: { "fixture-grouped-model": { "X-Model": "grouped" } },
    },
  })
  const auth = apiAuth({
    requestHeaders: { "X-Account-Only": "primary" },
    groupKeys: { 7: "fixture-group-key" },
    modelGroups: { "fixture-grouped-model": 7 },
  })
  const loader = await hooks.auth.loader(async () => auth)
  await mockFetch(call => {
    expect(call.headers.get("authorization")).toBe("Bearer fixture-group-key")
    expect(call.headers.get("x-key-only")).toBe("group")
    expect(call.headers.has("x-account-only")).toBe(false)
    expect(call.headers.get("x-endpoint")).toBe("responses")
    expect(call.headers.get("x-model")).toBe("grouped")
    return Response.json({ status: "completed" })
  }, () => loader.fetch(`${loader.baseURL}/responses`, {
    method: "POST",
    body: apiBody("fixture-grouped-model"),
  }))
})

test("跨域请求剥离模型/API 管理头；面板签到不携带网关规则", async () => {
  const rules = {
    apis: {
      "POST /v1/responses": { "X-Endpoint": "private" },
      "/claim/api/status": { "X-Panel-Leak": "private" },
    },
    models: { "fixture-model": { "X-Model": "private" } },
  }
  const apiHooks = await plugins.OpenMindsPlugin({}, { modelApiHeaders: rules })
  const apiAuthData = apiAuth({ requestHeaders: { "X-Account-Only": "private" } })
  const loader = await apiHooks.auth.loader(async () => apiAuthData)
  await mockFetch(call => Response.json({ ok: true }), async calls => {
    await loader.fetch("https://outside.example/v1/responses", {
      method: "POST",
      headers: {
        authorization: "Bearer fixture-primary-key",
        "x-api-key": "fixture-primary-key",
        "x-account-only": "private",
        "x-endpoint": "private",
        "x-model": "private",
      },
      body: apiBody("fixture-model"),
    })
    expect(calls[0].headers.has("authorization")).toBe(false)
    expect(calls[0].headers.has("x-api-key")).toBe(false)
    expect(calls[0].headers.has("x-account-only")).toBe(false)
    expect(calls[0].headers.has("x-endpoint")).toBe(false)
    expect(calls[0].headers.has("x-model")).toBe(false)
  })

  const checkinHooks = await plugins.OpenMindsPlugin({}, { modelApiHeaders: rules })
  const sessionAuth = apiAuth({ panelToken: "fixture-panel-session", modelApiHeaders: rules })
  await mockFetch(call => {
    expect(call.url.origin).toBe(new URL(SITE_PRESETS.openminds.panelBaseUrl).origin)
    expect(call.headers.get("authorization")).toBe("Bearer fixture-panel-session")
    expect(call.headers.has("x-panel-leak")).toBe(false)
    expect(call.headers.has("x-endpoint")).toBe(false)
    return call.method === "POST"
      ? Response.json({ amount: 1 })
      : Response.json({ enabled: true, claimed_today: false, available: 1 })
  }, () => checkinHooks.auth.checkin(async () => sessionAuth))
})

test("绝对 URL API 规则在不同 origin 间只应用于配置的主机", async () => {
  const targetBase = "https://headers-one.example/v1"
  const otherBase = "https://headers-two.example/v1"
  const options = {
    modelApiHeaders: {
      apis: {
        "POST https://headers-one.example/v1/responses": { "X-Host-Route": "headers-one" },
      },
    },
  }
  const makeLoader = async baseUrl => {
    const hooks = await plugins.OpenMindsPlugin({}, {
      ...options,
      sites: { openminds: { baseUrl } },
    })
    const auth = apiAuth({
      sitePreset: "openminds",
      baseUrl,
      panelBaseUrl: baseUrl.replace(/\/v1$/, ""),
    })
    return hooks.auth.loader(async () => auth)
  }

  await mockFetch(() => Response.json({ status: "completed" }), async calls => {
    const targetLoader = await makeLoader(targetBase)
    const otherLoader = await makeLoader(otherBase)
    await targetLoader.fetch(`${targetLoader.baseURL}/responses`, {
      method: "POST",
      body: apiBody("fixture-model"),
    })
    await otherLoader.fetch(`${otherLoader.baseURL}/responses`, {
      method: "POST",
      body: apiBody("fixture-model"),
    })

    expect(calls.map(call => call.url.origin)).toEqual([
      "https://headers-one.example",
      "https://headers-two.example",
    ])
    expect(calls[0].headers.get("x-host-route")).toBe("headers-one")
    expect(calls[1].headers.has("x-host-route")).toBe(false)
  })
})

test("十一个 provider 的 API key 登录都提供规则输入并保存，非法配置先失败", async () => {
  const serialized = JSON.stringify({
    apis: { "POST /v1/responses": { "X-Route": "per-model-api" } },
    models: { "fixture-model": { "X-Model": "per-model" } },
  })
  for (const [id, factory] of Object.entries(providers)) {
    const hooks = await factory({}, {})
    const method = hooks.auth.methods.find(item => item.prompts?.[0]?.key === "apiKey")
    expect(method.prompts.some(prompt => prompt.key === "modelApiHeaders")).toBe(true)
    const saved = method.authorize({ apiKey: `fixture-${id}-key`, modelApiHeaders: serialized })
    expect(saved.type).toBe("success")
    expect(saved.metadata.modelApiHeaders).toEqual({
      apis: { "POST /v1/responses": { "x-route": "per-model-api" } },
      models: { "fixture-model": { "x-model": "per-model" } },
    })
  }

  const hooks = await plugins.OpenMindsPlugin({}, {})
  const tokenMethod = hooks.auth.methods[2]
  await mockFetch(() => { throw new Error("invalid headers must fail before panel requests") }, async calls => {
    const result = await tokenMethod.authorize({
      accessToken: "fixture-panel-token",
      modelApiHeaders: JSON.stringify({ apis: { "POST /v1/responses": { Host: "invalid" } } }),
    })
    expect(result.type).toBe("failed")
    expect(calls).toHaveLength(0)
  })
})
