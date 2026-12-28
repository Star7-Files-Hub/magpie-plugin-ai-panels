import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"

// Elysia (elysia.h-e.top) runs New API with a custom display currency ("火花").
// The panel stores raw quota; 500000 raw units are displayed as 1 火花.
export const ELYSIA_QUOTA_PER_UNIT = 500000
const ELYSIA_ACCESS_TOKEN_TIMEOUT = 15000
const ELYSIA_TOKEN_TIMEOUT_MESSAGE = "读取 Elysia 访问令牌超时：网站响应过慢或网络中断；若此前已有登录会话，旧访问令牌可能已失效，请重新登录（使用 LinuxDo 账号）"
const ELYSIA_KEY_PAGE_SIZE = 100
const ELYSIA_KEY_MAX_PAGES = 50
const ELYSIA_KEY_LIST_FORMAT = "Elysia API 密钥列表格式异常，未创建新密钥"
const ELYSIA_KEY_LIST_INCOMPLETE = "Elysia API 密钥列表分页不完整，未创建新密钥"
const ELYSIA_KEY_RECHECK_FORMAT = "Elysia 密钥已创建，但重新读取 API 密钥列表格式异常，请在网站确认后重试登录"
const ELYSIA_KEY_RECHECK_INCOMPLETE = "Elysia 密钥已创建，但重新读取 API 密钥列表分页不完整，请在网站确认后重试登录"
const keyLookups = new Map()
const object = value => !!value && typeof value === "object" && !Array.isArray(value)
const nonempty = value => typeof value === "string" && !!value.trim()

function number(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function nonnegative(value) {
  const parsed = number(value)
  return parsed !== undefined && parsed >= 0 ? parsed : undefined
}

function count(value) {
  const parsed = number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

function identifier(value) {
  return typeof value === "number"
    ? Number.isSafeInteger(value) && value > 0
    : typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) && value !== "0"
}

export function normalizeElysiaUid(value) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === "string" && /^[1-9]\d{0,15}$/.test(value.trim())) return value.trim()
  return ""
}

export function formatElysiaQuota(raw) {
  const value = raw / ELYSIA_QUOTA_PER_UNIT
  const text = value.toFixed(6).replace(/\.?0+$/, "")
  return text === "" || text === "-0" ? "0" : text
}

function nextMidnight() {
  const day = 86400000, offset = 8 * 3600000
  return new Date((Math.floor((Date.now() + offset) / day) + 1) * day - offset).toISOString()
}

function endpoint(base, path) {
  const root = new URL(base)
  if (root.protocol !== "https:" || root.username || root.password || root.search || root.hash) {
    throw new TypeError("Elysia 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
  }
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || /(?:^|\/)\.\.(?:\/|\?|$)/.test(path)) {
    throw new TypeError("Elysia 接口路径无效")
  }
  const url = new URL(`${root.href.replace(/\/+$/, "")}${path}`)
  if (url.origin !== root.origin || url.hash || !url.pathname.startsWith(`${root.pathname.replace(/\/+$/, "")}/`)) {
    throw new TypeError("Elysia 接口必须属于配置的站点")
  }
  return url
}

