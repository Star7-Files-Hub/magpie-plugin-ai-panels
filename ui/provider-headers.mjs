import {
  applyRule,
  createSnapshot,
  removeRule,
} from "./header-rules.mjs"
import { formatHeaderValue, HEADER_PRESETS, mergeHeaderPreset } from "./header-presets.mjs"
import { recentModelIds, targetChoices } from "./target-choices.mjs"
import { createTargetPicker } from "./target-picker.mjs"

const byId = id => document.getElementById(id)
const ui = {
  panel: byId("header-panel"),
  kind: byId("rule-kind"),
  hint: byId("scope-hint"),
  target: byId("rule-target"),
  targetChoice: byId("rule-target-choice"),
  methodField: byId("method-field"),
  method: byId("rule-method"),
  rows: byId("header-rows"),
  stage: byId("stage-rule"),
  cancelEdit: byId("cancel-edit"),
  rules: byId("rules"),
  status: byId("status"),
  changes: byId("change-count"),
  save: byId("save"),
  saveHint: byId("save-hint"),
  discard: byId("discard"),
  reload: byId("reload"),
  addHeader: byId("add-header"),
  presets: byId("header-presets"),
  menu: byId("preset-menu"),
}

const labels = {
  apiKeys: { kind: "API 密钥", target: "API 密钥", placeholder: "输入 API 密钥", hint: "仅匹配使用此密钥的请求。" },
  models: { kind: "模型 ID", target: "自定义模型 ID", placeholder: "输入完整模型 ID", hint: "所有站点共用，按完整模型 ID 匹配。" },
  apis: { kind: "API 路径", target: "自定义 API 路径或完整 URL", placeholder: "输入路径或完整 URL", hint: "通用路径适用于所有站点。选择完整 URL 可限定站点。" },
}

const showTarget = createTargetPicker(ui.targetChoice, ui.target)
let recentModels = []
let workingOptions = {}
let originalRevision = ""
let pending = []
let editing = null
let editorTouched = false
let busy = false

function setStatus(message, isError = false) {
  ui.status.textContent = message
  ui.status.classList.toggle("error", isError)
  ui.reload.hidden = !isError && (editorTouched || pending.length > 0)
}

function button(text, className, action, title = "") {
  const element = document.createElement("button")
  element.type = "button"
  element.textContent = text
  if (className) element.className = className
  if (title) {
    element.title = title
    element.setAttribute("aria-label", title)
  }
  element.addEventListener("click", action)
  return element
}

function markEditorTouched() {
  editorTouched = true
  setStatus("")
  updatePendingState()
}

function headerControl(placeholder, value, multiline = false) {
  const input = document.createElement(multiline ? "textarea" : "input")
  input.autocomplete = "off"
  input.spellcheck = false
  input.placeholder = placeholder
  input.setAttribute("aria-label", placeholder)
  input.value = value
  if (multiline) {
    input.className = "json"
    input.wrap = "off"
    input.rows = Math.min(16, Math.max(4, value.split("\n").length))
    input.addEventListener("input", () => validateExpanded(input))
    validateExpanded(input)
  }
  return input
}

