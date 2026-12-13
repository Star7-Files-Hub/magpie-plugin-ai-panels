import assert from "node:assert/strict"
import test from "node:test"

import {
  applyRule,
  createSnapshot,
  HeaderRulesConflictError,
  removeRule,
  upsertRule,
} from "../ui/header-rules.mjs"

function fixtureOptions() {
  return {
    unrelated: { keep: true },
    sites: { first: { baseURL: "https://panel-one.invalid" }, second: { marker: 2 } },
    apiKeyHeaders: { "fixture-api-key": { "X-Key-Header": "old" } },
    modelApiHeaders: {
      apis: { "POST https://one.invalid/v1/responses": { "X-Route": "one" } },
      models: { "shared-model": { "X-Model": "shared" } },
    },
  }
}

test("createSnapshot normalizes only global header rules and ignores site options in its revision", () => {
  const options = fixtureOptions()
  const snapshot = createSnapshot(options)
  assert.deepEqual(snapshot, {
    apiKeyHeaders: { "fixture-api-key": { "x-key-header": "old" } },
    modelApiHeaders: {
      apis: { "POST https://one.invalid/v1/responses": { "x-route": "one" } },
      models: { "shared-model": { "x-model": "shared" } },
    },
    revision: snapshot.revision,
  })

  const onlySiteChanged = { ...options, sites: { first: { changed: true } } }
  assert.equal(createSnapshot(onlySiteChanged).revision, snapshot.revision)
  const changedHeaders = { ...options, apiKeyHeaders: { "fixture-api-key": { "X-Key-Header": "new" } } }
  assert.notEqual(createSnapshot(changedHeaders).revision, snapshot.revision)
})

test("upsertRule adds an API-key header rule and preserves every other option", () => {
  const options = fixtureOptions()
  const snapshot = createSnapshot(options)
  const updated = upsertRule(options, {
    kind: "apiKeys",
    target: "fixture-new-key",
    headers: { "X-Channel": "gold" },
    expectedRevision: snapshot.revision,
  })

  assert.notEqual(updated, options)
  assert.deepEqual(updated.apiKeyHeaders, {
    "fixture-api-key": { "x-key-header": "old" },
    "fixture-new-key": { "x-channel": "gold" },
  })
  assert.deepEqual(updated.modelApiHeaders, options.modelApiHeaders)
  assert.equal(updated.sites, options.sites)
  assert.equal(updated.unrelated, options.unrelated)
  assert.deepEqual(options.apiKeyHeaders, { "fixture-api-key": { "X-Key-Header": "old" } })
})

test("upsertRule edits or renames a rule using previous target", () => {
  const options = fixtureOptions()
  const snapshot = createSnapshot(options)
  const edited = applyRule(options, {
    kind: "models",
    target: "renamed-model",
    previous: "shared-model",
    headers: { "X-Model": "updated", "X-Extra": "one" },
    expectedRevision: snapshot.revision,
  })
  assert.deepEqual(edited.modelApiHeaders.models, {
    "renamed-model": { "x-extra": "one", "x-model": "updated" },
  })
  assert.deepEqual(edited.modelApiHeaders.apis, createSnapshot(options).modelApiHeaders.apis)

  const keyEdit = upsertRule(edited, {
    kind: "apiKeys",
    target: "fixture-api-key-renamed",
    previous: { kind: "apiKeys", target: "fixture-api-key" },
    headers: { "X-Key-Header": "updated" },
    expectedRevision: createSnapshot(edited).revision,
  })
  assert.deepEqual(keyEdit.apiKeyHeaders, { "fixture-api-key-renamed": { "x-key-header": "updated" } })
  assert.deepEqual(keyEdit.modelApiHeaders, edited.modelApiHeaders)
})

test("upsertRule supports API path method normalization and full-URL host scoping", () => {
  const options = fixtureOptions()
  const updated = upsertRule(options, {
    kind: "apis",
    target: "post https://two.invalid/v1/responses",
    headers: { "X-Route": "two" },
    expectedRevision: createSnapshot(options).revision,
  })
  assert.deepEqual(updated.modelApiHeaders.apis, {
    "POST https://one.invalid/v1/responses": { "x-route": "one" },
    "POST https://two.invalid/v1/responses": { "x-route": "two" },
  })
  assert.deepEqual(updated.modelApiHeaders.models, createSnapshot(options).modelApiHeaders.models)
})

test("removeRule deletes only the selected API path and keeps the other rule families", () => {
  const options = fixtureOptions()
  const updated = removeRule(options, {
    kind: "apis",
    target: "POST https://one.invalid/v1/responses",
    expectedRevision: createSnapshot(options).revision,
  })
  assert.deepEqual(updated.modelApiHeaders, { apis: {}, models: createSnapshot(options).modelApiHeaders.models })
  assert.equal(updated.apiKeyHeaders, options.apiKeyHeaders)
  assert.equal(updated.sites, options.sites)
})

