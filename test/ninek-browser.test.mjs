import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"
import { cdpStorageSession, waitForBrowserSession } from "../browser.mjs"

const origin = "https://ninek.example"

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

function jwt(payload) {
  return `${Buffer.from('{"alg":"HS256"}').toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.fixture-signature`
}

test("NineK reads its website session and account after GitHub OAuth returns", async () => {
  const token = jwt({ exp: 1893456000 })
  const reads = []
  let frameUrl = "https://github.com/login/oauth/authorize"
  const WebSocketImpl = mockCdp(request => {
    if (request.method === "Page.getFrameTree") {
      return { result: { frameTree: { frame: { url: frameUrl, securityOrigin: new URL(frameUrl).origin } } } }
    }
    reads.push(request)
    expect(request.method).toBe("DOMStorage.getDOMStorageItems")
    return { result: { entries: [
      ["imageCreater_token", token],
      ["imageCreater_user", '{"id":72,"username":"github-user","email":"owner@example.test"}'],
      ["auth_token", "unrelated-sub2api-token"],
      ["refresh_token", "unrelated-refresh"],
      ["token_expires_at", "9999999999999"],
    ] } }
  })
  let polls = 0
  const result = await waitForBrowserSession(async () => {
    polls++
    if (polls === 3) frameUrl = `${origin}/oauth/callback`
    const value = await cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl, "ninek")
    if (polls < 3) expect(reads).toHaveLength(0)
    return value
  }, 1000, { pollMs: 1, sessionKind: "ninek" })
  expect(result).toEqual({
    accessToken: token,
    refreshToken: "",
    email: "owner@example.test",
    userId: "72",
    username: "github-user",
    expiresAt: 1893456000000,
  })
  expect(polls).toBe(3)
  expect(reads).toHaveLength(1)
  expect(reads[0].params.storageId).toEqual({ securityOrigin: origin, isLocalStorage: true })
})

test.each([
  "https://github.com/login/oauth/authorize",
  "https://ninek.example.attacker.test/",
  "http://ninek.example/oauth/callback",
  "chrome-error://chromewebdata/",
])("NineK never reads storage outside the exact panel origin: %s", async url => {
  let reads = 0
  const WebSocketImpl = mockCdp(request => {
    if (request.method !== "Page.getFrameTree") reads++
    return { result: { frameTree: { frame: { url } } } }
  })
  expect(await cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl, "ninek")).toBe(null)
  expect(reads).toBe(0)
})

test("NineK fallback reads only its storage keys and guards an OAuth navigation race", async () => {
  const reads = []
  let currentOrigin = origin
  const WebSocketImpl = mockCdp(request => {
    if (request.method === "Page.getFrameTree") return { result: { frameTree: { frame: { url: `${origin}/dashboard`, securityOrigin: origin } } } }
    if (request.method === "DOMStorage.getDOMStorageItems") return { error: { message: "Storage unavailable" } }
    const value = runInNewContext(request.params.expression, {
      location: { origin: currentOrigin },
      localStorage: { getItem(key) { reads.push(key); return key === "imageCreater_token" ? "website-session" : '{"id":"uuid-account"}' } },
    })
    return { result: { result: { value } } }
  })
  const result = await cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl, "ninek")
  expect(result.access).toBe("website-session")
  expect(result.refresh).toBe(null)
  expect(reads).toEqual(["imageCreater_token", "imageCreater_user"])
  currentOrigin = "https://github.com"
  expect(await cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl, "ninek")).toBe(null)
  expect(reads).toHaveLength(2)
})

test("NineK ignores stale Sub2API keys and continues waiting for its session", async () => {
  let polls = 0
  const WebSocketImpl = mockCdp(request => {
    if (request.method === "Page.getFrameTree") return { result: { frameTree: { frame: { url: `${origin}/login`, securityOrigin: origin } } } }
    return { result: { entries: polls < 3
      ? [["auth_token", "other-panel"], ["auth_user", '{"email":"wrong@example.test"}']]
      : [["imageCreater_token", "ninek-panel"], ["imageCreater_user", '{"id":"uuid-id"}']],
    } }
  })
  const result = await waitForBrowserSession(() => {
    polls++
    return cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl, "ninek")
  }, 1000, { pollMs: 1, sessionKind: "ninek" })
  expect(polls).toBe(3)
  expect(result.accessToken).toBe("ninek-panel")
  expect(result.userId).toBe("uuid-id")
  expect(result.email).toBeUndefined()
})

test.each([
  "opaque-session",
  "a.b.c",
  jwt({}),
  jwt({ exp: "1893456000" }),
  jwt({ exp: -1 }),
  jwt({ exp: 1e20 }),
])("NineK handles missing or malformed JWT expiry without guessing: %s", async access => {
  const result = await waitForBrowserSession(async () => ({ access, user: "not-json", refresh: "must-not-reuse" }), 1000, { sessionKind: "ninek" })
  expect(result.expiresAt).toBe(0)
  expect(result.refreshToken).toBe("")
  expect(result.email).toBeUndefined()
  expect(result.userId).toBeUndefined()
})

test("NineK maintains useful diagnostics while verification temporarily denies storage", async () => {
  const WebSocketImpl = mockCdp(request => request.method === "Page.getFrameTree"
    ? { result: { frameTree: { frame: { url: `${origin}/login`, securityOrigin: "://" } } } }
    : { error: { message: "must not access opaque storage" } })
  await expect(waitForBrowserSession(
    () => cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl, "ninek"),
    20, { sessionKind: "ninek", pollMs: 1 },
  )).rejects.toThrow("页面暂时禁止访问浏览器存储")
})

test("Unknown browser session types fail before attempting CDP", async () => {
  expect(() => cdpStorageSession("ws://fixture", origin, 1000, undefined, "unknown")).toThrow("未知浏览器会话类型")
  await expect(waitForBrowserSession(() => { throw new Error("must not run") }, 1, { sessionKind: "unknown" }))
    .rejects.toThrow("未知浏览器会话类型")
})
