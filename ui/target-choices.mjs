import { MODELS, CLAUDE_OPUS_MODELS } from "../model-catalog.mjs"
import { SITE_URLS } from "../site-urls.mjs"
import { normalizeModelApiHeaders } from "../request-headers.mjs"

const builtinModels = [...Object.keys(MODELS), ...Object.keys(CLAUDE_OPUS_MODELS)]

export async function recentModelIds(bridge) {
  const provider = bridge.context?.provider?.id
  if (!provider || !bridge.read) return []
  const start = new Date()
  start.setDate(start.getDate() - 29)
  const from = [start.getFullYear(), start.getMonth() + 1, start.getDate()]
    .map(part => String(part).padStart(2, "0")).join("-")
  try {
    const day = await bridge.read("usage:day", { from })
    const ids = new Set()
    for (const agent of day?.agents ?? []) {
      for (const row of agent?.models ?? []) {
        if (row?.provider === provider && typeof row.model === "string" && row.model.trim()) {
          ids.add(row.model.trim())
        }
      }
    }
    return [...ids]
  } catch {
    // Older hosts may not support this read. Built-in and saved targets still work.
    return []
  }
}

function apiGroups(options, providerId) {
  // Magpie appends -plugin on a provider ID collision. Usage keeps the full ID.
  const provider = providerId?.replace(/-plugin$/, "")
  const ids = Object.keys(SITE_URLS).filter(id => !Array.isArray(options.presets) || options.presets.includes(id))
  const groups = []
  const paths = new Set()
  ids.sort((a, b) => Number(b === provider) - Number(a === provider))
  for (const id of ids) {
    const site = options.sites?.[id]
    const legacy = id === "xingchi" ? options : {}
    if ((site?.enabled ?? legacy.enabled) === false) continue
    let base
    try {
      base = new URL(site?.baseUrl ?? legacy.baseUrl ?? SITE_URLS[id])
    } catch {
      continue
    }
    if (!["http:", "https:"].includes(base.protocol) || base.search || base.hash || !base.href.startsWith(base.origin + "/")) continue
    const prefix = base.pathname.replace(/\/+$/, "")
    const endpoints = ["responses", "chat/completions", "messages", "models"].map(name => prefix + "/" + name)
    if (id === "freegg" || id === "elysia" || id === "hollowapi") endpoints.push("/api/usage/token/")
    else endpoints.push(prefix + (id === "ninek" ? "/user/balance" : "/usage"))
    for (const path of endpoints) paths.add(path)
    groups.push({
      label: id === provider ? "仅本站 · " + base.host : "仅 " + base.host,
      values: endpoints.map(path => base.origin + path),
    })
  }
  return [{ label: "通用路径", values: [...paths] }, ...groups]
}

function distinctGroups(groups) {
  const seen = new Set()
  const result = []
  for (const { label, values } of groups) {
    const unique = [...new Set(values)].filter(value => !seen.has(value))
    if (!unique.length) continue
    result.push({ label, values: unique })
    for (const value of unique) seen.add(value)
  }
  return result
}

export function targetChoices(options, provider = "", recent = []) {
  const { models, apis } = normalizeModelApiHeaders(options.modelApiHeaders)
  const paths = Object.keys(apis).map(rule => rule.replace(/^\S+\s+/, ""))
  return {
    models: distinctGroups([
      { label: "本站近期使用", values: recent },
      { label: "已配置", values: Object.keys(models) },
      { label: "内置模型", values: builtinModels },
    ]),
    apis: distinctGroups([
      ...apiGroups(options, provider),
      { label: "已配置", values: paths },
    ]),
  }
}