function validateExpanded(input) {
  const value = input.value
  let message = ""
  if (/^\s*[\[{]/.test(value)) {
    try { JSON.parse(value) } catch { message = "JSON 格式有误，请修正后再折叠或保存。" }
  } else if (/[\r\n]/.test(value)) {
    message = "普通请求头值不能换行。请填写单行文本或 JSON 对象、数组。"
  }
  input.setAttribute("aria-invalid", String(Boolean(message)))
  return message
}

function compactValue(input) {
  if (input instanceof HTMLTextAreaElement) {
    const message = validateExpanded(input)
    if (message) {
      input.focus()
      throw new TypeError(message)
    }
  }
  return formatHeaderValue(input.value, false)
}

function addHeader(name = "", value = "", expanded = false) {
  const row = document.createElement("div")
  const nameInput = headerControl("请求头名称", name)
  const side = document.createElement("div")
  side.className = "side"
  let valueInput
  const toggle = button("{ }", "toggle-json", () => {
    try {
      const next = expanded ? compactValue(valueInput) : formatHeaderValue(valueInput.value, true)
      expanded = !expanded
      renderValue(next)
      valueInput.focus()
    } catch (error) {
      setStatus(error.message, true)
    }
  })
  const remove = button("×", "danger remove-header", () => {
    const adjacent = row.nextElementSibling || row.previousElementSibling
    const hadInput = nameInput.value || valueInput.value
    row.remove()
    if (hadInput) markEditorTouched()
    const focusTarget = adjacent?.querySelector("input") || ui.addHeader
    focusTarget.focus()
  }, "移除请求头")
  side.append(toggle, remove)

  function renderValue(next) {
    row.className = expanded ? "header-row col" : "header-row"
    toggle.title = expanded ? "折叠为单行" : "编辑 JSON"
    toggle.setAttribute("aria-label", toggle.title)
    toggle.setAttribute("aria-expanded", String(expanded))
    valueInput = headerControl("值", next, expanded)
    if (expanded) {
      const head = document.createElement("div")
      head.className = "hhead"
      head.append(nameInput, side)
      row.replaceChildren(head, valueInput)
    } else {
      row.replaceChildren(nameInput, valueInput, side)
    }
  }
  renderValue(value)
  ui.rows.append(row)
  return nameInput
}

function readHeaders() {
  const headers = Object.create(null)
  for (const row of ui.rows.children) {
    const [nameInput, valueInput] = row.querySelectorAll("input, textarea")
    const name = nameInput.value.trim()
    const value = compactValue(valueInput)
    if (!name) {
      if (!value.trim()) continue
      throw new TypeError("请求头名称不能为空。")
    }
    if (Object.keys(headers).some(existing => existing.toLowerCase() === name.toLowerCase())) {
      throw new TypeError("同一规则中不能添加重复的请求头名称。")
    }
    headers[name] = value
  }
  if (!Object.keys(headers).length) throw new TypeError("请至少添加一个请求头。")
  return headers
}

function closePresets(restoreFocus = false) {
  if (ui.menu.hidden) return
  ui.menu.hidden = true
  ui.presets.setAttribute("aria-expanded", "false")
  ui.panel.style.removeProperty("min-height")
  if (restoreFocus) ui.presets.focus()
}

function openPresets(last = false) {
  ui.menu.hidden = false
  ui.presets.setAttribute("aria-expanded", "true")
  // The host sizes the frame from the document, excluding absolute popovers.
  const bottom = ui.menu.getBoundingClientRect().bottom - ui.panel.getBoundingClientRect().top
  ui.panel.style.minHeight = `${Math.ceil(bottom) + 10}px`
  const item = last ? ui.menu.lastElementChild : ui.menu.firstElementChild
  item.focus({ preventScroll: true })
}

function applyPreset(preset) {
  const rows = Array.from(ui.rows.children, row => {
    const [name, value] = row.querySelectorAll("input, textarea")
    return [name.value, value.value, value instanceof HTMLTextAreaElement]
  })
  const next = mergeHeaderPreset(rows, preset)
  closePresets(true)
  if (JSON.stringify(next) === JSON.stringify(rows)) return
  ui.rows.replaceChildren()
  for (const row of next) addHeader(...row)
  markEditorTouched()
}

function initPresets() {
  for (const preset of HEADER_PRESETS) {
    const item = button(preset.name, "", () => applyPreset(preset))
    item.setAttribute("role", "menuitem")
    item.tabIndex = -1
    ui.menu.append(item)
  }
  ui.presets.addEventListener("click", () => ui.menu.hidden ? openPresets() : closePresets(true))
  ui.presets.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return
    event.preventDefault()
    openPresets(event.key === "ArrowUp")
  })
  ui.menu.addEventListener("keydown", event => {
    if (event.key === "Tab") return closePresets(true)
    if (event.key === "Escape") {
      event.preventDefault()
      return closePresets(true)
    }
    const items = Array.from(ui.menu.children)
    const index = items.indexOf(event.target)
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key]
    if (next == null) return
    event.preventDefault()
    items[(next + items.length) % items.length].focus()
  })
  const dismiss = event => {
    if (!ui.presets.parentElement.contains(event.target)) closePresets()
  }
  document.addEventListener("pointerdown", dismiss)
  document.addEventListener("focusin", dismiss)
  window.addEventListener("blur", () => closePresets())
}

function readTarget() {
  const kind = ui.kind.value
  const target = ui.target.value
  if (kind === "apis") {
    const method = ui.method.value.trim()
    return method ? `${method} ${target.trim()}` : target
  }
  if (kind === "apiKeys") return target
  return target.trim()
}

