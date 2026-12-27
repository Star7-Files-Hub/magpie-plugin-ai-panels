import { expect, test } from "bun:test"
import { XingchiPlugin, _internal } from "../index.mjs"

const url = "https://api.xingchiapi.com/v1/responses"
const body = JSON.stringify({ model: "gpt-6.3-astra", input: "ping", max_output_tokens: 16 })

async function loader(options = {}) {
  const plugin = await XingchiPlugin({ client: {} }, options)
  return plugin.auth.loader(async () => ({ type: "api", key: "fixture-key" }))
}

function send(client, payload = body, init = {}) {
  return client.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
    ...init,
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

function undiciError(message = "other side closed", code = "UND_ERR_SOCKET") {
  const error = new TypeError("fetch failed")
  error.cause = Object.assign(new Error(message), { name: "SocketError", code })
  return error
}

test("星驰 Responses 传输中断时不自动重放非幂等 POST，并给出明确提示", async () => {
  let calls = 0
  await withFetch(async () => {
    calls++
    throw resetError()
  }, async () => {
    const failed = await send(await loader()).then(() => null, value => value)
    expect(failed).toBeInstanceOf(Error)
    expect(failed?.message).toContain("星驰 Responses 请求连接中断")
    expect(failed?.message).toContain("上游可能已接收并处理该请求")
    expect(failed?.message).toContain("未自动重发")
    expect(failed?.message).toContain("重复生成或重复计费")
    expect(failed?.message).toContain("fetch failed")
    expect(failed?.code).toBe("ECONNRESET")
    expect(calls).toBe(1)
  })
})

test("星驰 Responses 预读 SSE 时连接中断也不重发 POST", async () => {
  let calls = 0
  let pulls = 0
  const payload = JSON.stringify({
    model: "gpt-6.3-astra",
    input: [
      { role: "user", content: "first" },
      { role: "user", content: "second" },
    ],
    max_output_tokens: 16,
  })
  await withFetch(async () => {
    calls++
    const stream = new ReadableStream({
      pull() {
        pulls++
        throw resetError()
      },
    })
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })
  }, async () => {
    const failed = await send(await loader(), payload).then(() => null, value => value)
    expect(failed).toBeInstanceOf(Error)
    expect(failed?.message).toContain("上游可能已接收并处理该请求")
    expect(failed?.message).toContain("未自动重发")
    expect(failed?.code).toBe("ECONNRESET")
    expect(calls).toBe(1)
    expect(pulls).toBeGreaterThan(0)
  })
})

test("连接失败不会为非连接错误、取消或内置服务端工具重发", async () => {
  for (const [payload, error, expectedMessage] of [
    [body, Object.assign(new Error("boom"), { code: "ERR_INVALID_ARG_TYPE" }), "boom"],
    [JSON.stringify({ model: "gpt-6.3-astra", input: "ping", tools: [{ type: "web_search" }] }), resetError(), "上游可能已接收并处理该请求"],
    [JSON.stringify({ model: "gpt-6.3-astra", input: "ping", background: true }), resetError(), "上游可能已接收并处理该请求"],
  ]) {
    let calls = 0
    await withFetch(async () => { calls++; throw error }, async () => {
      const failed = await send(await loader(), payload).then(() => null, value => value)
      expect(failed).toBeTruthy()
      expect(failed?.message).toContain(expectedMessage)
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

test("星驰 Responses 识别 undici SocketError 连接中断形状且不重放", async () => {
  for (const error of [
    undiciError(),
    (() => {
      const value = new TypeError("fetch failed")
      value.cause = Object.assign(new Error("socket failed"), { code: "UND_ERR_SOCKET" })
      return value
    })(),
    (() => {
      const value = new TypeError("fetch failed")
      value.cause = Object.assign(new Error("other side closed"), { name: "SocketError" })
      return value
    })(),
  ]) {
    let calls = 0
    await withFetch(async () => { calls++; throw error }, async () => {
      const failed = await send(await loader()).then(() => null, value => value)
      expect(failed).toBeInstanceOf(Error)
      expect(failed?.message).toContain("星驰 Responses 请求连接中断")
      expect(failed?.message).toContain("上游可能已接收并处理该请求")
      expect(failed?.message).toContain("未自动重发")
      expect(failed?.code).toBe(error.cause.code)
      expect(failed?.cause).toBe(error)
      expect(calls).toBe(1)
    })
  }
})

test("请求已取消时连接错误保持原样，不包装为未重发提示", async () => {
  let calls = 0
  const controller = new AbortController()
  controller.abort()
  const error = resetError()
  await withFetch(async () => { calls++; throw error }, async () => {
    const failed = await send(await loader(), body, { signal: controller.signal }).then(() => null, value => value)
    expect(failed).toBe(error)
    expect(failed?.message).toBe("fetch failed")
    expect(failed?.message).not.toContain("未自动重发")
    expect(failed?.code).toBe("ECONNRESET")
    expect(calls).toBe(1)
  })
})

test("星驰 Responses 读取 JSON 正文中断时不重放并给出未重发提示", async () => {
  let calls = 0
  const error = undiciError()
  await withFetch(async () => {
    calls++
    const stream = new ReadableStream({
      pull() { throw error },
    })
    return new Response(stream, { status: 200, headers: { "content-type": "application/json" } })
  }, async () => {
    const failed = await send(await loader()).then(() => null, value => value)
    expect(failed).toBeInstanceOf(Error)
    expect(failed?.message).toContain("星驰 Responses 请求连接中断")
    expect(failed?.message).toContain("上游可能已接收并处理该请求")
    expect(failed?.message).toContain("未自动重发")
    expect(failed?.code).toBe("UND_ERR_SOCKET")
    expect(failed?.cause).toBe(error)
    expect(calls).toBe(1)
  })
})

test("传输错误识别排除 AbortError/TimeoutError 并覆盖 undici 形状", () => {
  expect(_internal.transportFailure(Object.assign(new Error("connection reset"), { name: "AbortError" }))).toBe(false)
  expect(_internal.transportFailure(Object.assign(new Error("connection reset"), { name: "TimeoutError" }))).toBe(false)
  const causeAbort = new TypeError("fetch failed")
  causeAbort.cause = Object.assign(new Error("connection reset"), { name: "AbortError" })
  expect(_internal.transportFailure(causeAbort)).toBe(false)
  const causeTimeout = new TypeError("fetch failed")
  causeTimeout.cause = Object.assign(new Error("other side closed"), { name: "TimeoutError" })
  expect(_internal.transportFailure(causeTimeout)).toBe(false)
  expect(_internal.transportFailure(resetError())).toBe(true)
  expect(_internal.transportFailure(undiciError())).toBe(true)
  expect(_internal.transportFailure(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }))).toBe(true)
})
