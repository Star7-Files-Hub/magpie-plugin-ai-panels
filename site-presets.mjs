import { SITE_ICONS } from "./site-icons.mjs"
import { SITE_URLS } from "./site-urls.mjs"
import { normalizeApiKeyHeaders } from "./request-headers.mjs"

export const SITE_PRESETS = Object.freeze({
  xingchi: Object.freeze({
    id: "xingchi", name: "星驰 Xingchi", label: "Xingchi",
    icon: SITE_ICONS.xingchi,
    baseUrl: SITE_URLS.xingchi,
    panelBaseUrl: "https://api.xingchiapi.com",
    loginUrl: "https://xingchiapi.com/register?aff=Q7WG5PLSS9H5",
    checkin: "xingchi", lottery: true, gatewayCompatibility: true,
  }),
  openminds: Object.freeze({
    id: "openminds", name: "OpenMinds", label: "OpenMinds",
    icon: SITE_ICONS.openminds,
    baseUrl: SITE_URLS.openminds,
    panelBaseUrl: "https://openminds.one",
    loginUrl: "https://openminds.one/login",
    checkin: "openminds", lottery: false, gatewayCompatibility: false,
  }),
  omniai: Object.freeze({
    id: "omniai", name: "OmniAI", label: "OmniAI",
    icon: SITE_ICONS.omniai,
    baseUrl: SITE_URLS.omniai,
    panelBaseUrl: "https://sub.omniai.cc",
    loginUrl: "https://sub.omniai.cc/login",
    checkin: "omniai", lottery: false, gatewayCompatibility: false,
  }),
  qingxiang: Object.freeze({
    id: "qingxiang", name: "轻享 AI", label: "轻享 AI",
    icon: SITE_ICONS.qingxiang,
    baseUrl: SITE_URLS.qingxiang,
    panelBaseUrl: "https://gogo.aiqingxiang.xyz",
    loginUrl: "https://gogo.aiqingxiang.xyz/login",
    checkin: "qingxiang", lottery: false, gatewayCompatibility: false,
  }),
  yonghe: Object.freeze({
    id: "yonghe", name: "雍和 AI", label: "雍和 AI",
    icon: SITE_ICONS.yonghe,
    baseUrl: SITE_URLS.yonghe,
    panelBaseUrl: "https://a.12300.top",
    loginUrl: "https://a.12300.top/login",
    checkin: "yonghe", lottery: false, gatewayCompatibility: false,
  }),
  ninek: Object.freeze({
    id: "ninek", name: "NineK", label: "NineK",
    icon: SITE_ICONS.ninek,
    baseUrl: SITE_URLS.ninek,
    panelBaseUrl: "https://ninek.eu.cc",
    loginUrl: "https://ninek.eu.cc/login",
    panelKind: "ninek", checkin: "ninek", lottery: false, gatewayCompatibility: false,
  }),
  freegg: Object.freeze({
    id: "freegg", name: "FreeGG", label: "FreeGG",
    icon: SITE_ICONS.freegg,
    baseUrl: SITE_URLS.freegg,
    panelBaseUrl: "https://freegg.app",
    loginUrl: "https://freegg.app/login",
    panelKind: "newapi", checkin: false, lottery: false, gatewayCompatibility: false,
    contextLimit: 180000,
  }),
  nbapi: Object.freeze({
    id: "nbapi", name: "NBAPI", label: "NBAPI",
    icon: SITE_ICONS.nbapi,
    baseUrl: SITE_URLS.nbapi,
    panelBaseUrl: "https://nbapi.moyuhut.top",
    loginUrl: "https://nbapi.moyuhut.top/login",
    panelKind: "newapi", checkin: "nbapi", lottery: false, gatewayCompatibility: false,
  }),
  elysia: Object.freeze({
    id: "elysia", name: "Elysia", label: "Elysia",
    icon: SITE_ICONS.elysia,
    baseUrl: SITE_URLS.elysia,
    panelBaseUrl: "https://elysia.h-e.top",
    loginUrl: "https://elysia.h-e.top/sign-up?aff=qNIM",
    panelKind: "elysia", checkin: "elysia", lottery: false, gatewayCompatibility: false,
  }),
  hollowapi: Object.freeze({
    id: "hollowapi", name: "HollowAPI", label: "HollowAPI",
    icon: SITE_ICONS.hollowapi,
    baseUrl: SITE_URLS.hollowapi,
    panelBaseUrl: "https://hollowapi.cv",
    loginUrl: "https://hollowapi.cv/sign-up?aff=132m",
    panelKind: "hollowapi", checkin: "hollowapi", lottery: false, gatewayCompatibility: false,
  }),
  arcabox: Object.freeze({
    id: "arcabox", name: "方舟Ai", label: "方舟Ai",
    icon: SITE_ICONS.arcabox,
    baseUrl: SITE_URLS.arcabox,
    panelBaseUrl: "https://arcabox.org",
    loginUrl: "https://arcabox.org/register?aff=9JFMYW6PEDWA",
    checkin: "arcabox", lottery: false, gatewayCompatibility: false,
  }),
})

