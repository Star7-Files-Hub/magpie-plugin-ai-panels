// 浏览器登录：起一个带调试端口的 Chrome/Edge，用 CDP 读页面里的会话令牌。
//
// 为什么不用邮箱密码直接登录：星驰面板的登录被 Cloudflare Turnstile 强制守着，
// 程序化提交会被拒（POST /api/v1/auth/login 返回
// "turnstile verification failed"）。真人用自己的浏览器点一下就绕开了。
//
// 做法与社区插件（opencode-agnes-auth 等）一致：
//   1. 每次用全新的临时 user-data-dir 起一个浏览器窗口，打开登录页；
//   2. 用户在窗口里正常登录；
//   3. 插件通过 CDP 读取本站的 localStorage，拿到 auth_token / refresh_token；
//   4. 关掉浏览器，把令牌交给 magpie。
//
// 不复用旧 profile，避免添加账号时直接接收上次的令牌；关闭时清理本次目录。

import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync } from "node:fs"
import { rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

const activeBrowsers = new Set()
process.once("exit", () => {
  for (const child of activeBrowsers) {
    try {
      child.kill("SIGKILL")
    } catch {}
  }
})

export function browserArgs(profile, port, url) {
  return [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-background-mode",
    "--new-window",
    url,
  ]
}

export function browserProfileDir(env = process.env, platform = process.platform) {
  if (env.XINGCHI_PROFILE) return env.XINGCHI_PROFILE
  if (platform === "win32") {
    return join(env.LOCALAPPDATA || env.APPDATA || tmpdir(), "magpie", "xingchi-browser")
  }
  return join(
    env.XDG_CONFIG_HOME || join(env.HOME || tmpdir(), ".config"),
    "magpie",
    "xingchi-browser",
  )
}

export function findBrowser(platform = process.platform, env = process.env) {
  if (env.XINGCHI_BROWSER && existsSync(env.XINGCHI_BROWSER)) return env.XINGCHI_BROWSER
  const home = env.HOME || ""
  const candidates =
    platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
          join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        ]
      : platform === "win32"
        ? [
            join(env.PROGRAMFILES || "", "Google/Chrome/Application/chrome.exe"),
            join(env["PROGRAMFILES(X86)"] || "", "Google/Chrome/Application/chrome.exe"),
            join(env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"),
            join(env.PROGRAMFILES || "", "Microsoft/Edge/Application/msedge.exe"),
            join(env["PROGRAMFILES(X86)"] || "", "Microsoft/Edge/Application/msedge.exe"),
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/snap/bin/chromium",
            "/usr/bin/microsoft-edge",
          ]
  return candidates.find((path) => path && existsSync(path)) ?? ""
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

export async function cdpTarget(port, targetPrefix) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(1200),
    })
    if (!res.ok) return null
    const list = await res.json()
    return (
      list.find(
        (target) =>
          target?.type === "page" &&
          typeof target.url === "string" &&
          target.url.startsWith(targetPrefix) &&
          target.webSocketDebuggerUrl,
      ) ?? null
    )
  } catch {
    return null
  }
}

function withCdpConnection(
  webSocketUrl,
  operation,
  timeout = 3000,
  WebSocketImpl = globalThis.WebSocket,
) {
  return new Promise((resolve, reject) => {
    let ws
    let settled = false
    let nextId = 0
    const pending = new Map()
    try {
      ws = new WebSocketImpl(webSocketUrl)
    } catch (error) {
      reject(error)
      return
    }
    function finish(error, value) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const request of pending.values()) request.reject(error || new Error("CDP connection closed"))
      pending.clear()
      try {
        ws.close()
      } catch {}
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => finish(new Error("CDP timed out")), timeout)
    function send(method, params = {}) {
      return new Promise((resolveRequest, rejectRequest) => {
        const id = ++nextId
        pending.set(id, { resolve: resolveRequest, reject: rejectRequest })
        try {
          ws.send(JSON.stringify({ id, method, params }))
        } catch (error) {
          pending.delete(id)
          rejectRequest(error)
        }
      })
    }
    ws.onopen = () => {
      Promise.resolve().then(() => operation(send)).then(
        value => finish(null, value),
        error => finish(error),
      )
    }
    ws.onerror = () => finish(new Error("CDP connection failed"))
    ws.onclose = () => finish(new Error("CDP connection closed"))
    ws.onmessage = (event) => {
      let message
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      const request = pending.get(message.id)
      if (!request) return
      pending.delete(message.id)
      if (message.error) {
        request.reject(new Error(message.error.message || "CDP command failed"))
        return
      }
      request.resolve(message.result)
    }
  })
}

function cdpTimeout(options, fallback) {
  const value = options?.timeout
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value
  return typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0 ? fallback : 3000
}

