const FORBIDDEN_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
])

function parseHeaderObject(value, label) {
  if (value == null || value === "") return {}
  let input = value
  if (typeof input === "string") {
    try {
      input = JSON.parse(input)
    } catch {
      throw new TypeError(`${label} must be a JSON object`)
    }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError(`${label} must be a JSON object`)
  }

  const headers = new Headers()
  for (const [rawName, rawValue] of Object.entries(input)) {
    const name = rawName.trim()
    if (!name) throw new TypeError(`${label} contains an empty header name`)
    if (FORBIDDEN_HEADERS.has(name.toLowerCase())) {
      throw new TypeError(`${label} cannot set the transport header "${name}"`)
    }
    if (typeof rawValue !== "string") {
      throw new TypeError(`${label} values must be strings`)
    }
    try {
      headers.set(name, rawValue)
    } catch {
      throw new TypeError(`${label} contains an invalid header "${name}"`)
    }
  }
  return Object.fromEntries(headers.entries())
}

export function normalizeRequestHeaders(value, label = "Request headers") {
  return parseHeaderObject(value, label)
}

export function normalizeApiKeyHeaders(value) {
  if (value == null || value === "") return new Map()
  let input = value
  if (typeof input === "string") {
    try {
      input = JSON.parse(input)
    } catch {
      throw new TypeError("apiKeyHeaders must be a JSON object keyed by API key")
    }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("apiKeyHeaders must be a JSON object keyed by API key")
  }

  const entries = []
  for (const [apiKey, headers] of Object.entries(input)) {
    if (!apiKey.trim()) throw new TypeError("apiKeyHeaders contains an empty API key")
    entries.push([apiKey, parseHeaderObject(headers, "API key request headers")])
  }
  return new Map(entries)
}

function parseRuleSection(value, label) {
  if (value == null || value === "") return {}
  let input = value
  if (typeof input === "string") {
    try {
      input = JSON.parse(input)
    } catch {
      throw new TypeError(`${label} must be a JSON object`)
    }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    throw new TypeError(`${label} must be a JSON object`)
  }
  return input
}

function normalizeApiRuleKey(value, label) {
  const key = String(value).trim()
  if (!key) throw new TypeError(`${label} contains an empty API path`)

  let method = ""
  let path = key
  const methodRule = /^([^\s]+)\s+(.+)$/.exec(key)
  if (methodRule) {
    method = methodRule[1]
    path = methodRule[2].trim()
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(method)) {
      throw new TypeError(`${label} contains an invalid HTTP method`)
    }
    method = method.toUpperCase()
  }

  if (path.includes("?") || path.includes("#")) {
    throw new TypeError(`${label} paths cannot contain a query or fragment`)
  }
  if (/[\s\\\u0000-\u001f\u007f]/u.test(path)) {
    throw new TypeError(`${label} contains an invalid API path`)
  }

  let selector
  try {
    if (/^https?:\/\//i.test(path)) {
      const parsed = new URL(path)
      if (!(["http:", "https:"].includes(parsed.protocol))
        || parsed.href.slice(parsed.protocol.length + 2).split("/")[0].includes("@")
        || parsed.search || parsed.hash || !parsed.hostname) {
        throw new Error("invalid URL selector")
      }
      selector = `${parsed.origin}${parsed.pathname}`
    } else {
      if (!path.startsWith("/") || path.startsWith("//")) {
        throw new Error("path must start with a single slash")
      }
      const parsed = new URL(path, "https://model-api-rules.invalid")
      if (parsed.origin !== "https://model-api-rules.invalid" || parsed.search || parsed.hash) {
        throw new Error("invalid path")
      }
      selector = parsed.pathname
    }
  } catch {
    throw new TypeError(`${label} contains an invalid API path`)
  }
  return method ? `${method} ${selector}` : selector
}

/**
 * Normalize supplemental headers selected by an API path or model ID.
 * The returned shape is stable and safe to persist in plugin options:
 * { apis: { "/v1/responses": { ... }, "POST /v1/chat/completions": { ... } }, models: { "model-id": { ... } } }.
 */