// Accept retired entries from saved configurations without registering them.
const RETIRED_PRESETS = new Set(["agentrouter"])

function endpoint(value, label, { allowSearch = false } = {}) {
  let url
  try { url = new URL(value) } catch { throw new TypeError(`${label} 必须是完整 URL`) }
  if (url.protocol !== "https:" || url.username || url.password || (!allowSearch && url.search) || url.hash) {
    throw new TypeError(`${label} 必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、${allowSearch ? "片段" : "查询或片段"}`)
  }
  return url.href.replace(/\/+$/, "")
}

export function resolveSitePreset(id, options = {}) {
  const preset = SITE_PRESETS[id]
  if (!preset) throw new TypeError(`未知站点预设：${id}`)
  const configuredPresets = options.presets ?? Object.keys(SITE_PRESETS)
  if (!Array.isArray(configuredPresets) || configuredPresets.some(name => !Object.hasOwn(SITE_PRESETS, name) && !RETIRED_PRESETS.has(name))) {
    throw new TypeError(`presets 必须是以下预设的数组：${Object.keys(SITE_PRESETS).join("、")}`)
  }
  const enabled = configuredPresets.filter(name => !RETIRED_PRESETS.has(name))
  const configuredSites = options.sites ?? {}
  if (!configuredSites || typeof configuredSites !== "object" || Array.isArray(configuredSites) ||
      Object.keys(configuredSites).some(name => !Object.hasOwn(SITE_PRESETS, name) && !RETIRED_PRESETS.has(name))) {
    throw new TypeError("sites 必须以站点预设名为键")
  }
  const sites = Object.fromEntries(Object.entries(configuredSites).filter(([name]) => !RETIRED_PRESETS.has(name)))
  const override = sites[id] ?? {}
  if (!override || typeof override !== "object" || Array.isArray(override)) {
    throw new TypeError(`sites.${id} 必须是配置对象`)
  }
  // 旧的顶层站点配置只作用于星驰；按实际 key 选择的请求头可供全部预设使用。
  const apiKeyHeaders = normalizeApiKeyHeaders(options.apiKeyHeaders)
  for (const [key, headers] of normalizeApiKeyHeaders(override.apiKeyHeaders)) {
    apiKeyHeaders.set(key, { ...apiKeyHeaders.get(key), ...headers })
  }
  const settings = {
    ...(id === "xingchi" ? options : {}),
    ...(options.modelApiHeaders == null ? {} : { modelApiHeaders: options.modelApiHeaders }),
    ...override,
    apiKeyHeaders: Object.fromEntries(apiKeyHeaders),
  }
  const baseUrl = endpoint(settings.baseUrl ?? preset.baseUrl, `${id}.baseUrl`)
  const panelBaseUrl = endpoint(settings.panelBaseUrl ??
    (settings.baseUrl ? baseUrl.replace(preset.panelKind === "ninek" ? /\/api\/v1$/ : /\/v1$/, "") : preset.panelBaseUrl), `${id}.panelBaseUrl`)
  const loginUrl = endpoint(settings.loginUrl ??
    (settings.baseUrl || settings.panelBaseUrl ? `${panelBaseUrl}/login` : preset.loginUrl), `${id}.loginUrl`, { allowSearch: true })
  return {
    ...preset, settings, baseUrl, panelBaseUrl, loginUrl,
    enabled: enabled.includes(id) && settings.enabled !== false,
    gatewayCompatibility: settings.gatewayCompatibility ?? preset.gatewayCompatibility,
    lottery: preset.lottery && settings.lottery !== false,
  }
}
