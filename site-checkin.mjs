import { setTimeout as delay } from "node:timers/promises"

export const CHECKIN_PATHS = Object.freeze({
  xingchi: { status: "/api/v1/user/checkin", claim: "/api/v1/user/checkin" },
  openminds: { status: "/claim/api/status", claim: "/claim/api/daily" },
  omniai: { status: "/api/checkin/status", claim: "/api/checkin" },
  qingxiang: { status: "/api/v1/check-in/status", claim: "/api/v1/check-in" },
  yonghe: { status: "/api/checkin/status", claim: "/api/checkin" },
  nbapi: { status: "/api/v1/user/daily-checkin", claim: "/api/v1/user/daily-checkin/claim" },
})

function numeric(value) {
  if (typeof value !== "number" && typeof value !== "string") return undefined
  if (typeof value === "string" && !value.trim()) return undefined
  const result = Number(value)
  return Number.isFinite(result) ? result : undefined
}

function nonnegative(value) {
  const result = numeric(value)
  return result !== undefined && result >= 0 ? result : undefined
}

function count(value) {
  const result = numeric(value)
  return Number.isSafeInteger(result) && result >= 0 ? result : undefined
}

function additionalAdapter(adapter) {
  return adapter === "qingxiang" || adapter === "yonghe"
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

function nextMidnight() {
  const day = 86400000, offset = 8 * 3600000
  return new Date((Math.floor((Date.now() + offset) / day) + 1) * day - offset).toISOString()
}

function nextReset(adapter, data) {
  const value = adapter === "omniai" || adapter === "nbapi" ? data?.next_reset_at : data?.next_claim_at
  // Magpie uses until to suppress early rechecks. Require an explicit future
  // timestamp with a timezone, not a date interpreted in the machine's zone.
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return
  if (Date.parse(value) > Date.now() && new Date(value.slice(0, 10)).getUTCDate() === Number(value.slice(8, 10))) return value
}

function checkinDetails({ until, streak }) {
  return { ...(until ? { until } : {}), ...(streak !== undefined ? { streak } : {}) }
}

export function normalizeCheckinStatus(adapter, data) {
  if (!Object.hasOwn(CHECKIN_PATHS, adapter)) return null
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  if (adapter === "nbapi") {
    if (typeof data.checked_in !== "boolean") return null
    const minAmount = data.min_reward === undefined ? 5 : count(data.min_reward)
    const maxAmount = data.max_reward === undefined ? 20 : count(data.max_reward)
    if (minAmount === undefined || maxAmount === undefined || minAmount < 5 || maxAmount > 20 || minAmount > maxAmount) return null
    return {
      enabled: true, done: data.checked_in, canClaim: !data.checked_in,
      minAmount, maxAmount, until: nextReset(adapter, data),
    }
  }
  if (typeof data.enabled !== "boolean") return null
  const checked = adapter === "omniai" ? data.checked_in
    : adapter === "qingxiang" ? data.checked_in_today
      : adapter === "yonghe" ? data.checked
        : data.claimed_today
  if (data.enabled && typeof checked !== "boolean") return null
  const rawAmount = adapter === "openminds" ? data.available
    : adapter === "qingxiang" ? data.today_reward
      : adapter === "yonghe" ? data.today_amount : data.amount
  const rawStreak = adapter === "qingxiang" ? data.current_streak
    : adapter === "omniai" || adapter === "yonghe" ? data.streak : data.total_count
  const amount = additionalAdapter(adapter) ? nonnegative(rawAmount) : numeric(rawAmount)
  const streak = additionalAdapter(adapter) ? count(rawStreak) : numeric(rawStreak)
  // A true activity flag alone does not identify a claimable response. These
  // two panels publish different reward/count fields, so do not borrow them.
  if (additionalAdapter(adapter) && (
    rawAmount !== undefined && amount === undefined ||
    rawStreak !== undefined && streak === undefined ||
    data.enabled && checked === false && amount === undefined
  )) return null
  const canClaim = adapter === "omniai" ? data.can_checkin === true
    : adapter === "openminds" ? amount !== undefined && amount >= 0.01
      : data.enabled && checked === false
  if (adapter === "omniai" && data.enabled && typeof data.can_checkin !== "boolean") return null
  return {
    enabled: data.enabled, done: checked === true, canClaim, amount,
    streak,
    until: nextReset(adapter, data),
  }
}

export async function checkinRequest(adapter, panelBase, action, { token, ua, signal } = {}) {
  const path = CHECKIN_PATHS[adapter]?.[action]
  if (!path) throw new TypeError("未知签到接口")
  const headers = new Headers({ accept: "application/json", authorization: `Bearer ${token}` })
  if (ua) headers.set("user-agent", ua)
  if (adapter === "nbapi") {
    headers.set("x-user-ui-request", "1")
    headers.set("content-type", "application/json")
  }
  if (adapter === "yonghe" || adapter === "qingxiang" && action === "claim") headers.set("content-type", "application/json")
  let base
  try { base = new URL(panelBase) } catch { throw new TypeError("签到面板地址必须是完整 URL") }
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
    throw new TypeError("签到面板地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数或片段")
  }
  const url = new URL(path, base)
  if (adapter === "nbapi" && action === "status") url.searchParams.set("timezone", "Asia/Shanghai")
  const requestSignal = signal ?? AbortSignal.timeout(10000)
  for (let attempt = 0; ; attempt++) {
    requestSignal.throwIfAborted()
    try {
      const response = await fetch(url, {
        method: action === "claim" ? "POST" : "GET", headers,
        redirect: "error", signal: requestSignal,
      })
      let body
      try { body = await response.json() } catch (error) {
        if (adapter === "nbapi" && (connectionFailure(error) || requestSignal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError")) throw error
      }
      const object = body && typeof body === "object" && !Array.isArray(body)
      const data = object && Object.hasOwn(body, "data") ? body.data : body
      return {
        ok: response.ok && !!object && (body.code === undefined || body.code === 0) && !body.error && body.success !== false,
        status: response.status, data,
        reason: body?.reason,
        message: typeof body?.message === "string" ? body.message : typeof body?.error === "string" ? body.error : `HTTP ${response.status}`,
      }
    } catch (error) {
      // A lost claim response may already have credited the account. Only reads
      // can be repeated here; the caller verifies uncertain writes separately.
      if (adapter !== "nbapi" || action !== "status" || attempt > 0 || requestSignal.aborted || !connectionFailure(error)) throw error
      await delay(300, undefined, { signal: requestSignal })
    }
  }
}

export function checkinWindow(adapter, data) {
  const state = normalizeCheckinStatus(adapter, data)
  if (!state) return null
  const name = adapter === "openminds" ? "每日领取" : "每日签到"
  const display = !state.enabled ? "当前未开放"
    : state.done ? `今日已领取${state.streak !== undefined ? ` · ${adapter === "omniai" || additionalAdapter(adapter) ? "连续" : "累计"} ${state.streak} 天` : ""}`
      : adapter === "nbapi" ? `今日可签到 · 随机 ${state.minAmount}–${state.maxAmount} 额度`
      : !state.canClaim ? "当前没有可领取额度"
        : `今日可领取${state.amount !== undefined ? ` · ${state.amount} 额度` : ""}`
  return { name, display, resetsAt: state.until ?? nextMidnight(), aside: true }
}

export async function performCheckin({ site, token, ua, refresh, signal }) {
  if (site.checkin === "nbapi") signal ??= AbortSignal.timeout(15000)
  let phase = "读取签到状态"
  let refreshed = false
  const request = async action => {
    signal?.throwIfAborted()
    let result = await checkinRequest(site.checkin, site.panelBaseUrl, action, { token, ua, signal })
    if (result.status === 401 && !refreshed) {
      signal?.throwIfAborted()
      refreshed = true
      const nextToken = await refresh?.(signal)
      signal?.throwIfAborted()
      if (typeof nextToken !== "string" || !nextToken.trim()) return result
      token = nextToken
      result = await checkinRequest(site.checkin, site.panelBaseUrl, action, { token, ua, signal })
    }
    return result
  }
  const expired = () => ({ outcome: "failed", message: `网页会话已过期，请重新登录（magpie plugin login ${site.id}）` })
  try {
    signal?.throwIfAborted()
    if (!token) return {
      outcome: "ineligible",
      message: `该账号没有网页会话令牌，请用「${site.label} 浏览器登录」或「网页令牌」方式登录。`,
    }
    const read = await request("status")
    if (read.status === 401) return expired()
    if (!read.ok) return { outcome: "failed", message: `读取签到状态失败：${read.message}` }
    const state = normalizeCheckinStatus(site.checkin, read.data)
    if (!state) return { outcome: "failed", message: "签到状态返回异常，未执行领取" }
    if (!state.enabled) return { outcome: "inactive", message: "站点当前没有开启每日签到活动" }
    const common = checkinDetails(state)
    if (state.done) return { ...common, outcome: "done", message: "今天已经领取过每日额度" }
    if (!state.canClaim) return { ...common, outcome: "ineligible", message: "当前没有可领取额度" }

    phase = "提交签到领取"
    let claim, interrupted
    try { claim = await request("claim") } catch (error) {
      if (site.checkin !== "nbapi" || signal?.aborted || !connectionFailure(error)) throw error
      interrupted = error
    }
    if (claim?.status === 401) return expired()
    if (site.checkin === "qingxiang" && claim.ok && claim.data?.already_checked_in === true) {
      return { ...common, outcome: "done", message: "今天已经签到过了" }
    }
    if (claim?.reason === "CHECKIN_ALREADY_CLAIMED" || site.checkin === "omniai" && claim.status === 409) {
      return { ...common, outcome: "done", message: "今天已经签过到了" }
    }
    const rawAmount = site.checkin === "qingxiang" ? claim.data?.reward_amount
      : site.checkin === "nbapi" ? claim?.data?.reward : claim.data?.amount
    const amount = additionalAdapter(site.checkin) ? nonnegative(rawAmount)
      : site.checkin === "nbapi" ? count(rawAmount) : numeric(rawAmount)
    const flagValid = site.checkin === "nbapi" ? claim?.data?.claimed === true
      : site.checkin !== "qingxiang" || claim.data?.already_checked_in === undefined ||
        typeof claim.data.already_checked_in === "boolean"
    const amountValid = site.checkin !== "nbapi" || amount >= 5 && amount <= 20
    if (claim?.ok && flagValid && amount !== undefined && amountValid) {
      const rawStreak = site.checkin === "qingxiang" ? claim.data?.current_streak : claim.data?.streak ?? claim.data?.status?.total_count
      const streak = (additionalAdapter(site.checkin) ? count(rawStreak) : numeric(rawStreak)) ?? state.streak
      const until = nextReset(site.checkin, claim.data?.status) ?? nextReset(site.checkin, claim.data) ?? state.until
      return { ...checkinDetails({ until, streak }), outcome: "claimed", credit: amount, message: `签到成功，获得 ${amount} 额度` }
    }
    // 返回不明确时只复查状态，避免重复发送领取请求。
    phase = "复查签到状态"
    let after
    try { after = await request("status") } catch (error) {
      if (site.checkin !== "nbapi") throw error
      return { outcome: "failed", message: `领取结果尚未确认；复查签到状态失败：${requestFailure(error)}；未重复发送领取请求` }
    }
    const checked = after.ok && normalizeCheckinStatus(site.checkin, after.data)
    if (checked?.done) return { ...checkinDetails(checked), outcome: "done", message: "今天已经领取过每日额度" }
    if (site.checkin === "nbapi") return {
      outcome: "failed",
      message: interrupted
        ? `领取连接中断：${requestFailure(interrupted)}；领取结果尚未确认，未重复发送领取请求`
        : `领取结果尚未确认：${claim.ok ? "状态未确认已签到" : claim.message}；未重复发送领取请求`,
    }
    return { outcome: "failed", message: `签到失败：${claim.ok ? "领取结果格式异常" : claim.message}` }
  } catch (error) {
    return { outcome: "failed", message: `${site.checkin === "nbapi" ? phase : "签到请求"}失败：${requestFailure(error)}` }
  }
}
