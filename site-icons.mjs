import { readFileSync } from "node:fs"

// Use the pictures published by each site, carried with the plugin so rendering
// does not depend on a separate request to the provider or a public image CDN.
function bundledIcon(filename, type) {
  const bytes = readFileSync(new URL(`./icons/${filename}`, import.meta.url))
  // Keep PNG bytes losslessly encoded so text-based repository tooling can
  // publish the same assets without a network dependency at runtime.
  const encoded = filename.endsWith(".base64") ? bytes.toString("utf8").trim() : bytes.toString("base64")
  return `data:${type};base64,${encoded}`
}

export const SITE_ICONS = Object.freeze({
  xingchi: bundledIcon("xingchi.svg", "image/svg+xml"),
  openminds: bundledIcon("openminds.png.base64", "image/png"),
  omniai: bundledIcon("omniai.png.base64", "image/png"),
  qingxiang: bundledIcon("qingxiang.svg", "image/svg+xml"),
  yonghe: bundledIcon("yonghe.png.base64", "image/png"),
  ninek: bundledIcon("ninek.png.base64", "image/png"),
  freegg: bundledIcon("freegg.png.base64", "image/png"),
  nbapi: bundledIcon("nbapi.png.base64", "image/png"),
  elysia: bundledIcon("elysia.png.base64", "image/png"),
  hollowapi: bundledIcon("hollowapi.png.base64", "image/png"),
  arcabox: bundledIcon("arcabox.svg", "image/svg+xml"),
})
