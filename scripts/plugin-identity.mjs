import { readFile, stat } from "node:fs/promises"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const PLUGIN_PACKAGE_NAME = "magpie-plugin-ai-panels"
export const PLUGIN_PACKAGE_NAMES = Object.freeze([PLUGIN_PACKAGE_NAME, "magpie-plugin-xingchi"])

const repositories = new Map([
  ["star7-files-hub/magpie-plugin-ai-panels", PLUGIN_PACKAGE_NAME],
  ["2228293026/magpie-plugin-xingchi", "magpie-plugin-xingchi"],
  ["postdare/magpie-plugin-xingchi", "magpie-plugin-xingchi"],
])
const repositoryPath = /^([a-z0-9][a-z0-9_.-]*)\/([a-z0-9][a-z0-9_.-]*?)(?:\.git)?\/?$/i
const npmSpec = /^(magpie-plugin-ai-panels|magpie-plugin-xingchi)(?:@([^\s/@#?]+))?$/

export function isPluginEntryEnabled(entry) {
  return !!entry && typeof entry === "object" && !Array.isArray(entry) &&
    entry.off !== true && entry.enabled !== false && entry.disabled !== true
}

export function localSpecPath(spec) {
  if (typeof spec !== "string" || !spec.trim()) return null
  const value = spec.trim()
  if (value.startsWith("file:")) {
    try {
      const url = new URL(value)
      if (url.search || url.hash || url.username || url.password) return null
      return resolve(fileURLToPath(url))
    } catch { return null }
  }
  if (isAbsolute(value) || /^\.{1,2}[\\/]/.test(value)) return resolve(value)
  return null
}

async function localDirectory(spec) {
  const target = localSpecPath(spec)
  if (!target) return null
  try { return (await stat(target)).isDirectory() ? target : dirname(target) } catch { return null }
}

async function packageName(directory) {
  if (!directory) return null
  try {
    const value = JSON.parse(await readFile(join(directory, "package.json"), "utf8"))
    return typeof value?.name === "string" ? value.name : null
  } catch { return null }
}

function githubIdentity(spec) {
  const hash = spec.indexOf("#")
  const source = hash < 0 ? spec : spec.slice(0, hash)
  const ref = hash < 0 ? "" : spec.slice(hash + 1)
  if (hash >= 0 && (!ref || /[\s?#\\]/.test(ref))) return null

  let path
  if (source.startsWith("github:")) path = source.slice("github:".length)
  else if (!source.includes(":")) path = source
  else {
    // Parse only repository URLs, never userinfo, query strings or nested paths.
    const match = source.match(/^(?:(?:git\+)?https?:\/\/|git:\/\/|git\+ssh:\/\/(?:git@)?)(?:www\.)?github\.com\/([^?#]+)$/i)
    if (!match) return null
    path = match[1]
  }
  const match = path.match(repositoryPath)
  if (!match) return null
  const repository = `${match[1]}/${match[2]}`.toLowerCase()
  const name = repositories.get(repository)
  return name ? { kind: "github", packageName: name, repository, ref } : null
}

/** Identify only this package, its legacy name and explicitly known repositories. */
export async function identifyPluginSpec(spec) {
  if (typeof spec !== "string" || !spec.trim()) return null
  const value = spec.trim()
  const localPath = localSpecPath(value)
  if (localPath) {
    const directory = await localDirectory(value)
    const name = await packageName(directory)
    return PLUGIN_PACKAGE_NAMES.includes(name) ? { kind: "local", packageName: name, directory } : null
  }
  const npm = value.match(npmSpec)
  if (npm) return { kind: "npm", packageName: npm[1], version: npm[2] ?? "" }
  return githubIdentity(value)
}

/** Match Magpie's plugins/package.json dependency map and node_modules layout. */
export async function resolveInstalledPluginPath(spec, configFile) {
  const local = await localDirectory(spec)
  if (local) return local
  const identity = await identifyPluginSpec(spec)
  if (!identity || identity.kind === "local") return null
  const installDir = join(dirname(resolve(configFile)), "plugins")
  let dependencyName = identity.packageName
  if (identity.kind === "github") {
    let dependencies
    try {
      dependencies = JSON.parse(await readFile(join(installDir, "package.json"), "utf8"))?.dependencies
    } catch { return null }
    if (!dependencies || typeof dependencies !== "object" || Array.isArray(dependencies)) return null
    const candidates = []
    for (const [name, source] of Object.entries(dependencies)) {
      if (typeof source !== "string") continue
      const other = githubIdentity(source.trim())
      if (other?.repository === identity.repository && name === identity.packageName) {
        candidates.push({ name, exact: source.trim() === spec.trim() || other.ref === identity.ref })
      }
    }
    const exact = candidates.filter(candidate => candidate.exact)
    const matches = exact.length ? exact : candidates
    if (matches.length !== 1) return null
    dependencyName = matches[0].name
  }
  const directory = join(installDir, "node_modules", dependencyName)
  return await packageName(directory) === identity.packageName ? directory : null
}
