import { expect, test } from "bun:test"
import { CHECKIN_PATHS, checkinRequest, checkinWindow, normalizeCheckinStatus, performCheckin } from "../site-checkin.mjs"

const panels = {
  qingxiang: {
    id: "qingxiang", label: "轻享 AI", checkin: "qingxiang", panelBaseUrl: "https://qingxiang.example.test",
  },
  yonghe: {
    id: "yonghe", label: "雍和 AI", checkin: "yonghe", panelBaseUrl: "https://yonghe.example.test",
  },
}

const stateOf = (adapter, overrides = {}) => adapter === "qingxiang"
  ? { enabled: true, checked_in_today: false, today_reward: "3.5", current_streak: 2, ...overrides }
  : { enabled: true, checked: false, today_amount: "3.5", streak: 2, month_total: 10, balance: 20, ...overrides }

const claimOf = adapter => adapter === "qingxiang"
  ? { already_checked_in: false, reward_amount: "3.5", current_streak: 3 }
  : { amount: "3.5", streak: 3, month_total: 13.5, balance: 23.5 }

const responseOf = data => Response.json({ code: 0, data })

async function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const call = { url: new URL(String(input)), method: init.method ?? "GET", headers: new Headers(init.headers), init }
    calls.push(call)
    return handler(call, calls)
  }
  try { return await run(calls) } finally { globalThis.fetch = original }
}

