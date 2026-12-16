import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

import { createRequestHeadersEditor } from "../scripts/request-headers-editor.mjs"

async function createFixture({ apiKeyHeaders = { "fixture-key": { "X-Key-Header": "keep" } }, packageName = "magpie-plugin-ai-panels", pluginSpec } = {}) {
  const root = await mkdtemp(join(os.tmpdir(), "magpie-request-header-editor-"))
  const pluginDir = join(root, "plugin package")
  await mkdir(pluginDir)
  await writeFile(join(pluginDir, "package.json"), JSON.stringify({ name: packageName }))

  const document = {
    preferences: { theme: "dark" },
    plugins: [
      { spec: "github:postdare/magpie-plugin-xingchi", off: true, options: { ignored: true } },
      {
        spec: pluginSpec ?? pathToFileURL(pluginDir).href,
        off: false,
        options: {
          apiKeyHeaders,
          sites: { qingxiang: { baseURL: "https://panel.invalid" } },
          modelApiHeaders: { apis: {}, models: {} },
          customOption: { keep: 42 },
        },
      },
      { spec: "other-plugin", options: { modelApiHeaders: { leave: true } } },
    ],
  }
  const configPath = join(root, "plugins.json")
  const original = `${JSON.stringify(document, null, 2)}\n`
  await writeFile(configPath, original)
  return { root, pluginDir, configPath, document, original }
}

