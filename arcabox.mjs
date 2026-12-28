import { setTimeout as delay } from "node:timers/promises"

// Arcabox (arcabox.org) runs Sub2API with its own balance check-in shape.
// The page bundle calls GET/POST /api/v1/user/checkin with a Bearer access
// token and the X-User-UI-Request header. The response is the full check-in
// state object:
//   { enabled, eligible, checked_in, date, registered_date, entries: [{date, amount}],
//     monthly_count, cards, invited, legacy_access, recharge_required,
//     qualifying_recharge, ... }
// The server's `eligible` flag is authoritative; local invite/recharge fields
// are only used to explain why a claim was skipped.
export const ARCABOX_CHECKIN_PATH = "/api/v1/user/checkin"
export const ARCABOX_EXPIRED_MESSAGE = "Arcabox 网页会话已失效，请重新通过浏览器或网页令牌登录"
const ARCABOX_DISABLED_MESSAGE = "Arcabox 当前未开放每日签到"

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

function dateString(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function nextMidnight() {
  const day = 86400000, offset = 8 * 3600000
  return new Date((Math.floor((Date.now() + offset) / day) + 1) * day - offset).toISOString()
}

function formatAmount(value) {
  return String(Number(value.toFixed(6)))
}

const encodedPathRisk = /%(?:2e|2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i

function endpoint(base, path) {
  const baseText = String(base ?? "").trim()
  const root = new URL(base)
  if (root.protocol !== "https:" || root.username || root.password || root.search || root.hash ||
      /[?#]$/.test(baseText) || encodedPathRisk.test(baseText) || /[\x00-\x1f\x7f]/.test(baseText)) {
    throw new TypeError("Arcabox 地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数和片段")
  }
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") ||
      path.includes("\\") || path.includes("?") || path.includes("#") ||
      /[\x00-\x1f\x7f]/.test(path) || encodedPathRisk.test(path) ||
      /(?:^|\/)\.\.(?:\/|$)/.test(path)) {
    throw new TypeError("Arcabox 接口路径无效")
  }
  const url = new URL(`${root.href.replace(/\/+$/, "")}${path}`)
  if (url.origin !== root.origin || url.hash || !url.pathname.startsWith(`${root.pathname.replace(/\/+$/, "")}/`)) {
    throw new TypeError("Arcabox 接口必须属于配置的站点")
  }
  return url
}

const expiredMarkers = /^(?:401|UNAUTHORIZED|UNAUTHENTICATED|TOKEN_EXPIRED|INVALID_TOKEN|AUTH_REQUIRED)$/i

export function arcaboxExpired(result) {
  if (result?.status === 401) return true
  const code = String(result?.code ?? "").trim()
  const reason = String(result?.reason ?? "").trim()
  const message = String(result?.message ?? "")
  if (/turnstile|captcha|人机验证|验证码/i.test([code, reason, message].join(" "))) return false
  if (expiredMarkers.test(code) || expiredMarkers.test(reason)) return true
  return /Unauthorized|invalid (?:access )?token|token (?:has )?expired|not logged in|missing authorization|authorization header/i
    .test(message)
}

function checkinDisabled(result) {
  const text = [result?.code, result?.reason, result?.message]
    .filter(value => value !== undefined && value !== null && value !== "")
    .map(String).join(" ")
  return /CHECKIN_DISABLED|check-?in (?:(?:feature )?is )?(?:not enabled|disabled|closed)|balance check-?in (?:(?:feature )?is )?(?:not enabled|disabled|closed)|签到(?:功能)?(?:未开启|未开放)|未开启签到/i
    .test(text)
}

function connectionFailure(error) {
  if ([error?.name, error?.cause?.name].some(name => name === "AbortError" || name === "TimeoutError")) return false
  const details = `${error?.code ?? ""} ${error?.message ?? ""} ${error?.cause?.code ?? ""} ${error?.cause?.message ?? ""}`
  return /\b(?:ECONNRESET|ECONNABORTED|EPIPE|UND_ERR_SOCKET)\b|socket hang up|connection (?:reset|closed)|socket connection was closed/i
    .test(details)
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

// Panel APIs use Authorization: Bearer <access token> plus X-User-UI-Request.
export async function arcaboxRequest(panelBase, path, { token, method = "GET", body, ua, signal } = {}) {
  signal?.throwIfAborted()
  const url = endpoint(panelBase, path)
  if (!nonempty(token)) throw new TypeError("缺少 Arcabox 访问令牌")
  const accessToken = token.trim()
  if (!/^[\x21-\x7e]+$/.test(accessToken)) throw new TypeError("Arcabox 访问令牌格式无效")
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${accessToken}`,
    "x-user-ui-request": "1",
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
  const payload = object(json)
  const code = payload ? json.code : undefined
  const error = payload ? json.error : undefined
  const reason = payload ? json.reason : undefined
  const message = typeof json?.message === "string" && json.message.trim()
    ? json.message.trim()
    : typeof error === "string" && error.trim()
      ? error.trim()
      : `HTTP ${response.status}`
  return {
    ok: response.ok && payload && (code === undefined || code === 0) && json.success !== false && !error,
    status: response.status,
    code,
    reason,
    data: payload && Object.hasOwn(json, "data") ? json.data : json,
    message,
  }
}

function normalizeEntries(value) {
  if (!Array.isArray(value)) return null
  const entries = []
  const seen = new Set()
  for (const entry of value) {
    if (!object(entry) || !dateString(entry.date)) return null
    const amount = nonnegative(entry.amount)
    if (amount === undefined || seen.has(entry.date)) return null
    seen.add(entry.date)
    entries.push({ date: entry.date, amount })
  }
  return entries
}

function entryAmount(entries, date) {
  if (!date) return undefined
  return entries.find(entry => entry.date === date)?.amount
}

function disabledArcaboxState() {
  return {
    enabled: false,
    eligible: false,
    done: false,
    canClaim: false,
    date: undefined,
    registeredDate: undefined,
    entries: [],
    todayAmount: undefined,
    monthlyCount: undefined,
    invited: undefined,
    legacyAccess: undefined,
    rechargeRequired: undefined,
    qualifyingRecharge: undefined,
    cards: undefined,
    invitationEnabled: undefined,
  }
}

export function normalizeArcaboxCheckin(data) {
  if (!object(data) || typeof data.enabled !== "boolean") return null
  if (data.enabled === false) return disabledArcaboxState()

  if (data.eligible !== undefined && data.eligible !== null && typeof data.eligible !== "boolean") return null
  if (data.checked_in !== undefined && data.checked_in !== null && typeof data.checked_in !== "boolean") return null
  const validDate = dateString(data.date)
  if (data.date !== undefined && data.date !== null && data.date !== "" && !validDate) return null
  if (data.registered_date !== undefined && data.registered_date !== null && data.registered_date !== "" &&
      !dateString(data.registered_date)) return null

  if (typeof data.eligible !== "boolean" || typeof data.checked_in !== "boolean" ||
      (!validDate && data.date !== "") || !Array.isArray(data.entries)) return null

  const entries = normalizeEntries(data.entries)
  if (entries === null) return null

  const enabled = data.enabled
  const eligible = data.eligible === true
  const done = data.checked_in === true
  const date = dateString(data.date) ? data.date : undefined
  return {
    enabled,
    eligible,
    done,
    canClaim: eligible && data.checked_in === false,
    date,
    registeredDate: data.registered_date === "" ? undefined
      : typeof data.registered_date === "string" && dateString(data.registered_date) ? data.registered_date : undefined,
    entries,
    todayAmount: entryAmount(entries, date),
    monthlyCount: count(data.monthly_count),
    invited: count(data.invited),
    legacyAccess: typeof data.legacy_access === "boolean" ? data.legacy_access : undefined,
    rechargeRequired: nonnegative(data.recharge_required),
    qualifyingRecharge: nonnegative(data.qualifying_recharge),
    cards: count(data.cards),
    invitationEnabled: typeof data.invitation_enabled === "boolean" ? data.invitation_enabled : undefined,
  }
}

export function arcaboxCheckinWindow(data) {
  const state = normalizeArcaboxCheckin(data)
  if (!state) return null
  const display = !state.enabled ? "当前未开放"
    : state.done ? `今日已签到${state.monthlyCount !== undefined ? ` · 本月 ${state.monthlyCount} 天` : ""}`
      : !state.canClaim ? "当前暂不可签到"
        : "今日可签到"
  // Arcabox does not publish a reset timestamp; keep the estimate on the card.
  return { name: "每日签到", display, resetsAt: nextMidnight(), aside: true }
}

export function readArcaboxCheckinStatus(panelBase, token, ua, signal) {
  return arcaboxRequest(panelBase, ARCABOX_CHECKIN_PATH, { token, ua, signal })
}

function ineligibleMessage(state) {
  if (state.rechargeRequired !== undefined && state.qualifyingRecharge !== undefined &&
      state.qualifyingRecharge < state.rechargeRequired) {
    return `Arcabox 当前账号不满足签到条件（需邀请或完成合格充值 ${state.qualifyingRecharge}/${state.rechargeRequired}），未执行签到`
  }
  return "Arcabox 当前账号不满足签到条件，未执行签到"
}

function positiveCredit(value) {
  if (!(value > 0)) return undefined
  const rounded = Number(value.toFixed(6))
  return rounded > 0 ? rounded : undefined
}

function claimedCredit(before, after) {
  if (!after.date) return undefined
  const afterToday = entryAmount(after.entries, after.date)
  if (afterToday === undefined) return undefined
  const beforeToday = entryAmount(before.entries, after.date)
  if (beforeToday !== undefined) return positiveCredit(afterToday - beforeToday)
  return positiveCredit(afterToday)
}

function resultText(result) {
  return [result?.code, result?.reason, result?.message]
    .filter(value => value !== undefined && value !== null && value !== "")
    .map(String).join(" ")
}

function alreadyCheckedIn(result) {
  const text = resultText(result)
  for (const match of text.matchAll(/already[_ -]?(?:checked|claimed|check-?in)/gi)) {
    const prefix = text.slice(Math.max(0, match.index - 40), match.index)
    const negated = /(?:^|[^a-z])(?:not|never|unable|cannot|can['’]t|can\s+not|error|fail(?:ed|ure|ing)?|impossible)(?:[\s_:-]+to)?[\s_:-]*$/i
    if (!negated.test(prefix)) return true
  }
  return /(?:^|[。.!！；;，,:：\s])(?:您|你|用户|该账号|当前账号)?(?:今天|今日|本日)?(?:已经|已)签到(?:过了|了|过)?(?:[，,。.!！；;:：\s]|$)/
    .test(text)
}

function captchaRequired(result) {
  return /turnstile|captcha|人机验证|验证码/i.test(resultText(result))
}

class ArcaboxRefreshError extends Error {
  constructor(cause) {
    super(`刷新 Arcabox 会话失败：${requestFailure(cause)}`, { cause })
    this.name = "ArcaboxRefreshError"
    this.refreshFailed = true
  }
}

export async function performArcaboxCheckin({ site, token, ua, refresh, signal }) {
  try {
    signal?.throwIfAborted()
    if (!nonempty(token)) {
      return { outcome: "ineligible", message: `该账号没有方舟Ai 网页会话令牌，请用「${site?.label ?? "方舟Ai"} 浏览器登录」或「网页令牌」方式登录。` }
    }
    let activeToken = token.trim()
    let refreshed = false
    const request = async (method, body) => {
      signal?.throwIfAborted()
      let result = await arcaboxRequest(site.panelBaseUrl, ARCABOX_CHECKIN_PATH, { token: activeToken, method, body, ua, signal })
      if (arcaboxExpired(result) && !refreshed) {
        signal?.throwIfAborted()
        refreshed = true
        let nextToken
        try {
          nextToken = await refresh?.(signal)
        } catch (error) {
          if (signal?.aborted) throw error
          throw new ArcaboxRefreshError(error)
        }
        signal?.throwIfAborted()
        if (!nonempty(nextToken)) return result
        const renewedToken = nextToken.trim()
        if (renewedToken === activeToken) return result
        activeToken = renewedToken
        result = await arcaboxRequest(site.panelBaseUrl, ARCABOX_CHECKIN_PATH, { token: activeToken, method, body, ua, signal })
      }
      return result
    }
    const readStatus = async () => {
      for (let attempt = 0; ; attempt++) {
        try { return await request("GET") } catch (error) {
          if (attempt > 0 || signal?.aborted || error?.refreshFailed || !connectionFailure(error)) throw error
          await delay(300, undefined, signal ? { signal } : undefined)
        }
      }
    }

    let read
    try { read = await readStatus() } catch (error) {
      signal?.throwIfAborted()
      return { outcome: "failed", message: `读取 Arcabox 签到状态失败：${requestFailure(error)}` }
    }
    if (arcaboxExpired(read)) return { outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE }
    if (!read.ok) {
      if (checkinDisabled(read)) return { outcome: "inactive", message: ARCABOX_DISABLED_MESSAGE }
      return { outcome: "failed", message: `读取 Arcabox 签到状态失败：${read.message}` }
    }
    const state = normalizeArcaboxCheckin(read.data)
    if (!state) {
      if (checkinDisabled(read)) return { outcome: "inactive", message: ARCABOX_DISABLED_MESSAGE }
      return { outcome: "failed", message: "Arcabox 签到状态格式异常，未执行领取" }
    }
    if (!state.enabled) return { outcome: "inactive", message: ARCABOX_DISABLED_MESSAGE }
    if (state.done) return { outcome: "done", message: "Arcabox 今天已经签到" }
    if (!state.canClaim) return { outcome: "ineligible", message: ineligibleMessage(state) }

    let claim
    try { claim = await request("POST", {}) } catch (error) {
      signal?.throwIfAborted()
      if (error?.refreshFailed) return { outcome: "failed", message: `${error.message}；未重复发送领取请求` }
      claim = {
        ok: false, status: 0,
        message: requestFailure(error),
        interrupted: true,
        connectionInterrupted: connectionFailure(error),
      }
    }
    if (arcaboxExpired(claim)) return { outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE }
    if (claim.ok) {
      const after = normalizeArcaboxCheckin(claim.data)
      if (after?.enabled && after.done) {
        const credit = claimedCredit(state, after)
        if (credit !== undefined) {
          return { outcome: "claimed", credit, message: `Arcabox 签到成功，获得 ${formatAmount(credit)} 额度` }
        }
        // The response confirmed checked_in without exposing a reward amount;
        // do not guess a figure that the site did not publish.
        return { outcome: "claimed", message: "Arcabox 签到成功" }
      }
      if (after?.enabled === false) return { outcome: "inactive", message: ARCABOX_DISABLED_MESSAGE }
      if (!after && checkinDisabled(claim)) return { outcome: "inactive", message: ARCABOX_DISABLED_MESSAGE }
    } else {
      if (checkinDisabled(claim)) return { outcome: "inactive", message: ARCABOX_DISABLED_MESSAGE }
      if (alreadyCheckedIn(claim)) return { outcome: "done", message: "Arcabox 今天已经签到" }
      if (captchaRequired(claim)) {
        return { outcome: "failed", message: "Arcabox 要求完成人机验证，插件不会绕过验证码，请在网站手动签到" }
      }
    }
    // Never repeat a claim after an ambiguous result; confirm with a read only.
    let recheck
    try { recheck = await request("GET") } catch (error) {
      signal?.throwIfAborted()
      if (error?.refreshFailed) {
        return { outcome: "failed", message: `Arcabox 签到结果尚未确认；${error.message}；未重复发送领取请求` }
      }
      return { outcome: "failed", message: `Arcabox 签到结果尚未确认；复查签到状态失败：${requestFailure(error)}；未重复发送领取请求` }
    }
    if (arcaboxExpired(recheck)) return { outcome: "failed", message: ARCABOX_EXPIRED_MESSAGE }
    if (checkinDisabled(recheck)) return { outcome: "inactive", message: ARCABOX_DISABLED_MESSAGE }
    const recheckState = recheck.ok ? normalizeArcaboxCheckin(recheck.data) : null
    if (recheckState?.enabled === false) return { outcome: "inactive", message: ARCABOX_DISABLED_MESSAGE }
    if (recheckState?.done) return { outcome: "done", message: "Arcabox 今天已经签到" }
    const recheckError = !recheck.ok ? recheck.message : recheckState ? null : "签到状态格式异常"
    if (recheckError) {
      return {
        outcome: "failed",
        message: claim.interrupted
          ? `Arcabox ${claim.connectionInterrupted ? "领取连接中断" : "领取请求异常"}：${claim.message}；复查结果异常：${recheckError}；领取结果尚未确认，未重复发送领取请求`
          : `Arcabox 签到结果尚未确认：${claim.ok ? "领取结果格式异常" : claim.message}；复查结果异常：${recheckError}；未重复发送领取请求`,
      }
    }
    if (claim.interrupted) {
      return {
        outcome: "failed",
        message: claim.connectionInterrupted
          ? `Arcabox 领取连接中断：${claim.message}；领取结果尚未确认，未重复发送领取请求`
          : `Arcabox 领取请求异常：${claim.message}；领取结果尚未确认，未重复发送领取请求`,
      }
    }
    return {
      outcome: "failed",
      message: `Arcabox 签到失败：${claim.ok ? "领取结果格式异常" : claim.message}；未重复发送领取请求`,
    }
  } catch (error) {
    return { outcome: "failed", message: `Arcabox 签到请求失败：${requestFailure(error)}` }
  }
}