test("applyRule rejects stale snapshots when either header rule field changed", () => {
  const original = fixtureOptions()
  const stale = createSnapshot(original)
  const latest = {
    ...original,
    modelApiHeaders: {
      ...original.modelApiHeaders,
      models: { ...original.modelApiHeaders.models, "new-model": { "X-Source": "external" } },
    },
  }
  assert.throws(() => applyRule(latest, {
    kind: "apiKeys",
    target: "fixture-api-key",
    headers: { "X-Key-Header": "stale" },
    expectedRevision: stale.revision,
  }), error => {
    assert.ok(error instanceof HeaderRulesConflictError)
    assert.equal(error.code, "ERR_HEADER_RULES_CONFLICT")
    assert.notEqual(error.actualRevision, error.expectedRevision)
    return true
  })

  const siteOnlyEdit = { ...original, sites: { changed: true } }
  assert.doesNotThrow(() => applyRule(siteOnlyEdit, {
    kind: "apiKeys",
    target: "fixture-api-key",
    headers: { "X-Key-Header": "updated" },
    expectedRevision: stale.revision,
  }))
})

test("a rule can change matching kind without retaining the old rule", () => {
  const options = fixtureOptions()
  const updated = applyRule(options, {
    kind: "models",
    target: "from-key-model",
    previous: { kind: "apiKeys", target: "fixture-api-key" },
    headers: { "X-Key-Header": "moved" },
    expectedRevision: createSnapshot(options).revision,
  })
  assert.deepEqual(updated.apiKeyHeaders, {})
  assert.deepEqual(updated.modelApiHeaders.models, {
    "shared-model": { "x-model": "shared" },
    "from-key-model": { "x-key-header": "moved" },
  })
  assert.equal(updated.sites, options.sites)
})

test("no-op operations preserve raw managed fields and exact API-key targets", () => {
  const options = fixtureOptions()
  options.apiKeyHeaders = '{ " exact fixture key ": { "X-Key": "kept" } }'
  const snapshot = createSnapshot(options)
  const same = applyRule(options, {
    kind: "apiKeys",
    target: " exact fixture key ",
    headers: { "X-Key": "kept" },
    expectedRevision: snapshot.revision,
  })
  assert.equal(same.apiKeyHeaders, options.apiKeyHeaders)
  assert.equal(same.modelApiHeaders, options.modelApiHeaders)
  assert.equal(createSnapshot(same).revision, snapshot.revision)

  const absent = removeRule(options, {
    kind: "models",
    target: "absent-model",
    expectedRevision: snapshot.revision,
  })
  assert.equal(absent.apiKeyHeaders, options.apiKeyHeaders)
  assert.equal(absent.modelApiHeaders, options.modelApiHeaders)
})

test("special object keys remain ordinary rule targets without mutating inputs", () => {
  const options = Object.freeze(fixtureOptions())
  const updated = applyRule(options, {
    kind: "apiKeys",
    target: "__proto__",
    headers: { "X-Target": "ordinary" },
    expectedRevision: createSnapshot(options).revision,
  })
  assert.equal(Object.getPrototypeOf(updated.apiKeyHeaders), Object.prototype)
  assert.equal(Object.hasOwn(updated.apiKeyHeaders, "__proto__"), true)
  assert.deepEqual(updated.apiKeyHeaders.__proto__, { "x-target": "ordinary" })
  assert.equal(Object.hasOwn(options.apiKeyHeaders, "__proto__"), false)
})

test("invalid API keys, targets and HTTP headers are rejected", () => {
  const options = fixtureOptions()
  const expectedRevision = createSnapshot(options).revision
  for (const parameters of [
    { kind: "apiKeys", target: "  ", headers: { "X-Header": "v" } },
    { kind: "apiKeys", target: "key", headers: { "Bad Header": "v" } },
    { kind: "apiKeys", target: "key", headers: { "X-Header": "v\r\nforged: true" } },
    { kind: "apiKeys", target: "key", headers: { Host: "invalid" } },
    { kind: "models", target: " ", headers: { "X-Header": "v" } },
    { kind: "apis", target: "https://user:password@panel.invalid/v1", headers: { "X-Header": "v" } },
    { kind: "apis", target: "/v1/responses?query=1", headers: { "X-Header": "v" } },
    { kind: "unknown", target: "key", headers: { "X-Header": "v" } },
  ]) {
    assert.throws(() => applyRule(options, { ...parameters, expectedRevision }))
  }
})