async function withEditor(configPath, run, options = {}) {
  const editor = await createRequestHeadersEditor({ configPath, idleTimeoutMs: 30_000, ...options })
  try {
    const pageResponse = await fetch(editor.url)
    assert.equal(pageResponse.status, 200)
    const page = await pageResponse.text()
    const script = page.match(/<script>([\s\S]*?)<\/script>/)?.[1]
    assert.ok(script, "editor page has its inline script")
    assert.doesNotThrow(() => new Function(script), "editor inline JavaScript parses")

    const sessionUrl = new URL(editor.url)
    const token = sessionUrl.searchParams.get("token")
    const call = async (path, body) => {
      const response = await fetch(new URL(path, editor.url), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "x-session-token": token,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { response, value: await response.json() }
    }
    await run({ call, editor })
  } finally {
    await editor.close()
  }
}

test("editor accepts the legacy local package name and leaves its registration unchanged", async () => {
  const fixture = await createFixture({ packageName: "magpie-plugin-xingchi" })
  try {
    await withEditor(fixture.configPath, async ({ call }) => {
      const initial = await call("/api/state")
      assert.equal(initial.response.status, 200)
      const saved = await call("/api/save", {
        revision: initial.value.revision,
        modelApiHeaders: { models: { "legacy-model": { "X-Legacy": "kept" } } },
      })
      assert.equal(saved.response.status, 200)
      const expected = structuredClone(fixture.document)
      expected.plugins[1].options.modelApiHeaders = saved.value.modelApiHeaders
      assert.deepEqual(JSON.parse(await readFile(fixture.configPath, "utf8")), expected)
      assert.equal(await readFile(join(fixture.root, saved.value.backup), "utf8"), fixture.original)
    })
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test("editor recognizes only the approved GitHub repository specs, including pinned references", async () => {
  for (const pluginSpec of [
    "github:Star7-Files-Hub/magpie-plugin-ai-panels",
    "github:Star7-Files-Hub/magpie-plugin-ai-panels#v0.6.8",
    "Star7-Files-Hub/magpie-plugin-ai-panels#main",
    "https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels",
    "git+https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels.git#v0.6.8",
    "git+ssh://git@github.com/Star7-Files-Hub/magpie-plugin-ai-panels.git#main",
    "github:2228293026/magpie-plugin-xingchi#main",
    "https://github.com/postdare/magpie-plugin-xingchi.git#main",
    "magpie-plugin-ai-panels@0.6.8",
    "magpie-plugin-xingchi@0.6.7",
  ]) {
    const fixture = await createFixture({ pluginSpec })
    try {
      await withEditor(fixture.configPath, async ({ call }) => {
        const initial = await call("/api/state")
        assert.equal(initial.response.status, 200, pluginSpec)
        const saved = await call("/api/save", {
          revision: initial.value.revision,
          modelApiHeaders: { apis: { "POST /api/v1/responses": { "X-Remote": "changed" } } },
        })
        assert.equal(saved.response.status, 200, pluginSpec)
        const expected = structuredClone(fixture.document)
        expected.plugins[1].options.modelApiHeaders = saved.value.modelApiHeaders
        assert.deepEqual(JSON.parse(await readFile(fixture.configPath, "utf8")), expected)
        assert.equal(await readFile(join(fixture.root, saved.value.backup), "utf8"), fixture.original)
      })
    } finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test("editor rejects unapproved owners, lookalike hosts, nested paths and credentialed GitHub URLs", async () => {
  for (const pluginSpec of [
    "github:unrelated-owner/magpie-plugin-ai-panels",
    "github:Star7-Files-Hub/magpie-plugin-xingchi",
    "github:2228293026/magpie-plugin-ai-panels",
    "git+https://github.com/unrelated-owner/magpie-plugin-ai-panels.git#main",
    "https://github.com.unrelated.example/Star7-Files-Hub/magpie-plugin-ai-panels",
    "https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels/tree/main",
    "https://github.com/Star7-Files-Hub/unrelated/../magpie-plugin-ai-panels",
    "https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels?source=another",
    "git+https://fixture-secret@github.com/Star7-Files-Hub/magpie-plugin-ai-panels.git",
    "github:Star7-Files-Hub/magpie-plugin-ai-panels-extra",
  ]) {
    const fixture = await createFixture({ pluginSpec })
    try {
      await assert.rejects(createRequestHeadersEditor({ configPath: fixture.configPath }), /没有找到已启用/)
      await assert.rejects(createRequestHeadersEditor({ configPath: fixture.configPath, pluginSpec }), /名称或 GitHub 来源不匹配/)
      assert.equal(await readFile(fixture.configPath, "utf8"), fixture.original)
    } finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test("two enabled registrations require an exact plugin spec, including the pinned reference", async () => {
  const firstSpec = "github:Star7-Files-Hub/magpie-plugin-ai-panels#main"
  const secondSpec = "github:Star7-Files-Hub/magpie-plugin-ai-panels#v0.6.8"
  const fixture = await createFixture({ pluginSpec: firstSpec })
  try {
    fixture.document.plugins.push({ spec: secondSpec, options: { marker: "only-selected", modelApiHeaders: {} } })
    const original = JSON.stringify(fixture.document)
    await writeFile(fixture.configPath, original)
    await assert.rejects(createRequestHeadersEditor({ configPath: fixture.configPath }), /--plugin-spec/)
    await assert.rejects(createRequestHeadersEditor({ configPath: fixture.configPath, pluginSpec: "github:Star7-Files-Hub/magpie-plugin-ai-panels" }), /没有找到已启用/)
    await withEditor(fixture.configPath, async ({ call }) => {
      const initial = await call("/api/state")
      const saved = await call("/api/save", {
        revision: initial.value.revision,
        modelApiHeaders: { models: { "selected-model": { "X-Selected": "yes" } } },
      })
      assert.equal(saved.response.status, 200)
      const expected = structuredClone(fixture.document)
      expected.plugins.at(-1).options.modelApiHeaders = saved.value.modelApiHeaders
      assert.deepEqual(JSON.parse(await readFile(fixture.configPath, "utf8")), expected)
      assert.equal(await readFile(join(fixture.root, saved.value.backup), "utf8"), original)
    }, { pluginSpec: secondSpec })
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test("new and legacy local registrations are ambiguous until one exact entry is chosen or disabled", async () => {
  const fixture = await createFixture()
  try {
    const legacy = join(fixture.root, "legacy package")
    await mkdir(legacy)
    await writeFile(join(legacy, "package.json"), JSON.stringify({ name: "magpie-plugin-xingchi" }))
    fixture.document.plugins.push({ spec: pathToFileURL(legacy).href, options: { modelApiHeaders: {} } })
    await writeFile(fixture.configPath, JSON.stringify(fixture.document))
    await assert.rejects(createRequestHeadersEditor({ configPath: fixture.configPath }), /--plugin-spec/)
    await withEditor(fixture.configPath, async ({ call }) => {
      assert.equal((await call("/api/state")).response.status, 200)
    }, { pluginSpec: fixture.document.plugins[1].spec })
    fixture.document.plugins.at(-1).off = true
    await writeFile(fixture.configPath, JSON.stringify(fixture.document))
    await withEditor(fixture.configPath, async ({ call }) => {
      assert.equal((await call("/api/state")).response.status, 200)
    })
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test("a registration changed elsewhere invalidates saves even when its previous headers match", async () => {
  const fixture = await createFixture({ pluginSpec: "github:Star7-Files-Hub/magpie-plugin-ai-panels#main" })
  try {
    await withEditor(fixture.configPath, async ({ call }) => {
      const initial = await call("/api/state")
      fixture.document.plugins[1].spec = "github:postdare/magpie-plugin-xingchi#main"
      const current = JSON.stringify(fixture.document)
      await writeFile(fixture.configPath, current)
      const stale = await call("/api/save", {
        revision: initial.value.revision,
        modelApiHeaders: { models: { "fixture-model": { "X-Change": "stale" } } },
      })
      assert.equal(stale.response.status, 409)
      assert.equal(await readFile(fixture.configPath, "utf8"), current)
      assert.equal((await readdir(fixture.root)).some(name => name.endsWith(".bak")), false)
    })
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test("local editor updates only modelApiHeaders and retains backup and unrelated settings", async () => {
  const fixture = await createFixture()
  try {
    await withEditor(fixture.configPath, async ({ call }) => {
      const state = await call("/api/state")
      assert.equal(state.response.status, 200)
      assert.deepEqual(state.value.apiKeyHeaders, { "fixture-key": { "x-key-header": "keep" } })
      assert.deepEqual(state.value.modelApiHeaders, { apis: {}, models: {} })
      assert.ok(state.value.choices.models.some(group => group.values.includes("gpt-6")))
      assert.ok(state.value.choices.apis.some(group => group.values.includes("/v1/responses")))
      assert.doesNotMatch(JSON.stringify(state.value.choices), /fixture-key/)

      const saved = await call("/api/save", {
        revision: state.value.revision,
        modelApiHeaders: {
          apis: { "POST /v1/responses": { "X-Panel": "fixture" } },
          models: { "fixture-model": { "X-Model": "fixture" } },
        },
      })
      assert.equal(saved.response.status, 200)
      assert.deepEqual(saved.value.apiKeyHeaders, state.value.apiKeyHeaders)
      assert.ok(saved.value.choices.models.some(group => group.values.includes("fixture-model")))
      assert.match(saved.value.backup, /^plugins\.json\.model-api-headers-.*\.bak$/)

      const actual = JSON.parse(await readFile(fixture.configPath, "utf8"))
      const expected = structuredClone(fixture.document)
      expected.plugins[1].options.modelApiHeaders = saved.value.modelApiHeaders
      assert.deepEqual(actual, expected)

      const backup = await readFile(join(fixture.root, saved.value.backup), "utf8")
      assert.equal(backup, fixture.original)
    })
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test("editor creates, edits, renames and deletes API-key rules while retaining model and API rules", async () => {
  const fixture = await createFixture()
  try {
    await withEditor(fixture.configPath, async ({ call }) => {
      const initial = await call("/api/state")
      const created = await call("/api/save", {
        revision: initial.value.revision,
        apiKeyHeaders: {
          ...initial.value.apiKeyHeaders,
          "fixture-key-new": { "X-Key-Scope": "created" },
        },
        modelApiHeaders: {
          apis: { "POST /v1/responses": { "X-Path-Scope": "fixture" } },
          models: { "fixture-model": { "X-Model-Scope": "fixture" } },
        },
      })
      assert.equal(created.response.status, 200)
      assert.notEqual(created.value.revision, initial.value.revision)
      assert.deepEqual(created.value.apiKeyHeaders["fixture-key-new"], { "x-key-scope": "created" })

      const edited = await call("/api/save", {
        revision: created.value.revision,
        apiKeyHeaders: {
          ...initial.value.apiKeyHeaders,
          "fixture-key-renamed": { "X-Key-Scope": "edited", "X-Extra": "added" },
        },
      })
      assert.equal(edited.response.status, 200)
      assert.notEqual(edited.value.revision, created.value.revision)
      assert.equal(Object.hasOwn(edited.value.apiKeyHeaders, "fixture-key-new"), false)
      assert.deepEqual(edited.value.apiKeyHeaders["fixture-key-renamed"], { "x-extra": "added", "x-key-scope": "edited" })
      assert.deepEqual(edited.value.modelApiHeaders, created.value.modelApiHeaders)

      const deleted = await call("/api/save", {
        revision: edited.value.revision,
        apiKeyHeaders: initial.value.apiKeyHeaders,
      })
      assert.equal(deleted.response.status, 200)
      assert.deepEqual(deleted.value.apiKeyHeaders, initial.value.apiKeyHeaders)
      assert.deepEqual(deleted.value.modelApiHeaders, created.value.modelApiHeaders)

      const current = await call("/api/state")
      assert.equal(current.value.revision, deleted.value.revision)
      assert.deepEqual(current.value.apiKeyHeaders, deleted.value.apiKeyHeaders)
      assert.deepEqual(current.value.modelApiHeaders, created.value.modelApiHeaders)

      const actual = JSON.parse(await readFile(fixture.configPath, "utf8"))
      const expected = structuredClone(fixture.document)
      expected.plugins[1].options.apiKeyHeaders = deleted.value.apiKeyHeaders
      expected.plugins[1].options.modelApiHeaders = created.value.modelApiHeaders
      assert.deepEqual(actual, expected)
      assert.equal((await readdir(fixture.root)).filter(name => name.endsWith(".bak")).length, 3)
    })
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test("legacy model-only saves preserve the raw API-key configuration structure", async () => {
  const rawKeyHeaders = '{ " fixture-key ": { "X-Key-Header": "keep" } }'
  const fixture = await createFixture({ apiKeyHeaders: rawKeyHeaders })
  try {
    await withEditor(fixture.configPath, async ({ call }) => {
      const initial = await call("/api/state")
      assert.deepEqual(initial.value.apiKeyHeaders, { " fixture-key ": { "x-key-header": "keep" } })
      const saved = await call("/api/save", {
        revision: initial.value.revision,
        modelApiHeaders: { apis: {}, models: { "fixture-model": { "X-Model": "changed" } } },
      })
      assert.equal(saved.response.status, 200)
      const actual = JSON.parse(await readFile(fixture.configPath, "utf8"))
      assert.equal(actual.plugins[1].options.apiKeyHeaders, rawKeyHeaders)
      assert.deepEqual(saved.value.apiKeyHeaders, initial.value.apiKeyHeaders)

      const unchanged = await call("/api/save", {
        revision: saved.value.revision,
        modelApiHeaders: saved.value.modelApiHeaders,
        apiKeyHeaders: saved.value.apiKeyHeaders,
      })
      assert.equal(unchanged.response.status, 200)
      assert.equal(unchanged.value.unchanged, true)
      assert.deepEqual(unchanged.value.choices, saved.value.choices)
      assert.equal(unchanged.value.revision, saved.value.revision)
      assert.equal(JSON.parse(await readFile(fixture.configPath, "utf8")).plugins[1].options.apiKeyHeaders, rawKeyHeaders)
    })
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test("API-key changes made elsewhere invalidate model-only saves", async () => {
  const fixture = await createFixture()
  try {
    await withEditor(fixture.configPath, async ({ call }) => {
      const initial = await call("/api/state")
      const changedElsewhere = structuredClone(fixture.document)
      changedElsewhere.plugins[1].options.apiKeyHeaders["another-key"] = { "X-External": "current" }
      const changedRaw = JSON.stringify(changedElsewhere, null, 2)
      await writeFile(fixture.configPath, changedRaw)

      const conflict = await call("/api/save", {
        revision: initial.value.revision,
        modelApiHeaders: { apis: {}, models: { "fixture-model": { "X-Model": "stale" } } },
      })
      assert.equal(conflict.response.status, 409)
      assert.equal(await readFile(fixture.configPath, "utf8"), changedRaw)
      assert.equal((await readdir(fixture.root)).some(name => name.endsWith(".bak")), false)
    })
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test("editor rejects blank API keys and invalid API-key headers without writing", async () => {
  const fixture = await createFixture()
  try {
    await withEditor(fixture.configPath, async ({ call }) => {
      const initial = await call("/api/state")
      for (const apiKeyHeaders of [
        { " ": { "X-Header": "invalid-key" } },
        { "fixture-key": { "Bad Header": "invalid-name" } },
        { "fixture-key": { "X-Header": "invalid\r\nvalue" } },
        { "fixture-key": { Host: "reserved.invalid" } },
        [],
      ]) {
        const invalid = await call("/api/save", { revision: initial.value.revision, apiKeyHeaders })
        assert.equal(invalid.response.status, 400)
      }
      assert.equal(await readFile(fixture.configPath, "utf8"), fixture.original)
      assert.equal((await readdir(fixture.root)).some(name => name.endsWith(".bak")), false)
    })
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test("editor rejects stale revisions and invalid request header names without writing", async () => {
  const fixture = await createFixture()
  try {
    await withEditor(fixture.configPath, async ({ call }) => {
      const state = await call("/api/state")
      assert.equal(state.response.status, 200)

      const changedElsewhere = structuredClone(fixture.document)
      changedElsewhere.preferences.theme = "light"
      changedElsewhere.plugins[1].options.modelApiHeaders.models["other-model"] = { "X-Other": "current" }
      await writeFile(fixture.configPath, JSON.stringify(changedElsewhere, null, 2))

      const conflict = await call("/api/save", {
        revision: state.value.revision,
        modelApiHeaders: { apis: {}, models: {} },
      })
      assert.equal(conflict.response.status, 409)
      assert.equal(conflict.value.error, "配置已被其他进程修改，请重新载入。")

      const invalid = await call("/api/save", {
        revision: state.value.revision,
        modelApiHeaders: { apis: {}, models: { "fixture-model": { "Bad Header": "x" } } },
      })
      assert.equal(invalid.response.status, 400)
      assert.deepEqual(JSON.parse(await readFile(fixture.configPath, "utf8")), changedElsewhere)
      assert.equal((await readdir(fixture.root)).some(name => name.endsWith(".bak")), false)
    })
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test("editor refuses to bind beyond loopback", async () => {
  await assert.rejects(
    createRequestHeadersEditor({ host: "0.0.0.0" }),
    /只能绑定到 127\.0\.0\.1/,
  )
})
