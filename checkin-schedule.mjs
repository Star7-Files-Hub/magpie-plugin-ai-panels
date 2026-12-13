import { readFile } from "node:fs/promises"
import { isAbsolute, join } from "node:path"

const record = value => value !== null && typeof value === "object" && !Array.isArray(value)
const own = (value, key) => record(value) && Object.hasOwn(value, key) ? value[key] : undefined
const windowOf = display => ({ name: "每日自动签到调度", display, aside: true })

function clockOf(value) {
  // settings.Clock accepts one-digit hours and seconds, then normalizes
  // its saved wall clock to HH:mm. Fractions never change that minute.
  const match = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d(?:[.,]\d+)?)?$/.exec(value)
  return match && Number(match[1]) < 24 ? `${match[1].padStart(2, "0")}:${match[2]}` : undefined
}

function zoneOf(value) {
  // ClockIn falls back to the host's time.Local, not the browser's zone
  // or settings.timeZone. Do not guess that zone from this JS process.
  if (typeof value !== "string" || value === "Local" || !/^[A-Za-z][A-Za-z0-9_+./-]*$/.test(value)) return undefined
  try {
    new Intl.DateTimeFormat("en", { timeZone: value })
    return value
  } catch { return undefined }
}

function scheduleDescription(settings, provider) {
  const by = `plugin:${provider}`
  const ownAt = own(settings.checkinAtOf, by)
  if (settings.checkinAtOf != null && !record(settings.checkinAtOf) ||
      ownAt != null && typeof ownAt !== "string" ||
      settings.checkinAt != null && typeof settings.checkinAt !== "string") {
    return "调度时间未知：Magpie 时间设置格式无效"
  }
  const override = typeof ownAt === "string" ? ownAt.trim() : ""
  const at = override || settings.checkinAt?.trim() || ""
  if (!at) return "每日北京时间 00:00 起（未设置固定时间）"

  const clock = clockOf(at)
  // The host retains a nonempty invalid override; checkinGateAt then
  // uses Beijing day start. It does not fall through to the global time.
  if (!clock) return "每日北京时间 00:00 起（固定时间无效，按宿主默认日切）"
  const zoneKey = override ? `checkinAtOf/${by}` : "checkinAt"
  const zone = zoneOf(own(settings.clockZones, zoneKey))
  return `每日 ${clock} 起（${zone || "Magpie 运行设备系统时区"}）`
}

/** Describe the configured gates, without claiming that a check-in ran. */
export function deriveCheckinSchedule(settings, provider, { providerEnabled = true, auth, account } = {}) {
  const disabled = []
  if (providerEnabled === false) disabled.push("站点签到开关已关闭")
  if (auth?.metadata?.autoCheckin === false) disabled.push("本账号签到开关已关闭")

  const providerKnown = typeof provider === "string" && provider.trim().length > 0
  const settingsKnown = record(settings) && providerKnown
  let hostEnabled
  let accountEnabled
  if (settingsKnown) {
    const hostOptions = settings.pluginCheckins
    if (hostOptions == null || record(hostOptions)) {
      const configured = own(hostOptions, provider)
      if (configured === undefined || typeof configured === "boolean") hostEnabled = configured === true
    }
    if (hostEnabled === false) disabled.push("Magpie 每日签到未开启")

    const off = settings.checkinOff
    if (typeof account === "string" && account.trim() &&
        (off == null || Array.isArray(off) && off.every(key => typeof key === "string"))) {
      accountEnabled = !(off ?? []).includes(`${provider}|${account}`)
      if (!accountEnabled) disabled.push("本账号已被 Magpie 排除")
    }
  }

  if (disabled.length) return windowOf(`未启用：${disabled.join("；")}`)
  if (!settingsKnown || hostEnabled === undefined) return windowOf("状态未知：无法确认 Magpie 每日签到设置")
  if (accountEnabled === undefined) return windowOf("状态未知：无法确认当前账号的每日签到设置")
  return windowOf(`已开启 · ${scheduleDescription(settings, provider)}`)
}

/** Read only the host's settings directory; never infer a user profile. */
export async function readCheckinSchedule(input, provider, { providerEnabled = true, auth } = {}) {
  let account
  try { account = input?.magpie?.account?.(provider) } catch {}

  let settings
  const directory = input?.directory
  if (typeof directory === "string" && directory.trim() && isAbsolute(directory)) {
    try {
      const text = await readFile(join(directory, "settings.json"), "utf8")
      settings = JSON.parse(text.replace(/^\uFEFF/, ""))
    } catch {}
  }
  return deriveCheckinSchedule(settings, provider, { providerEnabled, auth, account })
}
