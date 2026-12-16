// The standalone editor embeds this same function in its inline script.
export function createTargetPicker(select, input) {
  const custom = new Option("自定义…", "__custom__")
  select.addEventListener("change", () => {
    input.hidden = select.selectedOptions[0] !== custom
    if (input.hidden) input.value = select.value
    else input.focus()
  })

  return function showTarget(kind, groups, target = "") {
    // Always clear a previous key before changing the input's visibility or type.
    input.value = ""
    select.replaceChildren()
    const isKey = kind === "apiKeys"
    input.type = isKey ? "password" : "text"
    input.value = target
    input.hidden = !isKey
    select.hidden = isKey
    if (isKey) return

    const label = kind === "models" ? "模型 ID" : "API 路径"
    select.setAttribute("aria-label", label)
    select.append(new Option("选择" + label, ""))
    for (const { label, values } of groups) {
      const group = document.createElement("optgroup")
      group.label = label
      for (const value of values) group.append(new Option(value, value))
      select.append(group)
    }
    select.append(custom)
    select.value = target
    if (select.selectedIndex < 0 || select.selectedOptions[0] === custom) {
      custom.selected = true
      input.hidden = false
    }
  }
}
