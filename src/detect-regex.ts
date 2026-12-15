import type MagicString from 'magic-string'
import type { ScannedStaticImport } from './scan-code'
import type { DetectImportResult, Import, InjectImportsOptions, UnimportContext } from './types'

import { findStaticImports, parseStaticImport } from 'mlly'
import { stripCommentsAndStrings } from './regexp'
import {
  buildImportMapFilter,
  getImportMapFilter,
  parseNamedImportsSlice,
  scanCode,
  SCANNED_STATIC_IMPORTS,
  VIRTUAL_MUTATED,
} from './scan-code'
import { getMagicString } from './utils'

const EMPTY_MAP = new Map<string, Import>()
const EMPTY_FILTER = buildImportMapFilter(EMPTY_MAP)

export interface InternalDetectImportResult extends DetectImportResult {
  [SCANNED_STATIC_IMPORTS]?: ScannedStaticImport[]
  [VIRTUAL_MUTATED]?: boolean
}

function finalizeDetectResult(
  code: string | MagicString,
  original: string,
  map: Map<string, Import>,
  ctx: UnimportContext,
  isCJSContext: boolean,
  staticImports: ScannedStaticImport[],
  matchedImports: Import[],
  firstOccurrence: number,
  options?: InjectImportsOptions,
): InternalDetectImportResult {
  let s: MagicString | undefined = typeof code === 'string' ? undefined : code
  let virtualMutated = false
  const virtualSpecifiers = options?.transformVirtualImports !== false && ctx.options.virtualImports?.length
    ? ctx.options.virtualImports
    : undefined

  if (virtualSpecifiers) {
    for (let idx = 0; idx < staticImports.length; idx++) {
      const imp = staticImports[idx]
      if (!virtualSpecifiers.includes(imp.specifier))
        continue
      s ??= getMagicString(code)
      s.remove(imp.start, imp.end)
      virtualMutated = true

      if (imp.namedStart !== -1 && imp.namedEnd > imp.namedStart) {
        const pairs = parseNamedImportsSlice(original, imp.namedStart, imp.namedEnd)
        for (let k = 0; k < pairs.length; k++) {
          const [name, as] = pairs[k]
          const orig = map.get(name)
          if (!orig)
            throw new Error(`[unimport] failed to find "${name}" imported from "${imp.specifier}"`)
          matchedImports.push({
            from: orig.from,
            name: orig.name,
            as,
          })
        }
      }
    }
  }

  let _strippedCode: string | undefined
  const result: InternalDetectImportResult = {
    get s() {
      return s ??= getMagicString(code)
    },
    get strippedCode() {
      if (_strippedCode === undefined) {
        _strippedCode = stripCommentsAndStrings(
          original,
          virtualSpecifiers
            ? {
                filter: i => !virtualSpecifiers.includes(i),
                fillChar: '-',
              }
            : undefined,
        )
      }
      return _strippedCode
    },
    isCJSContext,
    matchedImports,
    firstOccurrence,
  }
  result[SCANNED_STATIC_IMPORTS] = staticImports
  result[VIRTUAL_MUTATED] = virtualMutated
  return result
}

export function detectImportsRegexSync(
  code: string | MagicString,
  ctx: UnimportContext,
  map: Map<string, Import>,
  options?: InjectImportsOptions,
): InternalDetectImportResult {
  const original = typeof code === 'string' ? code : code.original
  const autoImport = options?.autoImport !== false
  const { isCJSContext, staticImports, occurrenceMap } = autoImport
    ? scanCode(original, map, getImportMapFilter(map), false)
    : scanCode(original, EMPTY_MAP, EMPTY_FILTER, false)

  const matchedImports: Import[] = []
  let firstOccurrence = Number.POSITIVE_INFINITY

  if (autoImport) {
    for (const [name, pos] of occurrenceMap) {
      const item = map.get(name)
      if (item && !item.disabled) {
        matchedImports.push(item)
        if (pos < firstOccurrence)
          firstOccurrence = pos
      }
    }
  }

  return finalizeDetectResult(code, original, map, ctx, isCJSContext, staticImports, matchedImports, firstOccurrence, options)
}

export async function detectImportsRegex(
  code: string | MagicString,
  ctx: UnimportContext,
  options?: InjectImportsOptions,
): Promise<InternalDetectImportResult> {
  const map = await ctx.getImportMap()
  const hasMatchImportsAddon = ctx.addons.length > 0 && ctx.addons.some(addon => addon.matchImports)
  if (!hasMatchImportsAddon)
    return detectImportsRegexSync(code, ctx, map, options)

  const original = typeof code === 'string' ? code : code.original
  const autoImport = options?.autoImport !== false
  const { isCJSContext, staticImports, occurrenceMap } = autoImport
    ? scanCode(original, map, getImportMapFilter(map), true)
    : scanCode(original, EMPTY_MAP, EMPTY_FILTER, false)

  let matchedImports: Import[] = []
  let firstOccurrence = Number.POSITIVE_INFINITY

  if (autoImport) {
    const identifiers = new Set(occurrenceMap.keys())
    for (const [name, pos] of occurrenceMap) {
      const item = map.get(name)
      if (item && !item.disabled) {
        matchedImports.push(item)
        if (pos < firstOccurrence)
          firstOccurrence = pos
      }
      else {
        occurrenceMap.delete(name)
      }
    }
    for (const addon of ctx.addons)
      matchedImports = await addon.matchImports?.call(ctx, identifiers, matchedImports) || matchedImports
  }

  return finalizeDetectResult(code, original, map, ctx, isCJSContext, staticImports, matchedImports, firstOccurrence, options)
}

export function parseVirtualImportsRegex(
  strippedCode: string,
  importMap: Map<string, Import>,
  virtualImports?: string[],
) {
  const imports: Import[] = []
  const ranges: [number, number][] = []

  if (virtualImports?.length) {
    findStaticImports(strippedCode)
      .filter(i => virtualImports!.includes(i.specifier))
      .map(i => parseStaticImport(i))
      .forEach((i) => {
        ranges.push([i.start, i.end])
        Object.entries(i.namedImports || {})
          .forEach(([name, as]) => {
            const original = importMap.get(name)
            if (!original)
              throw new Error(`[unimport] failed to find "${name}" imported from "${i.specifier}"`)

            imports.push({
              from: original.from,
              name: original.name,
              as,
            })
          })
      })
  }

  return {
    imports,
    ranges,
  }
}
