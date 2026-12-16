import { applyRequestHeaders } from "./request-headers.mjs"
import { MODELS, CLAUDE_OPUS_MODELS } from "./model-catalog.mjs"

// FreeGG 的 /api/status 将展示单位设为 USD，原始额度每 500000 单位为 1 USD。
const QUOTA_PER_USD = 500000

export async function freeggUsage(url, key, ua, extraHeaders) {
  const failed = error => ({ windows: [], error })
  try {
    const headers = new Headers({ authorization: `Bearer ${key}`, "user-agent": ua })
    applyRequestHeaders(headers, extraHeaders)
    const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(15000) })
    if (!response.ok) return failed(`FreeGG 用量接口返回 HTTP ${response.status}`)
    const body = await response.json()
    const data = body?.data
    if (body?.code === false || body?.success === false || !Number.isFinite(data?.total_used) ||
        (data.unlimited_quota !== true && !Number.isFinite(data.total_available))) {
      return failed("FreeGG 未返回有效的密钥用量")
    }
    const used = data.total_used / QUOTA_PER_USD
    const windows = []
    const out = { windows }
    if (data.unlimited_quota === true) {
      windows.push({ name: "密钥额度", display: `不限额 · 已用 ${used.toFixed(2)} USD` })
    } else {
      const remaining = data.total_available / QUOTA_PER_USD
      const limit = used + remaining
      out.balance = `${remaining.toFixed(2)} USD`
      windows.push({
        name: "密钥额度", amount: used, limit, unit: "USD",
        ...(limit > 0 ? { used: 100 * used / limit } : {}),
        display: `已用 ${used.toFixed(2)} USD · 剩余 ${out.balance}`,
      })
    }
    // New API 仅在密钥开启了账户额度查询时返回 user_quota。
    if (Number.isFinite(data.user_quota?.total_available)) {
      out.balance = `${(data.user_quota.total_available / QUOTA_PER_USD).toFixed(2)} USD`
      windows.push({ name: "账户余额", display: out.balance, aside: true })
    }
    return out
  } catch {
    return failed("无法读取 FreeGG 密钥用量")
  }
}

function positiveInt(n) {
  return Number.isSafeInteger(n) && n > 0
}

// Magpie 将不足 2048 的上下文视为缺失，可能改用 models.dev 中更大的窗口。
function validWindow(n) {
  return Number.isSafeInteger(n) && n >= 2_048
}

// 上游明确给出窗口时可以替代通用兜底值，但不能放大已有配置或已知模型的窗口。
export function freeggLimits(limit, ceiling, row, known = true, configured) {
  const { context: fallback, input, output, ...rest } = limit ?? {}
  const reported = [row?.context_window, row?.context_length, row?.max_context_window, row?.limit?.context].filter(validWindow)
  if ((known || !reported.length) && validWindow(fallback)) reported.push(fallback)
  if (validWindow(configured?.context)) reported.push(configured.context)
  const context = Math.min(ceiling, ...reported)
  const inputs = [input, configured?.input, row?.limit?.input, row?.max_input_tokens].filter(positiveInt)
  const outputs = [output, configured?.output, row?.limit?.output, row?.max_output_tokens].filter(positiveInt)
  return {
    ...rest, context,
    ...(inputs.length ? { input: Math.min(context, ...inputs) } : {}),
    ...(outputs.length ? { output: Math.min(context, ...outputs) } : {}),
  }
}

// Magpie uses object identity to recognize its fallback list on a failed refresh.
export function capFreeggModels(models, ceiling) {
  for (const [id, model] of Object.entries(models ?? {})) {
    if (model && typeof model === "object") {
      const spec = MODELS[id] ?? CLAUDE_OPUS_MODELS[id]
      models[id] = { ...model, limit: freeggLimits(model.limit, ceiling, undefined, true, spec) }
    }
  }
  return models
}

// New API can serve different protocols for different models on the same key.
export function setFreeggProtocols(entry, row) {
  const supported = row.supported_endpoint_types
  if (!Array.isArray(supported) || !supported.length) return true
  const packages = []
  if (supported.includes("openai-response")) packages.push("@ai-sdk/openai")
  if (supported.includes("anthropic")) packages.push("@ai-sdk/anthropic")
  if (supported.includes("openai")) packages.push("@ai-sdk/openai-compatible")
  if (!packages.length) return false
  if (!packages.includes(entry.api.npm)) entry.api.npm = packages[0]
  entry.also = packages.filter(npm => npm !== entry.api.npm)
  return true
}
