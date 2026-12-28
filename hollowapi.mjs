import { createHash, randomBytes } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"

// HollowAPI (hollowapi.cv) is a New API fork. The public /api/status reports
// quota_display_type "USD" with 500000 raw quota units per 1 USD.
export const HOLLOWAPI_QUOTA_PER_UNIT = 500000
const HOLLOWAPI_DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/
const HOLLOWAPI_KEY_PAGE_SIZE = 100
const HOLLOWAPI_KEY_MAX_PAGES = 50
const HOLLOWAPI_KEY_LIST_FORMAT = "HollowAPI API 密钥列表格式异常，未创建新密钥"
const HOLLOWAPI_KEY_LIST_INCOMPLETE = "HollowAPI API 密钥列表分页不完整，未创建新密钥"
const HOLLOWAPI_KEY_RECHECK_FORMAT = "HollowAPI 密钥已创建，但重新读取 API 密钥列表格式异常，请在网站确认后重试登录"
const HOLLOWAPI_KEY_RECHECK_INCOMPLETE = "HollowAPI 密钥已创建，但重新读取 API 密钥列表分页不完整，请在网站确认后重试登录"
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

export function normalizeHollowApiDeviceId(value) {
  if (typeof value !== "string") return ""
  const trimmed = value.trim()
  return HOLLOWAPI_DEVICE_ID_PATTERN.test(trimmed) ? trimmed : ""
}

// The website generates dev_<24 hex> when localStorage/cookie has no device id.
export function newHollowApiDeviceId() {
  return `dev_${randomBytes(12).toString("hex")}`
}

function resolveDeviceId(value) {
  if (value === undefined || value === null || value === "") return newHollowApiDeviceId()
  const normalized = normalizeHollowApiDeviceId(value)
  if (!normalized) throw new TypeError("HollowAPI 设备 ID 格式无效")
  return normalized
}

export function formatHollowApiQuota(raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return "0"
  const value = raw / HOLLOWAPI_QUOTA_PER_UNIT
  if (!Number.isFinite(value)) return "0"
  const fixed = value.toFixed(6)
  const text = fixed.includes(".") && !/[eE]/.test(fixed) ? fixed.replace(/\.?0+$/, "") : fixed
  return text === "" || text === "-0" ? "0" : text
}

function nextUtcMidnight() {
  const day = 86400000
  return new Date((Math.floor(Date.now() / day) + 1) * day).toISOString()
}

function endpoint(base, path) {
  const root = new URL(base)
  if (root.protocol !== "https:" || root.username || root.password || root.search || root.hash) {
    throw new TypeError("HollowAPI 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
  }
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || /(?:^|\/)\.\.(?:\/|\?|$)/.test(path) || /%(?:2e|2f|5c)/i.test(path)) {
    throw new TypeError("HollowAPI 接口路径无效")
  }
  const url = new URL(`${root.href.replace(/\/+$/, "")}${path}`)
  if (url.origin !== root.origin || url.hash || !url.pathname.startsWith(`${root.pathname.replace(/\/+$/, "")}/`)) {
    throw new TypeError("HollowAPI 接口必须属于配置的站点")
  }
  return url
}

