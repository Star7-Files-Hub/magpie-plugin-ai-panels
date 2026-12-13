import { expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { deriveCheckinSchedule, readCheckinSchedule } from "../checkin-schedule.mjs"

const provider = "openminds"
const account = "openminds#fixture"
const gates = { providerEnabled: true, auth: { metadata: {} }, account }

test("原生调度默认关闭，提示用量页入口", () => {
  expect(deriveCheckinSchedule({}, provider, gates)).toEqual({
    name: "每日自动签到调度", display: "未启用 · Magpie 每日签到未开启，请在用量页打开「自动签到」", aside: true,
  })
  expect(deriveCheckinSchedule({ pluginCheckins: { xingchi: true } }, provider, gates).display).toContain("Magpie 每日签到未开启")
  expect(deriveCheckinSchedule({ pluginCheckins: null, checkinOff: null }, provider, gates).display).toContain("Magpie 每日签到未开启")
  expect(deriveCheckinSchedule({ pluginCheckins: { openminds: true }, checkinOff: null }, provider, gates).display).toStartWith("已开启")
})

test("准确读取原始供应商 ID，不把编辑页别名当成调度设置", () => {
  expect(deriveCheckinSchedule({ pluginCheckins: { "openminds-plugin": true } }, provider, gates).display).toContain("未开启")
  expect(deriveCheckinSchedule({ pluginCheckins: { openminds: true, "openminds-plugin": false } }, provider, gates).display).toBe("已开启 · 每日北京时间 00:00 起（未设置固定时间）")
})

test("账号排除项精确匹配 provider|存储账号 ID，不影响同供应商其他账号", () => {
  const settings = { pluginCheckins: { openminds: true }, checkinOff: [`${provider}|${account}`] }
  expect(deriveCheckinSchedule(settings, provider, gates).display).toBe("未启用 · 本账号已被 Magpie 排除")
  expect(deriveCheckinSchedule(settings, provider, { ...gates, account: "openminds#other" }).display).toStartWith("已开启")
  expect(deriveCheckinSchedule({ ...settings, checkinOff: [account, `openminds-plugin|${account}`, "openminds|same@example.test"] }, provider, gates).display).toStartWith("已开启")
})

test("没有 # 后缀的宿主账号 ID 也使用精确的 provider|account 映射", () => {
  const settings = { pluginCheckins: { openminds: true }, checkinOff: ["openminds|openminds"] }
  expect(deriveCheckinSchedule(settings, provider, { ...gates, account: provider }).display).toContain("本账号已被 Magpie 排除")
})

test("所有关闭原因都可见，明确关闭优先于未知或允许状态", () => {
  const settings = { pluginCheckins: { openminds: false }, checkinOff: [`${provider}|${account}`] }
  const display = deriveCheckinSchedule(settings, provider, { ...gates, providerEnabled: false, auth: { metadata: { autoCheckin: false } } }).display
  for (const reason of ["恢复跟随 Magpie 每日签到", "旧版已关闭本账号签到", "Magpie 每日签到未开启", "本账号已被 Magpie 排除"]) expect(display).toContain(reason)
  expect(deriveCheckinSchedule(null, provider, { ...gates, providerEnabled: false }).display).toContain("恢复跟随 Magpie 每日签到")
  expect(deriveCheckinSchedule(null, provider, { ...gates, auth: { metadata: { autoCheckin: false } } }).display).toContain("旧版已关闭本账号签到")
})

test("宿主配置或账号范围未知时不能断言实际开启", () => {
  for (const settings of [undefined, null, [], "invalid", { pluginCheckins: [] }, { pluginCheckins: { openminds: "true" } }]) {
    expect(deriveCheckinSchedule(settings, provider, gates).display).toStartWith("状态未知")
  }
  for (const scoped of [undefined, "", " ", 42]) {
    expect(deriveCheckinSchedule({ pluginCheckins: { openminds: true } }, provider, { ...gates, account: scoped }).display).toStartWith("状态未知")
  }
  expect(deriveCheckinSchedule({ pluginCheckins: { openminds: true }, checkinOff: "invalid" }, provider, gates).display).toStartWith("状态未知")
})

test("供应商独立时间及其对应 clockZones 优先于全局，且不混用其他供应商的时区", () => {
  const settings = {
    pluginCheckins: { openminds: true },
    checkinAt: "11:00",
    checkinAtOf: { "plugin:openminds": "09:30", openminds: "13:00", "plugin:ninek": "19:00" },
    clockZones: {
      checkinAt: "UTC",
      "checkinAtOf/plugin:openminds": "America/New_York",
      "checkinAtOf/plugin:ninek": "Asia/Shanghai",
      "plugin:openminds": "Europe/London",
    },
  }
  expect(deriveCheckinSchedule(settings, provider, gates).display).toBe("已开启 · 每日 09:30 起（America/New_York）")
  expect(deriveCheckinSchedule({ ...settings, checkinAtOf: { openminds: "13:00" } }, provider, gates).display).toBe("已开启 · 每日 11:00 起（UTC）")
})

test("清除独立时间后继承全局时间及全局时区，不沿用已无时间的供应商时区", () => {
  const settings = {
    pluginCheckins: { openminds: true }, checkinAt: "11:00",
    clockZones: { checkinAt: "Asia/Shanghai", "checkinAtOf/plugin:openminds": "America/New_York" },
  }
  for (const at of [undefined, null, "", " \t "]) {
    expect(deriveCheckinSchedule({ ...settings, checkinAtOf: { "plugin:openminds": at } }, provider, gates).display).toBe("已开启 · 每日 11:00 起（Asia/Shanghai）")
  }
})

test("独立时间无自身时区时回到宿主系统时区，不能继承全局时区或浏览器保存字段", () => {
  const settings = {
    pluginCheckins: { openminds: true }, checkinAt: "11:00",
    checkinAtOf: { "plugin:openminds": "09:30" },
    clockZones: { checkinAt: "Asia/Shanghai" },
    clockZone: "Europe/London", timeZone: "America/New_York",
    checkinTzOf: { "plugin:openminds": "Asia/Tokyo" },
  }
  expect(deriveCheckinSchedule(settings, provider, gates).display).toBe("已开启 · 每日 09:30 起（Magpie 运行设备系统时区）")
  expect(deriveCheckinSchedule({ ...settings, checkinAtOf: {} }, provider, gates).display).toBe("已开启 · 每日 11:00 起（Asia/Shanghai）")
  expect(deriveCheckinSchedule({ ...settings, checkinAtOf: {}, clockZones: {} }, provider, gates).display).toBe("已开启 · 每日 11:00 起（Magpie 运行设备系统时区）")
})

test("无效或不可识别时区按宿主回退系统时区，UTC 等有效 IANA 值直接展示", () => {
  const settings = { pluginCheckins: { openminds: true }, checkinAt: "11:00" }
  for (const zone of [undefined, null, 8, {}, "", "Local", "Not/A_Zone", " Asia/Shanghai ", "+08:00"]) {
    expect(deriveCheckinSchedule({ ...settings, clockZones: { checkinAt: zone } }, provider, gates).display).toBe("已开启 · 每日 11:00 起（Magpie 运行设备系统时区）")
  }
  for (const zone of ["UTC", "Asia/Shanghai", "Europe/London", "America/New_York"]) {
    expect(deriveCheckinSchedule({ ...settings, clockZones: { checkinAt: zone } }, provider, gates).display).toBe(`已开启 · 每日 11:00 起（${zone}）`)
  }
})

test("未配置固定时间时使用北京时间日切，与显示时区或遗留时区字段无关", () => {
  const settings = {
    pluginCheckins: { openminds: true },
    clockZones: { checkinAt: "America/New_York", "checkinAtOf/plugin:openminds": "UTC" },
    clockZone: "Europe/London", timeZone: "Pacific/Auckland",
  }
  for (const at of [undefined, null, "", " \t "]) {
    expect(deriveCheckinSchedule({ ...settings, checkinAt: at }, provider, gates).display).toBe("已开启 · 每日北京时间 00:00 起（未设置固定时间）")
  }
})

test("遵循宿主 Clock 的小时、秒和小数秒归一化规则", () => {
  const settings = { pluginCheckins: { openminds: true }, clockZones: { checkinAt: "UTC" } }
  for (const [at, normalized] of [["9:05", "09:05"], [" 09:05 ", "09:05"], ["9:05:59", "09:05"], ["09:05:59.123", "09:05"], ["23:59:59,5", "23:59"], ["0:00", "00:00"]]) {
    expect(deriveCheckinSchedule({ ...settings, checkinAt: at }, provider, gates).display).toBe(`已开启 · 每日 ${normalized} 起（UTC）`)
  }
})

test("无效非空时间按宿主使用日切，错误的独立时间不会悄悄继承全局时间", () => {
  const settings = { pluginCheckins: { openminds: true }, checkinAt: "11:00", clockZones: { checkinAt: "UTC" } }
  for (const at of ["25:99", "24:00", "12:60", "9:5", "0900", "09:05:60", "09:05:59.", "not-a-clock"]) {
    const expected = "已开启 · 每日北京时间 00:00 起（固定时间无效，按宿主默认日切）"
    expect(deriveCheckinSchedule({ ...settings, checkinAt: at }, provider, gates).display).toBe(expected)
    expect(deriveCheckinSchedule({ ...settings, checkinAtOf: { "plugin:openminds": at } }, provider, gates).display).toBe(expected)
  }
  for (const malformed of [{ checkinAt: 900 }, { checkinAtOf: [] }, { checkinAtOf: { "plugin:openminds": {} } }]) {
    expect(deriveCheckinSchedule({ ...settings, ...malformed }, provider, gates).display).toBe("已开启 · 调度时间未知：Magpie 时间设置格式无效")
  }
})

test("配置读取只使用宿主 directory，读取前后不改设置或凭据文件", async () => {
  const directory = await mkdtemp(join(tmpdir(), "checkin-schedule-"))
  const configPath = join(directory, "settings.json")
  const authPath = join(directory, "plugin-auth.json")
  const initial = JSON.stringify({ pluginCheckins: { openminds: true }, checkinAt: "11:00" })
  try {
    await writeFile(configPath, initial)
    await writeFile(authPath, "intentionally-invalid-auth-fixture")
    let scopedProvider
    const input = { directory, magpie: { account: id => { scopedProvider = id; return account } } }
    expect((await readCheckinSchedule(input, provider, gates)).display).toContain("每日 11:00")
    expect(scopedProvider).toBe(provider)
    expect(await readFile(configPath, "utf8")).toBe(initial)
    expect(await readFile(authPath, "utf8")).toBe("intentionally-invalid-auth-fixture")
    expect((await readdir(directory)).sort()).toEqual(["plugin-auth.json", "settings.json"])

    await writeFile(configPath, JSON.stringify({ pluginCheckins: { openminds: false } }))
    expect((await readCheckinSchedule(input, provider, gates)).display).toContain("Magpie 每日签到未开启")
    expect((await readCheckinSchedule({ worktree: directory, magpie: input.magpie }, provider, gates)).display).toStartWith("状态未知")
    expect((await readCheckinSchedule({ directory: ".", magpie: input.magpie }, provider, gates)).display).toStartWith("状态未知")
  } finally {
    // mkdtemp returns an absolute, unique test directory; no computed parent
    // path is ever removed.
    if (!isAbsolute(directory) || !directory.startsWith(join(tmpdir(), "checkin-schedule-"))) throw Error("Unsafe test cleanup path")
    await rm(directory, { recursive: true, force: true })
  }
})

test("读取失败、损坏 JSON 和账号函数失败都返回未知状态", async () => {
  const directory = await mkdtemp(join(tmpdir(), "checkin-schedule-"))
  const input = { directory, magpie: { account: () => account } }
  try {
    expect((await readCheckinSchedule(input, provider, gates)).display).toStartWith("状态未知")
    await writeFile(join(directory, "settings.json"), "broken")
    expect((await readCheckinSchedule(input, provider, gates)).display).toStartWith("状态未知")
    await writeFile(join(directory, "settings.json"), '\uFEFF{"pluginCheckins":{"openminds":true}}')
    expect((await readCheckinSchedule(input, provider, gates)).display).toStartWith("已开启")
    expect((await readCheckinSchedule({ ...input, magpie: { account: () => { throw Error("unavailable") } } }, provider, gates)).display).toStartWith("状态未知")
  } finally {
    if (!isAbsolute(directory) || !directory.startsWith(join(tmpdir(), "checkin-schedule-"))) throw Error("Unsafe test cleanup path")
    await rm(directory, { recursive: true, force: true })
  }
})
