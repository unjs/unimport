import type MagicString from 'magic-string'
import type { ScannedStaticImport } from './scan-code'
import type { DetectImportResult, Import, InjectImportsOptions, UnimportContext } from './types'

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

const JS_ONLY_EXT_RE = /\.[mc]?jsx?$/i

function allowsTypeArguments(id?: string): boolean {
  if (!id)
    return true
  const queryIndex = id.indexOf('?')
  const filename = queryIndex === -1 ? id : id.slice(0, queryIndex)
  const hashIndex = filename.indexOf('#')
  const cleanFilename = hashIndex === -1 ? filename : filename.slice(0, hashIndex)
  return !JS_ONLY_EXT_RE.test(cleanFilename)
}

export function detectImportsRegexSync(
  code: string | MagicString,
  ctx: UnimportContext,
  map: Map<string, Import>,
  options?: InjectImportsOptions,
  id?: string,
): InternalDetectImportResult {
  const original = typeof code === 'string' ? code : code.original
  const autoImport = options?.autoImport !== false
  const allowTypeArguments = allowsTypeArguments(id)
  const { isCJSContext, staticImports, occurrenceMap } = autoImport
    ? scanCode(original, map, getImportMapFilter(map), false, 0, original.length, allowTypeArguments)
    : scanCode(original, EMPTY_MAP, EMPTY_FILTER, false, 0, original.length, allowTypeArguments)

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
  id?: string,
): Promise<InternalDetectImportResult> {
  const map = await ctx.getImportMap()
  const hasMatchImportsAddon = ctx.addons.length > 0 && ctx.addons.some(addon => addon.matchImports)
  if (!hasMatchImportsAddon)
    return detectImportsRegexSync(code, ctx, map, options, id)

  const original = typeof code === 'string' ? code : code.original
  const autoImport = options?.autoImport !== false
  const allowTypeArguments = allowsTypeArguments(id)
  const { isCJSContext, staticImports, occurrenceMap } = autoImport
    ? scanCode(original, map, getImportMapFilter(map), true, 0, original.length, allowTypeArguments)
    : scanCode(original, EMPTY_MAP, EMPTY_FILTER, false, 0, original.length, allowTypeArguments)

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

export function detectCJSContext(code: string): boolean {
  return scanCode(code, EMPTY_MAP, EMPTY_FILTER, false).isCJSContext
}