function updateTargetFields(target = "") {
  const kind = ui.kind.value
  const selected = labels[kind]
  const choices = kind === "apiKeys" ? [] : targetChoices(workingOptions, magpie.context?.provider?.id, recentModels)[kind]
  showTarget(kind, choices, target)
  ui.target.setAttribute("aria-label", selected.target)
  ui.hint.textContent = selected.hint
  ui.target.placeholder = selected.placeholder
  ui.methodField.hidden = kind !== "apis"
  if (kind !== "apis") ui.method.value = ""
}

function updatePendingState() {
  const changeCount = pending.length + Number(editorTouched)
  const dirty = changeCount > 0
  ui.changes.hidden = !dirty
  ui.changes.textContent = dirty ? `${changeCount} 项待保存` : ""
  ui.stage.hidden = !editorTouched
  ui.discard.hidden = !pending.length
  ui.reload.hidden = dirty && !ui.status.classList.contains("error")
  ui.saveHint.hidden = !dirty
  ui.cancelEdit.hidden = !(editing || editorTouched)
  ui.panel.setAttribute("aria-busy", String(busy))
  for (const control of ui.panel.querySelectorAll("button, input, select, textarea")) {
    control.disabled = busy || (control === ui.save && !dirty) || (control === ui.discard && !dirty)
  }
}

function maskSecret(value) {
  const chars = Array.from(value)
  if (chars.length <= 4) return "••••"
  const left = chars.length <= 12 ? 2 : 5
  const right = chars.length <= 12 ? 2 : 3
  return `${chars.slice(0, left).join("")}••••${chars.slice(-right).join("")}`
}

function apiRuleParts(rule) {
  const match = /^([^\s]+)\s+(.+)$/.exec(rule)
  return match ? { method: match[1], target: match[2] } : { method: "", target: rule }
}

function renderRules() {
  ui.rules.replaceChildren()
  const snapshot = createSnapshot(workingOptions)
  const entries = [
    ...Object.entries(snapshot.apiKeyHeaders).map(([target, headers]) => ({ kind: "apiKeys", target, headers })),
    ...Object.entries(snapshot.modelApiHeaders.models).map(([target, headers]) => ({ kind: "models", target, headers })),
    ...Object.entries(snapshot.modelApiHeaders.apis).map(([target, headers]) => ({ kind: "apis", target, headers })),
  ]

  ui.rules.parentElement.hidden = !entries.length

  for (const item of entries) {
    const row = document.createElement("article")
    row.className = "rule"

    const title = document.createElement("div")
    title.className = "rule-title"
    const kind = document.createElement("span")
    kind.className = "rule-kind"
    kind.textContent = labels[item.kind].kind
    const target = document.createElement("span")
    target.textContent = item.kind === "apiKeys" ? maskSecret(item.target) : item.target
    title.append(kind, target)

    const headerList = document.createElement("div")
    headerList.className = "rule-headers"
    for (const [name, value] of Object.entries(item.headers)) {
      const line = document.createElement("div")
      line.className = "rule-header"
      line.textContent = `${name}: ${value}`
      headerList.append(line)
    }

    const actions = document.createElement("div")
    actions.className = "rule-actions"
    actions.append(
      button("编辑", "secondary", () => beginEdit(item)),
      button("删除", "danger", () => stageRemove(item)),
    )
    row.append(title, headerList, actions)
    ui.rules.append(row)
  }
}

function applyDraftOperation(operation) {
  const revision = createSnapshot(workingOptions).revision
  workingOptions = operation.remove
    ? removeRule(workingOptions, { ...operation, expectedRevision: revision })
    : applyRule(workingOptions, { ...operation, expectedRevision: revision })
  pending.push(operation)
  renderRules()
  updatePendingState()
}

function resetEditor({ preserveKind = false } = {}) {
  const kind = ui.kind.value
  editing = null
  editorTouched = false
  ui.kind.value = preserveKind ? kind : "apiKeys"
  ui.method.value = ""
  ui.rows.replaceChildren()
  addHeader()
  ui.stage.textContent = "暂存并继续添加"
  ui.cancelEdit.hidden = true
  updateTargetFields()
  updatePendingState()
}

function beginEdit(item) {
  if (editorTouched) {
    setStatus("当前规则有未保存的输入。请先保存、暂存后继续，或取消当前编辑，再切换到其他规则。", true)
    return
  }
  editing = { kind: item.kind, target: item.target }
  ui.kind.value = item.kind
  const parsed = item.kind === "apis" ? apiRuleParts(item.target) : { target: item.target, method: "" }
  updateTargetFields(parsed.target)
  ui.method.value = parsed.method
  ui.rows.replaceChildren()
  for (const [name, value] of Object.entries(item.headers)) addHeader(name, value)
  editorTouched = false
  ui.stage.textContent = "暂存修改"
  updatePendingState()
  const field = ui.target.hidden ? ui.targetChoice : ui.target
  field.focus()
}

