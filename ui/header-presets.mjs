// Preset data from Magpie (MIT, Copyright (c) 2026 yetone):
// https://github.com/yetone/magpie/blob/main/internal/gui/assets/headerpresets.js
export const HEADER_PRESETS = [
  {
    name: "Codex CLI",
    headers: [
      ["originator", "codex_cli_rs"],
      ["User-Agent", "codex_cli_rs/0.167.0 (Mac OS 26.6.0; arm64) Apple_Terminal/455"],
      ["version", "0.167.0"],
    ],
  },
  {
    name: "Gemini CLI",
    headers: [["User-Agent", "GeminiCLI/0.67.0/gemini-2.5-pro (darwin; arm64; terminal)"]],
  },
  {
    name: "OpenCode",
    headers: [["User-Agent", "opencode/latest/2.2.7/cli"]],
  },
  {
    name: "Kilo Code",
    headers: [
      ["HTTP-Referer", "https://kilocode.ai"],
      ["X-Title", "Kilo Code"],
      ["User-Agent", "Kilo-Code/7.8.27"],
      ["X-KILOCODE-EDITORNAME", "Kilo CLI 7.8.27"],
    ],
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
      ["X-CORE-VERSION", "0.2.2"],
    ],
  },
  {
    name: "Roo Code",
    headers: [
      ["HTTP-Referer", "https://github.com/RooVetGit/Roo-Cline"],
      ["X-Title", "Roo Code"],
      ["User-Agent", "RooCode/3.53.0"],
    ],
  },
  {
    name: "Cherry Studio",
    headers: [
      ["HTTP-Referer", "https://cherry-ai.com"],
      ["X-Title", "Cherry Studio"],
    ],
  },
]

/** Fill empty values in place in the new draft, keeping the user's spelling and row order. */
export function mergeHeaderPreset(rows, preset) {
  const next = rows
    .filter(([name, value]) => name.trim() || value.trim())
    .map(row => [...row])
  for (const [name, value] of preset.headers) {
    const key = name.toLowerCase()
    const existing = next.find(([draftName]) => draftName.trim().toLowerCase() === key)
    if (!existing) next.push([name, value, false])
    else if (!existing[1].trim()) existing[1] = value
  }
  return next
}

/** Plain header values such as 2.0 must not be reinterpreted as JSON scalars. */
export function formatHeaderValue(value, expanded) {
  if (!/^\s*[\[{]/.test(value)) return value
  try {
    return JSON.stringify(JSON.parse(value), null, expanded ? 2 : 0)
  } catch {
    return value
  }
}