export function cdpEvaluate(webSocketUrl, expression, timeout = 3000, WebSocketImpl = globalThis.WebSocket, options = {}) {
  return withCdpConnection(webSocketUrl, async send => {
    const params = { expression, returnByValue: true, ...(options?.awaitPromise === true ? { awaitPromise: true } : {}) }
    const result = await send("Runtime.evaluate", params)
    if (result?.exceptionDetails) {
      const details = result.exceptionDetails
      const text = details.exception?.description || details.exception?.value || details.text || "CDP evaluation failed"
      throw Object.assign(new Error(String(text)), { fatal: true })
    }
    return result?.result?.value
  }, cdpTimeout(options, timeout), WebSocketImpl)
}

const SESSION_STORAGE = Object.freeze({
  sub2api: Object.freeze({ access: "auth_token", refresh: "refresh_token", user: "auth_user", expiresAt: "token_expires_at" }),
  ninek: Object.freeze({ access: "imageCreater_token", user: "imageCreater_user" }),
  elysia: Object.freeze({ access: "uid" }),
})

function sessionStorageKeys(sessionKind) {
  if (!Object.hasOwn(SESSION_STORAGE, sessionKind)) throw new TypeError(`未知浏览器会话类型：${sessionKind}`)
  return SESSION_STORAGE[sessionKind]
}

function sessionExpression(targetOrigin, sessionKind = "sub2api") {
  const keys = sessionStorageKeys(sessionKind)
  const originGuard = targetOrigin ? `if (location.origin !== ${JSON.stringify(targetOrigin)}) return null;` : ""
  const fields = ["access", "refresh", "user", "expiresAt"].map(field =>
    `${field}: ${keys[field] ? `localStorage.getItem(${JSON.stringify(keys[field])})` : "null"}`,
  ).join(", ")
  return `(() => { ${originGuard} return {${fields}}; })()`
}

export function cdpStorageSession(webSocketUrl, targetOrigin, timeout = 3000, WebSocketImpl = globalThis.WebSocket, sessionKind = "sub2api") {
  const keys = sessionStorageKeys(sessionKind)
  return withCdpConnection(webSocketUrl, async send => {
    const { frameTree } = await send("Page.getFrameTree")
    const frame = frameTree?.frame
    let origin
    try { origin = new URL(frame?.url).origin } catch { return null }
    // 错误页和验证中的不透明文档仍可能在 target 列表里保留原 URL。
    if (origin !== targetOrigin || frame.unreachableUrl) return null
    if (frame.securityOrigin && frame.securityOrigin !== targetOrigin) {
      return { storageUnavailable: true }
    }
    let entries
    try {
      ;({ entries } = await send("DOMStorage.getDOMStorageItems", {
        storageId: { securityOrigin: targetOrigin, isLocalStorage: true },
      }))
    } catch {
      // 某些浏览器没有 DOMStorage 域；只在仍属于本站的页面上降级读取。
      try {
        const result = await send("Runtime.evaluate", {
          expression: sessionExpression(targetOrigin, sessionKind), returnByValue: true,
        })
        if (result?.exceptionDetails) return { storageUnavailable: true }
        return result?.result?.value ?? null
      } catch {
        return { storageUnavailable: true }
      }
    }
    const storage = new Map(entries || [])
    return {
      access: storage.get(keys.access),
      refresh: keys.refresh ? storage.get(keys.refresh) : null,
      user: keys.user ? storage.get(keys.user) : null,
      expiresAt: keys.expiresAt ? storage.get(keys.expiresAt) : null,
    }
  }, timeout, WebSocketImpl)
}

export function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    child.once("exit", () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

function jwtExpiresAt(token) {
  // This is an expiry hint only; the panel verifies the token during sign-in.
  try {
    const parts = token.split(".")
    if (parts.length !== 3) return 0
    const { exp } = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    const ms = typeof exp === "number" ? exp * 1000 : 0
    return Number.isSafeInteger(ms) && ms > 0 && ms <= 8640000000000000 ? ms : 0
  } catch {
    return 0
  }
}

function accountIdentifier(value) {
  if (typeof value === "string" && value.trim()) return value.trim()
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value)
  return undefined
}

