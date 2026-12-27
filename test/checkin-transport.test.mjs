import { expect, test } from "bun:test"
import { CHECKIN_PATHS, checkinRequest, performCheckin } from "../site-checkin.mjs"

const site = { id: "nbapi", label: "NBAPI", checkin: "nbapi", panelBaseUrl: "https://nbapi.example.test" }
const token = "fixture-panel-session"
const status = (checkedIn = false) => ({ checked_in: checkedIn, min_reward: 5, max_reward: 20 })
const responseOf = data => Response.json({ code: 0, data })
const perform = options => performCheckin({ site, token, ...options })

function networkError(code = "ECONNRESET", nested = false) {
  const error = new TypeError("fetch failed")
  if (nested) error.cause = Object.assign(new Error("socket connection closed"), { code })
  else error.code = code
  return error
}

function brokenBody(error) {
  const response = responseOf({})
  response.json = async () => { throw error }
  return response
}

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

for (const [code, nested] of [["ECONNRESET", false], ["EPIPE", false], ["UND_ERR_SOCKET", true]]) {
  test(`NBAPI 状态读取遇 ${code} 仅补发一次 GET，恢复后正常领取`, async () => {
    await withFetch((call, calls) => {
      if (calls.length === 1) throw networkError(code, nested)
      expect(call.url.origin).toBe(site.panelBaseUrl)
      expect(call.headers.get("authorization")).toBe(`Bearer ${token}`)
      expect(call.headers.get("x-user-ui-request")).toBe("1")
      return responseOf(call.method === "POST" ? { claimed: true, reward: 10 } : status())
    }, async calls => {
      expect(await perform()).toMatchObject({ outcome: "claimed", credit: 10 })
      expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
        `GET ${CHECKIN_PATHS.nbapi.status}`, `GET ${CHECKIN_PATHS.nbapi.status}`, `POST ${CHECKIN_PATHS.nbapi.claim}`,
      ])
    })
  })
}

test("NBAPI 状态持续重置最多两次 GET，诊断标明读取阶段与连接错误", async () => {
  await withFetch(() => { throw networkError() }, async calls => {
    const result = await perform()
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("读取签到状态")
    expect(result.message).toContain("ECONNRESET")
    expect(calls.map(call => call.method)).toEqual(["GET", "GET"])
  })
})