function cancelCurrentEdit() {
  resetEditor({ preserveKind: true })
  setStatus(pending.length ? "已取消当前编辑，暂存的规则仍保留。" : "")
}

function readEditorOperation() {
  const kind = ui.kind.value
  return {
    kind,
    target: readTarget(),
    headers: readHeaders(),
    ...(editing ? { previous: editing } : {}),
  }
}

function stageCurrentRule() {
  try {
    const operation = readEditorOperation()
    applyDraftOperation(operation)
    resetEditor({ preserveKind: true })
    setStatus("规则已暂存；可以继续添加其他规则，或直接保存所有更改。")
  } catch (error) {
    setStatus(String(error?.message ?? error), true)
  }
}

function stageRemove(item) {
  try {
    applyDraftOperation({ kind: item.kind, target: item.target, remove: true })
    if (editing?.kind === item.kind && editing.target === item.target) resetEditor()
    setStatus("删除已暂存；点“保存”后才会写入插件配置。")
  } catch (error) {
    setStatus(String(error?.message ?? error), true)
  }
}

function unwrapOptions(value) {
  if (value == null) return {}
  if (typeof value !== "object" || Array.isArray(value)) throw new TypeError("Magpie 返回的插件 options 格式无效。")
  return value
}

async function loadOptions(message = "") {
  busy = true
  updatePendingState()
  setStatus("正在读取插件配置…")
  try {
    const options = unwrapOptions(await magpie.options.get())
    workingOptions = options
    originalRevision = createSnapshot(options).revision
    pending = []
    renderRules()
    resetEditor()
    setStatus(message)
  } catch (error) {
    setStatus(String(error?.message ?? error), true)
  } finally {
    busy = false
    updatePendingState()
  }
}

async function saveChanges() {
  if (busy) return
  let operations
  try {
    operations = [...pending]
    if (editorTouched) operations.push(readEditorOperation())
    if (!operations.length) return
  } catch (error) {
    setStatus(String(error?.message ?? error), true)
    return
  }

  busy = true
  updatePendingState()
  setStatus("正在保存；Magpie 会重载共享插件宿主…")
  try {
    const latestOptions = unwrapOptions(await magpie.options.get())
    const latestRevision = createSnapshot(latestOptions).revision
    if (latestRevision !== originalRevision) {
      throw new Error("请求头规则已在其他位置修改。请先重新载入，再重新应用你的修改。")
    }

    let nextOptions = latestOptions
    for (const operation of operations) {
      const expectedRevision = createSnapshot(nextOptions).revision
      nextOptions = operation.remove
        ? removeRule(nextOptions, { ...operation, expectedRevision })
        : applyRule(nextOptions, { ...operation, expectedRevision })
    }

    const saved = unwrapOptions(await magpie.options.set(nextOptions))
    workingOptions = saved
    originalRevision = createSnapshot(saved).revision
    pending = []
    editing = null
    editorTouched = false
    renderRules()
    resetEditor()
    setStatus("请求头规则已保存。")
  } catch (error) {
    setStatus(String(error?.message ?? error), true)
  } finally {
    busy = false
    updatePendingState()
  }
}

async function start() {
  initPresets()
  busy = true
  updatePendingState()
  await magpie.ready
  recentModelIds(magpie).then(ids => {
    recentModels = ids
    if (ids.length && ui.kind.value === "models" && ui.target.hidden) updateTargetFields(ui.target.value)
  })
  await loadOptions()
}

ui.kind.addEventListener("change", () => {
  updateTargetFields()
  if (editing) markEditorTouched()
})
ui.targetChoice.addEventListener("change", markEditorTouched)
ui.target.addEventListener("input", markEditorTouched)
ui.method.addEventListener("input", markEditorTouched)
ui.rows.addEventListener("input", markEditorTouched)
ui.addHeader.addEventListener("click", () => addHeader().focus())
ui.stage.addEventListener("click", stageCurrentRule)
ui.cancelEdit.addEventListener("click", cancelCurrentEdit)
ui.reload.addEventListener("click", () => loadOptions("已重新载入插件配置，未保存的更改已放弃。"))
ui.discard.addEventListener("click", () => loadOptions("已放弃未保存的更改。"))
ui.save.addEventListener("click", saveChanges)

start().catch(error => setStatus(String(error?.message ?? error), true))