// 验证/导航期间存储可能暂不可用；保留完整登录时限，让用户完成页面操作。
export async function waitForBrowserSession(
  evaluate,
  timeoutMs,
  { isActive = () => true, pollMs = 750, fatalGraceMs = 4000, sessionKind = "sub2api" } = {},
) {
  sessionStorageKeys(sessionKind)
  const deadline = Date.now() + timeoutMs
  let lastFatalText = ""
  let fatalSince = 0
  let storageUnavailable = false
  while (Date.now() < deadline && isActive()) {
    try {
      const value = await evaluate(sessionExpression(undefined, sessionKind))
      if (value != null) storageUnavailable = value.storageUnavailable === true
      const access = typeof value?.access === "string" ? value.access.trim() : ""
      if (sessionKind === "elysia") {
        const uid = /^[1-9]\d{0,15}$/.test(access) ? access : ""
        if (uid) return { accessToken: uid, refreshToken: "", email: undefined, expiresAt: 0, uid, userId: uid }
      } else if (access) {
        let user
        try {
          const parsed = value?.user ? JSON.parse(String(value.user)) : undefined
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) user = parsed
        } catch {}
        const expiresAt = sessionKind === "ninek" ? jwtExpiresAt(access) : Number(value?.expiresAt)
        return {
          accessToken: access,
          refreshToken: sessionKind === "ninek" ? "" : typeof value?.refresh === "string" ? value.refresh.trim() : "",
          email: typeof user?.email === "string" ? user.email : undefined,
          expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0,
          ...(sessionKind === "ninek" ? { userId: accountIdentifier(user?.id), username: accountIdentifier(user?.username) } : {}),
        }
      }
      lastFatalText = ""
      fatalSince = 0
    } catch (error) {
      if (/SecurityError.*(?:localStorage|sessionStorage)|(?:localStorage|sessionStorage).*Access is denied/i.test(String(error?.message ?? error))) {
        storageUnavailable = true
      } else if (error?.fatal) {
        const text = String(error.message ?? error)
        const now = Date.now()
        if (text !== lastFatalText) {
          lastFatalText = text
          fatalSince = now
        } else if (now - fatalSince >= fatalGraceMs) {
          throw error
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
  if (!isActive()) return null
  if (storageUnavailable) {
    throw new Error("登录超时：页面暂时禁止访问浏览器存储，请在登录窗口完成验证或重新加载页面后重试，也可使用面板令牌登录。")
  }
  if (lastFatalText) throw new Error(lastFatalText)
  return null
}

export async function openBrowserSession(
  url,
  { targetPrefix = "https://xingchiapi.com/", profileDir: profileRoot = browserProfileDir(), sessionKind = "sub2api" } = {},
) {
  sessionStorageKeys(sessionKind)
  const browser = findBrowser()
  if (!browser) {
    throw new Error(
      "Chrome or Edge was not found; set XINGCHI_BROWSER or use the token sign-in",
    )
  }
  const port = await freePort()
  mkdirSync(profileRoot, { recursive: true, mode: 0o700 })
  const profileDir = mkdtempSync(join(profileRoot, "login-"))
  try {
    chmodSync(profileDir, 0o700)
  } catch {}

  const child = spawn(browser, browserArgs(profileDir, port, url), {
    stdio: "ignore",
    detached: false,
  })
  activeBrowsers.add(child)

  let closed = false
  let exited = false
  let spawnError = ""
  child.once("error", (error) => {
    spawnError = String(error?.message ?? error)
    exited = true
  })
  child.once("exit", () => {
    exited = true
  })

  let closing = null
  const session = {
    profilePath: profileDir,
    close,
    async evaluate(expression, options) {
      const target = await cdpTarget(port, targetPrefix)
      if (!target?.webSocketDebuggerUrl) return null
      return await cdpEvaluate(target.webSocketDebuggerUrl, expression, cdpTimeout(options, 3000), globalThis.WebSocket, options)
    },
    async session(timeoutMs) {
      const found = await waitForBrowserSession(
        async () => {
          const target = await cdpTarget(port, targetPrefix)
          if (!target?.webSocketDebuggerUrl) return null
          return cdpStorageSession(target.webSocketDebuggerUrl, new URL(url).origin, 3000, globalThis.WebSocket, sessionKind)
        },
        timeoutMs,
        { isActive: () => !closed && !exited, sessionKind },
      )
      if (spawnError) throw new Error(`Chrome failed to start: ${spawnError}`)
      return found
    },
  }

  function close() {
    if (closing) return closing
    closed = true
    closing = (async () => {
      activeBrowsers.delete(child)
      if (child.exitCode === null && child.signalCode === null) {
        // Windows 上 chrome.exe 会带出一串子进程，用 taskkill /T 收干净。
        if (process.platform === "win32" && child.pid) {
          try {
            spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
              stdio: "ignore",
              detached: false,
            })
          } catch {}
        }
        try {
          child.kill("SIGTERM")
        } catch {}
        await waitForExit(child, 2000)
      }
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL")
        } catch {}
        await waitForExit(child, 1000)
      }
      try {
        // Windows 的浏览器子进程可能稍晚释放文件；只删除本次创建的目录。
        await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      } catch {
        // 清理失败不覆盖登录结果；后续登录仍会创建全新的目录。
      }
    })()
    return closing
  }

  return session
}