export function usageEndpoint(base) {
  const root = new URL(base)
  if (root.protocol !== "https:" || root.username || root.password || root.search || root.hash) {
    throw new TypeError("Elysia 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
  }
  const prefix = root.pathname.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  return endpoint(`${root.origin}${prefix}`, "/api/usage/token/")
}

export function elysiaExpired(result) {
  return result?.status === 401 || /Unauthorized|invalid access token|not logged in|New-Api-User|AuthUserId/i.test(String(result?.message ?? ""))
}

export const ELYSIA_EXPIRED_MESSAGE = "Elysia 访问令牌已失效，请重新通过浏览器使用 LinuxDo 账号登录，或在网站重新获取访问令牌"

function checkinDisabled(message) {
  return /check-?in feature is not enabled|签到功能未开启|签到未开启/i.test(String(message ?? ""))
}

function connectionFailure(error) {
  if ([error?.name, error?.cause?.name].some(name => name === "AbortError" || name === "TimeoutError")) return false
  const details = `${error?.code ?? ""} ${error?.message ?? ""} ${error?.cause?.code ?? ""} ${error?.cause?.message ?? ""}`
  return /\b(?:ECONNRESET|ECONNABORTED|EPIPE|UND_ERR_SOCKET)\b|socket hang up|connection (?:reset|closed)|socket connection was closed/i.test(details)
}

function requestFailure(error) {
  const message = String(error?.message ?? error)
  const code = error?.code ?? error?.cause?.code
  return typeof code === "string" && !message.includes(code) ? `${code}: ${message}` : message
}

// Read the body outside the JSON parser so stream/abort errors still propagate
// to the retry and interrupted-claim handling instead of looking like bad JSON.
async function readJsonBody(response) {
  const text = await response.text()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
}

// New API requires both an access token (Authorization: Bearer) and the numeric
// user ID in New-Api-User for every panel API request.
export async function elysiaRequest(panelBase, path, { token, uid, method = "GET", body, ua, signal } = {}) {
  signal?.throwIfAborted()
  const url = endpoint(panelBase, path)
  if (!nonempty(token)) throw new TypeError("缺少 Elysia 访问令牌")
  const user = normalizeElysiaUid(uid)
  if (!user) throw new TypeError("缺少有效的 Elysia 用户 ID")
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${token.trim()}`,
    "new-api-user": user,
  })
  if (ua) headers.set("user-agent", ua)
  if (body !== undefined) headers.set("content-type", "application/json")
  const response = await fetch(url, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error", signal: signal ?? AbortSignal.timeout(10000),
  })
  signal?.throwIfAborted()
  const json = await readJsonBody(response)
  signal?.throwIfAborted()
  return {
    ok: response.ok && object(json) && json.success === true,
    status: response.status,
    success: json?.success,
    code: json?.code,
    data: json?.data,
    message: typeof json?.message === "string" && json.message.trim() ? json.message : `HTTP ${response.status}`,
  }
}

function requireSuccess(result, label) {
  if (elysiaExpired(result)) throw new Error(ELYSIA_EXPIRED_MESSAGE)
  if (!result.ok) throw new Error(`${label}：${result.message}`)
  return result.data
}

function usableKey(row) {
  if (!object(row) || row.status !== 1 || !identifier(row.id)) return false
  const expiresAt = number(row.expired_time)
  if (expiresAt === undefined) return false
  if (expiresAt !== -1 && expiresAt <= Math.floor(Date.now() / 1000)) return false
  if (row.unlimited_quota === true) return true
  const remain = nonnegative(row.remain_quota)
  return remain !== undefined && remain > 0
}

export async function resolveElysiaApiKey(panelBase, token, uid, ua, explicitKey, signal) {
  const user = normalizeElysiaUid(uid)
  if (!user) throw new TypeError("缺少有效的 Elysia 用户 ID")
  const scope = `${panelBase}\n${user}\n${createHash("sha256").update(String(token ?? "")).digest("hex")}`
  const previous = keyLookups.get(scope) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(async () => {
    signal?.throwIfAborted()
    const request = (path, options = {}) => elysiaRequest(panelBase, path, { token, uid: user, ua, signal, ...options })
    const profile = requireSuccess(await request("/api/user/self"), "读取 Elysia 账号失败")
    if (!object(profile) || !identifier(profile.id) || !(nonempty(profile.username) || nonempty(profile.display_name) || nonempty(profile.email))) {
      throw new Error("Elysia 账号资料格式异常")
    }
    if (String(profile.id) !== user) throw new Error("Elysia 用户 ID 与访问令牌不匹配")
    if (explicitKey !== undefined && explicitKey !== "") {
      if (!nonempty(explicitKey)) throw new TypeError("Elysia API key 不能为空")
      return { key: explicitKey.trim(), profile }
    }
    const list = async (recheck = false) => {
      const formatMessage = recheck ? ELYSIA_KEY_RECHECK_FORMAT : ELYSIA_KEY_LIST_FORMAT
      const incompleteMessage = recheck ? ELYSIA_KEY_RECHECK_INCOMPLETE : ELYSIA_KEY_LIST_INCOMPLETE
      const failureMessage = recheck ? "Elysia 密钥已创建，但重新读取 API 密钥列表失败" : "读取 Elysia API 密钥列表失败"
      const rows = []
      const seen = new Set()
      let total
      let pageSize = ELYSIA_KEY_PAGE_SIZE
      for (let page = 1; page <= ELYSIA_KEY_MAX_PAGES; page++) {
        const data = requireSuccess(
          await request(`/api/token/?p=${page}&size=${ELYSIA_KEY_PAGE_SIZE}`),
          failureMessage,
        )
        if (!object(data) || !Array.isArray(data.items)) throw new Error(formatMessage)
        if (data.total !== undefined && data.total !== null) {
          const parsed = count(data.total)
          if (parsed === undefined) throw new Error(formatMessage)
          // A later page must not lower the expected total and end pagination early.
          total = total === undefined ? parsed : Math.max(total, parsed)
        }
        const reported = count(data.page_size)
        if (reported > 0) pageSize = Math.min(reported, ELYSIA_KEY_PAGE_SIZE)
        if (data.items.length === 0) {
          if (total === undefined || seen.size >= total) return rows
          throw new Error(incompleteMessage)
        }
        let added = 0
        for (const row of data.items) {
          rows.push(row)
          if (object(row) && identifier(row.id)) {
            const id = String(row.id)
            if (!seen.has(id)) {
              seen.add(id)
              added++
            }
          }
        }
        // A full repeated page means the server ignored `p`; never treat it as complete.
        if (page > 1 && added === 0) throw new Error(incompleteMessage)
        if (total !== undefined && total > 0 && seen.size >= total) return rows
        if (data.items.length < pageSize && total === undefined) return rows
      }
      throw new Error(incompleteMessage)
    }
    const choose = rows => rows.filter(usableKey).sort((a, b) => Number(b.name === "magpie") - Number(a.name === "magpie"))[0]
    let selected = choose(await list())
    if (!selected) {
      requireSuccess(await request("/api/token/", {
        method: "POST",
        body: {
          name: "magpie",
          remain_quota: 0,
          expired_time: -1,
          unlimited_quota: true,
          model_limits_enabled: false,
          model_limits: "",
          allow_ips: "",
          group: "",
          cross_group_retry: false,
        },
      }), "创建 Elysia API 密钥失败")
      selected = choose(await list(true))
      if (!selected) throw new Error("Elysia 密钥已提交创建但未出现在列表中，请在网站确认后重试登录")
    }
    const raw = requireSuccess(await request(`/api/token/${encodeURIComponent(selected.id)}/key`, { method: "POST" }), "读取 Elysia API 密钥失败")
    const rawKey = typeof raw === "string" ? raw : object(raw) && nonempty(raw.key) ? raw.key : ""
    if (!nonempty(rawKey)) throw new Error("Elysia 返回的 API key 格式异常")
    const value = rawKey.trim()
    return { key: value.startsWith("sk-") ? value : `sk-${value}`, profile }
  })
  keyLookups.set(scope, current)
  try { return await current } finally { if (keyLookups.get(scope) === current) keyLookups.delete(scope) }
}

// New API stores only the numeric user ID in localStorage after LinuxDo OAuth.
// Exchange that cookie-authenticated page session for a fresh access token once:
// GET /api/user/token regenerates the token and invalidates the previous one.
export async function readElysiaAccessToken(session, panelBase, uid) {
  const user = normalizeElysiaUid(uid)
  if (!user) throw new TypeError("缺少有效的 Elysia 用户 ID")
  if (!session || typeof session.evaluate !== "function") throw new TypeError("浏览器会话不可用")
  const origin = new URL(panelBase).origin
  const expression = `(async () => {
    if (location.origin !== ${JSON.stringify(origin)}) return { ok: false, status: 0, message: "页面不在 Elysia 站点" };
    try {
      const response = await fetch("/api/user/token", {
        method: "GET", credentials: "include", redirect: "error",
        headers: { accept: "application/json", "New-Api-User": ${JSON.stringify(user)} },
      });
      let body = null;
      try { body = await response.json(); } catch {}
      return {
        ok: response.ok,
        status: response.status,
        success: body && body.success === true,
        data: body && body.data,
        message: body && typeof body.message === "string" && body.message ? body.message : "HTTP " + response.status,
      };
    } catch (error) {
      return { ok: false, status: 0, message: String(error && error.message || error) };
    }
  })()`
  let result
  try {
    result = await session.evaluate(expression, { awaitPromise: true, timeout: ELYSIA_ACCESS_TOKEN_TIMEOUT })
  } catch (error) {
    if (/^CDP timed out$/i.test(String(error?.message ?? error).trim())) throw new Error(ELYSIA_TOKEN_TIMEOUT_MESSAGE)
    throw error
  }
  if (!object(result)) throw new Error("未能读取 Elysia 访问令牌：浏览器没有返回结果")
  if (result.status === 401 || /Unauthorized|not logged in|New-Api-User|AuthUserId/i.test(String(result.message ?? ""))) {
    throw new Error("Elysia 登录会话无效或已过期，请重新使用 LinuxDo 账号登录")
  }
  if (!result.ok || result.success !== true) throw new Error(`读取 Elysia 访问令牌失败：${result.message}`)
  if (!nonempty(result.data)) throw new Error("Elysia 返回的访问令牌格式异常")
  return result.data.trim()
}

export function normalizeElysiaCheckin(data) {
  if (!object(data) || typeof data.enabled !== "boolean") return null
  const stats = data.stats
  if (data.enabled && (!object(stats) || typeof stats.checked_in_today !== "boolean")) return null
  const minAmount = count(data.min_quota), maxAmount = count(data.max_quota)
  if (data.min_quota !== undefined && data.min_quota !== null && minAmount === undefined) return null
  if (data.max_quota !== undefined && data.max_quota !== null && maxAmount === undefined) return null
  const done = data.enabled && stats.checked_in_today === true
  if (data.enabled && !done && (minAmount === undefined || maxAmount === undefined || minAmount > maxAmount)) return null
  const total = stats && stats.total_checkins !== undefined && stats.total_checkins !== null ? count(stats.total_checkins) : undefined
  if (stats && stats.total_checkins !== undefined && stats.total_checkins !== null && total === undefined) return null
  const totalQuota = stats && stats.total_quota !== undefined && stats.total_quota !== null ? count(stats.total_quota) : undefined
  if (stats && stats.total_quota !== undefined && stats.total_quota !== null && totalQuota === undefined) return null
  return {
    enabled: data.enabled, done, canClaim: data.enabled && !done,
    minAmount, maxAmount, streak: total, totalQuota,
  }
}

export function elysiaCheckinWindow(data) {
  const state = normalizeElysiaCheckin(data)
  if (!state) return null
  const display = !state.enabled ? "当前未开放"
    : state.done ? `今日已签到${state.streak !== undefined ? ` · 累计 ${state.streak} 天` : ""}`
      : `今日可签到 · 随机 ${formatElysiaQuota(state.minAmount)}–${formatElysiaQuota(state.maxAmount)} 火花`
  // Elysia does not publish a reset timestamp; keep the estimate on the card.
  return { name: "每日签到", display, resetsAt: nextMidnight(), aside: true }
}

export async function performElysiaCheckin({ site, token, uid, ua, signal }) {
  try {
    signal?.throwIfAborted()
    const user = normalizeElysiaUid(uid)
    if (!nonempty(token) || !user) {
      return { outcome: "ineligible", message: "该账号没有 Elysia 访问令牌或用户 ID，请使用 LinuxDo 账号浏览器登录或填写网页令牌和用户 ID" }
    }
    const request = method => elysiaRequest(site.panelBaseUrl, "/api/user/checkin", { token, uid: user, ua, signal, method })
    const readStatus = async () => {
      for (let attempt = 0; ; attempt++) {
        try { return await request("GET") } catch (error) {
          if (attempt > 0 || signal?.aborted || !connectionFailure(error)) throw error
          await delay(300, undefined, signal ? { signal } : undefined)
        }
      }
    }
    let read
    try { read = await readStatus() } catch (error) {
      signal?.throwIfAborted()
      return { outcome: "failed", message: `读取 Elysia 签到状态失败：${requestFailure(error)}` }
    }
    if (elysiaExpired(read)) return { outcome: "failed", message: ELYSIA_EXPIRED_MESSAGE }
    if (!read.ok) {
      if (checkinDisabled(read.message)) return { outcome: "inactive", message: "Elysia 当前未开放每日签到" }
      return { outcome: "failed", message: `读取 Elysia 签到状态失败：${read.message}` }
    }
    const state = normalizeElysiaCheckin(read.data)
    if (!state) return { outcome: "failed", message: "Elysia 签到状态格式异常，未执行领取" }
    if (!state.enabled) return { outcome: "inactive", message: "Elysia 当前未开放每日签到" }
    const details = state.streak !== undefined ? { streak: state.streak } : {}
    if (state.done) return { ...details, outcome: "done", message: "Elysia 今天已经签到" }
    let claim
    try { claim = await request("POST") } catch (error) {
      signal?.throwIfAborted()
      claim = {
        ok: false, status: 0,
        message: requestFailure(error),
        interrupted: true,
        connectionInterrupted: connectionFailure(error),
      }
    }
    if (elysiaExpired(claim)) return { outcome: "failed", message: ELYSIA_EXPIRED_MESSAGE }
    if (/Already checked in today/i.test(claim.message)) return { ...details, outcome: "done", message: "Elysia 今天已经签到" }
    if (checkinDisabled(claim.message)) return { outcome: "inactive", message: "Elysia 当前未开放每日签到" }
    if (/Turnstile/i.test(claim.message)) {
      return { outcome: "failed", message: "Elysia 要求完成 Turnstile 人机验证，插件不会绕过验证码，请在网站手动签到" }
    }
    const awarded = claim.ok ? count(claim.data?.quota_awarded) : undefined
    if (awarded !== undefined) {
      const spark = formatElysiaQuota(awarded)
      return { outcome: "claimed", credit: Number(spark), message: `Elysia 签到成功，获得 ${spark} 火花` }
    }
    // Never repeat a claim after an ambiguous result; confirm with a read only.
    let after
    try { after = await request("GET") } catch (error) {
      signal?.throwIfAborted()
      return { outcome: "failed", message: `Elysia 签到结果尚未确认；复查签到状态失败：${requestFailure(error)}；未重复发送领取请求` }
    }
    if (elysiaExpired(after)) return { outcome: "failed", message: ELYSIA_EXPIRED_MESSAGE }
    if (after.ok && normalizeElysiaCheckin(after.data)?.done) return { outcome: "done", message: "Elysia 今天已经签到" }
    if (claim.interrupted) {
      return {
        outcome: "failed",
        message: claim.connectionInterrupted
          ? `Elysia 领取连接中断：${claim.message}；领取结果尚未确认，未重复发送领取请求`
          : `Elysia 领取请求异常：${claim.message}；领取结果尚未确认，未重复发送领取请求`,
      }
    }
    return {
      outcome: "failed",
      message: `Elysia 签到失败：${claim.ok ? "领取结果格式异常" : claim.message}；未重复发送领取请求`,
    }
  } catch (error) {
    return { outcome: "failed", message: `Elysia 签到请求失败：${requestFailure(error)}` }
  }
}

function profileReading(data) {
  if (!object(data)) return null
  const quota = nonnegative(data.quota)
  if (quota === undefined) return null
  const used = nonnegative(data.used_quota)
  const requests = count(data.request_count)
  const out = { balance: `${formatElysiaQuota(quota)} 火花`, windows: [] }
  out.windows.push({ name: "账户余额", display: out.balance, aside: true })
  if (used !== undefined) out.windows.push({ name: "累计使用", display: `${formatElysiaQuota(used)} 火花`, aside: true })
  if (requests !== undefined) out.windows.push({ name: "请求次数", display: `${requests} 次`, aside: true })
  return out
}

function tokenUsageReading(data) {
  if (!object(data)) return null
  const used = nonnegative(data.total_used)
  if (used === undefined) return null
  const unlimited = data.unlimited_quota === true
  const available = nonnegative(data.total_available)
  if (!unlimited && available === undefined) return null
  const windows = []
  const out = { windows }
  if (unlimited) {
    windows.push({ name: "密钥额度", display: `不限额 · 已用 ${formatElysiaQuota(used)} 火花` })
  } else {
    const limit = used + available
    out.balance = `${formatElysiaQuota(available)} 火花`
    windows.push({
      name: "密钥额度",
      amount: used / ELYSIA_QUOTA_PER_UNIT,
      limit: limit / ELYSIA_QUOTA_PER_UNIT,
      unit: "火花",
      ...(limit > 0 ? { used: 100 * used / limit } : {}),
      display: `已用 ${formatElysiaQuota(used)} 火花 · 剩余 ${formatElysiaQuota(available)} 火花`,
    })
  }
  return out
}

export async function elysiaUsage(site, auth, ua, signal, gatewayHeaders = {}) {
  signal?.throwIfAborted()
  const token = auth?.panelToken ?? auth?.metadata?.panelToken ?? auth?.metadata?.accessToken
  const uid = auth?.metadata?.uid ?? auth?.metadata?.userId
  if (nonempty(token)) {
    const user = normalizeElysiaUid(uid)
    if (!user) return { windows: [], error: "该账号缺少 Elysia 用户 ID，请重新登录" }
    const results = await Promise.allSettled([
      elysiaRequest(site.panelBaseUrl, "/api/user/self", { token, uid: user, ua, signal }),
      elysiaRequest(site.panelBaseUrl, "/api/user/checkin", { token, uid: user, ua, signal }),
    ])
    signal?.throwIfAborted()
    const [profile, checkin] = results.map(result => result.status === "fulfilled" ? result.value : null)
    const reading = profile?.ok ? profileReading(profile.data) : null
    const out = reading ?? {
      windows: [],
      error: profile && elysiaExpired(profile) ? ELYSIA_EXPIRED_MESSAGE : `读取 Elysia 余额失败：${profile?.message ?? "请求失败"}`,
    }
    if (checkin?.ok) {
      const window = elysiaCheckinWindow(checkin.data)
      out.windows.push(window ?? { name: "每日签到", display: "签到状态读取失败", aside: true })
    } else if (checkin && checkinDisabled(checkin.message)) {
      out.windows.push({ name: "每日签到", display: "当前未开放", resetsAt: nextMidnight(), aside: true })
    } else {
      out.windows.push({
        name: "每日签到",
        display: checkin && elysiaExpired(checkin) ? "访问令牌已失效，请重新登录" : "签到状态读取失败",
        aside: true,
      })
    }
    return out
  }
  const key = auth?.key ?? auth?.access ?? auth?.metadata?.apiKey
  if (!nonempty(key)) return { windows: [], error: "没有登录 Elysia" }
  let url
  try { url = usageEndpoint(site.baseUrl) } catch (error) {
    return { windows: [], error: `读取 Elysia 密钥用量失败：${String(error?.message ?? error)}` }
  }
  const headers = new Headers({ accept: "application/json", authorization: `Bearer ${key}` })
  if (ua) headers.set("user-agent", ua)
  for (const [name, value] of new Headers(gatewayHeaders)) headers.set(name, value)
  try {
    const response = await fetch(url, { headers, redirect: "error", signal: signal ?? AbortSignal.timeout(15000) })
    signal?.throwIfAborted()
    const body = await readJsonBody(response)
    signal?.throwIfAborted()
    const message = typeof body?.message === "string" && body.message.trim() ? body.message : `HTTP ${response.status}`
    if (!response.ok || !object(body) || body.code !== true || body.success === false) {
      return { windows: [], error: `读取 Elysia 密钥用量失败：${message}` }
    }
    return tokenUsageReading(body.data) ?? { windows: [], error: "Elysia 未返回有效的密钥用量" }
  } catch (error) {
    signal?.throwIfAborted()
    return { windows: [], error: `读取 Elysia 密钥用量失败：${String(error?.message ?? error)}` }
  }
}
