(() => {
  // request-headers.mjs
  var FORBIDDEN_HEADERS = new Set([
    "connection",
    "content-length",
    "host",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade"
  ]);
  function parseHeaderObject(value, label) {
    if (value == null || value === "")
      return {};
    let input = value;
    if (typeof input === "string") {
      try {
        input = JSON.parse(input);
      } catch {
        throw new TypeError(`${label} must be a JSON object`);
      }
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError(`${label} must be a JSON object`);
    }
    const headers = new Headers;
    for (const [rawName, rawValue] of Object.entries(input)) {
      const name = rawName.trim();
      if (!name)
        throw new TypeError(`${label} contains an empty header name`);
      if (FORBIDDEN_HEADERS.has(name.toLowerCase())) {
        throw new TypeError(`${label} cannot set the transport header "${name}"`);
      }
      if (typeof rawValue !== "string") {
        throw new TypeError(`${label} values must be strings`);
      }
      try {
        headers.set(name, rawValue);
      } catch {
        throw new TypeError(`${label} contains an invalid header "${name}"`);
      }
    }
    return Object.fromEntries(headers.entries());
  }
  function normalizeApiKeyHeaders(value) {
    if (value == null || value === "")
      return new Map;
    let input = value;
    if (typeof input === "string") {
      try {
        input = JSON.parse(input);
      } catch {
        throw new TypeError("apiKeyHeaders must be a JSON object keyed by API key");
      }
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("apiKeyHeaders must be a JSON object keyed by API key");
    }
    const entries = [];
    for (const [apiKey, headers] of Object.entries(input)) {
      if (!apiKey.trim())
        throw new TypeError("apiKeyHeaders contains an empty API key");
      entries.push([apiKey, parseHeaderObject(headers, "API key request headers")]);
    }
    return new Map(entries);
  }
  function parseRuleSection(value, label) {
    if (value == null || value === "")
      return {};
    let input = value;
    if (typeof input === "string") {
      try {
        input = JSON.parse(input);
      } catch {
        throw new TypeError(`${label} must be a JSON object`);
      }
    }
    if (!input || typeof input !== "object" || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
      throw new TypeError(`${label} must be a JSON object`);
    }
    return input;
  }
  function normalizeApiRuleKey(value, label) {
    const key = String(value).trim();
    if (!key)
      throw new TypeError(`${label} contains an empty API path`);
    let method = "";
    let path = key;
    const methodRule = /^([^\s]+)\s+(.+)$/.exec(key);
    if (methodRule) {
      method = methodRule[1];
      path = methodRule[2].trim();
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(method)) {
        throw new TypeError(`${label} contains an invalid HTTP method`);
      }
      method = method.toUpperCase();
    }
    if (path.includes("?") || path.includes("#")) {
      throw new TypeError(`${label} paths cannot contain a query or fragment`);
    }
    if (/[\s\\\u0000-\u001f\u007f]/u.test(path)) {
      throw new TypeError(`${label} contains an invalid API path`);
    }
    let selector;
    try {
      if (/^https?:\/\//i.test(path)) {
        const parsed = new URL(path);
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.href.slice(parsed.protocol.length + 2).split("/")[0].includes("@") || parsed.search || parsed.hash || !parsed.hostname) {
          throw new Error("invalid URL selector");
        }
        selector = `${parsed.origin}${parsed.pathname}`;
      } else {
        if (!path.startsWith("/") || path.startsWith("//")) {
          throw new Error("path must start with a single slash");
        }
        const parsed = new URL(path, "https://model-api-rules.invalid");
        if (parsed.origin !== "https://model-api-rules.invalid" || parsed.search || parsed.hash) {
          throw new Error("invalid path");
        }
        selector = parsed.pathname;
      }
    } catch {
      throw new TypeError(`${label} contains an invalid API path`);
    }
    return method ? `${method} ${selector}` : selector;
  }
  function normalizeModelApiHeaders(value, label = "modelApiHeaders") {
    if (value == null || value === "")
      return { apis: {}, models: {} };
    const input = parseRuleSection(value, label);
    for (const section of Object.keys(input)) {
      if (section !== "apis" && section !== "models") {
        throw new TypeError(`${label} contains an unknown section "${section}"`);
      }
    }
    const apis = [];
    for (const [rawKey, headers] of Object.entries(parseRuleSection(input.apis, `${label}.apis`))) {
      const key = normalizeApiRuleKey(rawKey, `${label}.apis`);
      apis.push([key, parseHeaderObject(headers, `${label}.apis headers`)]);
    }
    const models = [];
    for (const [rawModel, headers] of Object.entries(parseRuleSection(input.models, `${label}.models`))) {
      const model = rawModel.trim();
      if (!model)
        throw new TypeError(`${label}.models contains an empty model ID`);
      models.push([model, parseHeaderObject(headers, `${label}.models headers`)]);
    }
    return { apis: Object.fromEntries(apis), models: Object.fromEntries(models) };
  }

  // ui/header-rules.mjs
  function stableJson(value) {
    if (Array.isArray(value))
      return `[${value.map(stableJson).join(",")}]`;
    if (value && typeof value === "object") {
      return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
    }
    return JSON.stringify(value);
  }
  function revisionOfHeaders({ apiKeyHeaders, modelApiHeaders }) {
    return stableJson({ apiKeyHeaders, modelApiHeaders });
  }
  function optionsObject(options) {
    if (options == null)
      return {};
    if (typeof options !== "object" || Array.isArray(options))
      throw new TypeError("插件 options 必须是对象。");
    return options;
  }
  function createSnapshot(options = {}) {
    const input = optionsObject(options);
    const apiKeyHeaders = Object.fromEntries(normalizeApiKeyHeaders(input.apiKeyHeaders));
    const modelApiHeaders = normalizeModelApiHeaders(input.modelApiHeaders);
    return {
      apiKeyHeaders,
      modelApiHeaders,
      revision: revisionOfHeaders({ apiKeyHeaders, modelApiHeaders })
    };
  }

  class HeaderRulesConflictError extends Error {
    constructor(expectedRevision, actualRevision) {
      super("请求头规则已在其他位置修改，请重新载入。");
      this.name = "HeaderRulesConflictError";
      this.code = "ERR_HEADER_RULES_CONFLICT";
      this.expectedRevision = expectedRevision;
      this.actualRevision = actualRevision;
    }
  }
  var KINDS = new Set(["apiKeys", "models", "apis"]);
  function ruleKind(kind) {
    if (!KINDS.has(kind))
      throw new TypeError(`未知请求头规则类型：${String(kind)}`);
    return kind;
  }
  function ownKey(target, label) {
    if (typeof target !== "string" || !target.trim())
      throw new TypeError(`${label}不能为空。`);
    return target;
  }
  function objectWithKey(key, value) {
    const object = Object.create(null);
    Object.defineProperty(object, key, { value, enumerable: true, configurable: true, writable: true });
    return object;
  }
  function normalizeTarget(kind, target, headers) {
    if (kind === "apiKeys") {
      const key = ownKey(target, "API 密钥");
      const normalized = normalizeApiKeyHeaders(objectWithKey(key, headers));
      return { key: normalized.keys().next().value, headers: normalized.values().next().value };
    }
    const section = kind === "models" ? "models" : "apis";
    const rawKey = ownKey(target, kind === "models" ? "模型 ID" : "API 路径");
    const normalized = normalizeModelApiHeaders({ [section]: objectWithKey(rawKey, headers) });
    const key = Object.keys(normalized[section])[0];
    return { key, headers: normalized[section][key] };
  }
  function previousTarget(kind, previous) {
    if (previous == null || previous === "")
      return null;
    if (typeof previous === "string")
      return { kind, target: previous };
    if (!previous || typeof previous !== "object" || Array.isArray(previous)) {
      throw new TypeError("previous 必须是原规则目标字符串或 { kind, target }。");
    }
    return { kind: ruleKind(previous.kind ?? kind), target: previous.target };
  }
  function assertExpectedRevision(snapshot, expectedRevision) {
    if (expectedRevision == null)
      return;
    if (String(expectedRevision) !== snapshot.revision) {
      throw new HeaderRulesConflictError(String(expectedRevision), snapshot.revision);
    }
  }
  function ruleCollection(rules, kind) {
    return kind === "apiKeys" ? rules.apiKeyHeaders : rules.modelApiHeaders[kind];
  }
  function applyRule(latestOptions, {
    kind,
    target,
    headers,
    previous,
    expectedRevision,
    remove = false
  } = {}) {
    const normalizedKind = ruleKind(kind);
    const snapshot = createSnapshot(latestOptions);
    assertExpectedRevision(snapshot, expectedRevision);
    const normalizedTarget = normalizeTarget(normalizedKind, target, remove ? {} : headers);
    const next = { ...optionsObject(latestOptions) };
    const nextRules = {
      apiKeyHeaders: { ...snapshot.apiKeyHeaders },
      modelApiHeaders: { apis: { ...snapshot.modelApiHeaders.apis }, models: { ...snapshot.modelApiHeaders.models } }
    };
    if (!remove) {
      const old = previousTarget(normalizedKind, previous);
      if (old) {
        const normalizedOld = normalizeTarget(old.kind, old.target, {});
        delete ruleCollection(nextRules, old.kind)[normalizedOld.key];
      }
    }
    const collection = ruleCollection(nextRules, normalizedKind);
    if (remove) {
      delete collection[normalizedTarget.key];
    } else {
      Object.defineProperty(collection, normalizedTarget.key, {
        value: normalizedTarget.headers,
        enumerable: true,
        configurable: true,
        writable: true
      });
    }
    for (const field of ["apiKeyHeaders", "modelApiHeaders"]) {
      if (stableJson(snapshot[field]) !== stableJson(nextRules[field]))
        next[field] = nextRules[field];
    }
    return next;
  }
  function removeRule(latestOptions, params = {}) {
    return applyRule(latestOptions, { ...params, remove: true });
  }

  // ui/header-presets.mjs
  var HEADER_PRESETS = [
    {
      name: "Codex CLI",
      headers: [
        ["originator", "codex_cli_rs"],
        ["User-Agent", "codex_cli_rs/0.167.0 (Mac OS 26.6.0; arm64) Apple_Terminal/455"],
        ["version", "0.167.0"]
      ]
    },
    {
      name: "Gemini CLI",
      headers: [["User-Agent", "GeminiCLI/0.67.0/gemini-2.5-pro (darwin; arm64; terminal)"]]
    },
    {
      name: "OpenCode",
      headers: [["User-Agent", "opencode/latest/2.2.7/cli"]]
    },
    {
      name: "Kilo Code",
      headers: [
        ["HTTP-Referer", "https://kilocode.ai"],
        ["X-Title", "Kilo Code"],
        ["User-Agent", "Kilo-Code/7.8.27"],
        ["X-KILOCODE-EDITORNAME", "Kilo CLI 7.8.27"]
      ]
    },
    {
      name: "Cline",
      headers: [
        ["HTTP-Referer", "https://cline.bot"],
        ["X-Title", "Cline"],
        ["X-IS-MULTIROOT", "false"],
        ["X-CLIENT-TYPE", "cline-desktop"],
        ["X-CLIENT-VERSION", "0.0.51"],
        ["User-Agent", "Cline/0.0.51"],
        ["X-PLATFORM", "Cline Desktop"],
        ["X-PLATFORM-VERSION", "0.0.51"],
        ["X-CORE-VERSION", "0.2.2"]
      ]
    },
    {
      name: "Roo Code",
      headers: [
        ["HTTP-Referer", "https://github.com/RooVetGit/Roo-Cline"],
        ["X-Title", "Roo Code"],
        ["User-Agent", "RooCode/3.53.0"]
      ]
    },
    {
      name: "Cherry Studio",
      headers: [
        ["HTTP-Referer", "https://cherry-ai.com"],
        ["X-Title", "Cherry Studio"]
      ]
    }
  ];
  function mergeHeaderPreset(rows, preset) {
    const next = rows.filter(([name, value]) => name.trim() || value.trim()).map((row) => [...row]);
    for (const [name, value] of preset.headers) {
      const key = name.toLowerCase();
      const existing = next.find(([draftName]) => draftName.trim().toLowerCase() === key);
      if (!existing)
        next.push([name, value, false]);
      else if (!existing[1].trim())
        existing[1] = value;
    }
    return next;
  }
  function formatHeaderValue(value, expanded) {
    if (!/^\s*[\[{]/.test(value))
      return value;
    try {
      return JSON.stringify(JSON.parse(value), null, expanded ? 2 : 0);
    } catch {
      return value;
    }
  }

  // model-catalog.mjs
  var MODELS = {
    "gpt-5.6": { name: "GPT-5.6", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-5.6-sol": { name: "GPT-5.6 Sol", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-5.6-terra": { name: "GPT-5.6 Terra", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-5.6-luna": { name: "GPT-5.6 Luna", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-6": { name: "GPT-6", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-6-sol": { name: "GPT-6 Sol", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-6-luna": { name: "GPT-6 Luna", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-6-astra": { name: "GPT-6 Astra", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-6.1-sol": { name: "GPT-6.1 Sol", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-6.1-terra": { name: "GPT-6.1 Terra", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-6.3-astra": { name: "GPT-6.3 Astra", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max", "persistent"], serviceTiers: ["priority"] },
    "gpt-5.5": { name: "GPT-5.5", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-5.4": { name: "GPT-5.4", context: 1050000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-5.4-mini": { name: "GPT-5.4 Mini", context: 400000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-5.3-codex-spark": { name: "GPT-5.3 Codex Spark", context: 128000, output: 32000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "gpt-5.2": { name: "GPT-5.2", context: 400000, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "codex-auto-review": { name: "Codex Auto Review", context: 128000, output: 32768, efforts: ["low", "medium", "high", "xhigh", "max"] }
  };
  var CLAUDE_OPUS_MODELS = {
    "claude-opus-4-8": { name: "Claude Opus 4.8", context: 1e6, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "claude-opus-5": { name: "Claude Opus 5", context: 1e6, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
    "claude-opus-5-5": { name: "Claude Opus 5.5", context: 1e6, output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] }
  };

  // site-urls.mjs
  var SITE_URLS = Object.freeze({
    xingchi: "https://api.xingchiapi.com/v1",
    openminds: "https://openminds.one/v1",
    omniai: "https://sub.omniai.cc/v1",
    qingxiang: "https://gogo.aiqingxiang.xyz/v1",
    yonghe: "https://a.12300.top/v1",
    ninek: "https://ninek.eu.cc/api/v1",
    freegg: "https://freegg.app/v1",
    nbapi: "https://nbapi.moyuhut.top/v1",
    elysia: "https://elysia.h-e.top/v1",
    hollowapi: "https://hollowapi.cv/v1",
    arcabox: "https://arcabox.org/v1"
  });

  // ui/target-choices.mjs
  var builtinModels = [...Object.keys(MODELS), ...Object.keys(CLAUDE_OPUS_MODELS)];
  async function recentModelIds(bridge) {
    const provider = bridge.context?.provider?.id;
    if (!provider || !bridge.read)
      return [];
    const start = new Date;
    start.setDate(start.getDate() - 29);
    const from = [start.getFullYear(), start.getMonth() + 1, start.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
    try {
      const day = await bridge.read("usage:day", { from });
      const ids = new Set;
      for (const agent of day?.agents ?? []) {
        for (const row of agent?.models ?? []) {
          if (row?.provider === provider && typeof row.model === "string" && row.model.trim()) {
            ids.add(row.model.trim());
          }
        }
      }
      return [...ids];
    } catch {
      return [];
    }
  }
  function apiGroups(options, providerId) {
    const provider = providerId?.replace(/-plugin$/, "");
    const ids = Object.keys(SITE_URLS).filter((id) => !Array.isArray(options.presets) || options.presets.includes(id));
    const groups = [];
    const paths = new Set;
    ids.sort((a, b) => Number(b === provider) - Number(a === provider));
    for (const id of ids) {
      const site = options.sites?.[id];
      const legacy = id === "xingchi" ? options : {};
      if ((site?.enabled ?? legacy.enabled) === false)
        continue;
      let base;
      try {
        base = new URL(site?.baseUrl ?? legacy.baseUrl ?? SITE_URLS[id]);
      } catch {
        continue;
      }
      if (!["http:", "https:"].includes(base.protocol) || base.search || base.hash || !base.href.startsWith(base.origin + "/"))
        continue;
      const prefix = base.pathname.replace(/\/+$/, "");
      const endpoints = ["responses", "chat/completions", "messages", "models"].map((name) => prefix + "/" + name);
      if (id === "freegg" || id === "elysia" || id === "hollowapi")
        endpoints.push("/api/usage/token/");
      else
        endpoints.push(prefix + (id === "ninek" ? "/user/balance" : "/usage"));
      for (const path of endpoints)
        paths.add(path);
      groups.push({
        label: id === provider ? "仅本站 · " + base.host : "仅 " + base.host,
        values: endpoints.map((path) => base.origin + path)
      });
    }
    return [{ label: "通用路径", values: [...paths] }, ...groups];
  }
  function distinctGroups(groups) {
    const seen = new Set;
    const result = [];
    for (const { label, values } of groups) {
      const unique = [...new Set(values)].filter((value) => !seen.has(value));
      if (!unique.length)
        continue;
      result.push({ label, values: unique });
      for (const value of unique)
        seen.add(value);
    }
    return result;
  }
  function targetChoices(options, provider = "", recent = []) {
    const { models, apis } = normalizeModelApiHeaders(options.modelApiHeaders);
    const paths = Object.keys(apis).map((rule) => rule.replace(/^\S+\s+/, ""));
    return {
      models: distinctGroups([
        { label: "本站近期使用", values: recent },
        { label: "已配置", values: Object.keys(models) },
        { label: "内置模型", values: builtinModels }
      ]),
      apis: distinctGroups([
        ...apiGroups(options, provider),
        { label: "已配置", values: paths }
      ])
    };
  }

  // ui/target-picker.mjs
  function createTargetPicker(select, input) {
    const custom = new Option("自定义…", "__custom__");
    select.addEventListener("change", () => {
      input.hidden = select.selectedOptions[0] !== custom;
      if (input.hidden)
        input.value = select.value;
      else
        input.focus();
    });
    return function showTarget(kind, groups, target = "") {
      input.value = "";
      select.replaceChildren();
      const isKey = kind === "apiKeys";
      input.type = isKey ? "password" : "text";
      input.value = target;
      input.hidden = !isKey;
      select.hidden = isKey;
      if (isKey)
        return;
      const label = kind === "models" ? "模型 ID" : "API 路径";
      select.setAttribute("aria-label", label);
      select.append(new Option("选择" + label, ""));
      for (const { label, values } of groups) {
        const group = document.createElement("optgroup");
        group.label = label;
        for (const value of values)
          group.append(new Option(value, value));
        select.append(group);
      }
      select.append(custom);
      select.value = target;
      if (select.selectedIndex < 0 || select.selectedOptions[0] === custom) {
        custom.selected = true;
        input.hidden = false;
      }
    };
  }

  // ui/provider-headers.mjs
  var byId = (id) => document.getElementById(id);
  var ui = {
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
    menu: byId("preset-menu")
  };
  var labels = {
    apiKeys: { kind: "API 密钥", target: "API 密钥", placeholder: "输入 API 密钥", hint: "仅匹配使用此密钥的请求。" },
    models: { kind: "模型 ID", target: "自定义模型 ID", placeholder: "输入完整模型 ID", hint: "所有站点共用，按完整模型 ID 匹配。" },
    apis: { kind: "API 路径", target: "自定义 API 路径或完整 URL", placeholder: "输入路径或完整 URL", hint: "通用路径适用于所有站点。选择完整 URL 可限定站点。" }
  };
  var showTarget = createTargetPicker(ui.targetChoice, ui.target);
  var recentModels = [];
  var workingOptions = {};
  var originalRevision = "";
  var pending = [];
  var editing = null;
  var editorTouched = false;
  var busy = false;
  function setStatus(message, isError = false) {
    ui.status.textContent = message;
    ui.status.classList.toggle("error", isError);
    ui.reload.hidden = !isError && (editorTouched || pending.length > 0);
  }
  function button(text, className, action, title = "") {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = text;
    if (className)
      element.className = className;
    if (title) {
      element.title = title;
      element.setAttribute("aria-label", title);
    }
    element.addEventListener("click", action);
    return element;
  }
  function markEditorTouched() {
    editorTouched = true;
    setStatus("");
    updatePendingState();
  }
  function headerControl(placeholder, value, multiline = false) {
    const input = document.createElement(multiline ? "textarea" : "input");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = placeholder;
    input.setAttribute("aria-label", placeholder);
    input.value = value;
    if (multiline) {
      input.className = "json";
      input.wrap = "off";
      input.rows = Math.min(16, Math.max(4, value.split(`
`).length));
      input.addEventListener("input", () => validateExpanded(input));
      validateExpanded(input);
    }
    return input;
  }
  function validateExpanded(input) {
    const value = input.value;
    let message = "";
    if (/^\s*[\[{]/.test(value)) {
      try {
        JSON.parse(value);
      } catch {
        message = "JSON 格式有误，请修正后再折叠或保存。";
      }
    } else if (/[\r\n]/.test(value)) {
      message = "普通请求头值不能换行。请填写单行文本或 JSON 对象、数组。";
    }
    input.setAttribute("aria-invalid", String(Boolean(message)));
    return message;
  }
  function compactValue(input) {
    if (input instanceof HTMLTextAreaElement) {
      const message = validateExpanded(input);
      if (message) {
        input.focus();
        throw new TypeError(message);
      }
    }
    return formatHeaderValue(input.value, false);
  }
  function addHeader(name = "", value = "", expanded = false) {
    const row = document.createElement("div");
    const nameInput = headerControl("请求头名称", name);
    const side = document.createElement("div");
    side.className = "side";
    let valueInput;
    const toggle = button("{ }", "toggle-json", () => {
      try {
        const next = expanded ? compactValue(valueInput) : formatHeaderValue(valueInput.value, true);
        expanded = !expanded;
        renderValue(next);
        valueInput.focus();
      } catch (error) {
        setStatus(error.message, true);
      }
    });
    const remove = button("×", "danger remove-header", () => {
      const adjacent = row.nextElementSibling || row.previousElementSibling;
      const hadInput = nameInput.value || valueInput.value;
      row.remove();
      if (hadInput)
        markEditorTouched();
      const focusTarget = adjacent?.querySelector("input") || ui.addHeader;
      focusTarget.focus();
    }, "移除请求头");
    side.append(toggle, remove);
    function renderValue(next) {
      row.className = expanded ? "header-row col" : "header-row";
      toggle.title = expanded ? "折叠为单行" : "编辑 JSON";
      toggle.setAttribute("aria-label", toggle.title);
      toggle.setAttribute("aria-expanded", String(expanded));
      valueInput = headerControl("值", next, expanded);
      if (expanded) {
        const head = document.createElement("div");
        head.className = "hhead";
        head.append(nameInput, side);
        row.replaceChildren(head, valueInput);
      } else {
        row.replaceChildren(nameInput, valueInput, side);
      }
    }
    renderValue(value);
    ui.rows.append(row);
    return nameInput;
  }
  function readHeaders() {
    const headers = Object.create(null);
    for (const row of ui.rows.children) {
      const [nameInput, valueInput] = row.querySelectorAll("input, textarea");
      const name = nameInput.value.trim();
      const value = compactValue(valueInput);
      if (!name) {
        if (!value.trim())
          continue;
        throw new TypeError("请求头名称不能为空。");
      }
      if (Object.keys(headers).some((existing) => existing.toLowerCase() === name.toLowerCase())) {
        throw new TypeError("同一规则中不能添加重复的请求头名称。");
      }
      headers[name] = value;
    }
    if (!Object.keys(headers).length)
      throw new TypeError("请至少添加一个请求头。");
    return headers;
  }
  function closePresets(restoreFocus = false) {
    if (ui.menu.hidden)
      return;
    ui.menu.hidden = true;
    ui.presets.setAttribute("aria-expanded", "false");
    ui.panel.style.removeProperty("min-height");
    if (restoreFocus)
      ui.presets.focus();
  }
  function openPresets(last = false) {
    ui.menu.hidden = false;
    ui.presets.setAttribute("aria-expanded", "true");
    const bottom = ui.menu.getBoundingClientRect().bottom - ui.panel.getBoundingClientRect().top;
    ui.panel.style.minHeight = `${Math.ceil(bottom) + 10}px`;
    const item = last ? ui.menu.lastElementChild : ui.menu.firstElementChild;
    item.focus({ preventScroll: true });
  }
  function applyPreset(preset) {
    const rows = Array.from(ui.rows.children, (row) => {
      const [name, value] = row.querySelectorAll("input, textarea");
      return [name.value, value.value, value instanceof HTMLTextAreaElement];
    });
    const next = mergeHeaderPreset(rows, preset);
    closePresets(true);
    if (JSON.stringify(next) === JSON.stringify(rows))
      return;
    ui.rows.replaceChildren();
    for (const row of next)
      addHeader(...row);
    markEditorTouched();
  }
  function initPresets() {
    for (const preset of HEADER_PRESETS) {
      const item = button(preset.name, "", () => applyPreset(preset));
      item.setAttribute("role", "menuitem");
      item.tabIndex = -1;
      ui.menu.append(item);
    }
    ui.presets.addEventListener("click", () => ui.menu.hidden ? openPresets() : closePresets(true));
    ui.presets.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp"].includes(event.key))
        return;
      event.preventDefault();
      openPresets(event.key === "ArrowUp");
    });
    ui.menu.addEventListener("keydown", (event) => {
      if (event.key === "Tab")
        return closePresets(true);
      if (event.key === "Escape") {
        event.preventDefault();
        return closePresets(true);
      }
      const items = Array.from(ui.menu.children);
      const index = items.indexOf(event.target);
      const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
      if (next == null)
        return;
      event.preventDefault();
      items[(next + items.length) % items.length].focus();
    });
    const dismiss = (event) => {
      if (!ui.presets.parentElement.contains(event.target))
        closePresets();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    window.addEventListener("blur", () => closePresets());
  }
  function readTarget() {
    const kind = ui.kind.value;
    const target = ui.target.value;
    if (kind === "apis") {
      const method = ui.method.value.trim();
      return method ? `${method} ${target.trim()}` : target;
    }
    if (kind === "apiKeys")
      return target;
    return target.trim();
  }
  function updateTargetFields(target = "") {
    const kind = ui.kind.value;
    const selected = labels[kind];
    const choices = kind === "apiKeys" ? [] : targetChoices(workingOptions, magpie.context?.provider?.id, recentModels)[kind];
    showTarget(kind, choices, target);
    ui.target.setAttribute("aria-label", selected.target);
    ui.hint.textContent = selected.hint;
    ui.target.placeholder = selected.placeholder;
    ui.methodField.hidden = kind !== "apis";
    if (kind !== "apis")
      ui.method.value = "";
  }
  function updatePendingState() {
    const changeCount = pending.length + Number(editorTouched);
    const dirty = changeCount > 0;
    ui.changes.hidden = !dirty;
    ui.changes.textContent = dirty ? `${changeCount} 项待保存` : "";
    ui.stage.hidden = !editorTouched;
    ui.discard.hidden = !pending.length;
    ui.reload.hidden = dirty && !ui.status.classList.contains("error");
    ui.saveHint.hidden = !dirty;
    ui.cancelEdit.hidden = !(editing || editorTouched);
    ui.panel.setAttribute("aria-busy", String(busy));
    for (const control of ui.panel.querySelectorAll("button, input, select, textarea")) {
      control.disabled = busy || control === ui.save && !dirty || control === ui.discard && !dirty;
    }
  }
  function maskSecret(value) {
    const chars = Array.from(value);
    if (chars.length <= 4)
      return "••••";
    const left = chars.length <= 12 ? 2 : 5;
    const right = chars.length <= 12 ? 2 : 3;
    return `${chars.slice(0, left).join("")}••••${chars.slice(-right).join("")}`;
  }
  function apiRuleParts(rule) {
    const match = /^([^\s]+)\s+(.+)$/.exec(rule);
    return match ? { method: match[1], target: match[2] } : { method: "", target: rule };
  }
  function renderRules() {
    ui.rules.replaceChildren();
    const snapshot = createSnapshot(workingOptions);
    const entries = [
      ...Object.entries(snapshot.apiKeyHeaders).map(([target, headers]) => ({ kind: "apiKeys", target, headers })),
      ...Object.entries(snapshot.modelApiHeaders.models).map(([target, headers]) => ({ kind: "models", target, headers })),
      ...Object.entries(snapshot.modelApiHeaders.apis).map(([target, headers]) => ({ kind: "apis", target, headers }))
    ];
    ui.rules.parentElement.hidden = !entries.length;
    for (const item of entries) {
      const row = document.createElement("article");
      row.className = "rule";
      const title = document.createElement("div");
      title.className = "rule-title";
      const kind = document.createElement("span");
      kind.className = "rule-kind";
      kind.textContent = labels[item.kind].kind;
      const target = document.createElement("span");
      target.textContent = item.kind === "apiKeys" ? maskSecret(item.target) : item.target;
      title.append(kind, target);
      const headerList = document.createElement("div");
      headerList.className = "rule-headers";
      for (const [name, value] of Object.entries(item.headers)) {
        const line = document.createElement("div");
        line.className = "rule-header";
        line.textContent = `${name}: ${value}`;
        headerList.append(line);
      }
      const actions = document.createElement("div");
      actions.className = "rule-actions";
      actions.append(button("编辑", "secondary", () => beginEdit(item)), button("删除", "danger", () => stageRemove(item)));
      row.append(title, headerList, actions);
      ui.rules.append(row);
    }
  }
  function applyDraftOperation(operation) {
    const revision = createSnapshot(workingOptions).revision;
    workingOptions = operation.remove ? removeRule(workingOptions, { ...operation, expectedRevision: revision }) : applyRule(workingOptions, { ...operation, expectedRevision: revision });
    pending.push(operation);
    renderRules();
    updatePendingState();
  }
  function resetEditor({ preserveKind = false } = {}) {
    const kind = ui.kind.value;
    editing = null;
    editorTouched = false;
    ui.kind.value = preserveKind ? kind : "apiKeys";
    ui.method.value = "";
    ui.rows.replaceChildren();
    addHeader();
    ui.stage.textContent = "暂存并继续添加";
    ui.cancelEdit.hidden = true;
    updateTargetFields();
    updatePendingState();
  }
  function beginEdit(item) {
    if (editorTouched) {
      setStatus("当前规则有未保存的输入。请先保存、暂存后继续，或取消当前编辑，再切换到其他规则。", true);
      return;
    }
    editing = { kind: item.kind, target: item.target };
    ui.kind.value = item.kind;
    const parsed = item.kind === "apis" ? apiRuleParts(item.target) : { target: item.target, method: "" };
    updateTargetFields(parsed.target);
    ui.method.value = parsed.method;
    ui.rows.replaceChildren();
    for (const [name, value] of Object.entries(item.headers))
      addHeader(name, value);
    editorTouched = false;
    ui.stage.textContent = "暂存修改";
    updatePendingState();
    const field = ui.target.hidden ? ui.targetChoice : ui.target;
    field.focus();
  }
  function cancelCurrentEdit() {
    resetEditor({ preserveKind: true });
    setStatus(pending.length ? "已取消当前编辑，暂存的规则仍保留。" : "");
  }
  function readEditorOperation() {
    const kind = ui.kind.value;
    return {
      kind,
      target: readTarget(),
      headers: readHeaders(),
      ...editing ? { previous: editing } : {}
    };
  }
  function stageCurrentRule() {
    try {
      const operation = readEditorOperation();
      applyDraftOperation(operation);
      resetEditor({ preserveKind: true });
      setStatus("规则已暂存；可以继续添加其他规则，或直接保存所有更改。");
    } catch (error) {
      setStatus(String(error?.message ?? error), true);
    }
  }
  function stageRemove(item) {
    try {
      applyDraftOperation({ kind: item.kind, target: item.target, remove: true });
      if (editing?.kind === item.kind && editing.target === item.target)
        resetEditor();
      setStatus("删除已暂存；点“保存”后才会写入插件配置。");
    } catch (error) {
      setStatus(String(error?.message ?? error), true);
    }
  }
  function unwrapOptions(value) {
    if (value == null)
      return {};
    if (typeof value !== "object" || Array.isArray(value))
      throw new TypeError("Magpie 返回的插件 options 格式无效。");
    return value;
  }
  async function loadOptions(message = "") {
    busy = true;
    updatePendingState();
    setStatus("正在读取插件配置…");
    try {
      const options = unwrapOptions(await magpie.options.get());
      workingOptions = options;
      originalRevision = createSnapshot(options).revision;
      pending = [];
      renderRules();
      resetEditor();
      setStatus(message);
    } catch (error) {
      setStatus(String(error?.message ?? error), true);
    } finally {
      busy = false;
      updatePendingState();
    }
  }
  async function saveChanges() {
    if (busy)
      return;
    let operations;
    try {
      operations = [...pending];
      if (editorTouched)
        operations.push(readEditorOperation());
      if (!operations.length)
        return;
    } catch (error) {
      setStatus(String(error?.message ?? error), true);
      return;
    }
    busy = true;
    updatePendingState();
    setStatus("正在保存；Magpie 会重载共享插件宿主…");
    try {
      const latestOptions = unwrapOptions(await magpie.options.get());
      const latestRevision = createSnapshot(latestOptions).revision;
      if (latestRevision !== originalRevision) {
        throw new Error("请求头规则已在其他位置修改。请先重新载入，再重新应用你的修改。");
      }
      let nextOptions = latestOptions;
      for (const operation of operations) {
        const expectedRevision = createSnapshot(nextOptions).revision;
        nextOptions = operation.remove ? removeRule(nextOptions, { ...operation, expectedRevision }) : applyRule(nextOptions, { ...operation, expectedRevision });
      }
      const saved = unwrapOptions(await magpie.options.set(nextOptions));
      workingOptions = saved;
      originalRevision = createSnapshot(saved).revision;
      pending = [];
      editing = null;
      editorTouched = false;
      renderRules();
      resetEditor();
      setStatus("请求头规则已保存。");
    } catch (error) {
      setStatus(String(error?.message ?? error), true);
    } finally {
      busy = false;
      updatePendingState();
    }
  }
  async function start() {
    initPresets();
    busy = true;
    updatePendingState();
    await magpie.ready;
    recentModelIds(magpie).then((ids) => {
      recentModels = ids;
      if (ids.length && ui.kind.value === "models" && ui.target.hidden)
        updateTargetFields(ui.target.value);
    });
    await loadOptions();
  }
  ui.kind.addEventListener("change", () => {
    updateTargetFields();
    if (editing)
      markEditorTouched();
  });
  ui.targetChoice.addEventListener("change", markEditorTouched);
  ui.target.addEventListener("input", markEditorTouched);
  ui.method.addEventListener("input", markEditorTouched);
  ui.rows.addEventListener("input", markEditorTouched);
  ui.addHeader.addEventListener("click", () => addHeader().focus());
  ui.stage.addEventListener("click", stageCurrentRule);
  ui.cancelEdit.addEventListener("click", cancelCurrentEdit);
  ui.reload.addEventListener("click", () => loadOptions("已重新载入插件配置，未保存的更改已放弃。"));
  ui.discard.addEventListener("click", () => loadOptions("已放弃未保存的更改。"));
  ui.save.addEventListener("click", saveChanges);
  start().catch((error) => setStatus(String(error?.message ?? error), true));
})();
