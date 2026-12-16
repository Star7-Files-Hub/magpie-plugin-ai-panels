import { createHash, randomBytes } from "node:crypto"
import { spawn } from "node:child_process"
import { copyFile, chmod, readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { normalizeApiKeyHeaders, normalizeModelApiHeaders } from "../request-headers.mjs"
import { targetChoices } from "../ui/target-choices.mjs"
import { createTargetPicker } from "../ui/target-picker.mjs"
import { identifyPluginSpec, isPluginEntryEnabled, PLUGIN_PACKAGE_NAME } from "./plugin-identity.mjs"

export { PLUGIN_PACKAGE_NAME }
export const DEFAULT_CONFIG_PATH = join(homedir(), ".config", "magpie", "plugins.json")
export const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000
const MAX_BODY_BYTES = 96 * 1024

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

function revisionOf(value) {
  return createHash("sha256").update(stableJson(value ?? null)).digest("hex")
}

function headersRevision(options, spec) {
  return revisionOf({ spec, apiKeyHeaders: options.apiKeyHeaders ?? null, modelApiHeaders: options.modelApiHeaders ?? null })
}

async function findPluginIndex(config, pluginSpec) {
  if (!Array.isArray(config?.plugins)) throw new Error("Magpie plugins.json 格式无效。")
  const active = config.plugins.map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => isPluginEntryEnabled(entry))

  let matches
  if (pluginSpec) {
    matches = active.filter(({ entry }) => entry.spec === pluginSpec)
    if (matches.length === 1 && !await identifyPluginSpec(matches[0].entry.spec)) {
      throw new Error("指定登记项的插件名称或 GitHub 来源不匹配。")
    }
  } else {
    const named = []
    for (const candidate of active) {
      if (await identifyPluginSpec(candidate.entry.spec)) named.push(candidate)
    }
    matches = named
  }

  if (!matches?.length) throw new Error(`没有找到已启用的 ${PLUGIN_PACKAGE_NAME} 插件（兼容旧名 magpie-plugin-xingchi）。`)
  if (matches.length !== 1) throw new Error(`发现多个已启用的 ${PLUGIN_PACKAGE_NAME} 或旧版插件，请通过 --plugin-spec 指定完整登记项。`)
  if (!matches[0].entry || typeof matches[0].entry !== "object" || Array.isArray(matches[0].entry)) {
    throw new Error("插件登记项格式无效。")
  }
  return matches[0].index
}

async function readConfigSnapshot(configPath, pluginSpec) {
  let raw
  try {
    raw = await readFile(configPath)
  } catch {
    throw new Error("无法读取 Magpie plugins.json。")
  }

  let document
  try {
    document = JSON.parse(raw.toString("utf8"))
  } catch {
    throw new Error("Magpie plugins.json 不是有效 JSON。")
  }
  const pluginIndex = await findPluginIndex(document, pluginSpec)
  const row = document.plugins[pluginIndex]
  const options = row.options && typeof row.options === "object" && !Array.isArray(row.options) ? row.options : {}
  const apiKeyHeaders = Object.fromEntries(normalizeApiKeyHeaders(options.apiKeyHeaders))
  const modelApiHeaders = normalizeModelApiHeaders(options.modelApiHeaders)
  return {
    raw,
    document,
    pluginIndex,
    options,
    apiKeyHeaders,
    modelApiHeaders,
    revision: headersRevision(options, row.spec),
  }
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("请求内容过大。"), { statusCode: 413 })
    chunks.push(chunk)
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error()
    return parsed
  } catch {
    throw Object.assign(new Error("请求 JSON 格式无效。"), { statusCode: 400 })
  }
}

function responseJson(response, statusCode, value) {
  const body = Buffer.from(JSON.stringify(value))
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  })
  response.end(body)
}

