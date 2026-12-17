import { expect, test } from "bun:test"
import { XingchiPlugin, _internal } from "../index.mjs"

const url = "https://api.xingchiapi.com/v1/responses"
const body = JSON.stringify({ model: "gpt-6.3-astra", input: "ping", max_output_tokens: 16 })

async function loader(options = {}) {
  const plugin = await XingchiPlugin({ client: {} }, options)
  return plugin.auth.loader(async () => ({ type: "api", key: "fixture-key" }))
}

function send(client, payload = body) {
  return client.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  })
}

async function withFetch(transport, check) {
  const original = globalThis.fetch
  globalThis.fetch = transport
  try {
    await check()
  } finally {
    globalThis.fetch = original
  }
}

function resetError(code = "ECONNRESET") {
  const error = new TypeError("fetch failed")
  error.code = code
  return error
}

test("星驰 Responses 连接级失败只重发一次", async () => {
  let calls = 0
  await withFetch(async () => {
    calls++
    if (calls === 1) throw resetError()
    return Response.json({ status: "completed", output: [] })
  }, async () => {
    const response = await send(await loader())
    expect(response.status).toBe(200)
    expect(calls).toBe(2)
  })
})

test("连接失败不会为非连接错误、取消或内置服务端工具重发", async () => {
  for (const [payload, error] of [
    [body, Object.assign(new Error("boom"), { code: "ERR_INVALID_ARG_TYPE" })],
    [JSON.stringify({ model: "gpt-6.3-astra", input: "ping", tools: [{ type: "web_search" }] }), resetError()],
    [JSON.stringify({ model: "gpt-6.3-astra", input: "ping", background: true }), resetError()],
  ]) {
    let calls = 0
    await withFetch(async () => { calls++; throw error }, async () => {
      const failed = await send(await loader(), payload).then(() => null, value => value)
      expect(failed).toBeTruthy()
      expect(calls).toBe(1)
    })
  }

  let calls = 0
  await withFetch(async () => {
    calls++
    const error = new Error("The operation was aborted.")
    error.name = "AbortError"
    throw error
  }, async () => {
    const failed = await send(await loader()).then(() => null, value => value)
    expect(failed?.name).toBe("AbortError")
    expect(calls).toBe(1)
  })
})

test("星驰中文客户端拒绝正文也能让非 GPT 请求回退一次 UA", async () => {
  const seen = []
  const client = await loader({ userAgent: "codex_cli_rs/0.177.4" })
  const payload = JSON.stringify({ model: "vendor-chat", input: "ping" })
  await withFetch(async (_url, init) => {
    seen.push(new Headers(init.headers).get("user-agent"))
    if (seen.length === 1) {
      return Response.json({ error: { message: "本站 OpenAI 模型仅支持最新交互式官方编程客户端使用…" } }, { status: 403 })
    }
    return Response.json({ status: "completed", output: [] })
  }, async () => {
    const response = await send(client, payload)
    expect(response.status).toBe(200)
    expect(seen).toHaveLength(2)
    expect(seen[0]).toBe("codex_cli_rs/0.177.4")
    expect(seen[1]).toMatch(/^opencode\//)
  })
})

test("Codex 模型被拒绝时不降级到 OpenCode", async () => {
  const seen = []
  await withFetch(async (_url, init) => {
    seen.push(new Headers(init.headers).get("user-agent"))
    return Response.json({ error: { code: "client_not_allowed" } }, { status: 403 })
  }, async () => {
    const response = await send(await loader({ userAgent: "claude" }))
    expect(response.status).toBe(403)
    expect(seen).toEqual(["codex_cli_rs/0.178.0"])
  })
})

test("传输错误识别排除 AbortError/TimeoutError", () => {
  expect(_internal.transportFailure(Object.assign(new Error("connection reset"), { name: "AbortError" }))).toBe(false)
  expect(_internal.transportFailure(Object.assign(new Error("connection reset"), { name: "TimeoutError" }))).toBe(false)
  expect(_internal.transportFailure(resetError())).toBe(true)
})
