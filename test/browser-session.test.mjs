import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"
import { cdpEvaluate, cdpStorageSession, waitForBrowserSession } from "../browser.mjs"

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

test("登录读取顶层站点存储，不在验证 iframe 的 JS 上下文里执行", async () => {
  const commands = []
  const origin = "https://panel.example"
  const WebSocketImpl = mockCdp(request => {
    commands.push(request)
    if (request.method === "Page.getFrameTree") {
      return { result: { frameTree: {
        frame: { id: "main", url: `${origin}/login`, securityOrigin: origin },
        childFrames: [{ frame: { id: "challenge", url: "https://challenge.example/", securityOrigin: "://" } }],
      } } }
    }
    if (request.method === "DOMStorage.getDOMStorageItems") {
      return { result: { entries: [
        ["auth_token", "session-1"], ["refresh_token", "refresh-1"],
        ["auth_user", '{"email":"user@example.com"}'], ["token_expires_at", "1893456000000"],
      ] } }
    }
    throw new Error("JS evaluation must not be used to read login storage")
  })
  const found = await waitForBrowserSession(
    () => cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl), 1000, { pollMs: 1 },
  )
  expect(found).toEqual({
    accessToken: "session-1", refreshToken: "refresh-1", email: "user@example.com", expiresAt: 1893456000000,
  })
  expect(commands[1].params.storageId).toEqual({ securityOrigin: origin, isLocalStorage: true })
})

test.each([
  { url: "https://other.example/login", securityOrigin: "https://other.example" },
  { url: "https://panel.example/login", securityOrigin: "https://panel.example", unreachableUrl: "https://panel.example/login" },
  { url: "chrome-error://chromewebdata/", securityOrigin: "://" },
])("导航和错误页不会读取其他来源的会话（%j）", async frame => {
  let storageReads = 0
  const WebSocketImpl = mockCdp(request => {
    if (request.method !== "Page.getFrameTree") storageReads++
    return { result: { frameTree: { frame } } }
  })
  expect(await cdpStorageSession("ws://fixture", "https://panel.example", 1000, WebSocketImpl)).toBe(null)
  expect(storageReads).toBe(0)
})

test("验证中的不透明文档和暂不可读的存储均等待恢复", async () => {
  const origin = "https://panel.example"
  const opaque = mockCdp(() => ({ result: { frameTree: { frame: { url: `${origin}/login`, securityOrigin: "://" } } } }))
  expect(await cdpStorageSession("ws://fixture", origin, 1000, opaque)).toEqual({ storageUnavailable: true })
  const blocked = mockCdp(request => request.method === "Page.getFrameTree"
    ? { result: { frameTree: { frame: { url: `${origin}/login`, securityOrigin: origin } } } }
    : { error: { message: "Storage is not available" } })
  expect(await cdpStorageSession("ws://fixture", origin, 1000, blocked)).toEqual({ storageUnavailable: true })
})

test("DOMStorage 不可用时可降级读本站，导航到其他来源时禁止读取", async () => {
  const origin = "https://panel.example"
  let currentOrigin = origin
  let reads = 0
  const WebSocketImpl = mockCdp(request => {
    if (request.method === "Page.getFrameTree") return { result: { frameTree: { frame: { url: `${origin}/login`, securityOrigin: origin } } } }
    if (request.method === "DOMStorage.getDOMStorageItems") return { error: { message: "DOMStorage domain not available" } }
    const value = runInNewContext(request.params.expression, {
      location: { origin: currentOrigin },
      localStorage: { getItem(key) { reads++; return key === "auth_token" ? "fallback-session" : null } },
    })
    return { result: { result: { value } } }
  })
  expect((await cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl)).access).toBe("fallback-session")
  expect(reads).toBe(4)
  currentOrigin = "https://elsewhere.example"
  expect(await cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl)).toBe(null)
  expect(reads).toBe(4)
})

test("DOMStorage 和 Runtime 同时拒绝时保留存储诊断", async () => {
  const origin = "https://panel.example"
  const WebSocketImpl = mockCdp(request => {
    if (request.method === "Page.getFrameTree") return { result: { frameTree: { frame: { url: `${origin}/login`, securityOrigin: origin } } } }
    if (request.method === "DOMStorage.getDOMStorageItems") return { error: { message: "Storage is not available" } }
    return { result: { exceptionDetails: { exception: { description: "SecurityError: localStorage access denied" } } } }
  })
  await expect(waitForBrowserSession(
    () => cdpStorageSession("ws://fixture", origin, 1000, WebSocketImpl), 20, { pollMs: 2 },
  )).rejects.toThrow("也可使用面板令牌登录")
})

test("SecurityError 超过旧宽限时间仍可继续完成登录", async () => {
  let calls = 0
  const found = await waitForBrowserSession(async () => {
    if (++calls < 8) {
      throw Object.assign(new Error("SecurityError: Failed to read the 'localStorage' property from 'Window': Access is denied for this document."), { fatal: true })
    }
    return { access: "recovered-session" }
  }, 1000, { pollMs: 2, fatalGraceMs: 2 })
  expect(found.accessToken).toBe("recovered-session")
  expect(calls).toBe(8)
})

test("持续存储拒绝会在登录时限后报告原因，关闭窗口则正常取消", async () => {
  await expect(waitForBrowserSession(async () => ({ storageUnavailable: true }), 20, { pollMs: 2 }))
    .rejects.toThrow("登录超时：页面暂时禁止访问浏览器存储")
  let active = true
  expect(await waitForBrowserSession(async () => {
    active = false
    return { storageUnavailable: true }
  }, 100, { pollMs: 1, isActive: () => active })).toBe(null)
})

test("目标页面短暂离开调试列表后保留存储拒绝诊断", async () => {
  let calls = 0
  await expect(waitForBrowserSession(async () => {
    calls++
    return calls === 1 ? { storageUnavailable: true } : null
  }, 20, { pollMs: 2 })).rejects.toThrow("登录超时：页面暂时禁止访问浏览器存储")
})

test("其他 JS 执行错误仍保留原始 CDP 异常", async () => {
  const WebSocketImpl = mockCdp(() => ({ result: { exceptionDetails: {
    exception: { description: "ReferenceError: fixture is not defined" },
  } } }))
  await expect(cdpEvaluate("ws://fixture", "fixture", 1000, WebSocketImpl))
    .rejects.toMatchObject({ message: "ReferenceError: fixture is not defined", fatal: true })
})
