import { expect, test } from "bun:test"
import {
  normalizeModelApiHeaders,
  requestHeadersForModelApi,
  modelApiHeaderNames,
} from "../request-headers.mjs"

test("模型和 API 请求头规则标准化后仍是可保存的普通 JSON", () => {
  const rules = normalizeModelApiHeaders(JSON.stringify({
    apis: {
      " post /v1/chat/completions ": { "X-Channel": "chat" },
      "/v1/./responses": { "X-Channel": "responses" },
    },
    models: { " fixture-model ": { "X-Model": "fixture" } },
  }))
  expect(rules).toEqual({
    apis: {
      "POST /v1/chat/completions": { "x-channel": "chat" },
      "/v1/responses": { "x-channel": "responses" },
    },
    models: { "fixture-model": { "x-model": "fixture" } },
  })
  expect(JSON.parse(JSON.stringify(rules))).toEqual(rules)
  expect(normalizeModelApiHeaders(null)).toEqual({ apis: {}, models: {} })
})

test("API 规则精确匹配 pathname，区分 HTTP 方法并忽略请求查询参数", () => {
  const rules = {
    apis: {
      "/v1/responses": { "X-Route": "generic", "X-Default": "one" },
      "POST /v1/responses": { "x-route": "post" },
      "GET /v1/responses": { "x-route": "get" },
    },
  }
  expect(requestHeadersForModelApi(rules, {
    url: "https://gateway.test/v1/responses?stream=true#ignored", method: " post ",
  })).toEqual({ "x-default": "one", "x-route": "post" })
  expect(requestHeadersForModelApi(rules, {
    url: new Request("https://gateway.test/v1/responses", { method: "GET" }),
  })).toEqual({ "x-default": "one", "x-route": "get" })
  expect(requestHeadersForModelApi(rules, { url: new URL("https://gateway.test/v1/responses") }))
    .toEqual({ "x-default": "one", "x-route": "generic" })
  for (const url of ["/v1/responses/", "/v1/responses-extra", "/v1/Responses"] ) {
    expect(requestHeadersForModelApi(rules, { url, method: "POST" })).toEqual({})
  }
})

test("绝对 URL API 规则限定主机，并按路径、主机和方法逐层覆盖", () => {
  const rules = {
    apis: {
      "/v1/responses": { "X-Route": "path", "X-Path": "all-hosts" },
      "https://gateway.test/v1/responses": { "X-Route": "host", "X-Host": "gateway" },
      "POST /v1/responses": { "X-Route": "post-path", "X-Method": "post" },
      "POST https://gateway.test/v1/responses": { "X-Route": "post-host", "X-Method-Host": "post" },
    },
  }
  expect(normalizeModelApiHeaders(rules).apis["https://gateway.test/v1/responses"])
    .toEqual({ "x-host": "gateway", "x-route": "host" })
  expect(requestHeadersForModelApi(rules, {
    url: "https://gateway.test/v1/responses?stream=true", method: "POST",
  })).toEqual({
    "x-host": "gateway", "x-method": "post", "x-method-host": "post", "x-path": "all-hosts", "x-route": "post-host",
  })
  expect(requestHeadersForModelApi(rules, {
    url: "https://other.test/v1/responses", method: "POST",
  })).toEqual({ "x-method": "post", "x-path": "all-hosts", "x-route": "post-path" })
  expect(requestHeadersForModelApi(rules, {
    url: "https://gateway.test/v1/responses", method: "GET",
  })).toEqual({ "x-host": "gateway", "x-path": "all-hosts", "x-route": "host" })
})

test("同一配置内方法规则优先，后续配置覆盖先前配置，模型规则最后合并", () => {
  const account = {
    apis: {
      "/v1/responses": { "X-Route": "account-api", "X-Account": "one" },
      "POST /v1/responses": { "X-Route": "account-post", "X-Method": "post" },
    },
    models: { "fixture-model": { "X-Route": "account-model", "X-Model": "account" } },
  }
  const options = {
    apis: { "/v1/responses": { "X-Route": "option-api", "X-Account": "two" } },
    models: { "fixture-model": { "X-Model": "option" } },
  }
  const before = JSON.stringify([account, options])
  expect(requestHeadersForModelApi([account, options], {
    url: "/v1/responses", method: "POST", model: "fixture-model",
  })).toEqual({
    "x-account": "two", "x-method": "post", "x-model": "option", "x-route": "account-model",
  })
  expect(requestHeadersForModelApi([account, options], { url: "/v1/responses", method: "POST" }))
    .toEqual({ "x-account": "two", "x-method": "post", "x-route": "option-api" })
  expect(JSON.stringify([account, options])).toBe(before)
})

test("模型 ID 精确匹配，只有模型上下文时也能选择规则", () => {
  const rules = { models: {
    "fixture-model": { "X-Route": "fixture" },
    "fixture-model@g7": { "X-Route": "group" },
  } }
  expect(requestHeadersForModelApi(rules, { model: "fixture-model" })).toEqual({ "x-route": "fixture" })
  expect(requestHeadersForModelApi(rules, { model: "fixture-model@g7" })).toEqual({ "x-route": "group" })
  expect(requestHeadersForModelApi(rules, { model: "fixture-model-other" })).toEqual({})
  expect(requestHeadersForModelApi(undefined, null)).toEqual({})
})

test("规则全部请求头名字可用于清理跨域请求，包括未匹配的模型规则", () => {
  const rules = [{
    apis: { "/v1/models": { "X-Scope": "list" } },
    models: { "fixture-model": { "X-Model-Secret": "fixture" } },
  }, { models: { "other-model": { "x-scope": "other", "X-Other": "other" } } }]
  expect(modelApiHeaderNames(rules)).toEqual(["x-scope", "x-model-secret", "x-other"])
})

test("模型和 API 请求头规则拒绝无效配置及传输层请求头", () => {
  for (const input of [
    [], true, 42, "bad json", "[]", { unknown: {} },
    { apis: [] }, { models: [] }, { models: { " ": {} } },
    { apis: { "ftp://gateway.test/v1/responses": {} } },
    { apis: { "https://user@gateway.test/v1/responses": {} } },
    { apis: { "https://gateway.test/v1/responses?stream=true": {} } },
    { apis: { "https://gateway.test/v1/responses#hash": {} } },
    { apis: { "//gateway.test/v1/responses": {} } },
    { apis: { "/v1/responses?stream=true": {} } },
    { apis: { "/v1/responses#hash": {} } },
    { apis: { "GET /v1/responses with space": {} } },
    { apis: { "/v1\\responses": {} } },
    { models: { "fixture-model": { Host: "gateway.test" } } },
    { models: { "fixture-model": { "X-Test": 1 } } },
    { apis: { "/v1/models": { "X-Test": "one\r\ntwo" } } },
  ]) {
    expect(() => normalizeModelApiHeaders(input)).toThrow()
  }
})

test("原型名称也按普通模型 ID 保存，不会匹配继承属性", () => {
  const rules = normalizeModelApiHeaders('{"models":{"__proto__":{"X-Route":"prototype"}}}')
  expect(Object.hasOwn(rules.models, "__proto__")).toBe(true)
  expect(requestHeadersForModelApi(rules, { model: "__proto__" })).toEqual({ "x-route": "prototype" })
  expect(requestHeadersForModelApi(rules, { model: "constructor" })).toEqual({})
  expect(({})["x-route"]).toBeUndefined()
})