for (const adapter of Object.keys(panels)) {
  const site = panels[adapter]
  const perform = (options = {}) => performCheckin({ site, token: "panel-session", ua: "Fixture/1", ...options })
  const doneState = () => stateOf(adapter, adapter === "qingxiang" ? { checked_in_today: true } : { checked: true })

  test(`${adapter} 状态只读取自己的金额和连续天数字段`, () => {
    const data = stateOf(adapter, { amount: 900, total_count: 900, next_reset_at: "2099-01-01T00:00:00Z" })
    if (adapter === "qingxiang") data.streak = 900
    const state = normalizeCheckinStatus(adapter, data)
    expect(state).toMatchObject({ enabled: true, done: false, canClaim: true, amount: 3.5, streak: 2 })
    expect(state.until).toBeUndefined()
    const window = checkinWindow(adapter, doneState())
    expect(window.resetsAt).toMatch(/T16:00:00\.000Z$/)
    expect(Date.parse(window.resetsAt)).toBeGreaterThan(Date.now())
    expect(window.display).toContain("连续 2 天")
    expect(window.name).toBe("每日签到")
  })

  test(`${adapter} 只向当前面板的专属路由发送会话令牌和无请求体领取`, async () => {
    await withFetch(call => {
      expect(call.url.origin).toBe(site.panelBaseUrl)
      expect(call.headers.get("authorization")).toBe("Bearer panel-session")
      expect(call.headers.get("user-agent")).toBe("Fixture/1")
      expect(call.headers.get("accept")).toBe("application/json")
      expect(call.init.redirect).toBe("error")
      expect(call.init.signal).toBeInstanceOf(AbortSignal)
      expect(call.init.body).toBeUndefined()
      if (adapter === "yonghe" || call.method === "POST") {
        expect(call.headers.get("content-type")).toBe("application/json")
      }
      return responseOf(call.method === "POST" ? claimOf(adapter) : stateOf(adapter))
    }, async calls => {
      const result = await perform()
      expect(result).toMatchObject({ outcome: "claimed", credit: 3.5, streak: 3 })
      expect(result).not.toHaveProperty("until")
      expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
        `GET ${CHECKIN_PATHS[adapter].status}`,
        `POST ${CHECKIN_PATHS[adapter].claim}`,
      ])
    })
  })

  test(`${adapter} 活动关闭或已签只读一次状态，缺会话完全不请求`, async () => {
    for (const [data, outcome] of [[{ enabled: false }, "inactive"], [doneState(), "done"]]) {
      await withFetch(() => responseOf(data), async calls => {
        const result = await perform()
        expect(result.outcome).toBe(outcome)
        expect(result).not.toHaveProperty("until")
        expect(calls).toHaveLength(1)
        expect(calls[0].method).toBe("GET")
      })
    }
    await withFetch(() => { throw Error("缺会话不应请求") }, async calls => {
      expect((await perform({ token: "" })).outcome).toBe("ineligible")
      expect(calls).toHaveLength(0)
    })
  })

  test(`${adapter} 关键状态缺失或字段类型异常时不提交领取`, async () => {
    const rewardField = adapter === "qingxiang" ? "today_reward" : "today_amount"
    const checkedField = adapter === "qingxiang" ? "checked_in_today" : "checked"
    const streakField = adapter === "qingxiang" ? "current_streak" : "streak"
    const wrongStates = [
      {}, null, [],
      stateOf(adapter, { enabled: "true" }),
      stateOf(adapter, { [checkedField]: undefined, checked_in: false, claimed_today: false }),
      stateOf(adapter, { [checkedField]: "false" }),
      stateOf(adapter, { [rewardField]: undefined, amount: 3.5, available: 3.5 }),
      ...[null, "", "  ", [], [3.5], {}, true, -1, "NaN", "Infinity"].map(value => stateOf(adapter, { [rewardField]: value })),
      ...[-1, 1.5, "Infinity", []].map(value => stateOf(adapter, { [streakField]: value })),
    ]
    for (const state of wrongStates) {
      await withFetch(() => responseOf(state), async calls => {
        expect((await perform()).outcome).toBe("failed")
        expect(calls).toHaveLength(1)
        expect(calls[0].method).toBe("GET")
      })
    }
  })

  test(`${adapter} 非 JSON、业务错误及 HTTP 失败不发领取`, async () => {
    for (const reply of [
      () => new Response("<html>login</html>"),
      () => Response.json({ code: "FAILED", data: stateOf(adapter), message: "not allowed" }),
      () => Response.json({ success: false, data: stateOf(adapter) }),
      () => Response.json({ code: 0, data: stateOf(adapter) }, { status: 503 }),
    ]) {
      await withFetch(reply, async calls => {
        expect((await perform()).outcome).toBe("failed")
        expect(calls).toHaveLength(1)
        expect(calls[0].method).toBe("GET")
      })
    }
  })

  test(`${adapter} 领取结果缺字段或坏金额只复查一次，不误报到账或重复领取`, async () => {
    const amountField = adapter === "qingxiang" ? "reward_amount" : "amount"
    const wrongClaims = [
      {}, null, [],
      adapter === "qingxiang" ? { amount: 80 } : { reward_amount: 80 },
      ...[null, "", " ", [], [3.5], {}, true, -1, "NaN", "Infinity"].map(value => ({ [amountField]: value })),
      ...(adapter === "qingxiang" ? [{ reward_amount: 0, already_checked_in: "false" }] : []),
    ]
    for (const claim of wrongClaims) {
      await withFetch(call => responseOf(call.method === "POST" ? claim : stateOf(adapter)), async calls => {
        const result = await perform()
        expect(result.outcome).toBe("failed")
        expect(result.credit).toBeUndefined()
        expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
      })
    }
  })

  test(`${adapter} 领取超时后不重发；下次读到已签只报已签`, async () => {
    await withFetch(call => {
      if (call.method === "POST") throw Error("fixture timeout")
      return responseOf(stateOf(adapter))
    }, async calls => {
      expect((await perform()).outcome).toBe("failed")
      expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
    })
    const until = new Date(Date.now() + 3600000).toISOString()
    let reads = 0
    await withFetch(call => call.method === "POST" ? Response.json({ error: "already claimed" }, { status: 409 })
      : responseOf(reads++ ? { ...doneState(), next_claim_at: until } : stateOf(adapter)), async calls => {
      const result = await perform()
      expect(result.outcome).toBe("done")
      expect(result.until).toBe(until)
      expect(result.credit).toBeUndefined()
      expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
    })
  })

  test(`${adapter} 读取过期可续期一次，后续领取继续使用新令牌`, async () => {
    let refreshes = 0
    await withFetch(call => call.headers.get("authorization") === "Bearer panel-session"
      ? Response.json({ code: 401 }, { status: 401 })
      : responseOf(call.method === "POST" ? claimOf(adapter) : stateOf(adapter)), async calls => {
      expect((await perform({ refresh: async () => { refreshes++; return "renewed-session" } })).outcome).toBe("claimed")
      expect(refreshes).toBe(1)
      expect(calls.map(call => call.headers.get("authorization"))).toEqual([
        "Bearer panel-session", "Bearer renewed-session", "Bearer renewed-session",
      ])
    })
  })

  test(`${adapter} 领取遇到 401 时仅重试过期的领取一次`, async () => {
    let refreshes = 0
    await withFetch(call => call.method === "POST" && call.headers.get("authorization") === "Bearer panel-session"
      ? Response.json({ code: 401 }, { status: 401 })
      : responseOf(call.method === "POST" ? claimOf(adapter) : stateOf(adapter)), async calls => {
      expect((await perform({ refresh: async () => { refreshes++; return "renewed-session" } })).outcome).toBe("claimed")
      expect(refreshes).toBe(1)
      expect(calls.map(call => call.method)).toEqual(["GET", "POST", "POST"])
      expect(calls[2].headers.get("authorization")).toBe("Bearer renewed-session")
    })
  })

  test(`${adapter} 同轮读取已续期后领取再次 401 不会第二次续期`, async () => {
    let refreshes = 0
    await withFetch(call => call.headers.get("authorization") === "Bearer panel-session" || call.method === "POST"
      ? Response.json({ code: 401 }, { status: 401 }) : responseOf(stateOf(adapter)), async calls => {
      expect((await perform({ refresh: async () => { refreshes++; return "renewed-session" } })).outcome).toBe("failed")
      expect(refreshes).toBe(1)
      expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST"])
    })
  })

  test(`${adapter} 无可用续期令牌或续期异常时停止，不发领取`, async () => {
    for (const refresh of [undefined, async () => "", async () => "  ", async () => ({}), async () => { throw Error("fixture refresh failed") }]) {
      await withFetch(() => Response.json({ code: 401 }, { status: 401 }), async calls => {
        expect((await perform({ refresh })).outcome).toBe("failed")
        expect(calls.map(call => call.method)).toEqual(["GET"])
      })
    }
  })

  test(`${adapter} 续期重试仍为 401 时不无限刷新`, async () => {
    let refreshes = 0
    await withFetch(() => Response.json({ code: 401 }, { status: 401 }), async calls => {
      expect((await perform({ refresh: async () => { refreshes++; return "renewed-session" } })).outcome).toBe("failed")
      expect(refreshes).toBe(1)
      expect(calls.map(call => call.method)).toEqual(["GET", "GET"])
    })
  })

  test(`${adapter} 已取消的签到不发送状态、领取或续期请求`, async () => {
    const controller = new AbortController()
    controller.abort(Error("fixture cancelled"))
    let refreshes = 0
    await withFetch(() => { throw Error("取消后不应请求") }, async calls => {
      expect((await perform({ signal: controller.signal, refresh: async () => { refreshes++; return "new-session" } })).outcome).toBe("failed")
      expect(calls).toHaveLength(0)
      expect(refreshes).toBe(0)
    })
  })

  test(`${adapter} 状态完成后取消不提交领取，调用方信号透传至 fetch`, async () => {
    const controller = new AbortController()
    await withFetch(call => {
      expect(call.init.signal).toBe(controller.signal)
      controller.abort(Error("fixture cancelled after status"))
      return responseOf(stateOf(adapter))
    }, async calls => {
      expect((await perform({ signal: controller.signal })).outcome).toBe("failed")
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  })

  test(`${adapter} 401 状态返回前取消时不再续期`, async () => {
    const controller = new AbortController()
    let refreshes = 0
    await withFetch(() => {
      controller.abort(Error("fixture cancelled before refresh"))
      return Response.json({ code: 401 }, { status: 401 })
    }, async calls => {
      expect((await perform({ signal: controller.signal, refresh: async () => { refreshes++; return "new-session" } })).outcome).toBe("failed")
      expect(refreshes).toBe(0)
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  })

  test(`${adapter} 续期过程中取消不重试状态请求`, async () => {
    const controller = new AbortController()
    let refreshes = 0
    await withFetch(() => Response.json({ code: 401 }, { status: 401 }), async calls => {
      const refresh = async () => {
        refreshes++
        controller.abort(Error("fixture cancelled during refresh"))
        return "new-session"
      }
      expect((await perform({ signal: controller.signal, refresh })).outcome).toBe("failed")
      expect(refreshes).toBe(1)
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  })

  test(`${adapter} 续期重试和领取都沿用同一个取消信号`, async () => {
    const controller = new AbortController()
    await withFetch(call => {
      expect(call.init.signal).toBe(controller.signal)
      return call.headers.get("authorization") === "Bearer panel-session"
        ? Response.json({ code: 401 }, { status: 401 })
        : responseOf(call.method === "POST" ? claimOf(adapter) : stateOf(adapter))
    }, async calls => {
      expect((await perform({ signal: controller.signal, refresh: async () => "new-session" })).outcome).toBe("claimed")
      expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST"])
    })
  })
}

test("OmniAI 仅用服务端明确给出的未来重置时间暂停复查", async () => {
  const site = { checkin: "omniai", panelBaseUrl: "https://omniai.example.test" }
  const until = new Date(Date.now() + 3600000).toISOString()
  for (const value of [undefined, "bad-date", "2000-01-01T00:00:00Z", "2099-02-30T12:00:00Z", "2099-01-01T00:00:00", until]) {
    const state = { enabled: true, checked_in: true, can_checkin: false, next_reset_at: value }
    await withFetch(() => responseOf(state), async calls => {
      const result = await performCheckin({ site, token: "panel-session" })
      expect(result.outcome).toBe("done")
      if (value === until) expect(result.until).toBe(until)
      else expect(result).not.toHaveProperty("until")
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
})

test("OpenMinds 暂无可领额度时保留宿主复查机会", async () => {
  const site = { checkin: "openminds", panelBaseUrl: "https://openminds.example.test" }
  await withFetch(() => responseOf({ enabled: true, claimed_today: false, available: 0 }), async calls => {
    const result = await performCheckin({ site, token: "panel-session" })
    expect(result.outcome).toBe("ineligible")
    expect(result).not.toHaveProperty("until")
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
})

test("轻享 already_checked_in 优先于 reward_amount，不把重复签到的 0 算为到账", async () => {
  await withFetch(call => responseOf(call.method === "POST"
    ? { already_checked_in: true, reward_amount: 0 } : stateOf("qingxiang")), async calls => {
    const result = await performCheckin({ site: panels.qingxiang, token: "panel-session" })
    expect(result.outcome).toBe("done")
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST"])
  })
})

test("轻享业务失败即使夹带 already_checked_in 也需复查状态", async () => {
  await withFetch(call => call.method === "POST"
    ? Response.json({ code: 500, data: { already_checked_in: true, reward_amount: 0 } })
    : responseOf(stateOf("qingxiang")), async calls => {
    const result = await performCheckin({ site: panels.qingxiang, token: "panel-session" })
    expect(result.outcome).toBe("failed")
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})

test("轻享领取金额只读 reward_amount，雍和只读 amount", async () => {
  for (const adapter of Object.keys(panels)) {
    const claim = adapter === "qingxiang"
      ? { already_checked_in: false, reward_amount: "4.5", amount: 999 }
      : { amount: "4.5", reward_amount: 999 }
    await withFetch(call => responseOf(call.method === "POST" ? claim : stateOf(adapter)), async () => {
      expect(await performCheckin({ site: panels[adapter], token: "panel-session" })).toMatchObject({ outcome: "claimed", credit: 4.5 })
    })
  }
})

test("签到解析拒绝未知适配器，避免套用其他面板字段", async () => {
  expect(normalizeCheckinStatus("unknown", { enabled: true, claimed_today: false, amount: 10 })).toBeNull()
  await withFetch(() => { throw Error("未知适配器不应请求") }, async calls => {
    await expect(checkinRequest("unknown", "https://unknown.example.test", "status", { token: "fixture" })).rejects.toThrow("未知签到接口")
    expect(calls).toHaveLength(0)
  })
})

const nbapiSite = { id: "nbapi", label: "NBAPI", checkin: "nbapi", panelBaseUrl: "https://nbapi.example.test" }
const nbapiState = (overrides = {}) => ({ checked_in: false, min_reward: 5, max_reward: 20, ...overrides })

test("NBAPI 状态只接受 checked_in 和 5–20 的奖励范围，并使用服务端重置时间", () => {
  const until = new Date(Date.now() + 3600000).toISOString()
  expect(normalizeCheckinStatus("nbapi", nbapiState({ next_reset_at: until }))).toMatchObject({
    enabled: true, done: false, canClaim: true, minAmount: 5, maxAmount: 20, until,
  })
  expect(checkinWindow("nbapi", nbapiState({ next_reset_at: until }))).toMatchObject({
    display: "今日可签到 · 随机 5–20 额度", resetsAt: until,
  })
  for (const invalid of [
    { checked_in: 0 }, { checked_in: undefined }, { min_reward: 4 }, { max_reward: 21 },
    { min_reward: 1.5 }, { max_reward: "nope" },
  ]) expect(normalizeCheckinStatus("nbapi", nbapiState(invalid))).toBeNull()
  expect(normalizeCheckinStatus("nbapi", nbapiState({ checked_in: true, claimed_today: false, amount: 99 })))
    .toMatchObject({ done: true, canClaim: false })
})

test("NBAPI 签到只发带网页令牌的状态和领取请求，状态查询使用北京时间参数", async () => {
  const until = new Date(Date.now() + 3600000).toISOString()
  await withFetch(call => {
    expect(call.url.origin).toBe(nbapiSite.panelBaseUrl)
    expect(call.headers.get("authorization")).toBe("Bearer panel-session")
    expect(call.headers.get("x-user-ui-request")).toBe("1")
    expect(call.headers.get("content-type")).toBe("application/json")
    expect(call.init.body).toBeUndefined()
    expect(call.url.searchParams.get("timezone")).toBe(call.method === "GET" ? "Asia/Shanghai" : null)
    return responseOf(call.method === "POST" ? { claimed: true, reward: 12 } : nbapiState({ next_reset_at: until }))
  }, async calls => {
    const result = await performCheckin({ site: nbapiSite, token: "panel-session" })
    expect(result).toMatchObject({ outcome: "claimed", credit: 12, until, message: "签到成功，获得 12 额度" })
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      `GET ${CHECKIN_PATHS.nbapi.status}`, `POST ${CHECKIN_PATHS.nbapi.claim}`,
    ])
  })
})

test("NBAPI 已签到时不领取，claimed=false 只复查状态且不报告额度", async () => {
  await withFetch(call => {
    if (call.method === "GET") return responseOf(nbapiState({ checked_in: true }))
    throw Error("已签到不可发送领取")
  }, async calls => {
    expect((await performCheckin({ site: nbapiSite, token: "panel-session" })).outcome).toBe("done")
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })
  let reads = 0
  await withFetch(call => responseOf(call.method === "POST"
    ? { claimed: false, reward: 0 } : nbapiState({ checked_in: reads++ > 0 })), async calls => {
    const result = await performCheckin({ site: nbapiSite, token: "panel-session" })
    expect(result.outcome).toBe("done")
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})

test("NBAPI 畸形领取回包只复查状态，不重复 POST", async () => {
  let reads = 0
  await withFetch(call => call.method === "POST"
    ? responseOf({ claimed: true, reward: 4 })
    : responseOf(nbapiState({ checked_in: reads++ > 0 })), async calls => {
    const result = await performCheckin({ site: nbapiSite, token: "panel-session" })
    expect(result.outcome).toBe("done")
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})