export function normalizeModelApiHeaders(value, label = "modelApiHeaders") {
  if (value == null || value === "") return { apis: {}, models: {} }
  const input = parseRuleSection(value, label)
  for (const section of Object.keys(input)) {
    if (section !== "apis" && section !== "models") {
      throw new TypeError(`${label} contains an unknown section "${section}"`)
    }
  }

  const apis = []
  for (const [rawKey, headers] of Object.entries(parseRuleSection(input.apis, `${label}.apis`))) {
    const key = normalizeApiRuleKey(rawKey, `${label}.apis`)
    apis.push([key, parseHeaderObject(headers, `${label}.apis headers`)])
  }

  const models = []
  for (const [rawModel, headers] of Object.entries(parseRuleSection(input.models, `${label}.models`))) {
    const model = rawModel.trim()
    if (!model) throw new TypeError(`${label}.models contains an empty model ID`)
    models.push([model, parseHeaderObject(headers, `${label}.models headers`)])
  }

  return { apis: Object.fromEntries(apis), models: Object.fromEntries(models) }
}

function configList(configs) {
  if (configs == null || configs === "") return []
  return Array.isArray(configs) ? configs : [configs]
}

function requestPathAndMethod({ url, method } = {}) {
  let requestUrl = url
  let requestMethod = method
  if (requestUrl && typeof requestUrl === "object") {
    if (!requestMethod && typeof requestUrl.method === "string") requestMethod = requestUrl.method
    if (requestUrl instanceof URL || typeof requestUrl.url === "string") {
      requestUrl = requestUrl instanceof URL ? requestUrl.href : requestUrl.url
    } else if (typeof requestUrl.href === "string") {
      requestUrl = requestUrl.href
    }
  }
  if (typeof requestUrl !== "string" || !requestUrl.trim()) return { pathname: "", method: String(requestMethod ?? "").toUpperCase() }
  try {
    const parsed = new URL(requestUrl, "https://model-api-request.invalid")
    const origin = parsed.origin === "https://model-api-request.invalid" ? "" : parsed.origin
    return { pathname: parsed.pathname, origin, method: String(requestMethod ?? "").trim().toUpperCase() }
  } catch {
    return { pathname: "", origin: "", method: String(requestMethod ?? "").trim().toUpperCase() }
  }
}

/**
 * Resolve API-path headers followed by model-ID headers. Configs are applied
 * in order; within each config host-specific and method-specific rules take
 * priority over generic path rules, and any matching model rule takes priority
 * over all API rules.
 */
export function requestHeadersForModelApi(configs, request = {}) {
  const { pathname, origin, method } = requestPathAndMethod(request ?? {})
  const normalized = configList(configs).map(config => normalizeModelApiHeaders(config))
  const headers = new Headers()

  if (pathname) {
    for (const config of normalized) {
      const absolutePath = origin ? `${origin}${pathname}` : ""
      for (const selector of [pathname, absolutePath]) {
        if (!selector) continue
        for (const [name, value] of Object.entries(Object.hasOwn(config.apis, selector) ? config.apis[selector] : {})) headers.set(name, value)
      }
      if (method) {
        for (const selector of [pathname, absolutePath]) {
          if (!selector) continue
          const key = `${method} ${selector}`
          for (const [name, value] of Object.entries(Object.hasOwn(config.apis, key) ? config.apis[key] : {})) headers.set(name, value)
        }
      }
    }
  }

  const model = typeof request?.model === "string" ? request.model.trim() : ""
  if (model) {
    for (const config of normalized) {
      for (const [name, value] of Object.entries(Object.hasOwn(config.models, model) ? config.models[model] : {})) headers.set(name, value)
    }
  }
  return Object.fromEntries(headers.entries())
}

/** Return all header names managed by model/API rules for request isolation. */
export function modelApiHeaderNames(configs) {
  const names = new Set()
  for (const config of configList(configs)) {
    const normalized = normalizeModelApiHeaders(config)
    for (const rules of [normalized.apis, normalized.models]) {
      for (const headers of Object.values(rules)) {
        for (const name of Object.keys(headers)) names.add(name.toLowerCase())
      }
    }
  }
  return [...names]
}

export function requestHeadersForKey(auth, apiKey, apiKeyHeaders) {
  const headers = new Headers()
  for (const [name, value] of Object.entries(
    normalizeRequestHeaders(apiKey === (auth?.key || auth?.access || auth?.metadata?.apiKey)
      ? auth?.metadata?.requestHeaders : undefined, "Account request headers"),
  )) {
    headers.set(name, value)
  }
  const perKey = apiKeyHeaders instanceof Map ? apiKeyHeaders.get(apiKey) : apiKeyHeaders?.[apiKey]
  for (const [name, value] of Object.entries(
    normalizeRequestHeaders(perKey, "API key request headers"),
  )) {
    headers.set(name, value)
  }
  return Object.fromEntries(headers.entries())
}

export function applyRequestHeaders(headers, extra) {
  for (const [name, value] of Object.entries(extra ?? {})) headers.set(name, value)
  return headers
}
