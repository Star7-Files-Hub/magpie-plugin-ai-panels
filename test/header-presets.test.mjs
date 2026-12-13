import assert from "node:assert/strict"
import test from "node:test"

import { normalizeRequestHeaders } from "../request-headers.mjs"
import { formatHeaderValue, HEADER_PRESETS, mergeHeaderPreset } from "../ui/header-presets.mjs"

test("every Magpie preset can be used as a rule without losing or duplicating headers", () => {
  assert.deepEqual(HEADER_PRESETS.map(preset => preset.name), [
    "Codex CLI", "Gemini CLI", "OpenCode", "Kilo Code", "Cline", "Roo Code", "Cherry Studio",
  ])
  for (const preset of HEADER_PRESETS) {
    const added = mergeHeaderPreset([["", "", false]], preset)
    assert.deepEqual(mergeHeaderPreset(added, preset), added, preset.name)
    const saved = normalizeRequestHeaders(Object.fromEntries(added))
    assert.equal(Object.keys(saved).length, preset.headers.length, preset.name)
    for (const [name, value] of preset.headers) assert.equal(saved[name.toLowerCase()], value, preset.name)
  }
})

test("merging fills blanks case-insensitively and preserves edits, incomplete rows and expansion state", () => {
  const rows = [
    [" ", "\t", true],
    [" x-TITLE ", "  ", true],
    ["User-Agent", " custom/1.0 ", false],
    ["", "draft value", false],
    ["X-Draft", "", true],
  ]
  const preset = HEADER_PRESETS.find(item => item.name === "Roo Code")
  const merged = mergeHeaderPreset(rows, preset)
  assert.deepEqual(merged, [
    [" x-TITLE ", "Roo Code", true],
    ["User-Agent", " custom/1.0 ", false],
    ["", "draft value", false],
    ["X-Draft", "", true],
    ["HTTP-Referer", "https://github.com/RooVetGit/Roo-Cline", false],
  ])
  merged[1][1] = "edit after merge"
  merged.at(-1)[1] = "another edit"
  assert.equal(rows[1][1], "  ")
  assert.equal(rows[2][1], " custom/1.0 ")
  assert.equal(preset.headers[0][1], "https://github.com/RooVetGit/Roo-Cline")
})

test("expanding and collapsing nested JSON produces readable drafts and single-line header values", () => {
  const compact = '[{"route":"a\\nb"}]'
  const expanded = formatHeaderValue(`  ${compact} `, true)
  assert.equal(expanded, '[\n  {\n    "route": "a\\nb"\n  }\n]')
  assert.equal(formatHeaderValue(expanded, false), compact)
  assert.equal(formatHeaderValue('{\n  "stream": true\n}', false), '{"stream":true}')
})

test("JSON editing leaves literal values, scalars and invalid drafts untouched", () => {
  for (const value of ["", "2.0", ' "quoted" ', " custom/1.0 ", "[partial", '{\n "route": ']) {
    assert.equal(formatHeaderValue(value, true), value)
    assert.equal(formatHeaderValue(value, false), value)
  }
})