test("NBAPI 请求参数错误、超时和取消不作为连接重置重试", async () => {
  for (const error of [
    Object.assign(new Error("invalid request argument"), { code: "ERR_INVALID_ARG_TYPE" }),
    Object.assign(networkError(), { name: "TimeoutError" }),
    Object.assign(networkError(), { name: "AbortError" }),
  ]) {
    await withFetch(() => { throw error }, async calls => {
      expect((await perform()).outcome).toBe("failed")
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
})

test("签到请求拒绝明文 HTTP、带凭据或带查询片段的非 HTTPS 面板地址", async () => {
  await withFetch(() => { throw Error("must not fetch") }, async calls => {
    for (const base of [
      "http://nbapi.example.test",
      "http://127.0.0.1:8080",
      "file:///tmp/panel",
      "https://user:pass@nbapi.example.test",
      "https://nbapi.example.test?route=x",
      "https://nbapi.example.test#fragment",
    ]) {
      await expect(checkinRequest("nbapi", base, "status", { token }))
        .rejects.toThrow("签到面板地址必须是 HTTPS URL（不允许明文 HTTP），不能包含账号密码、查询参数或片段")
    }
    expect(calls).toHaveLength(0)
  })
})

test("NBAPI 调用方取消后不继续连接重试、领取或续期", async () => {
  const controller = new AbortController()
  let refreshes = 0
  await withFetch(() => {
    controller.abort(Error("fixture cancelled"))
    throw networkError()
  }, async calls => {
    expect((await perform({ signal: controller.signal, refresh: async () => { refreshes++; return "renewed" } })).outcome).toBe("failed")
    expect(calls.map(call => call.method)).toEqual(["GET"])
    expect(refreshes).toBe(0)
  })
})

test("NBAPI 领取连接断开后只查状态，确认已签到也不猜测到账金额", async () => {
  let reads = 0
  await withFetch(call => {
    if (call.method === "POST") throw networkError()
    return responseOf(status(reads++ > 0))
  }, async calls => {
    const result = await perform()
    expect(result.outcome).toBe("done")
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})

test("NBAPI 领取断开且复查仍未签到时报告结果未确认，不重发领取", async () => {
  await withFetch(call => {
    if (call.method === "POST") throw networkError("UND_ERR_SOCKET", true)
    return responseOf(status())
  }, async calls => {
    const result = await perform()
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("领取结果")
    expect(result.message).toMatch(/不确定|未确认|无法确认/)
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})

test("NBAPI 领取断开后复查也断开时有界失败，整轮 POST 仍只有一次", async () => {
  await withFetch((_call, calls) => {
    if (calls.length > 1) throw networkError()
    return responseOf(status())
  }, async calls => {
    const result = await perform()
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("领取结果")
    expect(result.message).toMatch(/不确定|未确认|无法确认/)
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET", "GET"])
  })
})

test("NBAPI 明确的 HTTP 401、403 和 503 不触发连接重试", async () => {
  for (const httpStatus of [401, 403, 503]) {
    await withFetch(() => Response.json({ code: "FAILED" }, { status: httpStatus }), async calls => {
      const result = await checkinRequest("nbapi", site.panelBaseUrl, "status", { token })
      expect(result.ok).toBe(false)
      expect(result.status).toBe(httpStatus)
      expect(calls.map(call => call.method)).toEqual(["GET"])
    })
  }
})

test("NBAPI 401 仍仅续期一次，新会话用于后续领取", async () => {
  let refreshes = 0
  await withFetch(call => {
    if (call.headers.get("authorization") === `Bearer ${token}`) return Response.json({ code: "UNAUTHORIZED" }, { status: 401 })
    return responseOf(call.method === "POST" ? { claimed: true, reward: 15 } : status())
  }, async calls => {
    expect(await perform({ refresh: async () => { refreshes++; return "renewed-panel-session" } }))
      .toMatchObject({ outcome: "claimed", credit: 15 })
    expect(refreshes).toBe(1)
    expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST"])
    expect(calls.slice(1).map(call => call.headers.get("authorization"))).toEqual([
      "Bearer renewed-panel-session", "Bearer renewed-panel-session",
    ])
  })
})

test("NBAPI 状态响应体读到一半重置时同样只重读一次 GET", async () => {
  await withFetch((call, calls) => {
    if (calls.length === 1) return brokenBody(networkError())
    return responseOf(call.method === "POST" ? { claimed: true, reward: 12 } : status())
  }, async calls => {
    expect(await perform()).toMatchObject({ outcome: "claimed", credit: 12 })
    expect(calls.map(call => call.method)).toEqual(["GET", "GET", "POST"])
  })
})

test("NBAPI 领取响应体重置只复核状态，不再次提交 POST", async () => {
  let reads = 0
  await withFetch(call => call.method === "POST" ? brokenBody(networkError()) : responseOf(status(reads++ > 0)), async calls => {
    const result = await perform()
    expect(result.outcome).toBe("done")
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})

test("NBAPI claimed=false 需要状态确认已签后才返回 done，不报告额度", async () => {
  let reads = 0
  await withFetch(call => call.method === "POST"
    ? responseOf({ claimed: false, reward: 0 }) : responseOf(status(reads++ > 0)), async calls => {
    const result = await perform()
    expect(result.outcome).toBe("done")
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})

test("NBAPI claimed=false 但复查未签时不误报 done，也不再次领取", async () => {
  await withFetch(call => responseOf(call.method === "POST" ? { claimed: false, reward: 0 } : status()), async calls => {
    const result = await perform()
    expect(result.outcome).toBe("failed")
    expect(result.credit).toBeUndefined()
    expect(calls.map(call => call.method)).toEqual(["GET", "POST", "GET"])
  })
})
