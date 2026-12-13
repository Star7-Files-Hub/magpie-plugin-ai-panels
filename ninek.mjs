import { createHash } from "node:crypto"

const keyLookups = new Map()
const object = value => !!value && typeof value === "object" && !Array.isArray(value)
const nonempty = value => typeof value === "string" && !!value.trim()
const identifier = value => typeof value === "number" ? Number.isSafeInteger(value) && value > 0
  : typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) && value !== "0"

function number(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function nonnegative(value) {
  const parsed = number(value)
  return parsed !== undefined && parsed >= 0 ? parsed : undefined
}

function nextMidnight() {
  const day = 86400000, offset = 8 * 3600000
  return new Date((Math.floor((Date.now() + offset) / day) + 1) * day - offset).toISOString()
}

function endpoint(base, path) {
  const root = new URL(base)
  if (!["http:", "https:"].includes(root.protocol) || root.username || root.password || root.search || root.hash) {
    throw new TypeError("NineK 地址必须是无账号密码和查询参数的 HTTP(S) URL")
  }
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || /(?:^|\/)\.\.(?:\/|\?|$)/.test(path)) {
    throw new TypeError("NineK 接口路径无效")
  }
  const url = new URL(`${root.href.replace(/\/+$/, "")}${path}`)
  if (url.origin !== root.origin || url.hash || !url.pathname.startsWith(`${root.pathname.replace(/\/+$/, "")}/`)) {
    throw new TypeError("NineK 接口必须属于配置的站点")
  }
  return url
}

function expired(result) {
  return result.status === 401 || result.code === 401
}

const expiredMessage = "NineK 网页会话已过期，请重新通过浏览器登录 GitHub；插件不会自动操作 GitHub 登录"

export async function ninekRequest(panelBase, path, { token, method = "GET", body, ua, signal } = {}) {
  signal?.throwIfAborted()
  const url = endpoint(panelBase, path)
  if (!nonempty(token)) throw new TypeError("缺少 NineK 网页会话令牌")
  const headers = new Headers({ accept: "application/json", authorization: `Bearer ${token}` })
  if (ua) headers.set("user-agent", ua)
  if (body !== undefined) headers.set("content-type", "application/json")
  const response = await fetch(url, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error", signal: signal ?? AbortSignal.timeout(10000),
  })
  signal?.throwIfAborted()
  let json
  try { json = await response.json() } catch {}
  signal?.throwIfAborted()
  return {
    ok: response.ok && object(json) && json.code === 200 && Object.hasOwn(json, "data"),
    status: response.status, code: json?.code, data: json?.data,
    message: typeof json?.message === "string" ? json.message : `HTTP ${response.status}`,
  }
}

function requireSuccess(result, label) {
  if (expired(result)) throw new Error(expiredMessage)
  if (!result.ok) throw new Error(`${label}：${result.message}`)
  return result.data
}

function usableKey(row) {
  if (!object(row) || row.enabled !== true || !identifier(row.id)) return false
  if (row.expiresAt) {
    const value = String(row.expiresAt).replace(" ", "T")
    const expiresAt = Date.parse(value)
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false
  }
  if (row.quota !== undefined) {
    const quota = nonnegative(row.quota), used = nonnegative(row.usedQuota ?? 0)
    if (quota === undefined || used === undefined || quota > 0 && used >= quota) return false
  }
  return true
}

