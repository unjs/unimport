import type { Import } from './types'

export function compareStrings(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

const ASCII_BUCKETS: Import[][] = Array.from({ length: 128 }, () => [])

function charCodeAtColon(s: string, d: number) {
  const len = s.length
  return d < len ? s.charCodeAt(d) : (d === len ? 58 : -1)
}

function isGreaterFromColon(a: string, b: string, d: number) {
  const la = a.length
  const lb = b.length
  const min = la < lb ? la : lb
  for (let k = d; k < min; k++) {
    const diff = a.charCodeAt(k) - b.charCodeAt(k)
    if (diff !== 0)
      return diff > 0
  }
  if (la === lb)
    return false
  return la < lb ? b.charCodeAt(min) < 58 : a.charCodeAt(min) > 58
}

function msdSortImportsColon(arr: Import[], lo: number, hi: number, d: number) {
  while (hi - lo > 16) {
    const v = charCodeAtColon(arr[(lo + hi) >> 1].as!, d)
    let lt = lo
    let gt = hi
    let i = lo
    while (i <= gt) {
      const t = charCodeAtColon(arr[i].as!, d)
      if (t < v) {
        const tmp = arr[lt]
        arr[lt] = arr[i]
        arr[i] = tmp
        lt++
        i++
      }
      else if (t > v) {
        const tmp = arr[i]
        arr[i] = arr[gt]
        arr[gt] = tmp
        gt--
      }
      else {
        i++
      }
    }

    const leftLen = lt - lo
    const midLen = v >= 0 ? gt - lt + 1 : 0
    const rightLen = hi - gt

    // Iterate on the largest partition so call stack depth stays O(log n)
    // even for arbitrarily long shared alias prefixes.
    if (midLen >= leftLen && midLen >= rightLen) {
      if (leftLen > 1)
        msdSortImportsColon(arr, lo, lt - 1, d)
      if (rightLen > 1)
        msdSortImportsColon(arr, gt + 1, hi, d)
      if (midLen <= 1)
        return
      lo = lt
      hi = gt
      d++
    }
    else if (leftLen >= rightLen) {
      if (midLen > 1)
        msdSortImportsColon(arr, lt, gt, d + 1)
      if (rightLen > 1)
        msdSortImportsColon(arr, gt + 1, hi, d)
      hi = lt - 1
    }
    else {
      if (leftLen > 1)
        msdSortImportsColon(arr, lo, lt - 1, d)
      if (midLen > 1)
        msdSortImportsColon(arr, lt, gt, d + 1)
      lo = gt + 1
    }
  }

  for (let i = lo + 1; i <= hi; i++) {
    const x = arr[i]
    const kx = x.as!
    let j = i - 1
    while (j >= lo && isGreaterFromColon(arr[j].as!, kx, d)) {
      arr[j + 1] = arr[j]
      j--
    }
    arr[j + 1] = x
  }
}

/**
 * Bucket + 3-way radix sort for `Import[]` ordered identically to lines
 * starting with `${constantPrefix}${i.as}: ...`. Returns `null` if any item
 * lacks a string `as` or contains `:`, signaling the caller to fall back to
 * full-line sorting.
 */
export function sortImportsByAsColon(imports: Import[]): Import[] | null {
  const n = imports.length
  if (n <= 1) {
    if (n === 1) {
      const as = imports[0].as
      if (typeof as !== 'string' || as.includes(':'))
        return null
    }
    return imports.slice()
  }

  const used: number[] = []
  let other: Import[] | undefined
  for (let i = 0; i < n; i++) {
    const item = imports[i]
    const as = item.as
    if (typeof as !== 'string' || as.includes(':')) {
      for (let u = 0; u < used.length; u++)
        ASCII_BUCKETS[used[u]].length = 0
      return null
    }
    const c = as.length ? as.charCodeAt(0) : 58
    if (c < 128) {
      const bucket = ASCII_BUCKETS[c]
      if (!bucket.length)
        used.push(c)
      bucket.push(item)
    }
    else {
      other ??= []
      other.push(item)
    }
  }

  for (let i = 1; i < used.length; i++) {
    const x = used[i]
    let j = i - 1
    while (j >= 0 && used[j] > x) {
      used[j + 1] = used[j]
      j--
    }
    used[j + 1] = x
  }

  const sorted = new Array<Import>(n) // eslint-disable-line unicorn/no-new-array
  let pos = 0
  try {
    for (let u = 0; u < used.length; u++) {
      const bucket = ASCII_BUCKETS[used[u]]
      const len = bucket.length
      if (len > 1 && used[u] !== 58)
        msdSortImportsColon(bucket, 0, len - 1, 1)
      for (let i = 0; i < len; i++)
        sorted[pos++] = bucket[i]
      bucket.length = 0
    }
  }
  finally {
    for (let u = 0; u < used.length; u++)
      ASCII_BUCKETS[used[u]].length = 0
  }

  if (other) {
    if (other.length > 1)
      msdSortImportsColon(other, 0, other.length - 1, 0)
    for (let i = 0; i < other.length; i++)
      sorted[pos++] = other[i]
  }

  return sorted
}

function qsortImportsByAs(arr: Import[], lo: number, hi: number) {
  while (lo < hi) {
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const x = arr[i]
        const kx = x.as!
        let j = i - 1
        while (j >= lo && arr[j].as! > kx) {
          arr[j + 1] = arr[j]
          j--
        }
        arr[j + 1] = x
      }
      return
    }
    const pivot = arr[(lo + hi) >> 1].as!
    let i = lo
    let j = hi
    while (i <= j) {
      while (arr[i].as! < pivot)
        i++
      while (arr[j].as! > pivot)
        j--
      if (i <= j) {
        const tmp = arr[i]
        arr[i] = arr[j]
        arr[j] = tmp
        i++
        j--
      }
    }
    if (j - lo < hi - i) {
      if (lo < j)
        qsortImportsByAs(arr, lo, j)
      lo = i
    }
    else {
      if (i < hi)
        qsortImportsByAs(arr, i, hi)
      hi = j
    }
  }
}

export function sortImportsByAs(imports: Import[]) {
  if (imports.length > 1)
    qsortImportsByAs(imports, 0, imports.length - 1)
  return imports
}

export function findAsTieEnd(sorted: Import[], start: number) {
  const key = sorted[start].as
  let end = start + 2
  while (end < sorted.length && sorted[end].as === key)
    end++
  return end
}

export function sortTieLines(sorted: Import[], start: number, end: number, formatLine: (item: Import) => string) {
  const run: string[] = []
  for (let k = start; k < end; k++)
    run.push(formatLine(sorted[k]))
  return run.sort(compareStrings)
}

export function formatDeclarationItems(
  entries: { from: string, as: string, line: string }[],
  groupBySource?: boolean,
): string[] {
  if (!groupBySource)
    return entries.map(e => e.line).sort(compareStrings)

  const groups: Record<string, { as: string, line: string }[]> = Object.create(null)
  const sources: string[] = []
  for (const entry of entries) {
    let group = groups[entry.from]
    if (!group) {
      group = []
      groups[entry.from] = group
      sources.push(entry.from)
    }
    group.push(entry)
  }

  sources.sort()

  const items: string[] = []
  for (const from of sources) {
    if (items.length)
      items.push('')
    items.push(`// ${from}`)
    const group = groups[from]
    if (group.length > 1)
      group.sort((a, b) => compareStrings(a.as, b.as) || compareStrings(a.line, b.line))
    for (const entry of group)
      items.push(entry.line)
  }
  return items
}
