import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { openBrowserSession } from "../browser.mjs"

test("每次登录使用空白 profile，关闭后只清理本次目录", async () => {
  const root = mkdtempSync(join(tmpdir(), "xingchi-isolation-test-"))
  const previousBrowser = process.env.XINGCHI_BROWSER
  const sessions = []
  // 用当前运行时充当会立即退出的进程，只验证目录分配和关闭，不打开真实浏览器。
  process.env.XINGCHI_BROWSER = process.execPath
  const oldState = join(root, "old-account-state")
  writeFileSync(oldState, "previous-account")
  try {
    sessions.push(await openBrowserSession("https://xingchiapi.com/login", { profileDir: root }))
    sessions.push(await openBrowserSession("https://xingchiapi.com/login", { profileDir: root }))
    const [first, second] = sessions
    expect(first.profilePath).not.toBe(root)
    expect(second.profilePath).not.toBe(first.profilePath)
    expect(dirname(first.profilePath)).toBe(root)
    expect(dirname(second.profilePath)).toBe(root)
    expect(readdirSync(first.profilePath)).toEqual([])
    expect(readdirSync(second.profilePath)).toEqual([])
    writeFileSync(join(first.profilePath, "new-account-state"), "account-a")
    expect(readdirSync(second.profilePath)).toEqual([])

    await first.close()
    await first.close()
    expect(existsSync(first.profilePath)).toBe(false)
    expect(existsSync(second.profilePath)).toBe(true)
    expect(readFileSync(oldState, "utf8")).toBe("previous-account")
    await second.close()
    expect(existsSync(second.profilePath)).toBe(false)
    expect(readFileSync(oldState, "utf8")).toBe("previous-account")
  } finally {
    await Promise.all(sessions.map(session => session.close()))
    if (previousBrowser === undefined) delete process.env.XINGCHI_BROWSER
    else process.env.XINGCHI_BROWSER = previousBrowser
    rmSync(root, { recursive: true, force: true })
  }
})

test("openBrowserSession().evaluate 把 awaitPromise 与合法超时传到 CDP，超时后关闭连接", async () => {
  const root = mkdtempSync(join(tmpdir(), "xingchi-cdp-chain-"))
  const previousBrowser = process.env.XINGCHI_BROWSER
  const previousFetch = globalThis.fetch
  const previousWebSocket = globalThis.WebSocket
  const sockets = []
  const fetchCalls = []
  let mode = "ok"
  process.env.XINGCHI_BROWSER = process.execPath
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    fetchCalls.push({ url, init })
    if (url.pathname === "/json/list") {
      return Response.json([
        { type: "page", url: "https://other.example/", webSocketDebuggerUrl: "ws://other" },
        { type: "page", url: "https://elysia.h-e.top/sign-up?aff=qNIM", webSocketDebuggerUrl: "ws://fixture-cdp" },
      ])
    }
    throw Error(`unexpected fetch ${url.href}`)
  }
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url
      this.sent = []
      this.closed = 0
      sockets.push(this)
      queueMicrotask(() => this.onopen?.())
    }
    send(text) {
      const request = JSON.parse(text)
      this.sent.push(request)
      if (mode === "hang") return
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({
        id: request.id,
        result: { result: { value: "ok-value" } },
      }) }))
    }
    close() {
      this.closed++
      this.onclose?.()
    }
  }
  let session
  try {
    session = await openBrowserSession("https://elysia.h-e.top/sign-up?aff=qNIM", {
      profileDir: root,
      targetPrefix: "https://elysia.h-e.top/",
      sessionKind: "elysia",
    })
    expect(await session.evaluate("plain")).toBe("ok-value")
    expect(sockets).toHaveLength(1)
    expect(sockets[0].url).toBe("ws://fixture-cdp")
    expect(sockets[0].sent).toEqual([
      { id: 1, method: "Runtime.evaluate", params: { expression: "plain", returnByValue: true } },
    ])
    expect(sockets[0].closed).toBe(1)
    expect(fetchCalls[0].url.href).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/json\/list$/)
    expect(fetchCalls[0].init.signal).toBeInstanceOf(AbortSignal)

    expect(await session.evaluate("awaited", { awaitPromise: true, timeout: 1000 })).toBe("ok-value")
    expect(sockets).toHaveLength(2)
    expect(sockets[1].sent).toEqual([
      { id: 1, method: "Runtime.evaluate", params: { expression: "awaited", returnByValue: true, awaitPromise: true } },
    ])
    expect(sockets[1].closed).toBe(1)

    mode = "hang"
    const started = Date.now()
    await expect(session.evaluate("slow", { timeout: 15 })).rejects.toThrow("CDP timed out")
    expect(Date.now() - started).toBeLessThan(1000)
    expect(sockets).toHaveLength(3)
    expect(sockets[2].sent).toHaveLength(1)
    expect(sockets[2].sent[0].params).toEqual({ expression: "slow", returnByValue: true })
    expect(sockets[2].closed).toBe(1)
  } finally {
    if (session) await session.close()
    globalThis.fetch = previousFetch
    globalThis.WebSocket = previousWebSocket
    if (previousBrowser === undefined) delete process.env.XINGCHI_BROWSER
    else process.env.XINGCHI_BROWSER = previousBrowser
    rmSync(root, { recursive: true, force: true })
  }
})