export async function resolveNinekApiKey(panelBase, token, ua, explicitKey, signal) {
  const scope = `${panelBase}\n${createHash("sha256").update(String(token ?? "")).digest("hex")}`
  const previous = keyLookups.get(scope) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(async () => {
    signal?.throwIfAborted()
    const request = (path, options = {}) => ninekRequest(panelBase, path, { token, ua, signal, ...options })
    const profile = requireSuccess(await request("/api/user/me"), "读取 NineK 账号失败")
    if (!object(profile) || !identifier(profile.id) || !nonempty(profile.username)) {
      throw new Error("NineK 账号资料格式异常")
    }
    if (explicitKey !== undefined && explicitKey !== "") {
      if (!nonempty(explicitKey)) throw new TypeError("NineK 模型 API key 不能为空")
      return { key: explicitKey.trim(), profile }
    }
    const list = async () => {
      const data = requireSuccess(await request("/api/relay/overview?section=keys"), "读取 NineK API 密钥列表失败")
      if (!object(data) || !Array.isArray(data.tokens)) throw new Error("NineK API 密钥列表格式异常，未创建新密钥")
      return data
    }
    const choose = rows => rows.filter(usableKey).sort((a, b) => Number(b.name === "magpie") - Number(a.name === "magpie"))[0]
    const overview = await list()
    let selected = choose(overview.tokens)
    if (!selected) {
      const groups = Array.isArray(overview.groups) ? overview.groups : []
      const enabled = groups.filter(group => object(group) && group.enabled === true && nonempty(group.code))
      const group = enabled.find(group => group.code === "default") ?? enabled[0]
      if (!group) throw new Error("NineK 没有可用密钥或分组，请先在网站创建 API 密钥，或手动填写现有密钥")
      requireSuccess(await request("/api/relay/tokens", {
        method: "POST",
        body: { name: "magpie", groups: group.code, quota: 0, rpmLimit: 0, tpmLimit: 0, ipWhitelist: "", userAgentBlacklist: "" },
      }), "创建 NineK API 密钥失败")
      // Creation responses are not documented; re-read the same list the UI uses.
      selected = choose((await list()).tokens)
      if (!selected) throw new Error("NineK 密钥已提交创建但未出现在列表中，请在网站确认后重试登录")
    }
    const key = requireSuccess(await request(`/api/relay/tokens/${encodeURIComponent(selected.id)}/secret`), "读取 NineK API 密钥失败")
    if (!nonempty(key)) throw new Error("NineK 返回的模型 API key 格式异常")
    return { key: key.trim(), profile }
  })
  keyLookups.set(scope, current)
  try { return await current } finally { if (keyLookups.get(scope) === current) keyLookups.delete(scope) }
}

export function normalizeNinekCheckin(data) {
  if (!object(data) || typeof data.enabled !== "boolean" || typeof data.checkedIn !== "boolean") return null
  const amount = nonnegative(data.rewardAmount), minAmount = nonnegative(data.minAmount), maxAmount = nonnegative(data.maxAmount)
  if (["rewardAmount", "minAmount", "maxAmount"].some(name => data[name] !== undefined && data[name] !== null && nonnegative(data[name]) === undefined)) return null
  if (data.enabled && (data.checkedIn ? amount === undefined : minAmount === undefined || maxAmount === undefined || minAmount > maxAmount)) return null
  return { enabled: data.enabled, done: data.checkedIn, canClaim: data.enabled && !data.checkedIn, amount, minAmount, maxAmount, until: nextMidnight() }
}

export function ninekCheckinWindow(data) {
  const state = normalizeNinekCheckin(data)
  if (!state) return null
  const display = !state.enabled ? "当前未开放" : state.done
    ? `今日已签到 · 获得 ${state.amount.toFixed(6)} USD`
    : `今日可签到 · ${state.minAmount.toFixed(6)}–${state.maxAmount.toFixed(6)} USD`
  return { name: "每日签到", display, resetsAt: state.until, aside: true }
}

