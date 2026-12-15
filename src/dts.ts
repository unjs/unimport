function compareStrings(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

export function formatDeclarationItems(
  entries: { from: string, as: string, line: string }[],
  groupBySource?: boolean,
): string[] {
  if (!groupBySource)
    return entries.map(e => e.line).sort()

  const groups = new Map<string, { as: string, line: string }[]>()
  for (const entry of entries) {
    let group = groups.get(entry.from)
    if (!group) {
      group = []
      groups.set(entry.from, group)
    }
    group.push(entry)
  }

  const items: string[] = []
  for (const from of Array.from(groups.keys()).sort()) {
    if (items.length)
      items.push('')
    items.push(`// ${from}`)
    const group = groups.get(from)!.sort((a, b) => compareStrings(a.as, b.as) || compareStrings(a.line, b.line))
    for (const entry of group)
      items.push(entry.line)
  }
  return items
}
