import assert from "node:assert/strict"
import test from "node:test"

import { recentModelIds, targetChoices } from "../ui/target-choices.mjs"

const values = groups => groups.flatMap(group => group.values)

test("model choices prefer recent models from this provider, then saved rules and built-ins", async () => {
  const calls = []
  const recent = await recentModelIds({
    context: { provider: { id: "ninek" } },
    async read(...args) {
      calls.push(args)
      return { agents: [
        { models: [
          { provider: "ninek", model: " current " },
          { provider: "ninek", model: "gpt-6" },
          { provider: "openminds", model: "another-provider" },
        ] },
        { models: [{ provider: "ninek", model: "current" }, { provider: "ninek", model: "" }] },
      ] }
    },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], "usage:day")
  assert.match(calls[0][1].from, /^\d{4}-\d{2}-\d{2}$/)
  const choices = targetChoices({
    apiKeyHeaders: { "secret-key": { "X-Test": "secret-header" } },
    modelApiHeaders: { models: { current: {}, saved: { "X-Test": "secret-header" } } },
  }, "ninek", recent)
  assert.deepEqual(choices.models[0].values, ["current", "gpt-6"])
  assert.deepEqual(choices.models[1].values, ["saved"])
  const models = values(choices.models)
  assert.ok(models.includes("claude-opus-5"))
  assert.equal(new Set(models).size, models.length)
  assert.doesNotMatch(JSON.stringify(choices), /secret-key|secret-header|another-provider/)
})

test("absent usage support or rejected access leaves the local catalog available", async () => {
  const context = { provider: { id: "xingchi" } }
  assert.deepEqual(await recentModelIds({ context }), [])
  const recent = await recentModelIds({ context, async read() { throw new Error("unavailable") } })
  assert.deepEqual(recent, [])
  assert.ok(values(targetChoices({}, "xingchi", recent).models).includes("gpt-6"))
})

test("API choices use enabled site prefixes and give the current provider priority", () => {
  const { apis } = targetChoices({
    presets: ["xingchi", "openminds", "ninek", "freegg", "elysia", "hollowapi", "arcabox"],
    baseUrl: "https://legacy.invalid/gateway/v1/",
    sites: { openminds: { enabled: false }, ninek: { baseUrl: "https://custom.invalid/alt/v1/" } },
  }, "ninek")
  assert.ok(apis[1].values.includes("https://custom.invalid/alt/v1/user/balance"))
  const paths = values(apis)
  assert.ok(paths.includes("/alt/v1/responses"))
  assert.ok(paths.includes("https://legacy.invalid/gateway/v1/chat/completions"))
  assert.ok(paths.includes("https://freegg.app/api/usage/token/"))
  assert.ok(paths.includes("https://elysia.h-e.top/api/usage/token/"))
  assert.ok(paths.includes("https://hollowapi.cv/api/usage/token/"))
  assert.ok(paths.includes("https://arcabox.org/v1/usage"))
  assert.ok(paths.includes("/api/usage/token/"))
  assert.ok(!paths.includes("https://freegg.app/v1/usage"))
  assert.ok(!paths.includes("https://elysia.h-e.top/v1/usage"))
  assert.ok(!paths.includes("https://hollowapi.cv/v1/usage"))
  assert.doesNotMatch(paths.join(" "), /openminds.one|xingchiapi.com|ninek.eu.cc|omniai.cc|nbapi.moyuhut.top/)
  assert.ok(values(targetChoices({}).apis).includes("/api/v1/user/balance"))
})

test("a renamed Magpie provider keeps its own history but selects the original site URLs", async () => {
  const id = "freegg-plugin"
  const recent = await recentModelIds({
    context: { provider: { id } },
    async read() {
      return { agents: [{ models: [{ provider: "freegg", model: "other" }, { provider: id, model: "mine" }] }] }
    },
  })
  assert.deepEqual(recent, ["mine"])
  const { apis } = targetChoices({}, id, recent)
  assert.equal(apis[1].label, "仅本站 · freegg.app")
})

test("saved paths and URLs stay selectable once each without their HTTP method", () => {
  const { apis } = targetChoices({ modelApiHeaders: JSON.stringify({ apis: {
    "POST /v1/responses": {},
    "GET /custom": {},
    "POST /custom": {},
    "PATCH https://external.invalid/old": {},
  } }) })
  const paths = values(apis)
  assert.equal(new Set(paths).size, paths.length)
  assert.ok(paths.includes("/custom") && paths.includes("https://external.invalid/old"))
  assert.ok(paths.every(path => !path.includes(" ")))
})
