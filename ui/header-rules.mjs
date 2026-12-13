import { normalizeApiKeyHeaders, normalizeModelApiHeaders } from "../request-headers.mjs"

/**
 * The embedded provider panel cannot depend on node:crypto. A canonical JSON
 * value is therefore used as the optimistic-concurrency revision. Normalized
 * request-header values are small enough for the provider bridge payload and
 * this keeps the revision deterministic in both browser and node runtimes.
 */
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

export function revisionOfHeaders({ apiKeyHeaders, modelApiHeaders }) {
  return stableJson({ apiKeyHeaders, modelApiHeaders })
}

function optionsObject(options) {
  if (options == null) return {}
  if (typeof options !== "object" || Array.isArray(options)) throw new TypeError("插件 options 必须是对象。")
  return options
}

/**
 * Return the normalized global header rules and a revision covering only those
 * two fields. Changes to sites or any unrelated provider option do not create
 * a header-rule conflict.
 */
export function createSnapshot(options = {}) {
  const input = optionsObject(options)
  const apiKeyHeaders = Object.fromEntries(normalizeApiKeyHeaders(input.apiKeyHeaders))
  const modelApiHeaders = normalizeModelApiHeaders(input.modelApiHeaders)
  return {
    apiKeyHeaders,
    modelApiHeaders,
    revision: revisionOfHeaders({ apiKeyHeaders, modelApiHeaders }),
  }
}

export class HeaderRulesConflictError extends Error {
  constructor(expectedRevision, actualRevision) {
    super("请求头规则已在其他位置修改，请重新载入。")
    this.name = "HeaderRulesConflictError"
    this.code = "ERR_HEADER_RULES_CONFLICT"
    this.expectedRevision = expectedRevision
    this.actualRevision = actualRevision
  }
}

const KINDS = new Set(["apiKeys", "models", "apis"])

function ruleKind(kind) {
  if (!KINDS.has(kind)) throw new TypeError(`未知请求头规则类型：${String(kind)}`)
  return kind
}

function ownKey(target, label) {
  if (typeof target !== "string" || !target.trim()) throw new TypeError(`${label}不能为空。`)
  return target
}

function objectWithKey(key, value) {
  const object = Object.create(null)
  Object.defineProperty(object, key, { value, enumerable: true, configurable: true, writable: true })
  return object
}

function normalizeTarget(kind, target, headers) {
  if (kind === "apiKeys") {
    const key = ownKey(target, "API 密钥")
    const normalized = normalizeApiKeyHeaders(objectWithKey(key, headers))
    return { key: normalized.keys().next().value, headers: normalized.values().next().value }
  }

  const section = kind === "models" ? "models" : "apis"
  const rawKey = ownKey(target, kind === "models" ? "模型 ID" : "API 路径")
  const normalized = normalizeModelApiHeaders({ [section]: objectWithKey(rawKey, headers) })
  const key = Object.keys(normalized[section])[0]
  return { key, headers: normalized[section][key] }
}

function previousTarget(kind, previous) {
  if (previous == null || previous === "") return null
  if (typeof previous === "string") return { kind, target: previous }
  if (!previous || typeof previous !== "object" || Array.isArray(previous)) {
    throw new TypeError("previous 必须是原规则目标字符串或 { kind, target }。")
  }
  return { kind: ruleKind(previous.kind ?? kind), target: previous.target }
}

function assertExpectedRevision(snapshot, expectedRevision) {
  if (expectedRevision == null) return
  if (String(expectedRevision) !== snapshot.revision) {
    throw new HeaderRulesConflictError(String(expectedRevision), snapshot.revision)
  }
}

function ruleCollection(rules, kind) {
  return kind === "apiKeys" ? rules.apiKeyHeaders : rules.modelApiHeaders[kind]
}

/**
 * Upsert one global rule. `previous` identifies the old target while editing
 * or renaming a rule. It may be a target string (same kind) or `{ kind,
 * target }`. The returned object is a new options object; the input is never
 * mutated. Set `remove: true` to delete the target instead of writing headers.
 */
export function applyRule(latestOptions, {
  kind,
  target,
  headers,
  previous,
  expectedRevision,
  remove = false,
} = {}) {
  const normalizedKind = ruleKind(kind)
  const snapshot = createSnapshot(latestOptions)
  assertExpectedRevision(snapshot, expectedRevision)

  const normalizedTarget = normalizeTarget(normalizedKind, target, remove ? {} : headers)
  const next = { ...optionsObject(latestOptions) }
  const nextRules = {
    apiKeyHeaders: { ...snapshot.apiKeyHeaders },
    modelApiHeaders: { apis: { ...snapshot.modelApiHeaders.apis }, models: { ...snapshot.modelApiHeaders.models } },
  }

  if (!remove) {
    const old = previousTarget(normalizedKind, previous)
    if (old) {
      const normalizedOld = normalizeTarget(old.kind, old.target, {})
      delete ruleCollection(nextRules, old.kind)[normalizedOld.key]
    }
  }

  const collection = ruleCollection(nextRules, normalizedKind)
  if (remove) {
    delete collection[normalizedTarget.key]
  } else {
    Object.defineProperty(collection, normalizedTarget.key, {
      value: normalizedTarget.headers, enumerable: true, configurable: true, writable: true,
    })
  }

  for (const field of ["apiKeyHeaders", "modelApiHeaders"]) {
    if (stableJson(snapshot[field]) !== stableJson(nextRules[field])) next[field] = nextRules[field]
  }
  return next
}

export function upsertRule(latestOptions, params = {}) {
  return applyRule(latestOptions, { ...params, remove: false })
}

export function removeRule(latestOptions, params = {}) {
  return applyRule(latestOptions, { ...params, remove: true })
}
