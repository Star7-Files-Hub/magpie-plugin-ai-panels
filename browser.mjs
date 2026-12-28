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
  // HollowAPI keeps its access token in page memory only; the session cookie
  // is exchanged for a fresh access token through its page refresh endpoint.
  hollowapi: Object.freeze({}),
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

// HollowAPI does not persist its access token in localStorage. The website
// bootstraps from the new_api_has_session cookie and refreshes it in page memory,
// so run that refresh inside the already logged-in page and read its JSON.
export function hollowApiSessionExpression(targetOrigin) {
  const origin = JSON.stringify(String(targetOrigin ?? ""))
  return `(async () => {
    if (${origin} && location.origin !== ${origin}) return null;
    function cookie(name) {
      try {
        for (const part of String(document.cookie || "").split(";")) {
          const item = part.trim();
          if (item.startsWith(name + "=")) return decodeURIComponent(item.slice(name.length + 1));
        }
      } catch {}
      return "";
    }
    if (!cookie("new_api_has_session")) return null;
    let deviceId = "";
    try { deviceId = String(window.localStorage.getItem("hollow_device_id") || "").trim(); } catch {}
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(deviceId)) deviceId = cookie("hollow_did").trim();
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(deviceId)) deviceId = "";
    const headers = { accept: "application/json", "Cache-Control": "no-cache, no-store" };
    if (deviceId) headers["X-Device-Id"] = deviceId;
    try {
      const init = { method: "POST", credentials: "include", redirect: "error", headers };
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") init.signal = AbortSignal.timeout(12000);
      const response = await fetch("/api/user/auth/refresh", init);
      let body = null;
      try { body = await response.json(); } catch {}
      const data = body && body.success === true && body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : null;
      if (!response.ok) {
        return {
          hollowApiStatus: response.status,
          hollowApiCode: body && typeof body.code === "string" ? body.code : "",
          hollowApiError: body && typeof body.message === "string" && body.message.trim() ? body.message.trim() : "HTTP " + response.status,
        };
      }
      if (body && typeof body === "object" && !Array.isArray(body) && body.success === false) {
        return {
          hollowApiStatus: response.status,
          hollowApiCode: typeof body.code === "string" ? body.code : "",
          hollowApiError: typeof body.message === "string" && body.message.trim() ? body.message.trim() : "refresh response format invalid",
        };
      }
      if (!data) return { hollowApiStatus: response.status, hollowApiCode: "", hollowApiError: "refresh response format invalid" };
      const user = data.user && typeof data.user === "object" && !Array.isArray(data.user) ? data.user : null;
      const session = data.session && typeof data.session === "object" && !Array.isArray(data.session) ? data.session : null;
      const token = typeof data.access_token === "string" ? data.access_token.trim() : "";
      const expiresAt = typeof data.access_expires_at === "number" && Number.isFinite(data.access_expires_at) && data.access_expires_at > 0 ? data.access_expires_at * 1000 : 0;
      const userId = user && Number.isSafeInteger(user.id) && user.id > 0 ? user.id : 0;
      const username = user && typeof user.username === "string" ? user.username.trim() : "";
      const sid = session && typeof session.sid === "string" ? session.sid.trim() : "";
      if (!token || typeof data.token_type !== "string" || !data.token_type.trim() || !expiresAt || !userId || !username || !user || typeof user.role !== "number" || !Number.isFinite(user.role) || !sid) {
        return { hollowApiStatus: response.status, hollowApiCode: "", hollowApiError: "refresh response format invalid" };
      }
      return {
        access: token, refresh: "", expiresAt,
        email: typeof user.email === "string" && user.email.trim() ? user.email.trim() : "",
        uid: String(userId), userId: String(userId), username,
        deviceId,
      };
    } catch (error) {
      return { hollowApiStatus: 0, hollowApiCode: "", hollowApiError: String(error && error.message || error) };
    }
  })()`
}

export async function waitForHollowApiBrowserSession(
  evaluate,
  timeoutMs,
  { isActive = () => true, pollMs = 750, fatalGraceMs = 4000 } = {},
) {
  const deadline = Date.now() + timeoutMs
  let lastFatalText = ""
  let fatalSince = 0
  const resetFatal = () => {
    lastFatalText = ""
    fatalSince = 0
  }
  const trackFatal = text => {
    const now = Date.now()
    if (text !== lastFatalText) {
      lastFatalText = text
      fatalSince = now
      return false
    }
    return now - fatalSince >= fatalGraceMs
  }
  while (Date.now() < deadline && isActive()) {
    let fatalDue = ""
    try {
      const value = await evaluate()
      if (value && typeof value === "object") {
        const access = typeof value.access === "string" ? value.access.trim() : ""
        const uid = typeof value.uid === "string" && /^[1-9]\d{0,15}$/.test(value.uid.trim()) ? value.uid.trim() : ""
        const expiresAt = Number(value.expiresAt)
        if (access && uid && Number.isFinite(expiresAt) && expiresAt > 0) {
          const username = typeof value.username === "string" ? value.username.trim() : ""
          const deviceId = typeof value.deviceId === "string" ? value.deviceId.trim() : ""
          return {
            accessToken: access,
            refreshToken: "",
            email: typeof value.email === "string" && value.email.trim() ? value.email.trim() : undefined,
            expiresAt,
            uid,
            userId: uid,
            ...(username ? { username } : {}),
            ...(/^[A-Za-z0-9_-]{8,128}$/.test(deviceId) ? { deviceId } : {}),
          }
        }
        const errorText = typeof value.hollowApiError === "string" ? value.hollowApiError.trim() : ""
        if (errorText) {
          const status = Number(value.hollowApiStatus)
          const code = typeof value.hollowApiCode === "string" ? value.hollowApiCode : ""
          const transient = !Number.isFinite(status) || status === 0 || status === 401 || status === 409 || (status >= 500 && status <= 599) ||
            /AUTH_REFRESH_RACE|AUTH_SESSION_MISMATCH|Failed to fetch|NetworkError|Load failed|HTTP 5\d\d/i.test(`${code} ${errorText}`)
          if (!transient && trackFatal(errorText)) fatalDue = errorText
          else if (transient) resetFatal()
        } else resetFatal()
      } else resetFatal()
    } catch (error) {
      if (error?.fatal) {
        const text = String(error.message ?? error)
        if (trackFatal(text)) fatalDue = text
      } else resetFatal()
      // Transient CDP/navigation failures are retried until the login deadline.
    }
    if (fatalDue) throw new Error(`读取 HollowAPI 会话失败：${fatalDue}`)
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
  if (!isActive()) return null
  if (lastFatalText) throw new Error(`读取 HollowAPI 会话失败：${lastFatalText}`)
  return null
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
      const found = sessionKind === "hollowapi"
        ? await waitForHollowApiBrowserSession(
          async () => {
            const target = await cdpTarget(port, targetPrefix)
            if (!target?.webSocketDebuggerUrl) return null
            return cdpEvaluate(
              target.webSocketDebuggerUrl,
              hollowApiSessionExpression(new URL(url).origin),
              15000,
              globalThis.WebSocket,
              { awaitPromise: true, timeout: 15000 },
            )
          },
          timeoutMs,
          { isActive: () => !closed && !exited, pollMs: 750 },
        )
        : await waitForBrowserSession(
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