export function usageEndpoint(base) {
  const root = new URL(base)
  if (root.protocol !== "https:" || root.username || root.password || root.search || root.hash) {
    throw new TypeError("HollowAPI 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
  }
  const prefix = root.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")
  return endpoint(`${root.origin}${prefix}`, "/api/usage/token/")
}

export function hollowApiExpired(result) {
  const code = String(result?.code ?? "")
  const message = String(result?.message ?? "")
  return result?.status === 401 ||
    /^(?:AUTH_UNAUTHORIZED|AUTH_SESSION_(?:INVALID|EXPIRED)|TOKEN_EXPIRED)$/i.test(code) ||
    /\bUnauthorized\b|invalid access token|not logged in|\b(?:AUTH_UNAUTHORIZED|AUTH_SESSION_(?:INVALID|EXPIRED)|TOKEN_EXPIRED)\b|access token (?:expired|invalid)/i.test(message)
}

export const HOLLOWAPI_EXPIRED_MESSAGE = "HollowAPI 访问令牌已失效，请重新通过浏览器登录，或在网站重新获取访问令牌"

function checkinDisabled(message) {
  return /check-?in feature is not enabled|签到功能未开启|签到未开启|daily rewards? (?:is )?(?:disabled|not enabled)|每日签到(?:未开启|已关闭)/i.test(String(message ?? ""))
}

function alreadyClaimed(message) {
  return /already (?:claimed|checked)|已经(?:签到|领取)|今日已(?:签到|领取)|已(?:经)?签到|已领取/i.test(String(message ?? ""))
}

function telegramBlocked(message) {
  return /telegram|@Hollowapi|tg channel/i.test(String(message ?? ""))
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

// The website sends Bearer access tokens together with a generated X-Device-Id
// header. It does not send New-Api-User.
export async function hollowApiRequest(panelBase, path, { token, deviceId, method = "GET", body, ua, signal } = {}) {
  signal?.throwIfAborted()
  const url = endpoint(panelBase, path)
  if (!nonempty(token)) throw new TypeError("缺少 HollowAPI 访问令牌")
  const bearer = token.trim()
  if (!/^[\x21-\x7e]+$/.test(bearer)) throw new TypeError("HollowAPI 访问令牌格式无效")
  const device = deviceId === undefined || deviceId === null || deviceId === "" ? "" : normalizeHollowApiDeviceId(deviceId)
  if (deviceId !== undefined && deviceId !== null && deviceId !== "" && !device) throw new TypeError("HollowAPI 设备 ID 格式无效")
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${bearer}`,
  })
  if (device) headers.set("x-device-id", device)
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
  if (hollowApiExpired(result)) throw new Error(HOLLOWAPI_EXPIRED_MESSAGE)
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

export async function resolveHollowApiApiKey(panelBase, token, ua, explicitKey, signal, deviceId) {
  let baseOrigin
  try { baseOrigin = new URL(panelBase).origin } catch { baseOrigin = String(panelBase ?? "") }
  const bearer = typeof token === "string" ? token.trim() : String(token ?? "").trim()
  const scope = `${baseOrigin}\n${createHash("sha256").update(bearer).digest("hex")}`
  const previous = keyLookups.get(scope) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(async () => {
    signal?.throwIfAborted()
    const device = resolveDeviceId(deviceId)
    const request = (path, options = {}) => hollowApiRequest(panelBase, path, { token, deviceId: device, ua, signal, ...options })
    const profile = requireSuccess(await request("/api/user/self"), "读取 HollowAPI 账号失败")
    if (!object(profile) || !identifier(profile.id) || !(nonempty(profile.username) || nonempty(profile.display_name) || nonempty(profile.email))) {
      throw new Error("HollowAPI 账号资料格式异常")
    }
    if (explicitKey !== undefined && explicitKey !== "") {
      if (!nonempty(explicitKey)) throw new TypeError("HollowAPI API key 不能为空")
      const key = explicitKey.trim()
      if (!/^[\x21-\x7e]+$/.test(key)) throw new TypeError("HollowAPI API key 格式无效")
      return { key, profile, deviceId: device }
    }
    const list = async (recheck = false) => {
      const formatMessage = recheck ? HOLLOWAPI_KEY_RECHECK_FORMAT : HOLLOWAPI_KEY_LIST_FORMAT
      const incompleteMessage = recheck ? HOLLOWAPI_KEY_RECHECK_INCOMPLETE : HOLLOWAPI_KEY_LIST_INCOMPLETE
      const failureMessage = recheck ? "HollowAPI 密钥已创建，但重新读取 API 密钥列表失败" : "读取 HollowAPI API 密钥列表失败"
      const rows = []
      const seen = new Set()
      let total
      let pageSize = HOLLOWAPI_KEY_PAGE_SIZE
      for (let page = 1; page <= HOLLOWAPI_KEY_MAX_PAGES; page++) {
        const data = requireSuccess(
          await request(`/api/token/?p=${page}&size=${HOLLOWAPI_KEY_PAGE_SIZE}`),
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
        if (reported > 0) pageSize = Math.min(reported, HOLLOWAPI_KEY_PAGE_SIZE)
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
      }), "创建 HollowAPI API 密钥失败")
      selected = choose(await list(true))
      if (!selected) throw new Error("HollowAPI 密钥已提交创建但未出现在列表中，请在网站确认后重试登录")
    }
    const raw = requireSuccess(await request(`/api/token/${encodeURIComponent(selected.id)}/key`, { method: "POST" }), "读取 HollowAPI API 密钥失败")
    const rawKey = typeof raw === "string" ? raw : object(raw) && nonempty(raw.key) ? raw.key : ""
    const value = rawKey.trim()
    if (!nonempty(value) || !/^[\x21-\x7e]+$/.test(value)) throw new Error("HollowAPI 返回的 API key 格式异常")
    return { key: value.startsWith("sk-") ? value : `sk-${value}`, profile, deviceId: device }
  })
  keyLookups.set(scope, current)
  try { return await current } finally { if (keyLookups.get(scope) === current) keyLookups.delete(scope) }
}

export function normalizeHollowApiCheckin(data) {
  if (!object(data)) return null
  if (data.enabled !== undefined && typeof data.enabled !== "boolean") return null
  if (data.enabled === false) {
    return {
      enabled: false, done: false, canClaim: false, streak: undefined,
      nextDay: undefined, nextClaimSec: undefined, ladder: [], nextReward: undefined,
      telegramLinked: false, inTgChannel: false, telegramReady: false,
    }
  }
  const enabled = true
  if (typeof data.claimed_today !== "boolean") return null
  const streak = count(data.current_streak)
  if (streak === undefined) return null
  let nextDay = 1
  if (data.next_day !== undefined && data.next_day !== null) {
    const parsed = count(data.next_day)
    if (parsed === undefined || parsed < 1) return null
    nextDay = parsed
  }
  let nextClaimSec
  if (data.next_claim_sec !== undefined && data.next_claim_sec !== null) {
    nextClaimSec = nonnegative(data.next_claim_sec)
    if (nextClaimSec === undefined) return null
  }
  const ladder = []
  if (data.ladder !== undefined && data.ladder !== null) {
    if (!Array.isArray(data.ladder)) return null
    for (const item of data.ladder) {
      if (!object(item)) return null
      const day = count(item.day)
      if (day === undefined || day < 1 || !nonempty(item.label)) return null
      ladder.push({ day, label: item.label.trim() })
    }
  }
  if (data.telegram_linked !== undefined && typeof data.telegram_linked !== "boolean") return null
  if (data.in_tg_channel !== undefined && typeof data.in_tg_channel !== "boolean") return null
  const telegramLinked = data.telegram_linked === true
  const inTgChannel = data.in_tg_channel === true
  let astra
  if (data.astra !== undefined && data.astra !== null) {
    if (!object(data.astra)) return null
    const limit = data.astra.limit_usd === undefined || data.astra.limit_usd === null ? undefined : nonnegative(data.astra.limit_usd)
    const used = data.astra.used_usd === undefined || data.astra.used_usd === null ? undefined : nonnegative(data.astra.used_usd)
    if (limit === undefined && data.astra.limit_usd !== undefined && data.astra.limit_usd !== null) return null
    if (used === undefined && data.astra.used_usd !== undefined && data.astra.used_usd !== null) return null
    if (limit !== undefined || used !== undefined) astra = { limitUsd: limit, usedUsd: used }
  }
  const nextReward = ladder.find(item => item.day === nextDay)?.label
  return {
    enabled, done: data.claimed_today, canClaim: enabled && !data.claimed_today,
    streak, nextDay, nextClaimSec, ladder, nextReward,
    telegramLinked, inTgChannel, telegramReady: telegramLinked && inTgChannel,
    ...(astra ? { astra } : {}),
  }
}

function claimResetAt(nextClaimSec) {
  if (!Number.isFinite(nextClaimSec) || nextClaimSec <= 0 || nextClaimSec > 7 * 86400) return undefined
  const timestamp = Date.now() + nextClaimSec * 1000
  if (!Number.isFinite(timestamp) || timestamp > 8.64e15) return undefined
  return new Date(timestamp).toISOString()
}

export function hollowApiCheckinWindow(data) {
  const state = normalizeHollowApiCheckin(data)
  if (!state) return null
  const display = !state.enabled ? "当前未开放"
    : state.done ? `今日已签到 · 连续 ${state.streak} 天`
      : `今日可签到 · 第 ${state.nextDay} 天${state.nextReward ? `（${state.nextReward}）` : ""}${state.telegramReady ? "" : " · 需绑定 Telegram 并加入 @Hollowapi"}`
  // The rewards API exposes a countdown once today's reward is claimed;
  // otherwise fall back to the daily UTC reset estimate.
  const resetsAt = (state.done && state.nextClaimSec !== undefined ? claimResetAt(state.nextClaimSec) : undefined) ?? nextUtcMidnight()
  return { name: "每日签到", display, resetsAt, aside: true }
}

export async function performHollowApiCheckin({ site, token, deviceId, ua, signal }) {
  try {
    signal?.throwIfAborted()
    if (!nonempty(token)) {
      return { outcome: "ineligible", message: "该账号没有 HollowAPI 访问令牌，请使用浏览器登录或填写网页令牌" }
    }
    const device = normalizeHollowApiDeviceId(deviceId) || newHollowApiDeviceId()
    const request = method => hollowApiRequest(
      site.panelBaseUrl,
      method === "POST" ? "/api/user/daily-rewards/claim" : "/api/user/daily-rewards",
      { token, deviceId: device, ua, signal, method },
    )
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
      return { outcome: "failed", message: `读取 HollowAPI 签到状态失败：${requestFailure(error)}` }
    }
    if (hollowApiExpired(read)) return { outcome: "failed", message: HOLLOWAPI_EXPIRED_MESSAGE }
    if (!read.ok) {
      if (checkinDisabled(read.message)) return { outcome: "inactive", message: "HollowAPI 当前未开放每日签到" }
      return { outcome: "failed", message: `读取 HollowAPI 签到状态失败：${read.message}` }
    }
    const state = normalizeHollowApiCheckin(read.data)
    if (!state) return { outcome: "failed", message: "HollowAPI 签到状态格式异常，未执行领取" }
    if (!state.enabled) return { outcome: "inactive", message: "HollowAPI 当前未开放每日签到" }
    if (state.done) return { outcome: "done", streak: state.streak, message: "HollowAPI 今天已经签到" }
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
    if (hollowApiExpired(claim)) return { outcome: "failed", message: HOLLOWAPI_EXPIRED_MESSAGE }
    if (claim.ok) {
      return {
        outcome: "claimed",
        day: state.nextDay,
        ...(state.nextReward ? { reward: state.nextReward } : {}),
        message: `HollowAPI 签到成功 · 第 ${state.nextDay} 天${state.nextReward ? `（${state.nextReward}）` : ""}`,
      }
    }
    if (checkinDisabled(claim.message)) return { outcome: "inactive", message: "HollowAPI 当前未开放每日签到" }
    if (alreadyClaimed(claim.message)) return { outcome: "done", streak: state.streak + 1, message: "HollowAPI 今天已经签到" }
    if (/Turnstile/i.test(claim.message)) {
      return { outcome: "failed", message: "HollowAPI 要求完成 Turnstile 人机验证，插件不会绕过验证码，请在网站手动签到" }
    }
    if (telegramBlocked(claim.message)) {
      return { outcome: "failed", message: `HollowAPI 签到失败：${claim.message}（请先在网站绑定 Telegram 并加入 @Hollowapi）` }
    }
    // Never repeat a claim after an ambiguous result; confirm with a read only.
    let after
    try { after = await request("GET") } catch (error) {
      signal?.throwIfAborted()
      return { outcome: "failed", message: `HollowAPI 签到结果尚未确认；复查签到状态失败：${requestFailure(error)}；未重复发送领取请求` }
    }
    if (hollowApiExpired(after)) return { outcome: "failed", message: HOLLOWAPI_EXPIRED_MESSAGE }
    const afterState = after.ok ? normalizeHollowApiCheckin(after.data) : null
    if (afterState?.done) return { outcome: "done", streak: afterState.streak, message: "HollowAPI 今天已经签到" }
    if (claim.interrupted) {
      return {
        outcome: "failed",
        message: claim.connectionInterrupted
          ? `HollowAPI 领取连接中断：${claim.message}；领取结果尚未确认，未重复发送领取请求`
          : `HollowAPI 领取请求异常：${claim.message}；领取结果尚未确认，未重复发送领取请求`,
      }
    }
    return {
      outcome: "failed",
      message: `HollowAPI 签到失败：${claim.message}；未重复发送领取请求`,
    }
  } catch (error) {
    return { outcome: "failed", message: `HollowAPI 签到请求失败：${requestFailure(error)}` }
  }
}

function profileReading(data) {
  if (!object(data)) return null
  const quota = nonnegative(data.quota)
  if (quota === undefined) return null
  const used = nonnegative(data.used_quota)
  const requests = count(data.request_count)
  const out = { balance: `${formatHollowApiQuota(quota)} USD`, windows: [] }
  out.windows.push({ name: "账户余额", display: out.balance, aside: true })
  if (used !== undefined) out.windows.push({ name: "累计使用", display: `${formatHollowApiQuota(used)} USD`, aside: true })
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
    windows.push({ name: "密钥额度", display: `不限额 · 已用 ${formatHollowApiQuota(used)} USD` })
  } else {
    const limit = used + available
    out.balance = `${formatHollowApiQuota(available)} USD`
    windows.push({
      name: "密钥额度",
      amount: used / HOLLOWAPI_QUOTA_PER_UNIT,
      limit: limit / HOLLOWAPI_QUOTA_PER_UNIT,
      unit: "USD",
      ...(limit > 0 ? { used: 100 * used / limit } : {}),
      display: `已用 ${formatHollowApiQuota(used)} USD · 剩余 ${formatHollowApiQuota(available)} USD`,
    })
  }
  return out
}

export async function hollowApiUsage(site, auth, ua, signal, gatewayHeaders = {}) {
  signal?.throwIfAborted()
  const token = auth?.panelToken ?? auth?.metadata?.panelToken ?? auth?.metadata?.accessToken
  if (nonempty(token)) {
    const device = normalizeHollowApiDeviceId(auth?.metadata?.deviceId) || newHollowApiDeviceId()
    const results = await Promise.allSettled([
      hollowApiRequest(site.panelBaseUrl, "/api/user/self", { token, deviceId: device, ua, signal }),
      hollowApiRequest(site.panelBaseUrl, "/api/user/daily-rewards", { token, deviceId: device, ua, signal }),
    ])
    signal?.throwIfAborted()
    const [profile, checkin] = results.map(result => result.status === "fulfilled" ? result.value : null)
    const reading = profile?.ok ? profileReading(profile.data) : null
    const out = reading ?? {
      windows: [],
      error: profile && hollowApiExpired(profile) ? HOLLOWAPI_EXPIRED_MESSAGE : `读取 HollowAPI 余额失败：${profile?.message ?? "请求失败"}`,
    }
    if (checkin?.ok) {
      const window = hollowApiCheckinWindow(checkin.data)
      out.windows.push(window ?? { name: "每日签到", display: "签到状态读取失败", aside: true })
    } else if (checkin && checkinDisabled(checkin.message)) {
      out.windows.push({ name: "每日签到", display: "当前未开放", resetsAt: nextUtcMidnight(), aside: true })
    } else {
      out.windows.push({
        name: "每日签到",
        display: checkin && hollowApiExpired(checkin) ? "访问令牌已失效，请重新登录" : "签到状态读取失败",
        aside: true,
      })
    }
    return out
  }
  const rawKey = auth?.key ?? auth?.access ?? auth?.metadata?.apiKey
  if (!nonempty(rawKey)) return { windows: [], error: "没有登录 HollowAPI" }
  const key = rawKey.trim()
  if (!/^[\x21-\x7e]+$/.test(key)) return { windows: [], error: "读取 HollowAPI 密钥用量失败：HollowAPI API key 格式无效" }
  try {
    const url = usageEndpoint(site.baseUrl)
    const headers = new Headers({ accept: "application/json" })
    if (ua) headers.set("user-agent", ua)
    for (const [name, value] of new Headers(gatewayHeaders)) headers.set(name, value)
    headers.set("authorization", `Bearer ${key}`)
    const response = await fetch(url, { headers, redirect: "error", signal: signal ?? AbortSignal.timeout(15000) })
    signal?.throwIfAborted()
    const body = await readJsonBody(response)
    signal?.throwIfAborted()
    const message = typeof body?.message === "string" && body.message.trim() ? body.message : `HTTP ${response.status}`
    if (!response.ok || !object(body) || body.code !== true || body.success === false) {
      return { windows: [], error: `读取 HollowAPI 密钥用量失败：${message}` }
    }
    return tokenUsageReading(body.data) ?? { windows: [], error: "HollowAPI 未返回有效的密钥用量" }
  } catch (error) {
    signal?.throwIfAborted()
    return { windows: [], error: `读取 HollowAPI 密钥用量失败：${String(error?.message ?? error)}` }
  }
}