export async function performNinekCheckin({ site, token, ua, signal }) {
  try {
    signal?.throwIfAborted()
    if (!nonempty(token)) return { outcome: "ineligible", message: "该账号没有 NineK 网页会话，请用浏览器登录 GitHub 或填写网页令牌" }
    const request = method => ninekRequest(site.panelBaseUrl, "/api/user/check-in", { token, ua, signal, method })
    const read = await request("GET")
    if (expired(read)) return { outcome: "failed", message: expiredMessage }
    if (!read.ok) return { outcome: "failed", message: `读取 NineK 签到状态失败：${read.message}` }
    const state = normalizeNinekCheckin(read.data)
    if (!state) return { outcome: "failed", message: "NineK 签到状态格式异常，未执行领取" }
    const common = { until: state.until }
    if (!state.enabled) return { ...common, outcome: "inactive", message: "NineK 当前未开放每日签到" }
    if (state.done) return { ...common, outcome: "done", message: "NineK 今天已经签到" }
    let claim
    try { claim = await request("POST") } catch (error) {
      signal?.throwIfAborted()
      claim = { ok: false, message: String(error?.message ?? error) }
    }
    if (expired(claim)) return { outcome: "failed", message: expiredMessage }
    const result = claim.ok && normalizeNinekCheckin(claim.data)
    if (result?.enabled && result.done) return { ...common, outcome: "claimed", credit: result.amount, message: `NineK 签到成功，获得 ${result.amount.toFixed(6)} USD` }
    // Never repeat a claim after an ambiguous result; confirm with a read only.
    const after = await request("GET")
    if (expired(after)) return { outcome: "failed", message: expiredMessage }
    if (after.ok && normalizeNinekCheckin(after.data)?.done) return { ...common, outcome: "done", message: "NineK 今天已经签到" }
    return { outcome: "failed", message: `NineK 签到失败：${claim.ok ? "领取结果格式异常" : claim.message}` }
  } catch (error) {
    return { outcome: "failed", message: `NineK 签到请求失败：${String(error?.message ?? error)}` }
  }
}

function balanceReading(data) {
  if (!object(data) || number(data.balance) === undefined) return null
  const out = { balance: `${number(data.balance).toFixed(6)} USD`, windows: [] }
  if (nonnegative(data.giftBalance) !== undefined) out.windows.push({ name: "赠送余额", display: `${nonnegative(data.giftBalance).toFixed(6)} USD`, aside: true })
  if (nonnegative(data.todayCost) !== undefined) {
    const requests = nonnegative(data.todayRequests)
    out.windows.push({ name: "今日消费", display: `${nonnegative(data.todayCost).toFixed(6)} USD${Number.isSafeInteger(requests) ? ` · ${requests} 次请求` : ""}`, aside: true })
  }
  return out
}

export async function ninekUsage(site, auth, ua, signal, gatewayHeaders = {}) {
  signal?.throwIfAborted()
  const token = auth?.metadata?.panelToken ?? auth?.panelToken
  if (nonempty(token)) {
    const results = await Promise.allSettled([
      ninekRequest(site.panelBaseUrl, "/api/user/me", { token, ua, signal }),
      ninekRequest(site.panelBaseUrl, "/api/user/check-in", { token, ua, signal }),
    ])
    signal?.throwIfAborted()
    const [profile, checkin] = results.map(result => result.status === "fulfilled" ? result.value : null)
    const reading = profile?.ok ? balanceReading(profile.data) : null
    const out = reading ?? { windows: [], error: profile && expired(profile) ? expiredMessage : `读取 NineK 余额失败：${profile?.message ?? "请求失败"}` }
    const window = checkin?.ok && ninekCheckinWindow(checkin.data)
    if (window) out.windows.push(window)
    else out.windows.push({ name: "每日签到", display: checkin && expired(checkin) ? "网页会话已过期，请重新登录" : "签到状态读取失败", aside: true })
    return out
  }
  const key = auth?.key ?? auth?.access ?? auth?.metadata?.apiKey
  if (!nonempty(key)) return { windows: [], error: "没有登录 NineK" }
  const url = endpoint(site.baseUrl, "/user/balance")
  const headers = new Headers({ accept: "application/json", authorization: `Bearer ${key}` })
  if (ua) headers.set("user-agent", ua)
  for (const [name, value] of new Headers(gatewayHeaders)) headers.set(name, value)
  try {
    const response = await fetch(url, { headers, redirect: "error", signal: signal ?? AbortSignal.timeout(10000) })
    signal?.throwIfAborted()
    const data = await response.json()
    signal?.throwIfAborted()
    const reading = response.ok && balanceReading(data)
    return reading || { windows: [], error: `读取 NineK API 密钥余额失败：HTTP ${response.status}` }
  } catch (error) {
    signal?.throwIfAborted()
    return { windows: [], error: `读取 NineK API 密钥余额失败：${String(error?.message ?? error)}` }
  }
}