function htmlPage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>API 密钥 / 模型 / API 请求头设置</title>
  <style>
    :root{font-family:system-ui,"Microsoft YaHei",sans-serif;color:#172033;background:#f4f6fa;font-synthesis:none}
    body{max-width:980px;margin:30px auto;padding:0 18px}h1{font-size:25px;margin:0 0 8px}.hint{color:#526075;line-height:1.65;margin:0 0 20px}
    .card{background:#fff;border:1px solid #dce2ec;border-radius:12px;padding:18px;margin:14px 0;box-shadow:0 2px 10px #1828460b}
    .grid{display:grid;grid-template-columns:150px minmax(0,1fr) 150px;gap:10px;align-items:start}.field{display:flex;flex-direction:column;gap:6px;min-width:0}label{font-size:13px;color:#45536a}
    input,select{font:inherit;border:1px solid #bcc7d8;border-radius:7px;padding:9px 10px;min-width:0;background:white}button{font:inherit;border:0;border-radius:7px;padding:9px 13px;background:#315de8;color:white;cursor:pointer}button.secondary{background:#e8edf5;color:#20304b}button.danger{background:#a92c3a}button:disabled{opacity:.55;cursor:wait}
    .headers{display:grid;grid-template-columns:minmax(160px,1fr) minmax(180px,2fr) auto;gap:8px;margin:12px 0}.rule{border-top:1px solid #e7ebf1;padding:14px 0}.rule:first-child{border-top:0}.rule-title{font-weight:650;margin-bottom:6px;overflow-wrap:anywhere}.rule-value{font:13px ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;color:#36445b}.actions{display:flex;gap:8px;flex-wrap:wrap}.toolbar{display:flex;justify-content:space-between;gap:12px;align-items:center}.status{min-height:24px;color:#37528b}.status.error{color:#ad2638}.small{font-size:12px;color:#68768b}.empty{color:#68768b;padding:12px 0}.method{display:block}.hidden{display:none!important}
    @media(max-width:700px){.grid{grid-template-columns:1fr}.headers{grid-template-columns:1fr 1fr}.headers button{grid-column:1/-1}.toolbar{align-items:flex-start;flex-direction:column}}
  </style>
</head>
<body>
  <h1>API 密钥 / 模型 / API 请求头设置</h1>
  <p class="hint">规则可按 API 密钥、模型 ID 或 API 路径独立设置，对所有已启用供应商共用。密钥规则只匹配指定密钥；路径规则例如 <code>POST /v1/responses</code>，需要锁定完整接口时可填完整 URL。保存会更新插件配置，Magpie 可能自动重载，请在没有进行模型请求时保存；若未自动更新，可在空闲时重新打开 Magpie。</p>

  <section class="card">
    <div class="grid">
      <div class="field"><label for="kind">匹配类型</label><select id="kind"><option value="apiKeys">API 密钥</option><option value="models" selected>模型 ID</option><option value="apis">API 路径</option></select></div>
      <div class="field"><label id="targetLabel" for="targetChoice">模型 ID</label><select id="targetChoice"></select><input id="target" autocomplete="off" spellcheck="false" hidden></div>
      <div class="field" id="methodWrap"><label for="method">HTTP 方法（可选）</label><input id="method" list="methods" placeholder="全部方法"><datalist id="methods"><option>POST</option><option>GET</option><option>PUT</option><option>PATCH</option><option>DELETE</option></datalist></div>
    </div>
    <div id="headers" class="headers"></div>
    <div class="actions"><button class="secondary" id="addHeader">添加请求头</button><button id="saveRule">保存规则</button><button class="secondary hidden" id="cancelEdit">取消编辑</button></div>
    <p class="small">头名称和值都按 HTTP 请求头校验。传输层保留头（如 Host、Content-Length）不可设置。API 密钥按原文精确匹配，列表中会隐藏密钥的中间部分。</p>
  </section>

  <section class="card">
    <div class="toolbar"><strong>已配置规则</strong><div class="actions"><button class="secondary" id="refresh">重新载入</button><button class="danger" id="close">关闭设置页</button></div></div>
    <p id="status" class="status" role="status"></p>
    <div id="rules"></div>
  </section>
  <script>
    const token = new URL(location.href).searchParams.get("token") || "";
    const state = { config: { apiKeys: {}, apis: {}, models: {} }, choices: { models: [], apis: [] }, editing: null, revision: "" };
    const $ = id => document.getElementById(id);
    const showTarget = (${createTargetPicker.toString()})($("targetChoice"), $("target"));
    const status = (message, error = false) => { $("status").textContent = message; $("status").classList.toggle("error", error); };
    const headersEl = $("headers");
    function addHeader(name = "", value = "") {
      const row = document.createElement("div"); row.className = "header-row"; row.style.display = "contents";
      const key = document.createElement("input"); key.placeholder = "X-Header-Name"; key.value = name; key.setAttribute("aria-label", "请求头名称");
      const val = document.createElement("input"); val.placeholder = "请求头值"; val.value = value; val.setAttribute("aria-label", "请求头值");
      const remove = document.createElement("button"); remove.type = "button"; remove.className = "danger"; remove.textContent = "移除"; remove.onclick = () => row.remove();
      row.append(key, val, remove); headersEl.append(row);
    }
    function getHeaders() {
      const result = Object.create(null);
      for (const row of headersEl.children) {
        const [key, value] = row.querySelectorAll("input");
        if (!key.value.trim()) throw new Error("请求头名称不能为空。");
        if (Object.keys(result).some(existing => existing.toLowerCase() === key.value.trim().toLowerCase())) throw new Error("请求头名称不能重复。");
        result[key.value.trim()] = value.value;
      }
      if (!Object.keys(result).length) throw new Error("至少添加一个请求头。");
      return result;
    }
    function normalizeTarget(kind, target, method) {
      const value = target.trim();
      if (!value) throw new Error("API 密钥、模型 ID 或 API 路径不能为空。");
      if (kind === "apiKeys") return target;
      if (kind === "models") {
        if (method.trim()) throw new Error("模型 ID 规则不需要 HTTP 方法。");
        return value;
      }
      if (value.toLowerCase().startsWith("https://") || value.toLowerCase().startsWith("http://")) {
        const url = new URL(value);
        if (url.href.slice(url.protocol.length + 2).split("/")[0].includes("@") || url.search || url.hash) throw new Error("完整 URL 不能包含账号密码、查询参数或片段。");
        return method.trim() ? method.trim().toUpperCase() + " " + url.origin + url.pathname : url.origin + url.pathname;
      }
      if (!value.startsWith("/") || value.startsWith("//")) throw new Error("API 路径必须以单个 / 开头，或填写完整 HTTP(S) URL。");
      if (value.includes("?") || value.includes("#")) throw new Error("API 路径不能包含查询参数或片段。");
      return method.trim() ? method.trim().toUpperCase() + " " + value : value;
    }
    function updateTargetFields(target = "") {
      const kind = $("kind").value;
      $("methodWrap").classList.toggle("hidden", kind !== "apis");
      if (kind !== "apis") $("method").value = "";
      showTarget(kind, state.choices[kind], target);
      $("targetLabel").htmlFor = kind === "apiKeys" ? "target" : "targetChoice";
      $("targetLabel").textContent = kind === "apiKeys" ? "API 密钥（精确匹配）" : kind === "models" ? "模型 ID" : "API 路径 / 完整 URL";
      $("target").placeholder = kind === "apiKeys" ? "输入需要设置请求头的 API 密钥" : kind === "models" ? "model-id" : "/v1/responses 或完整 URL";
      $("target").setAttribute("aria-label", kind === "apiKeys" ? "API 密钥" : "自定义" + $("targetLabel").textContent);
    }
    function maskedKey(key) {
      const chars = Array.from(key);
      if (chars.length <= 4) return "••••";
      return chars.length <= 12 ? chars.slice(0, 2).join("") + "••••" + chars.slice(-2).join("") : chars.slice(0, 6).join("") + "••••••" + chars.slice(-4).join("");
    }
    function acceptResult(result) {
      state.choices = result.choices;
      state.config = { apiKeys: result.apiKeyHeaders || {}, apis: result.modelApiHeaders?.apis || {}, models: result.modelApiHeaders?.models || {} };
      state.revision = result.revision;
    }
    function persistRules(next) {
      return api("/api/save?token=" + encodeURIComponent(token), { apiKeyHeaders: next.apiKeys, modelApiHeaders: { apis: next.apis, models: next.models }, revision: state.revision });
    }
    function resetForm() {
      state.editing = null; $("kind").value = "models"; $("method").value = "";
      headersEl.replaceChildren(); addHeader(); $("saveRule").textContent = "保存规则"; $("cancelEdit").classList.add("hidden");
      updateTargetFields();
    }
    function renderRules() {
      const root = $("rules"); root.replaceChildren();
      const entries = [
        ...Object.entries(state.config.apiKeys || {}).map(([key, headers]) => ({ kind: "apiKeys", key, headers })),
        ...Object.entries(state.config.apis || {}).map(([key, headers]) => ({ kind: "apis", key, headers })),
        ...Object.entries(state.config.models || {}).map(([key, headers]) => ({ kind: "models", key, headers })),
      ];
      if (!entries.length) { const empty = document.createElement("div"); empty.className = "empty"; empty.textContent = "尚未添加 API 密钥、模型或 API 请求头规则。"; root.append(empty); return; }
      for (const item of entries) {
        const card = document.createElement("div"); card.className = "rule";
        const title = document.createElement("div"); title.className = "rule-title"; title.textContent = item.kind === "apiKeys" ? "API 密钥 · " + maskedKey(item.key) : (item.kind === "models" ? "模型 · " : "API · ") + item.key;
        const value = document.createElement("div"); value.className = "rule-value"; value.textContent = Object.entries(item.headers).map(([name, text]) => name + ": " + text).join("\\n");
        const actions = document.createElement("div"); actions.className = "actions"; actions.style.marginTop = "8px";
        const edit = document.createElement("button"); edit.className = "secondary"; edit.textContent = "编辑"; edit.onclick = () => beginEdit(item);
        const remove = document.createElement("button"); remove.className = "danger"; remove.textContent = "删除"; remove.onclick = () => removeRule(item);
        actions.append(edit, remove); card.append(title, value, actions); root.append(card);
      }
    }
    function beginEdit(item) {
      state.editing = { kind: item.kind, key: item.key };
      $("kind").value = item.kind;
      let target = item.key; let method = "";
      if (item.kind === "apis") {
        const separator = item.key.indexOf(' ');
        if (separator > 0) { method = item.key.slice(0, separator); target = item.key.slice(separator + 1); }
      }
      updateTargetFields(target); $("method").value = method;
      headersEl.replaceChildren(); for (const [name, value] of Object.entries(item.headers)) addHeader(name, value);
      $("saveRule").textContent = "更新规则"; $("cancelEdit").classList.remove("hidden");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    async function removeRule(item) {
      try {
        const next = structuredClone(state.config); delete next[item.kind][item.key];
        const result = await persistRules(next);
        acceptResult(result); renderRules(); resetForm(); status("规则已删除并保存，Magpie 重新载入插件配置后生效。");
      } catch (error) {
        status(error.status === 409 ? "配置已在其他位置修改。请重新载入，再合并你的修改。" : error.message, true);
      }
    }
    async function api(path, body) {
      const response = await fetch(path, { method: body ? "POST" : "GET", headers: { "x-session-token": token, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
      let result = {}; try { result = await response.json(); } catch {}
      if (!response.ok) { const error = new Error(result.error || "本地设置服务请求失败。"); error.status = response.status; throw error; }
      return result;
    }
    async function load() {
      try {
        const data = await api("/api/state?token=" + encodeURIComponent(token));
        acceptResult(data); renderRules(); status("已读取当前规则。"); resetForm();
      } catch (error) { status(error.message, true); }
    }
    async function save() {
      const button = $("saveRule"); button.disabled = true;
      try {
        const next = structuredClone(state.config);
        const kind = $("kind").value; const key = normalizeTarget(kind, $("target").value, $("method").value); const values = getHeaders();
        if (state.editing) delete next[state.editing.kind][state.editing.key];
        Object.defineProperty(next[kind], key, { value: values, enumerable: true, configurable: true, writable: true });
        const result = await persistRules(next);
        acceptResult(result); state.editing = null; renderRules(); resetForm(); status(result.unchanged ? "配置内容未变更。" : "已保存，Magpie 重新载入插件配置后生效。");
      } catch (error) {
        if (error.status === 409) status("配置已在其他位置修改。请重新载入，再合并你的修改。", true);
        else status(error.message, true);
      } finally { button.disabled = false; }
    }
    $("kind").addEventListener("change", () => updateTargetFields());
    $("addHeader").onclick = () => addHeader(); $("saveRule").onclick = save; $("cancelEdit").onclick = () => load();
    $("refresh").onclick = load;
    $("close").onclick = async () => { try { await api("/api/close?token=" + encodeURIComponent(token), {}); document.body.innerHTML = "<h1>设置页已关闭</h1><p>可以关闭此浏览器标签页。</p>"; } catch (error) { status(error.message, true); } };
    resetForm(); load();
  </script>
</body>
</html>`
}

async function writeConfig(configPath, pluginSpec, expectedRevision, requestedConfig) {
  const hasModelApiHeaders = Object.hasOwn(requestedConfig, "modelApiHeaders")
  const hasApiKeyHeaders = Object.hasOwn(requestedConfig, "apiKeyHeaders")
  if (!hasModelApiHeaders && !hasApiKeyHeaders) throw new TypeError("缺少需要保存的请求头规则。")
  const requestedModelApiHeaders = hasModelApiHeaders ? normalizeModelApiHeaders(requestedConfig.modelApiHeaders) : undefined
  const requestedApiKeyHeaders = hasApiKeyHeaders ? Object.fromEntries(normalizeApiKeyHeaders(requestedConfig.apiKeyHeaders)) : undefined
  const snapshot = await readConfigSnapshot(configPath, pluginSpec)
  if (snapshot.revision !== expectedRevision) throw Object.assign(new Error("配置已被其他进程修改，请重新载入。"), { statusCode: 409 })
  const modelApiHeaders = requestedModelApiHeaders ?? snapshot.modelApiHeaders
  const apiKeyHeaders = requestedApiKeyHeaders ?? snapshot.apiKeyHeaders
  const modelRulesChanged = stableJson(snapshot.modelApiHeaders) !== stableJson(modelApiHeaders)
  const keyRulesChanged = stableJson(snapshot.apiKeyHeaders) !== stableJson(apiKeyHeaders)
  if (!modelRulesChanged && !keyRulesChanged) {
    return { apiKeyHeaders, modelApiHeaders, choices: targetChoices(snapshot.options), revision: snapshot.revision, unchanged: true }
  }

  const nextDocument = snapshot.document
  const plugin = nextDocument.plugins[snapshot.pluginIndex]
  plugin.options = { ...snapshot.options }
  if (modelRulesChanged) plugin.options.modelApiHeaders = modelApiHeaders
  if (keyRulesChanged) plugin.options.apiKeyHeaders = apiKeyHeaders
  const contents = Buffer.from(`${JSON.stringify(nextDocument, null, 2)}\n`, "utf8")
  const now = new Date().toISOString().replace(/[:.]/g, "-")
  const backupPath = `${configPath}.model-api-headers-${now}-${randomBytes(4).toString("hex")}.bak`
  const tempPath = `${configPath}.model-api-headers-${randomBytes(12).toString("hex")}.tmp`
  const currentStat = await stat(configPath)

  // Detect edits made after the first read but before we start replacing the file.
  const latest = await readFile(configPath)
  if (!latest.equals(snapshot.raw)) throw Object.assign(new Error("plugins.json 在保存期间有更新，请重新载入。"), { statusCode: 409 })

  await copyFile(configPath, backupPath)
  try {
    await writeFile(tempPath, contents, { flag: "wx", mode: currentStat.mode })
    await chmod(tempPath, currentStat.mode).catch(() => {})
    const beforeReplace = await readFile(configPath)
    if (!beforeReplace.equals(snapshot.raw)) throw Object.assign(new Error("plugins.json 在保存期间有更新，请重新载入。"), { statusCode: 409 })
    await rename(tempPath, configPath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }

  return { apiKeyHeaders, modelApiHeaders, choices: targetChoices(plugin.options), revision: headersRevision(plugin.options, plugin.spec), backup: basename(backupPath) }
}

function isLoopback(request) {
  const remote = request.socket?.remoteAddress
  return remote === "127.0.0.1" || remote === "::ffff:127.0.0.1" || remote === "::1"
}

export async function createRequestHeadersEditor({
  configPath = DEFAULT_CONFIG_PATH,
  pluginSpec,
  host = "127.0.0.1",
  port = 0,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
} = {}) {
  if (host !== "127.0.0.1") throw new TypeError("请求头编辑器只能绑定到 127.0.0.1。")
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError("端口无效。")
  if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs < 1000 || idleTimeoutMs > 30 * 60 * 1000) {
    throw new TypeError("会话超时必须在 1 秒到 30 分钟之间。")
  }
  const resolvedConfigPath = resolve(configPath)
  const initial = await readConfigSnapshot(resolvedConfigPath, pluginSpec)
  const token = randomBytes(32).toString("hex")
  let timer
  let server
  let actualPort
  let closing = false
  let saveInProgress = false
  const close = async () => {
    if (closing) return
    closing = true
    clearTimeout(timer)
    await new Promise(resolveClose => server.close(() => resolveClose()))
  }
  const resetTimer = () => {
    clearTimeout(timer)
    timer = setTimeout(() => { void close() }, idleTimeoutMs)
    timer.unref?.()
  }

  server = createServer(async (request, response) => {
    if (!isLoopback(request)) return responseJson(response, 403, { error: "仅允许本机浏览器访问。" })
    if (request.headers.host !== `127.0.0.1:${actualPort}`) return responseJson(response, 403, { error: "请求目标无效。" })
    resetTimer()

    const origin = request.headers.origin
    if (origin && origin !== `http://127.0.0.1:${actualPort}`) return responseJson(response, 403, { error: "跨站请求已拒绝。" })
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${actualPort}`)
    const queryToken = url.searchParams.get("token")
    const headerToken = request.headers["x-session-token"]
    if (url.pathname === "/" && request.method === "GET") {
      if (queryToken !== token) return responseJson(response, 404, { error: "页面不存在。" })
      const page = Buffer.from(htmlPage())
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-length": String(page.length),
        "cache-control": "no-store",
        "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "x-frame-options": "DENY",
      })
      return response.end(page)
    }

    if (!url.pathname.startsWith("/api/") || headerToken !== token) return responseJson(response, 404, { error: "请求无效或会话令牌缺失。" })
    try {
      if (url.pathname === "/api/state" && request.method === "GET") {
        const latest = await readConfigSnapshot(resolvedConfigPath, pluginSpec)
        return responseJson(response, 200, { apiKeyHeaders: latest.apiKeyHeaders, modelApiHeaders: latest.modelApiHeaders, choices: targetChoices(latest.options), revision: latest.revision })
      }
      if (url.pathname === "/api/save" && request.method === "POST") {
        if (saveInProgress) return responseJson(response, 409, { error: "已有保存操作正在进行。" })
        saveInProgress = true
        try {
          const body = await readJsonBody(request)
          const result = await writeConfig(resolvedConfigPath, pluginSpec, String(body.revision ?? ""), body)
          return responseJson(response, 200, result)
        } finally {
          saveInProgress = false
        }
      }
      if (url.pathname === "/api/close" && request.method === "POST") {
        responseJson(response, 200, { closed: true })
        setImmediate(() => { void close() })
        return
      }
      return responseJson(response, 404, { error: "请求无效。" })
    } catch (error) {
      return responseJson(response, Number.isInteger(error?.statusCode) ? error.statusCode : 400, {
        error: String(error?.message ?? "无法处理请求。"),
      })
    }
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen)
    server.listen(port, host, () => {
      actualPort = server.address().port
      server.removeListener("error", rejectListen)
      resolveListen()
    })
  })
  resetTimer()
  return {
    url: `http://127.0.0.1:${actualPort}/?token=${token}`,
    host,
    port: actualPort,
    configPath: resolvedConfigPath,
    initialRevision: initial.revision,
    close,
  }
}

async function main(args) {
  const options = { configPath: DEFAULT_CONFIG_PATH }
  let openPage = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === "--config") options.configPath = args[++index]
    else if (arg === "--plugin-spec") options.pluginSpec = args[++index]
    else if (arg === "--port") options.port = Number(args[++index])
    else if (arg === "--timeout-ms") options.idleTimeoutMs = Number(args[++index])
    else if (arg === "--open") openPage = true
    else if (arg === "--help") {
      console.log("node scripts/request-headers-editor.mjs [--config PATH] [--plugin-spec SPEC] [--port PORT] [--timeout-ms MS] [--open]")
      return
    } else throw new Error(`未知参数：${arg}`)
  }
  const session = await createRequestHeadersEditor(options)
  console.log(session.url)
  console.log(`会话将在 ${Math.round((options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS) / 60000)} 分钟无操作后关闭。`)
  if (openPage) {
    const command = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open"
    const openArgs = process.platform === "win32" ? ["url.dll,FileProtocolHandler", session.url] : [session.url]
    const child = spawn(command, openArgs, { stdio: "ignore", windowsHide: true, shell: false })
    child.once("error", () => console.error("未能自动打开浏览器，请复制上方的本机地址。"))
    child.unref()
  }
  const stop = () => { void session.close() }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
