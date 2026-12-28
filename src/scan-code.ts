import type { Import, MagicStringResult } from './types'
import MagicString from 'magic-string'
import { stringifyImports } from './utils'

export interface ImportMapFilter {
  minLen: number
  maxLen: number
  lenMask: number
  singleChar: Uint8Array
  firstTwo: Uint32Array
  hasNonAscii: boolean
}

export interface ScannedStaticImport {
  start: number
  end: number
  specifier: string
  namedBraceEnd: number
  namedStart: number
  namedEnd: number
}

export interface ScanCodeResult {
  isCJSContext: boolean
  staticImports: ScannedStaticImport[]
  occurrenceMap: Map<string, number>
}

export interface TransformFastMeta {
  unchanged?: boolean
  prepend?: string
}

export const TRANSFORM_META = Symbol('unimport:transform-meta')
export const SCANNED_STATIC_IMPORTS = Symbol('unimport:scanned-static-imports')
export const VIRTUAL_MUTATED = Symbol('unimport:virtual-mutated')
export const SHOULD_TRANSFORM = Symbol('unimport:should-transform')

export interface InternalMagicStringResult extends MagicStringResult {
  [TRANSFORM_META]?: TransformFastMeta
}

const importMapFilterCache = new WeakMap<Map<string, Import>, ImportMapFilter>()

export function setImportMapFilter(map: Map<string, Import>, filter: ImportMapFilter) {
  importMapFilterCache.set(map, filter)
}

export function invalidateImportMapFilter(map: Map<string, Import>) {
  importMapFilterCache.delete(map)
}

export function getImportMapFilter(map: Map<string, Import>): ImportMapFilter {
  let filter = importMapFilterCache.get(map)
  if (!filter) {
    filter = buildImportMapFilter(map)
    importMapFilterCache.set(map, filter)
  }
  return filter
}

// ASCII character lookup tables (0..127)
const IDENT_START = new Uint8Array(128)
const IDENT_PART = new Uint8Array(128)
const WORD_CHAR = new Uint8Array(128)
const FOLLOW_OK = new Uint8Array(128)

for (let c = 65; c <= 90; c++) {
  IDENT_START[c] = 1
  IDENT_PART[c] = 1
  WORD_CHAR[c] = 1
}
for (let c = 97; c <= 122; c++) {
  IDENT_START[c] = 1
  IDENT_PART[c] = 1
  WORD_CHAR[c] = 1
}
for (let c = 48; c <= 57; c++) {
  IDENT_PART[c] = 1
  WORD_CHAR[c] = 1
}
IDENT_START[95] = 1
IDENT_PART[95] = 1
WORD_CHAR[95] = 1
IDENT_START[36] = 1
IDENT_PART[36] = 1

const FOLLOW_CHARS = '.()[]};?+-*&|`<>,%/^~'
for (let i = 0; i < FOLLOW_CHARS.length; i++)
  FOLLOW_OK[FOLLOW_CHARS.charCodeAt(i)] = 1

const RE_NON_ASCII_IDENT = /[$\u200C\u200D\p{ID_Continue}]/u

function isIdentStart(c: number): boolean {
  return c < 128 ? IDENT_START[c] === 1 : RE_NON_ASCII_IDENT.test(String.fromCharCode(c))
}

function isIdentPart(c: number): boolean {
  return c < 128 ? IDENT_PART[c] === 1 : RE_NON_ASCII_IDENT.test(String.fromCharCode(c))
}

function isWhitespace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11 || c === 0xA0 || c === 0xFEFF || c === 0x2028 || c === 0x2029
}

function isLineTerminator(c: number): boolean {
  return c === 10 || c === 13 || c === 0x2028 || c === 0x2029
}

export function buildImportMapFilter(map: Map<string, Import>): ImportMapFilter {
  let minLen = Number.POSITIVE_INFINITY
  let maxLen = 0
  let lenMask = 0
  const singleChar = new Uint8Array(128)
  const firstTwo = new Uint32Array(512) // 16384 bits = 128 x 128 ASCII 2-char prefix bitset
  let hasNonAscii = false

  for (const key of map.keys()) {
    const len = key.length
    if (len < minLen)
      minLen = len
    if (len > maxLen)
      maxLen = len
    if (len < 32)
      lenMask |= 1 << len
    if (len === 1) {
      const c0 = key.charCodeAt(0)
      if (c0 < 128)
        singleChar[c0] = 1
      else
        hasNonAscii = true
    }
    else if (len >= 2) {
      const c0 = key.charCodeAt(0)
      const c1 = key.charCodeAt(1)
      if (c0 < 128 && c1 < 128) {
        const idx = (c0 << 7) | c1
        firstTwo[idx >>> 5] |= 1 << (idx & 31)
      }
      else {
        hasNonAscii = true
      }
      if (!hasNonAscii) {
        for (let i = 2; i < len; i++) {
          if (key.charCodeAt(i) >= 128) {
            hasNonAscii = true
            break
          }
        }
      }
    }
  }

  return { minLen, maxLen, lenMask, singleChar, firstTwo, hasNonAscii }
}

export function hasAnyImportCandidate(
  code: string,
  map: Map<string, Import>,
  filter: ImportMapFilter,
): boolean {
  if (map.size === 0)
    return false

  const len = code.length
  const { minLen, maxLen, lenMask, singleChar, firstTwo, hasNonAscii } = filter
  let i = 0

  if (!hasNonAscii) {
    while (i < len) {
      const c = code.charCodeAt(i)
      if (c < 128 && IDENT_START[c]) {
        const start = i
        i++
        while (i < len) {
          const c2 = code.charCodeAt(i)
          if (c2 < 128 && IDENT_PART[c2])
            i++
          else
            break
        }
        const idLen = i - start
        if (start > 0 && code.charCodeAt(start - 1) === 46 && (start < 2 || code.charCodeAt(start - 2) !== 46))
          continue
        if (idLen >= minLen && idLen <= maxLen && (idLen >= 32 || ((lenMask >>> idLen) & 1))) {
          if (idLen === 1) {
            if (singleChar[c] && map.has(code.slice(start, i)))
              return true
          }
          else {
            const c1 = code.charCodeAt(start + 1)
            const idx = (c << 7) | c1
            if ((firstTwo[idx >>> 5] & (1 << (idx & 31))) && map.has(code.slice(start, i)))
              return true
          }
        }
      }
      else {
        i++
      }
    }
    return false
  }

  while (i < len) {
    const c = code.charCodeAt(i)
    if (isIdentStart(c)) {
      const start = i
      i++
      while (i < len && isIdentPart(code.charCodeAt(i)))
        i++
      const idLen = i - start
      if (start > 0 && code.charCodeAt(start - 1) === 46 && (start < 2 || code.charCodeAt(start - 2) !== 46))
        continue
      if (idLen >= minLen && idLen <= maxLen && (idLen >= 32 || ((lenMask >>> idLen) & 1)) && map.has(code.slice(start, i)))
        return true
    }
    else {
      i++
    }
  }
  return false
}

// Token kinds (fit in 31-bit integer bitmasks)
const K_START = 0
const K_IDENT = 1
const K_NUMBER = 2
const K_STRING = 3
const K_DOT = 4
const K_SPREAD = 5
const K_RPAREN_EXPR = 6
const K_RPAREN_CTRL = 7
const K_RBRACKET = 8
const K_RBRACE_EXPR = 9
const K_RBRACE_BLOCK = 10
const K_INCDEC = 11
const K_ARROW = 12
const K_COLON = 13
const K_QUESTION = 14
const K_LT = 15
const K_GT = 16
const K_LBRACE = 17
const K_SEMI = 18
const K_REGEX_PUNCT = 19
const K_SLASH = 20
const K_KW_EXPR_ONLY = 21
const K_KW_REGEX_ONLY = 22
const K_KW_CASE = 23
const K_KW_EXTENDS = 24
const K_KW_ASYNC = 25
const K_KW_CONTROL = 26
const K_KW_CLASS = 27
const K_KW_FUNCTION = 28

const PAREN_EXPR = 0
const PAREN_CTRL = 1
const PAREN_FOR = 2
const PAREN_FN_PARAMS = 3

interface Scope {
  start: number
  end: number
}

interface CJSHoistableFn {
  name: string
  blockScope: Scope
  fnScope: Scope | null
}

const MASK_CAN_START_REGEX = (1 << K_START)
  | (1 << K_REGEX_PUNCT)
  | (1 << K_SLASH)
  | (1 << K_LBRACE)
  | (1 << K_SEMI)
  | (1 << K_ARROW)
  | (1 << K_COLON)
  | (1 << K_QUESTION)
  | (1 << K_LT)
  | (1 << K_SPREAD)
  | (1 << K_RPAREN_CTRL)
  | (1 << K_RBRACE_BLOCK)
  | (1 << K_KW_EXPR_ONLY)
  | (1 << K_KW_REGEX_ONLY)
  | (1 << K_KW_CASE)
  | (1 << K_KW_EXTENDS)
  | (1 << K_KW_CONTROL)

const MASK_FN_EXPR_PREFIX = (1 << K_REGEX_PUNCT)
  | (1 << K_SLASH)
  | (1 << K_ARROW)
  | (1 << K_COLON)
  | (1 << K_QUESTION)
  | (1 << K_KW_EXPR_ONLY)

const MASK_EXPR_END = (1 << K_IDENT)
  | (1 << K_NUMBER)
  | (1 << K_STRING)
  | (1 << K_RPAREN_EXPR)
  | (1 << K_RBRACKET)
  | (1 << K_RBRACE_EXPR)
  | (1 << K_INCDEC)
  | (1 << K_KW_ASYNC)

function matchWord(code: string, start: number, end: number, word: string): boolean {
  const wlen = word.length
  if (end - start !== wlen)
    return false
  for (let k = 0; k < wlen; k++) {
    if (code.charCodeAt(start + k) !== word.charCodeAt(k))
      return false
  }
  return true
}

function isRelevantIdent(
  code: string,
  start: number,
  end: number,
  map: Map<string, Import>,
  filter: ImportMapFilter,
  collectAll: boolean,
): string | undefined {
  if (collectAll)
    return code.slice(start, end)
  const idLen = end - start
  if (idLen < filter.minLen || idLen > filter.maxLen)
    return undefined
  if (idLen < 32 && ((filter.lenMask >>> idLen) & 1) === 0)
    return undefined
  const c0 = code.charCodeAt(start)
  if (idLen === 1) {
    if (c0 < 128) {
      if (!filter.singleChar[c0])
        return undefined
    }
    else if (!filter.hasNonAscii) {
      return undefined
    }
  }
  else {
    const c1 = code.charCodeAt(start + 1)
    if (c0 < 128 && c1 < 128) {
      const idx = (c0 << 7) | c1
      if ((filter.firstTwo[idx >>> 5] & (1 << (idx & 31))) === 0)
        return undefined
    }
    else if (!filter.hasNonAscii) {
      return undefined
    }
  }
  const name = code.slice(start, end)
  return map.has(name) ? name : undefined
}

function skipWsAndComments(code: string, i: number, len: number): number {
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11) {
      i++
    }
    else if (c === 47) {
      const c2 = code.charCodeAt(i + 1)
      if (c2 === 47) {
        i += 2
        while (i < len && !isLineTerminator(code.charCodeAt(i)))
          i++
      }
      else if (c2 === 42) {
        i += 2
        while (i < len && !(code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47))
          i++
        i = i < len ? i + 2 : len
      }
      else {
        break
      }
    }
    else if (c >= 128 && (c === 0xA0 || c === 0xFEFF || c === 0x2028 || c === 0x2029)) {
      i++
    }
    else {
      break
    }
  }
  return i
}

function skipString(code: string, i: number, len: number, quote: number): number {
  i++
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === quote)
      return i + 1
    if (c === 92) {
      i += 2
      continue
    }
    i++
  }
  return len
}

function tryScanRegex(code: string, i: number, len: number): number {
  let j = i + 1
  if (j >= len)
    return -1
  let inClass = false
  while (j < len) {
    const c = code.charCodeAt(j)
    if (c === 47 && !inClass) {
      j++
      while (j < len) {
        const fc = code.charCodeAt(j)
        if ((fc >= 97 && fc <= 122) || (fc >= 65 && fc <= 90))
          j++
        else
          break
      }
      return j
    }
    if (c === 92) {
      j++
      if (j >= len || isLineTerminator(code.charCodeAt(j)))
        return -1
      j++
      continue
    }
    if (isLineTerminator(c))
      return -1
    if (c === 91)
      inClass = true
    else if (c === 93)
      inClass = false
    j++
  }
  return -1
}

function scanIdentEnd(code: string, start: number, len: number): number {
  let i = start + 1
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c < 128) {
      if (IDENT_PART[c])
        i++
      else
        break
    }
    else if (isIdentPart(c)) {
      i++
    }
    else {
      break
    }
  }
  return i
}

function scanNumberEnd(code: string, start: number, len: number): number {
  let i = start + 1
  if (code.charCodeAt(start) === 48 && i < len) {
    const c2 = code.charCodeAt(i)
    if (c2 === 120 || c2 === 88 || c2 === 98 || c2 === 66 || c2 === 111 || c2 === 79) {
      i++
      while (i < len) {
        const ch = code.charCodeAt(i)
        if ((ch >= 48 && ch <= 57) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102) || ch === 95)
          i++
        else
          break
      }
      if (i < len && code.charCodeAt(i) === 110)
        i++
      return i
    }
  }
  let seenDot = code.charCodeAt(start) === 46
  while (i < len) {
    const ch = code.charCodeAt(i)
    if ((ch >= 48 && ch <= 57) || ch === 95) {
      i++
    }
    else if (ch === 46 && !seenDot) {
      if (code.charCodeAt(i + 1) === 46)
        break
      seenDot = true
      i++
    }
    else if (ch === 101 || ch === 69) {
      i++
      if (i < len && (code.charCodeAt(i) === 43 || code.charCodeAt(i) === 45))
        i++
    }
    else {
      break
    }
  }
  if (i < len && code.charCodeAt(i) === 110)
    i++
  return i
}

function skipImportAttributes(code: string, i: number, len: number): number {
  const next = skipWsAndComments(code, i, len)
  if (next >= len || !isIdentStart(code.charCodeAt(next)))
    return i
  const kwEnd = scanIdentEnd(code, next, len)
  if (!matchWord(code, next, kwEnd, 'with') && !matchWord(code, next, kwEnd, 'assert'))
    return i
  const bracePos = skipWsAndComments(code, kwEnd, len)
  if (bracePos >= len || code.charCodeAt(bracePos) !== 123)
    return i
  let j = bracePos + 1
  let depth = 1
  while (j < len && depth > 0) {
    const c = code.charCodeAt(j)
    if (c === 39 || c === 34) {
      j = skipString(code, j, len, c)
    }
    else if (c === 47 && (code.charCodeAt(j + 1) === 47 || code.charCodeAt(j + 1) === 42)) {
      j = skipWsAndComments(code, j, len)
    }
    else if (c === 123) {
      depth++
      j++
    }
    else if (c === 125) {
      depth--
      j++
    }
    else {
      j++
    }
  }
  return j
}

function skipTrailingImportWsAndSemi(code: string, i: number, len: number): number {
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 59)
      i++
    else
      break
  }
  return i
}

function tryParseStaticImport(
  code: string,
  importStart: number,
  afterImport: number,
  len: number,
  excluded: Set<string> | null,
  importMap: Map<string, Import> | null,
  filter: ImportMapFilter | null,
  collectAll: boolean,
): { imp: ScannedStaticImport, nextPos: number } | null {
  let i = skipWsAndComments(code, afterImport, len)
  if (i >= len)
    return null

  const c0 = code.charCodeAt(i)
  if (c0 === 46 || c0 === 40)
    return null

  if (c0 === 39 || c0 === 34) {
    const strEnd = skipString(code, i, len, c0)
    if (strEnd <= i + 1 || code.charCodeAt(strEnd - 1) !== c0)
      return null
    const specifier = code.slice(i + 1, strEnd - 1).trim()
    let end = skipImportAttributes(code, strEnd, len)
    end = skipTrailingImportWsAndSemi(code, end, len)
    return {
      imp: { start: importStart, end, specifier, namedBraceEnd: -1, namedStart: -1, namedEnd: -1 },
      nextPos: end,
    }
  }

  let bindings: string[] | undefined
  let isTypeImport = false
  let namedBraceEnd = -1
  let namedStart = -1
  let namedEnd = -1
  let firstClause = true

  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === 59 || c === 125)
      return null

    if (c === 123) {
      const braceStart = i
      if (firstClause && !isTypeImport)
        namedBraceEnd = i + 1
      firstClause = false
      i++
      while (i < len) {
        i = skipWsAndComments(code, i, len)
        if (i >= len)
          return null
        const ch = code.charCodeAt(i)
        if (ch === 125) {
          namedStart = braceStart + 1
          namedEnd = i
          i++
          break
        }
        if (ch === 44) {
          i++
          continue
        }
        let localStart = -1
        let localEnd = -1
        if (ch === 39 || ch === 34) {
          i = skipWsAndComments(code, skipString(code, i, len, ch), len)
        }
        else if (isIdentStart(ch)) {
          const idEnd = scanIdentEnd(code, i, len)
          if (matchWord(code, i, idEnd, 'type')) {
            const next = skipWsAndComments(code, idEnd, len)
            const nc = code.charCodeAt(next)
            if (next < len && nc !== 44 && nc !== 125 && !matchWord(code, next, scanIdentEnd(code, next, len), 'as')) {
              i = next
              continue
            }
          }
          localStart = i
          localEnd = idEnd
          i = skipWsAndComments(code, idEnd, len)
        }
        else {
          return null
        }

        if (i < len && isIdentStart(code.charCodeAt(i))) {
          const kwEnd = scanIdentEnd(code, i, len)
          if (matchWord(code, i, kwEnd, 'as')) {
            i = skipWsAndComments(code, kwEnd, len)
            if (i < len && isIdentStart(code.charCodeAt(i))) {
              localStart = i
              localEnd = scanIdentEnd(code, i, len)
              i = skipWsAndComments(code, localEnd, len)
            }
            else if (i < len && (code.charCodeAt(i) === 39 || code.charCodeAt(i) === 34)) {
              localStart = -1
              i = skipWsAndComments(code, skipString(code, i, len, code.charCodeAt(i)), len)
            }
          }
        }
        if (excluded && localStart !== -1) {
          const rel = isRelevantIdent(code, localStart, localEnd, importMap!, filter!, collectAll)
          if (rel)
            (bindings ??= []).push(rel)
        }
      }
      i = skipWsAndComments(code, i, len)
      continue
    }

    if (c === 42) {
      firstClause = false
      i = skipWsAndComments(code, i + 1, len)
      if (i < len && isIdentStart(code.charCodeAt(i))) {
        const kwEnd = scanIdentEnd(code, i, len)
        if (matchWord(code, i, kwEnd, 'as')) {
          i = skipWsAndComments(code, kwEnd, len)
          if (i < len && isIdentStart(code.charCodeAt(i))) {
            const nsEnd = scanIdentEnd(code, i, len)
            if (excluded) {
              const rel = isRelevantIdent(code, i, nsEnd, importMap!, filter!, collectAll)
              if (rel)
                (bindings ??= []).push(rel)
            }
            i = skipWsAndComments(code, nsEnd, len)
            continue
          }
        }
      }
      return null
    }

    if (c === 44) {
      i = skipWsAndComments(code, i + 1, len)
      continue
    }

    if (isIdentStart(c)) {
      const idEnd = scanIdentEnd(code, i, len)
      if (!firstClause && matchWord(code, i, idEnd, 'from')) {
        const afterFrom = skipWsAndComments(code, idEnd, len)
        const qc = code.charCodeAt(afterFrom)
        if (qc === 39 || qc === 34) {
          const strEnd = skipString(code, afterFrom, len, qc)
          if (strEnd <= afterFrom + 1 || code.charCodeAt(strEnd - 1) !== qc)
            return null
          const specifier = code.slice(afterFrom + 1, strEnd - 1).trim()
          let end = skipImportAttributes(code, strEnd, len)
          end = skipTrailingImportWsAndSemi(code, end, len)
          if (excluded && bindings) {
            for (let k = 0; k < bindings.length; k++)
              excluded.add(bindings[k])
          }
          return {
            imp: { start: importStart, end, specifier, namedBraceEnd, namedStart, namedEnd },
            nextPos: end,
          }
        }
        return null
      }

      if (firstClause && !isTypeImport && matchWord(code, i, idEnd, 'type')) {
        const next = skipWsAndComments(code, idEnd, len)
        if (next < len) {
          const nc = code.charCodeAt(next)
          if (nc === 123 || nc === 42 || (isIdentStart(nc) && !matchWord(code, next, scanIdentEnd(code, next, len), 'from'))) {
            isTypeImport = true
            i = next
            continue
          }
        }
      }

      firstClause = false
      if (excluded) {
        const rel = isRelevantIdent(code, i, idEnd, importMap!, filter!, collectAll)
        if (rel)
          (bindings ??= []).push(rel)
      }
      i = skipWsAndComments(code, idEnd, len)
      continue
    }

    return null
  }

  return null
}

export function parseNamedImportsSlice(code: string, start: number, end: number): [string, string][] {
  const result: [string, string][] = []
  let i = start
  while (i < end) {
    i = skipWsAndComments(code, i, end)
    if (i >= end)
      break
    const c = code.charCodeAt(i)
    if (c === 44 || !isIdentStart(c)) {
      i++
      continue
    }
    const idEnd = scanIdentEnd(code, i, end)
    const source = code.slice(i, idEnd)
    i = skipWsAndComments(code, idEnd, end)
    if (source === 'type' && i < end && code.charCodeAt(i) !== 44) {
      const nextEnd = isIdentStart(code.charCodeAt(i)) ? scanIdentEnd(code, i, end) : i
      if (!matchWord(code, i, nextEnd, 'as')) {
        i = skipWsAndComments(code, nextEnd, end)
        if (i < end && isIdentStart(code.charCodeAt(i))) {
          const asEnd = scanIdentEnd(code, i, end)
          if (matchWord(code, i, asEnd, 'as')) {
            i = skipWsAndComments(code, asEnd, end)
            if (i < end && isIdentStart(code.charCodeAt(i)))
              i = scanIdentEnd(code, i, end)
          }
        }
        continue
      }
    }
    let alias = source
    if (i < end && isIdentStart(code.charCodeAt(i))) {
      const kwEnd = scanIdentEnd(code, i, end)
      if (matchWord(code, i, kwEnd, 'as')) {
        i = skipWsAndComments(code, kwEnd, end)
        if (i < end && isIdentStart(code.charCodeAt(i))) {
          const aliasEnd = scanIdentEnd(code, i, end)
          alias = code.slice(i, aliasEnd)
          i = aliasEnd
        }
      }
    }
    result.push([source, alias])
  }
  return result
}

function skipTypeAnnotation(code: string, start: number, len: number, stopAtBrace = false): number {
  let i = start
  let p = 0
  let b = 0
  let c = 0
  let a = 0

  while (i < len) {
    const ch = code.charCodeAt(i)
    if (ch === 32 || ch === 9) {
      i++
      continue
    }
    if (isLineTerminator(ch)) {
      if (p === 0 && b === 0 && c === 0 && a === 0)
        return i
      i++
      continue
    }
    if (ch === 47 && (code.charCodeAt(i + 1) === 47 || code.charCodeAt(i + 1) === 42)) {
      i = skipWsAndComments(code, i, len)
      continue
    }
    if (ch === 39 || ch === 34) {
      i = skipString(code, i, len, ch)
      continue
    }
    if (ch === 96) {
      i = skipTemplateLiteral(code, i + 1, len)
      continue
    }
    if (ch === 40) {
      p++
      i++
      continue
    }
    if (ch === 41) {
      if (p === 0)
        return i
      p--
      i++
      continue
    }
    if (ch === 91) {
      b++
      i++
      continue
    }
    if (ch === 93) {
      if (b === 0)
        return i
      b--
      i++
      continue
    }
    if (ch === 123) {
      if (stopAtBrace && p === 0 && b === 0 && c === 0 && a === 0)
        return i
      c++
      i++
      continue
    }
    if (ch === 125) {
      if (c === 0)
        return i
      c--
      i++
      continue
    }
    if (ch === 60) {
      a++
      i++
      continue
    }
    if (ch === 62) {
      if (a > 0)
        a--
      i++
      continue
    }
    if (ch === 61) {
      if (code.charCodeAt(i + 1) === 62) {
        if (stopAtBrace && p === 0 && b === 0 && c === 0 && a === 0)
          return i
        i += 2
        continue
      }
      if (p === 0 && b === 0 && c === 0 && a === 0)
        return i
      i++
      continue
    }
    if (p === 0 && b === 0 && c === 0 && a === 0) {
      if (ch === 44 || ch === 59)
        return i
      if (ch === 111 && code.charCodeAt(i + 1) === 102 && !isIdentPart(code.charCodeAt(i + 2)))
        return i
      if (ch === 105 && code.charCodeAt(i + 1) === 110 && !isIdentPart(code.charCodeAt(i + 2)))
        return i
    }
    if (isIdentStart(ch)) {
      i = scanIdentEnd(code, i, len)
      continue
    }
    i++
  }
  return i
}

function skipGenericParams(code: string, start: number, len: number): number {
  let i = start + 1
  let depth = 1
  while (i < len && depth > 0) {
    const c = code.charCodeAt(i)
    if (c === 39 || c === 34) {
      i = skipString(code, i, len, c)
    }
    else if (c === 47 && (code.charCodeAt(i + 1) === 47 || code.charCodeAt(i + 1) === 42)) {
      i = skipWsAndComments(code, i, len)
    }
    else if (c === 60) {
      depth++
      i++
    }
    else if (c === 62) {
      if (i > start && code.charCodeAt(i - 1) === 61) {
        i++
        continue
      }
      depth--
      i++
    }
    else if (c === 59 || c === 123 || c === 125) {
      return start
    }
    else {
      i++
    }
  }
  return depth === 0 ? i : start
}

// Skip a template literal body (starting after the opening backtick), including nested
// templates inside ${...} placeholders. Returns the index after the closing backtick.
function skipTemplateLiteral(code: string, i: number, len: number): number {
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === 96)
      return i + 1
    if (c === 92) {
      i += 2
      continue
    }
    if (c === 36 && code.charCodeAt(i + 1) === 123) {
      i = skipTemplatePlaceholder(code, i + 2, len)
      continue
    }
    i++
  }
  return len
}

function skipTemplatePlaceholder(code: string, i: number, len: number): number {
  let depth = 1
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === 39 || c === 34) {
      i = skipString(code, i, len, c)
      continue
    }
    if (c === 96) {
      i = skipTemplateLiteral(code, i + 1, len)
      continue
    }
    if (c === 47 && (code.charCodeAt(i + 1) === 47 || code.charCodeAt(i + 1) === 42)) {
      i = skipWsAndComments(code, i, len)
      continue
    }
    if (c === 123) {
      depth++
    }
    else if (c === 125) {
      depth--
      if (depth === 0)
        return i + 1
    }
    i++
  }
  return len
}

interface TypeArgumentScanCache {
  // Indices of `<` already proven not to close as valid type arguments.
  failedStarts: Set<number>
}

function isObjectTypeMethodSignature(code: string, openParen: number, len: number, prevToken: number, sawNewline: boolean): boolean {
  // A method signature in an object type is preceded by '{', ';', ',' or a line break
  // (not ':' as in a property value like x: ref(1)). Its parameter list is followed by
  // ':' or, when the signature has no return type, by the end of the member (';', ',' or '}').
  // prevToken is the last significant character before the method name, ignoring comments.
  if (prevToken === 58 || (!sawNewline && prevToken !== 123 && prevToken !== 59 && prevToken !== 44)) {
    return false
  }
  // Scan past balanced parentheses of the method signature and check for `: ReturnType`
  let p = openParen + 1
  let depth = 1
  while (p < len && depth > 0) {
    const ch = code.charCodeAt(p)
    if (ch === 39 || ch === 34) {
      p = skipString(code, p, len, ch)
    }
    else if (ch === 96) {
      p = skipTemplateLiteral(code, p + 1, len)
    }
    else if (ch === 47 && (code.charCodeAt(p + 1) === 47 || code.charCodeAt(p + 1) === 42)) {
      p = skipWsAndComments(code, p, len)
    }
    else if (ch === 40) {
      depth++
      p++
    }
    else if (ch === 41) {
      depth--
      p++
    }
    else {
      p++
    }
  }
  if (depth !== 0)
    return false
  const afterParen = skipWsAndComments(code, p, len)
  const next = code.charCodeAt(afterParen)
  return next === 58 || next === 59 || next === 44 || next === 125 || afterParen >= len
}

function trySkipTypeArguments(code: string, start: number, len: number, cache: TypeArgumentScanCache): number {
  if (cache.failedStarts.has(start))
    return -1
  return scanTypeArguments(code, start, len, cache)
}

function scanTypeArguments(code: string, start: number, len: number, cache: TypeArgumentScanCache): number {
  let i = start + 1
  const openAngles: number[] = [start]
  let paren = 0
  let brace = 0
  let bracket = 0
  // Last significant character before the current position, and whether a line
  // break appears between them. Comments and whitespace are not significant.
  let prevToken = 0
  let newlineSinceToken = false
  // Innermost open '(' or '[' inside the current object type, or 0 when the
  // innermost open delimiter is '{'. Method signatures sit directly in the object.
  const delimiters: number[] = []
  const crossesNewline = (from: number, to: number): boolean => {
    for (let k = from; k < to; k++) {
      if (isLineTerminator(code.charCodeAt(k)))
        return true
    }
    return false
  }

  const fail = (): number => {
    for (const pos of openAngles) {
      cache.failedStarts.add(pos)
    }
    return -1
  }

  while (i < len && openAngles.length > 0) {
    const c = code.charCodeAt(i)
    const tokenStart = i
    if (c === 39 || c === 34) {
      i = skipString(code, i, len, c)
    }
    else if (c === 96) {
      i = skipTemplateLiteral(code, i + 1, len)
    }
    else if (c === 47 && (code.charCodeAt(i + 1) === 47 || code.charCodeAt(i + 1) === 42)) {
      i = skipWsAndComments(code, i, len)
    }
    else if (c === 40) {
      paren++
      delimiters.push(c)
      i++
    }
    else if (c === 41) {
      if (paren === 0) {
        return fail()
      }
      paren--
      delimiters.pop()
      i++
    }
    else if (c === 91) {
      bracket++
      delimiters.push(c)
      i++
    }
    else if (c === 93) {
      if (bracket === 0) {
        return fail()
      }
      bracket--
      delimiters.pop()
      i++
    }
    else if (c === 123) {
      brace++
      delimiters.push(c)
      i++
    }
    else if (c === 125) {
      if (brace === 0) {
        return fail()
      }
      brace--
      delimiters.pop()
      i++
    }
    else if (c === 60) {
      openAngles.push(i)
      i++
    }
    else if (c === 62) {
      openAngles.pop()
      i++
    }
    else if (c === 61) {
      if (code.charCodeAt(i + 1) === 62) {
        i += 2
      }
      else if (paren === 0 && brace === 0 && bracket === 0) {
        return fail()
      }
      else {
        i++
      }
    }
    else if (isIdentStart(c) && !isIdentPart(code.charCodeAt(i - 1))) {
      const end = scanIdentEnd(code, i, len)
      const k = skipWsAndComments(code, end, len)
      // A call such as `ref(0)` is a value expression, so this `<` is a comparison.
      // `import(`, `new (`, and object-type method signatures can appear in type positions.
      if (
        code.charCodeAt(k) === 40
        && !matchWord(code, i, end, 'import')
        && !matchWord(code, i, end, 'new')
        && !(
          brace > 0
          && delimiters[delimiters.length - 1] === 123
          && isObjectTypeMethodSignature(code, k, len, prevToken, newlineSinceToken)
        )
      ) {
        return fail()
      }
      i = end
    }
    else if (paren === 0 && brace === 0 && bracket === 0) {
      if (c === 59) {
        return fail()
      }
      if ((c === 38 && code.charCodeAt(i + 1) === 38) || (c === 124 && code.charCodeAt(i + 1) === 124)) {
        return fail()
      }
      i++
    }
    else {
      i++
    }
    // Track the previous significant token for method signature checks.
    if (c === 32 || c === 9 || c === 12 || c === 11) {
      // Whitespace is not significant.
    }
    else if (isLineTerminator(c)) {
      newlineSinceToken = true
    }
    else if (c === 47 && (code.charCodeAt(tokenStart + 1) === 47 || code.charCodeAt(tokenStart + 1) === 42)) {
      if (crossesNewline(tokenStart, i))
        newlineSinceToken = true
    }
    else {
      // A multi-line string or template ends the token here, so only a line break
      // after it counts. Other significant characters are single characters.
      prevToken = code.charCodeAt(i - 1)
      newlineSinceToken = false
    }
  }

  if (openAngles.length !== 0 || paren !== 0 || brace !== 0 || bracket !== 0) {
    return fail()
  }

  // Disambiguate comparisons like `a < b > c` or `a < b > 0` on the same line
  let j = i
  let sawNewline = false
  while (j < len) {
    const ch = code.charCodeAt(j)
    if (ch === 32 || ch === 9 || ch === 12 || ch === 11) {
      j++
    }
    else if (isLineTerminator(ch)) {
      sawNewline = true
      break
    }
    else if (ch === 47 && (code.charCodeAt(j + 1) === 47 || code.charCodeAt(j + 1) === 42)) {
      const next = skipWsAndComments(code, j, len)
      for (let k = j; k < next; k++) {
        if (isLineTerminator(code.charCodeAt(k))) {
          sawNewline = true
          break
        }
      }
      j = next
      if (sawNewline)
        break
    }
    else {
      break
    }
  }

  if (!sawNewline && j < len) {
    const nc = code.charCodeAt(j)
    if (nc === 39 || nc === 34 || (nc >= 48 && nc <= 57)) {
      return -1
    }
    if (isIdentStart(nc)) {
      const nEnd = scanIdentEnd(code, j, len)
      if (
        !matchWord(code, j, nEnd, 'as')
        && !matchWord(code, j, nEnd, 'satisfies')
        && !matchWord(code, j, nEnd, 'in')
        && !matchWord(code, j, nEnd, 'instanceof')
        && !matchWord(code, j, nEnd, 'extends')
      ) {
        return -1
      }
    }
  }

  return i
}

function skipBalancedExpr(code: string, start: number, end: number, stopChar1: number, stopChar2: number): number {
  let j = start
  let p = 0
  let b = 0
  let c = 0
  while (j < end) {
    const ch = code.charCodeAt(j)
    if (ch === 39 || ch === 34) {
      j = skipString(code, j, end, ch)
      continue
    }
    if (ch === 96) {
      j++
      while (j < end) {
        const tc = code.charCodeAt(j)
        if (tc === 92) {
          j += 2
          continue
        }
        if (tc === 96) {
          j++
          break
        }
        j++
      }
      continue
    }
    if (ch === 47 && (code.charCodeAt(j + 1) === 47 || code.charCodeAt(j + 1) === 42)) {
      j = skipWsAndComments(code, j, end)
      continue
    }
    if (ch === 40) {
      p++
      j++
      continue
    }
    if (ch === 41) {
      if (p === 0)
        break
      p--
      j++
      continue
    }
    if (ch === 91) {
      b++
      j++
      continue
    }
    if (ch === 93) {
      if (b === 0)
        break
      b--
      j++
      continue
    }
    if (ch === 123) {
      c++
      j++
      continue
    }
    if (ch === 125) {
      if (c === 0)
        break
      c--
      j++
      continue
    }
    if (p === 0 && b === 0 && c === 0 && (ch === stopChar1 || ch === stopChar2))
      break
    j++
  }
  return j
}

function parseBindingPattern(
  code: string,
  start: number,
  end: number,
  map: Map<string, Import>,
  filter: ImportMapFilter,
  collectAll: boolean,
  outBindings: string[],
  outExprRanges: number[] | null,
  skipTsParamModifiers = false,
): number {
  const i = skipWsAndComments(code, start, end)
  if (i >= end)
    return i
  const c = code.charCodeAt(i)

  if (c === 46 && code.charCodeAt(i + 1) === 46 && code.charCodeAt(i + 2) === 46)
    return parseBindingPattern(code, i + 3, end, map, filter, collectAll, outBindings, outExprRanges, false)

  if (c === 123) {
    let j = i + 1
    while (j < end) {
      j = skipWsAndComments(code, j, end)
      if (j >= end)
        break
      const ch = code.charCodeAt(j)
      if (ch === 125)
        return j + 1
      if (ch === 44) {
        j++
        continue
      }
      if (ch === 46 && code.charCodeAt(j + 1) === 46 && code.charCodeAt(j + 2) === 46) {
        j = parseBindingPattern(code, j + 3, end, map, filter, collectAll, outBindings, outExprRanges, false)
        continue
      }
      if (ch === 91) {
        const exprStart = j + 1
        const exprEnd = skipBalancedExpr(code, exprStart, end, 93, -1)
        if (outExprRanges && exprEnd > exprStart)
          outExprRanges.push(exprStart, exprEnd)
        j = exprEnd < end && code.charCodeAt(exprEnd) === 93 ? exprEnd + 1 : exprEnd
        j = skipWsAndComments(code, j, end)
        if (j < end && code.charCodeAt(j) === 58)
          j = parseBindingPattern(code, j + 1, end, map, filter, collectAll, outBindings, outExprRanges, false)
      }
      else if (ch === 39 || ch === 34) {
        j = skipWsAndComments(code, skipString(code, j, end, ch), end)
        if (j < end && code.charCodeAt(j) === 58)
          j = parseBindingPattern(code, j + 1, end, map, filter, collectAll, outBindings, outExprRanges, false)
      }
      else if (ch >= 48 && ch <= 57) {
        j = skipWsAndComments(code, scanNumberEnd(code, j, end), end)
        if (j < end && code.charCodeAt(j) === 58)
          j = parseBindingPattern(code, j + 1, end, map, filter, collectAll, outBindings, outExprRanges, false)
      }
      else if (isIdentStart(ch)) {
        const idEnd = scanIdentEnd(code, j, end)
        const afterId = skipWsAndComments(code, idEnd, end)
        if (afterId < end && code.charCodeAt(afterId) === 58) {
          j = parseBindingPattern(code, afterId + 1, end, map, filter, collectAll, outBindings, outExprRanges, false)
        }
        else {
          const rel = isRelevantIdent(code, j, idEnd, map, filter, collectAll)
          if (rel)
            outBindings.push(rel)
          j = afterId
        }
      }
      else {
        j++
        continue
      }
      j = skipWsAndComments(code, j, end)
      if (j < end && code.charCodeAt(j) === 61 && code.charCodeAt(j + 1) !== 62) {
        const exprStart = j + 1
        const exprEnd = skipBalancedExpr(code, exprStart, end, 44, 125)
        if (outExprRanges && exprEnd > exprStart)
          outExprRanges.push(exprStart, exprEnd)
        j = exprEnd
      }
    }
    return j
  }

  if (c === 91) {
    let j = i + 1
    while (j < end) {
      j = skipWsAndComments(code, j, end)
      if (j >= end)
        break
      const ch = code.charCodeAt(j)
      if (ch === 93)
        return j + 1
      if (ch === 44) {
        j++
        continue
      }
      j = parseBindingPattern(code, j, end, map, filter, collectAll, outBindings, outExprRanges, false)
      j = skipWsAndComments(code, j, end)
      if (j < end && code.charCodeAt(j) === 61 && code.charCodeAt(j + 1) !== 62) {
        const exprStart = j + 1
        const exprEnd = skipBalancedExpr(code, exprStart, end, 44, 93)
        if (outExprRanges && exprEnd > exprStart)
          outExprRanges.push(exprStart, exprEnd)
        j = exprEnd
      }
    }
    return j
  }

  if (isIdentStart(c)) {
    let idStart = i
    let idEnd = scanIdentEnd(code, idStart, end)
    if (skipTsParamModifiers) {
      while (
        matchWord(code, idStart, idEnd, 'public')
        || matchWord(code, idStart, idEnd, 'private')
        || matchWord(code, idStart, idEnd, 'protected')
        || matchWord(code, idStart, idEnd, 'readonly')
        || matchWord(code, idStart, idEnd, 'override')
      ) {
        const next = skipWsAndComments(code, idEnd, end)
        if (next < end && isIdentStart(code.charCodeAt(next))) {
          idStart = next
          idEnd = scanIdentEnd(code, idStart, end)
        }
        else {
          break
        }
      }
    }
    const rel = isRelevantIdent(code, idStart, idEnd, map, filter, collectAll)
    if (rel)
      outBindings.push(rel)
    return idEnd
  }

  return i + 1
}

function extractParamBindings(
  code: string,
  start: number,
  end: number,
  map: Map<string, Import>,
  filter: ImportMapFilter,
  collectAll: boolean,
): string[] | undefined {
  let out: string[] | undefined
  let i = start
  while (i < end) {
    i = skipWsAndComments(code, i, end)
    if (i >= end)
      break
    if (code.charCodeAt(i) === 44) {
      i++
      continue
    }
    const buf = out ?? []
    const prevLen = buf.length
    i = parseBindingPattern(code, i, end, map, filter, collectAll, buf, null, true)
    if (!out && buf.length > prevLen)
      out = buf
    i = skipWsAndComments(code, i, end)
    if (i < end && code.charCodeAt(i) === 63)
      i = skipWsAndComments(code, i + 1, end)
    if (i < end && code.charCodeAt(i) === 58)
      i = skipWsAndComments(code, skipTypeAnnotation(code, i + 1, end), end)
    if (i < end && code.charCodeAt(i) === 61 && code.charCodeAt(i + 1) !== 62)
      i = skipBalancedExpr(code, i + 1, end, 44, 41)
  }
  return out
}

function isValidOccurrenceAfter(code: string, pos: number, len: number, prevK: number): boolean {
  let j = pos
  let seenNL = false
  while (j < len) {
    const c = code.charCodeAt(j)
    if (c === 32 || c === 9 || c === 12 || c === 11) {
      j++
    }
    else if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) {
      seenNL = true
      j++
    }
    else if (c === 47) {
      const c2 = code.charCodeAt(j + 1)
      if (c2 === 47) {
        j += 2
        while (j < len && !isLineTerminator(code.charCodeAt(j)))
          j++
      }
      else if (c2 === 42) {
        j += 2
        while (j < len && !(code.charCodeAt(j) === 42 && code.charCodeAt(j + 1) === 47))
          j++
        j = j < len ? j + 2 : len
      }
      else {
        break
      }
    }
    else if (c === 0xA0 || c === 0xFEFF) {
      j++
    }
    else {
      break
    }
  }

  if (j >= len)
    return true

  const nc = code.charCodeAt(j)
  if (nc === 58)
    return prevK === K_QUESTION || prevK === K_KW_CASE || prevK === K_COLON
  if (nc === 123)
    return prevK === K_KW_EXTENDS
  if (nc === 61 || nc === 33)
    return code.charCodeAt(j + 1) === 61
  if (nc < 128 && FOLLOW_OK[nc])
    return true
  if (seenNL)
    return true
  if (nc === 105) {
    const idEnd = scanIdentEnd(code, j, len)
    if (matchWord(code, j, idEnd, 'in') || matchWord(code, j, idEnd, 'instanceof'))
      return true
  }
  return false
}

function tryHandleExportFrom(
  code: string,
  clauseStart: number,
  len: number,
  excluded: Set<string>,
  importMap: Map<string, Import>,
  filter: ImportMapFilter,
  collectAll: boolean,
): number {
  let j = clauseStart
  const c = code.charCodeAt(j)
  let names: string[] | undefined

  if (c === 42) {
    j = skipWsAndComments(code, j + 1, len)
    if (j < len && isIdentStart(code.charCodeAt(j))) {
      const kwEnd = scanIdentEnd(code, j, len)
      if (matchWord(code, j, kwEnd, 'as')) {
        j = skipWsAndComments(code, kwEnd, len)
        if (j < len && isIdentStart(code.charCodeAt(j))) {
          const nsEnd = scanIdentEnd(code, j, len)
          const rel = isRelevantIdent(code, j, nsEnd, importMap, filter, collectAll)
          if (rel)
            (names ??= []).push(rel)
          j = skipWsAndComments(code, nsEnd, len)
        }
      }
    }
  }
  else if (c === 123) {
    j++
    while (j < len) {
      j = skipWsAndComments(code, j, len)
      if (j >= len)
        return -1
      const ch = code.charCodeAt(j)
      if (ch === 125) {
        j++
        break
      }
      if (ch === 44) {
        j++
        continue
      }
      let localStart = -1
      let localEnd = -1
      if (ch === 39 || ch === 34) {
        j = skipWsAndComments(code, skipString(code, j, len, ch), len)
      }
      else if (isIdentStart(ch)) {
        const idEnd = scanIdentEnd(code, j, len)
        if (matchWord(code, j, idEnd, 'type')) {
          const next = skipWsAndComments(code, idEnd, len)
          const nc = code.charCodeAt(next)
          if (next < len && nc !== 44 && nc !== 125 && !matchWord(code, next, scanIdentEnd(code, next, len), 'as')) {
            j = next
            continue
          }
        }
        localStart = j
        localEnd = idEnd
        j = skipWsAndComments(code, idEnd, len)
      }
      else {
        return -1
      }
      if (j < len && isIdentStart(code.charCodeAt(j))) {
        const kwEnd = scanIdentEnd(code, j, len)
        if (matchWord(code, j, kwEnd, 'as')) {
          j = skipWsAndComments(code, kwEnd, len)
          if (j < len && isIdentStart(code.charCodeAt(j))) {
            localStart = j
            localEnd = scanIdentEnd(code, j, len)
            j = skipWsAndComments(code, localEnd, len)
          }
          else if (j < len && (code.charCodeAt(j) === 39 || code.charCodeAt(j) === 34)) {
            localStart = -1
            j = skipWsAndComments(code, skipString(code, j, len, code.charCodeAt(j)), len)
          }
        }
      }
      if (localStart !== -1) {
        const rel = isRelevantIdent(code, localStart, localEnd, importMap, filter, collectAll)
        if (rel)
          (names ??= []).push(rel)
      }
    }
    j = skipWsAndComments(code, j, len)
  }
  else {
    return -1
  }

  if (j >= len || !isIdentStart(code.charCodeAt(j)))
    return -1
  const fromEnd = scanIdentEnd(code, j, len)
  if (!matchWord(code, j, fromEnd, 'from'))
    return -1
  const strPos = skipWsAndComments(code, fromEnd, len)
  const qc = code.charCodeAt(strPos)
  if (qc !== 39 && qc !== 34)
    return -1
  const strEnd = skipString(code, strPos, len, qc)

  if (names) {
    for (let k = 0; k < names.length; k++)
      excluded.add(names[k])
  }
  return strEnd
}

// Reusable flat scratch stacks for synchronous `scanCode` (zero GC per file)
const scopeStartArr: number[] = [0]
const scopeEnclosingFnArr: number[] = [0]
const scopeIsExprArr: number[] = [0]
const scopeObjArr: (Scope | undefined)[] = [undefined]

const parenOpenArr: number[] = []
const parenKindArr: number[] = []
const parenCanMethodArr: number[] = []
const parenForBindingsArr: (string[] | undefined)[] = []

const declBraceArr: number[] = []
const declParenArr: number[] = []
const declBracketArr: number[] = []
const declTargetDepthArr: number[] = []
const declIsForArr: number[] = []

const tplBraceArr: number[] = []

const arrowScopeArr: (Scope | undefined)[] = []
const arrowBraceArr: number[] = []
const arrowParenArr: number[] = []
const arrowBracketArr: number[] = []

function recordOcc(map: Map<string, number | number[]>, name: string, pos: number) {
  const existing = map.get(name)
  if (existing === undefined)
    map.set(name, pos)
  else if (typeof existing === 'number')
    map.set(name, [existing, pos])
  else
    existing.push(pos)
}

function addShadowScope(shadowScopes: Map<string, Scope[]>, name: string, scope: Scope) {
  const list = shadowScopes.get(name)
  if (list)
    list.push(scope)
  else
    shadowScopes.set(name, [scope])
}

/**
 * Single-pass O(N) JS/TS scanner with register-resident loop, jump-table dispatch,
 * and reusable flat stacks.
 */
export function scanCode(
  code: string,
  importMap: Map<string, Import>,
  filter: ImportMapFilter,
  collectAllIdentifiers: boolean,
  rangeStart = 0,
  rangeEnd = code.length,
  allowTypeArguments = true,
): ScanCodeResult {
  const len = rangeEnd
  const staticImports: ScannedStaticImport[] = []
  const excluded = new Set<string>()
  const rawOccurrences = new Map<string, number | number[]>()
  let shadowScopes: Map<string, Scope[]> | undefined
  let cjsHoistableFns: CJSHoistableFn[] | undefined

  const isNested = rangeStart > 0 || rangeEnd < code.length
  const sStart = isNested ? [rangeStart] : scopeStartArr
  const sEnclFn = isNested ? [0] : scopeEnclosingFnArr
  const sIsExpr = isNested ? [0] : scopeIsExprArr
  const sObj: (Scope | undefined)[] = isNested ? [undefined] : scopeObjArr
  const pOpen = isNested ? [] : parenOpenArr
  const pKind = isNested ? [] : parenKindArr
  const pCanMethod = isNested ? [] : parenCanMethodArr
  const pForBind: (string[] | undefined)[] = isNested ? [] : parenForBindingsArr
  const dBrace = isNested ? [] : declBraceArr
  const dParen = isNested ? [] : declParenArr
  const dBracket = isNested ? [] : declBracketArr
  const dTarget = isNested ? [] : declTargetDepthArr
  const dIsFor = isNested ? [] : declIsForArr
  const tBrace = isNested ? [] : tplBraceArr
  const aScope: (Scope | undefined)[] = isNested ? [] : arrowScopeArr
  const aBrace = isNested ? [] : arrowBraceArr
  const aParen = isNested ? [] : arrowParenArr
  const aBracket = isNested ? [] : arrowBracketArr

  sStart[0] = rangeStart
  sEnclFn[0] = 0
  sIsExpr[0] = 0
  sObj[0] = undefined

  let scopeDepth = 0
  let enclosingFnDepth = 0
  let parenTop = 0
  let declTop = 0
  let tplTop = 0
  let arrowTop = 0

  let braceDepth = 0
  let parenDepth = 0
  let bracketDepth = 0

  let hasESM = false
  let hasCJS = false

  let prevKind = K_START
  const typeArgCache: TypeArgumentScanCache = { failedStarts: new Set() }
  let prevEnd = rangeStart
  let hadNewline = false
  let lastIdentWasMemberOrExtends = false

  let pendingBraceIsFn = false
  let pendingBraceStart = -1
  let pendingBraceBindings: string[] | undefined
  let pendingFnName: string | undefined

  let i = rangeStart
  if (i === 0 && len >= 2 && code.charCodeAt(0) === 35 && code.charCodeAt(1) === 33) {
    i = 2
    while (i < len && !isLineTerminator(code.charCodeAt(i)))
      i++
  }

  // Flag for jumping to shared var/let/const binding-pattern handler
  let parseDeclFrom = -1
  let parseDeclTarget = 0
  let parseDeclIsFor = false

  while (i < len) {
    // Shared inline binding parser for `const`/`let`/`var` and `,` continuations
    if (parseDeclFrom !== -1) {
      let cur = parseDeclFrom
      parseDeclFrom = -1
      while (true) {
        if (cur < len && code.charCodeAt(cur) < 128 && IDENT_START[code.charCodeAt(cur)]) {
          let bEnd = cur + 1
          while (bEnd < len) {
            const bc = code.charCodeAt(bEnd)
            if (bc < 128 && IDENT_PART[bc])
              bEnd++
            else if (bc >= 128 && isIdentPart(bc))
              bEnd++
            else
              break
          }
          const rel = isRelevantIdent(code, cur, bEnd, importMap, filter, collectAllIdentifiers)
          if (rel) {
            if (parseDeclIsFor)
              (pForBind[parenTop - 1] ??= []).push(rel)
            else if (parseDeclTarget === 0)
              excluded.add(rel)
            else
              addShadowScope(shadowScopes ??= new Map(), rel, sObj[parseDeclTarget] ??= { start: sStart[parseDeclTarget], end: len })
          }
          cur = bEnd
        }
        else {
          const binds: string[] = []
          const exprs: number[] = []
          cur = parseBindingPattern(code, cur, len, importMap, filter, collectAllIdentifiers, binds, exprs)
          for (let k = 0; k < binds.length; k++) {
            if (parseDeclIsFor)
              (pForBind[parenTop - 1] ??= []).push(binds[k])
            else if (parseDeclTarget === 0)
              excluded.add(binds[k])
            else
              addShadowScope(shadowScopes ??= new Map(), binds[k], sObj[parseDeclTarget] ??= { start: sStart[parseDeclTarget], end: len })
          }
          for (let k = 0; k < exprs.length; k += 2) {
            const sub = scanCode(code, importMap, filter, collectAllIdentifiers, exprs[k], exprs[k + 1], allowTypeArguments)
            for (const [n, p] of sub.occurrenceMap)
              recordOcc(rawOccurrences, n, p)
          }
        }
        cur = skipWsAndComments(code, cur, len)
        if (cur < len && code.charCodeAt(cur) === 33 && code.charCodeAt(cur + 1) === 58)
          cur++
        if (cur < len && code.charCodeAt(cur) === 58)
          cur = skipWsAndComments(code, skipTypeAnnotation(code, cur + 1, len), len)
        if (cur < len && code.charCodeAt(cur) === 61 && code.charCodeAt(cur + 1) !== 62) {
          i = cur + 1
          prevKind = K_REGEX_PUNCT
          prevEnd = i
          hadNewline = false
          break
        }
        if (cur < len && code.charCodeAt(cur) === 44) {
          cur = skipWsAndComments(code, cur + 1, len)
          continue
        }
        i = cur
        declTop--
        prevKind = K_IDENT
        prevEnd = i
        hadNewline = false
        break
      }
      if (i >= len)
        break
    }

    const c = code.charCodeAt(i)

    // 1. Tight ASCII whitespace run (branch #1: ~30% of all characters)
    if (c <= 32) {
      if (c === 32 || c === 9) {
        i++
        while (i < len) {
          const w = code.charCodeAt(i)
          if (w === 32 || w === 9) {
            i++
          }
          else if (w === 10 || w === 13) {
            hadNewline = true
            i++
          }
          else {
            break
          }
        }
        continue
      }
      if (c === 10 || c === 13) {
        hadNewline = true
        i++
        continue
      }
      if (c === 12 || c === 11) {
        i++
        continue
      }
    }

    // 2. Identifiers & Keywords (branch #2: #1 most common token!)
    if ((c < 128 && IDENT_START[c]) || (c >= 128 && isIdentStart(c))) {
      const idStart = i
      i++
      while (i < len) {
        const c2 = code.charCodeAt(i)
        if (c2 < 128) {
          if (IDENT_PART[c2])
            i++
          else
            break
        }
        else if (isIdentPart(c2)) {
          i++
        }
        else {
          break
        }
      }
      const idEnd = i
      const idLen = idEnd - idStart
      const prevK = prevKind
      const prevE = prevEnd
      const nl = hadNewline
      hadNewline = false

      if (nl && ((MASK_EXPR_END >> prevK) & 1)) {
        if (declTop > 0) {
          const dt = declTop - 1
          if (braceDepth === dBrace[dt] && parenDepth === dParen[dt] && bracketDepth === dBracket[dt])
            declTop = dt
        }
        while (arrowTop > 0) {
          const at = arrowTop - 1
          if (braceDepth <= aBrace[at] && parenDepth <= aParen[at] && bracketDepth <= aBracket[at]) {
            aScope[at]!.end = idStart
            aScope[at] = undefined
            arrowTop = at
          }
          else {
            break
          }
        }
      }

      if (prevK === K_DOT) {
        lastIdentWasMemberOrExtends = true
        prevKind = K_IDENT
        prevEnd = idEnd
        pendingBraceIsFn = false
        pendingBraceStart = -1
        pendingBraceBindings = undefined
        pendingFnName = undefined
        continue
      }

      lastIdentWasMemberOrExtends = prevK === K_KW_EXTENDS

      // Keyword dispatch on (c, idLen) — zero string slicing
      let handledKw = false
      switch (c) {
        case 105: { // import, if, in, instanceof
          if (idLen === 6 && matchWord(code, idStart, idEnd, 'import')) {
            const parsed = tryParseStaticImport(code, idStart, idEnd, len, excluded, importMap, filter, collectAllIdentifiers)
            if (parsed) {
              hasESM = true
              staticImports.push(parsed.imp)
              i = parsed.nextPos
              prevKind = K_SEMI
              prevEnd = i
              handledKw = true
              break
            }
            const afterImp = skipWsAndComments(code, idEnd, len)
            if (afterImp < len && code.charCodeAt(afterImp) === 46) {
              const afterDot = skipWsAndComments(code, afterImp + 1, len)
              if (afterDot < len && isIdentStart(code.charCodeAt(afterDot)) && matchWord(code, afterDot, scanIdentEnd(code, afterDot, len), 'meta'))
                hasESM = true
            }
            prevKind = K_IDENT
            prevEnd = idEnd
            handledKw = true
          }
          else if (idLen === 2 && code.charCodeAt(idStart + 1) === 102) {
            prevKind = K_KW_CONTROL
            prevEnd = idEnd
            handledKw = true
          }
          else if ((idLen === 2 && code.charCodeAt(idStart + 1) === 110) || (idLen === 10 && matchWord(code, idStart, idEnd, 'instanceof'))) {
            prevKind = K_KW_REGEX_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 99: { // const, class, catch, case
          if (idLen === 5 && matchWord(code, idStart, idEnd, 'const')) {
            if (
              !nl
              && prevK === K_IDENT
              && prevE >= 2
              && code.charCodeAt(prevE - 2) === 97
              && code.charCodeAt(prevE - 1) === 115
              && (prevE === 2 || !isIdentPart(code.charCodeAt(prevE - 3)))
            ) {
              prevKind = K_IDENT
              prevEnd = idEnd
              handledKw = true
              break
            }
            const np = skipWsAndComments(code, idEnd, len)
            if (np < len && isIdentStart(code.charCodeAt(np))) {
              const kwEnd = scanIdentEnd(code, np, len)
              if (matchWord(code, np, kwEnd, 'enum')) {
                const namePos = skipWsAndComments(code, kwEnd, len)
                if (namePos < len && isIdentStart(code.charCodeAt(namePos))) {
                  const nameEnd = scanIdentEnd(code, namePos, len)
                  const rel = isRelevantIdent(code, namePos, nameEnd, importMap, filter, collectAllIdentifiers)
                  if (rel) {
                    if (scopeDepth === 0)
                      excluded.add(rel)
                    else
                      addShadowScope(shadowScopes ??= new Map(), rel, sObj[scopeDepth] ??= { start: sStart[scopeDepth], end: len })
                  }
                  i = nameEnd
                  prevKind = K_IDENT
                  prevEnd = i
                  handledKw = true
                  break
                }
              }
            }
            const isForHdr = parenTop > 0 && pKind[parenTop - 1] === PAREN_FOR
            dBrace[declTop] = braceDepth
            dParen[declTop] = parenDepth
            dBracket[declTop] = bracketDepth
            dTarget[declTop] = scopeDepth
            dIsFor[declTop] = isForHdr ? 1 : 0
            declTop++
            parseDeclFrom = np
            parseDeclTarget = scopeDepth
            parseDeclIsFor = isForHdr
            handledKw = true
          }
          else if (idLen === 5 && matchWord(code, idStart, idEnd, 'class')) {
            const np = skipWsAndComments(code, idEnd, len)
            if (np < len && isIdentStart(code.charCodeAt(np))) {
              const nameEnd = scanIdentEnd(code, np, len)
              if (!matchWord(code, np, nameEnd, 'extends')) {
                const rel = isRelevantIdent(code, np, nameEnd, importMap, filter, collectAllIdentifiers)
                if (rel) {
                  if (scopeDepth === 0)
                    excluded.add(rel)
                  else
                    addShadowScope(shadowScopes ??= new Map(), rel, sObj[scopeDepth] ??= { start: sStart[scopeDepth], end: len })
                }
                i = nameEnd
              }
            }
            prevKind = K_KW_CLASS
            prevEnd = i
            handledKw = true
          }
          else if (idLen === 5 && matchWord(code, idStart, idEnd, 'catch')) {
            const np = skipWsAndComments(code, idEnd, len)
            if (np < len && code.charCodeAt(np) === 40) {
              const catchBinds: string[] = []
              const exprs: number[] = []
              let cur = parseBindingPattern(code, np + 1, len, importMap, filter, collectAllIdentifiers, catchBinds, exprs)
              cur = skipWsAndComments(code, cur, len)
              if (cur < len && code.charCodeAt(cur) === 58)
                cur = skipWsAndComments(code, skipTypeAnnotation(code, cur + 1, len), len)
              if (cur < len && code.charCodeAt(cur) === 41) {
                for (let k = 0; k < exprs.length; k += 2) {
                  const sub = scanCode(code, importMap, filter, collectAllIdentifiers, exprs[k], exprs[k + 1], allowTypeArguments)
                  for (const [n, p] of sub.occurrenceMap)
                    recordOcc(rawOccurrences, n, p)
                }
                i = cur + 1
                pendingBraceIsFn = false
                pendingBraceStart = catchBinds.length > 0 ? np : -1
                pendingBraceBindings = catchBinds.length > 0 ? catchBinds : undefined
                pendingFnName = undefined
                prevKind = K_RPAREN_CTRL
                prevEnd = i
                continue
              }
            }
            prevKind = K_KW_CONTROL
            prevEnd = idEnd
            handledKw = true
          }
          else if (idLen === 4 && matchWord(code, idStart, idEnd, 'case')) {
            prevKind = K_KW_CASE
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 108: { // let
          if (idLen === 3 && code.charCodeAt(idStart + 1) === 101 && code.charCodeAt(idStart + 2) === 116) {
            const np = skipWsAndComments(code, idEnd, len)
            if (np < len) {
              const nc = code.charCodeAt(np)
              if (isIdentStart(nc) || nc === 123 || nc === 91) {
                const isForHdr = parenTop > 0 && pKind[parenTop - 1] === PAREN_FOR
                dBrace[declTop] = braceDepth
                dParen[declTop] = parenDepth
                dBracket[declTop] = bracketDepth
                dTarget[declTop] = scopeDepth
                dIsFor[declTop] = isForHdr ? 1 : 0
                declTop++
                parseDeclFrom = np
                parseDeclTarget = scopeDepth
                parseDeclIsFor = isForHdr
                handledKw = true
              }
            }
          }
          break
        }

        case 118: { // var, void
          if (idLen === 3 && code.charCodeAt(idStart + 1) === 97 && code.charCodeAt(idStart + 2) === 114) {
            dBrace[declTop] = braceDepth
            dParen[declTop] = parenDepth
            dBracket[declTop] = bracketDepth
            dTarget[declTop] = enclosingFnDepth
            dIsFor[declTop] = 0
            declTop++
            parseDeclFrom = skipWsAndComments(code, idEnd, len)
            parseDeclTarget = enclosingFnDepth
            parseDeclIsFor = false
            handledKw = true
          }
          else if (idLen === 4 && matchWord(code, idStart, idEnd, 'void')) {
            prevKind = K_KW_EXPR_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 101: { // export, exports, extends, else
          if (idLen === 6 && matchWord(code, idStart, idEnd, 'export')) {
            const np = skipWsAndComments(code, idEnd, len)
            if (np < len) {
              const nc = code.charCodeAt(np)
              if (nc === 42 || nc === 123) {
                hasESM = true
                const afterExp = tryHandleExportFrom(code, np, len, excluded, importMap, filter, collectAllIdentifiers)
                if (afterExp !== -1) {
                  i = afterExp
                  prevKind = K_STRING
                  prevEnd = i
                  handledKw = true
                  break
                }
              }
              else if (isIdentStart(nc)) {
                const nEnd = scanIdentEnd(code, np, len)
                if (
                  matchWord(code, np, nEnd, 'default')
                  || matchWord(code, np, nEnd, 'const')
                  || matchWord(code, np, nEnd, 'let')
                  || matchWord(code, np, nEnd, 'var')
                  || matchWord(code, np, nEnd, 'function')
                  || matchWord(code, np, nEnd, 'class')
                  || matchWord(code, np, nEnd, 'type')
                  || matchWord(code, np, nEnd, 'interface')
                  || matchWord(code, np, nEnd, 'async')
                ) {
                  hasESM = true
                  if (matchWord(code, np, nEnd, 'type')) {
                    const afterType = skipWsAndComments(code, nEnd, len)
                    if (afterType < len && (code.charCodeAt(afterType) === 123 || code.charCodeAt(afterType) === 42)) {
                      const afterExp = tryHandleExportFrom(code, afterType, len, excluded, importMap, filter, collectAllIdentifiers)
                      if (afterExp !== -1) {
                        i = afterExp
                        prevKind = K_STRING
                        prevEnd = i
                        handledKw = true
                        break
                      }
                    }
                  }
                }
              }
            }
            prevKind = K_KW_REGEX_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          else if (idLen === 7 && matchWord(code, idStart, idEnd, 'exports')) {
            if (code.charCodeAt(idEnd) === 46 && isIdentStart(code.charCodeAt(idEnd + 1)))
              hasCJS = true
          }
          else if (idLen === 7 && matchWord(code, idStart, idEnd, 'extends')) {
            prevKind = K_KW_EXTENDS
            prevEnd = idEnd
            handledKw = true
          }
          else if (idLen === 4 && matchWord(code, idStart, idEnd, 'else')) {
            prevKind = K_KW_REGEX_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 102: { // function, for
          if (idLen === 8 && matchWord(code, idStart, idEnd, 'function')) {
            let pos = skipWsAndComments(code, idEnd, len)
            let isGen = false
            if (pos < len && code.charCodeAt(pos) === 42) {
              isGen = true
              pos = skipWsAndComments(code, pos + 1, len)
            }
            let nameStart = -1
            let nameEnd = -1
            if (pos < len && isIdentStart(code.charCodeAt(pos))) {
              nameStart = pos
              nameEnd = scanIdentEnd(code, pos, len)
              pos = skipWsAndComments(code, nameEnd, len)
            }
            let hasGeneric = false
            if (pos < len && code.charCodeAt(pos) === 60) {
              const afterGen = skipGenericParams(code, pos, len)
              if (afterGen > pos) {
                hasGeneric = true
                pos = skipWsAndComments(code, afterGen, len)
              }
            }
            const hasParen = pos < len && code.charCodeAt(pos) === 40
            pendingBraceIsFn = false
            pendingBraceStart = -1
            pendingBraceBindings = undefined
            pendingFnName = undefined

            if (!hasParen && !hasGeneric) {
              prevKind = K_KW_FUNCTION
              prevEnd = idEnd
              continue
            }

            if (nameStart !== -1) {
              const rel = isRelevantIdent(code, nameStart, nameEnd, importMap, filter, collectAllIdentifiers)
              if (rel) {
                const isAfterAsync = prevK === K_KW_ASYNC && !nl
                if ((MASK_FN_EXPR_PREFIX >> prevK) & 1) {
                  pendingFnName = rel
                }
                else if (scopeDepth === 0) {
                  excluded.add(rel)
                }
                else if (!isAfterAsync && !isGen && scopeDepth !== enclosingFnDepth) {
                  const blockSc = sObj[scopeDepth] ??= { start: sStart[scopeDepth], end: len }
                  const fnSc = enclosingFnDepth === 0 ? null : (sObj[enclosingFnDepth] ??= { start: sStart[enclosingFnDepth], end: len })
                  ;(cjsHoistableFns ??= []).push({ name: rel, blockScope: blockSc, fnScope: fnSc })
                }
                else {
                  addShadowScope(shadowScopes ??= new Map(), rel, sObj[scopeDepth] ??= { start: sStart[scopeDepth], end: len })
                }
              }
            }

            if (hasParen) {
              i = pos + 1
              parenDepth++
              pOpen[parenTop] = pos
              pKind[parenTop] = PAREN_FN_PARAMS
              pCanMethod[parenTop] = 0
              pForBind[parenTop] = undefined
              parenTop++
              prevKind = K_REGEX_PUNCT
              prevEnd = i
              continue
            }

            i = pos
            prevKind = K_KW_FUNCTION
            prevEnd = i
            continue
          }
          else if (idLen === 3 && code.charCodeAt(idStart + 1) === 111 && code.charCodeAt(idStart + 2) === 114) {
            let np = skipWsAndComments(code, idEnd, len)
            if (np < len && isIdentStart(code.charCodeAt(np))) {
              const kwEnd = scanIdentEnd(code, np, len)
              if (matchWord(code, np, kwEnd, 'await'))
                np = skipWsAndComments(code, kwEnd, len)
            }
            if (np < len && code.charCodeAt(np) === 40) {
              i = np + 1
              parenDepth++
              pOpen[parenTop] = np
              pKind[parenTop] = PAREN_FOR
              pCanMethod[parenTop] = 0
              pForBind[parenTop] = undefined
              parenTop++
              prevKind = K_REGEX_PUNCT
              prevEnd = i
              handledKw = true
            }
            else {
              prevKind = K_KW_CONTROL
              prevEnd = idEnd
              handledKw = true
            }
          }
          break
        }

        case 114: { // return, require
          if (idLen === 6 && matchWord(code, idStart, idEnd, 'return')) {
            prevKind = K_KW_EXPR_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          else if (idLen === 7 && matchWord(code, idStart, idEnd, 'require')) {
            const np = skipWsAndComments(code, idEnd, len)
            if (np < len && code.charCodeAt(np) === 40)
              hasCJS = true
          }
          break
        }

        case 97: { // async, await
          if (idLen === 5 && matchWord(code, idStart, idEnd, 'async')) {
            prevKind = K_KW_ASYNC
            prevEnd = idEnd
            handledKw = true
          }
          else if (idLen === 5 && matchWord(code, idStart, idEnd, 'await')) {
            prevKind = K_KW_EXPR_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 109: { // module.exports
          if (idLen === 6 && matchWord(code, idStart, idEnd, 'module') && code.charCodeAt(idEnd) === 46) {
            const expStart = idEnd + 1
            if (matchWord(code, expStart, scanIdentEnd(code, expStart, len), 'exports'))
              hasCJS = true
          }
          break
        }

        case 103: { // global.x
          if (idLen === 6 && matchWord(code, idStart, idEnd, 'global') && code.charCodeAt(idEnd) === 46 && isIdentStart(code.charCodeAt(idEnd + 1)))
            hasCJS = true
          break
        }

        case 116: { // throw, typeof
          if ((idLen === 5 && matchWord(code, idStart, idEnd, 'throw')) || (idLen === 6 && matchWord(code, idStart, idEnd, 'typeof'))) {
            prevKind = K_KW_EXPR_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 100: { // default, delete, do
          if ((idLen === 7 && matchWord(code, idStart, idEnd, 'default')) || (idLen === 2 && code.charCodeAt(idStart + 1) === 111)) {
            prevKind = K_KW_REGEX_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          else if (idLen === 6 && matchWord(code, idStart, idEnd, 'delete')) {
            prevKind = K_KW_EXPR_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 110: { // new
          if (idLen === 3 && code.charCodeAt(idStart + 1) === 101 && code.charCodeAt(idStart + 2) === 119) {
            prevKind = K_KW_EXPR_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 111: { // of (contextual keyword only inside `for (... of ...)`)
          if (idLen === 2 && code.charCodeAt(idStart + 1) === 102 && parenTop > 0 && pKind[parenTop - 1] === PAREN_FOR) {
            prevKind = K_KW_REGEX_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 115: { // switch
          if (idLen === 6 && matchWord(code, idStart, idEnd, 'switch')) {
            prevKind = K_KW_CONTROL
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 119: { // while, with
          if ((idLen === 5 && matchWord(code, idStart, idEnd, 'while')) || (idLen === 4 && matchWord(code, idStart, idEnd, 'with'))) {
            prevKind = K_KW_CONTROL
            prevEnd = idEnd
            handledKw = true
          }
          break
        }

        case 121: { // yield
          if (idLen === 5 && matchWord(code, idStart, idEnd, 'yield')) {
            prevKind = K_KW_EXPR_ONLY
            prevEnd = idEnd
            handledKw = true
          }
          break
        }
      }

      if (handledKw) {
        pendingBraceIsFn = false
        pendingBraceStart = -1
        pendingBraceBindings = undefined
        pendingFnName = undefined
        continue
      }

      // Single-parameter arrow `ident => ...`
      let afterId = idEnd
      while (afterId < len && (code.charCodeAt(afterId) === 32 || code.charCodeAt(afterId) === 9))
        afterId++
      if (afterId + 1 < len && code.charCodeAt(afterId) === 61 && code.charCodeAt(afterId + 1) === 62) {
        const paramName = isRelevantIdent(code, idStart, idEnd, importMap, filter, collectAllIdentifiers)
        i = afterId + 2
        const bodyPos = skipWsAndComments(code, i, len)
        if (bodyPos < len && code.charCodeAt(bodyPos) === 123) {
          pendingBraceIsFn = true
          pendingBraceStart = idStart
          pendingBraceBindings = paramName ? [paramName] : undefined
          pendingFnName = undefined
        }
        else {
          pendingBraceIsFn = false
          pendingBraceStart = -1
          pendingBraceBindings = undefined
          pendingFnName = undefined
          if (paramName) {
            const sc: Scope = { start: idStart, end: len }
            addShadowScope(shadowScopes ??= new Map(), paramName, sc)
            aScope[arrowTop] = sc
            aBrace[arrowTop] = braceDepth
            aParen[arrowTop] = parenDepth
            aBracket[arrowTop] = bracketDepth
            arrowTop++
          }
        }
        prevKind = K_ARROW
        prevEnd = i
        continue
      }

      if (!(prevK === K_RPAREN_EXPR && prevE === idStart) && !(prevK === K_SLASH && prevE === idStart)) {
        const rel = isRelevantIdent(code, idStart, idEnd, importMap, filter, collectAllIdentifiers)
        if (rel && isValidOccurrenceAfter(code, idEnd, len, prevK))
          recordOcc(rawOccurrences, rel, idStart)
      }

      prevKind = K_IDENT
      prevEnd = idEnd
      pendingBraceIsFn = false
      pendingBraceStart = -1
      pendingBraceBindings = undefined
      pendingFnName = undefined
      continue
    }

    // 3. Jump-table dispatch for punctuation, numbers, strings, comments, regexes
    switch (c) {
      case 46: { // `.` / `...` / `.5`
        if (code.charCodeAt(i + 1) === 46 && code.charCodeAt(i + 2) === 46) {
          i += 3
          prevKind = K_SPREAD
        }
        else if (code.charCodeAt(i + 1) >= 48 && code.charCodeAt(i + 1) <= 57) {
          i = scanNumberEnd(code, i, len)
          prevKind = K_NUMBER
        }
        else {
          i++
          prevKind = K_DOT
        }
        break
      }

      case 40: { // `(`
        const openPos = i
        i++
        parenDepth++
        pOpen[parenTop] = openPos
        pKind[parenTop] = prevKind === K_KW_CONTROL ? PAREN_CTRL : PAREN_EXPR
        pCanMethod[parenTop] = (prevKind === K_IDENT || prevKind === K_KW_ASYNC || prevKind === K_RBRACKET || prevKind === K_GT) && !lastIdentWasMemberOrExtends ? 1 : 0
        pForBind[parenTop] = undefined
        parenTop++
        prevKind = K_REGEX_PUNCT
        break
      }

      case 41: { // `)`
        const closePos = i
        i++
        parenDepth--
        while (declTop > 0 && dParen[declTop - 1] > parenDepth)
          declTop--
        while (arrowTop > 0 && aParen[arrowTop - 1] > parenDepth) {
          arrowTop--
          aScope[arrowTop]!.end = closePos
          aScope[arrowTop] = undefined
        }

        if (parenTop > 0) {
          parenTop--
          const openPos = pOpen[parenTop]
          const kind = pKind[parenTop]
          const canMethod = pCanMethod[parenTop]
          const forBinds = pForBind[parenTop]
          pForBind[parenTop] = undefined

          if (kind === PAREN_FOR) {
            if (forBinds && forBinds.length > 0) {
              const np = skipWsAndComments(code, i, len)
              if (np < len && code.charCodeAt(np) === 123) {
                pendingBraceIsFn = false
                pendingBraceStart = openPos + 1
                pendingBraceBindings = forBinds
                pendingFnName = undefined
              }
              else {
                for (let k = 0; k < forBinds.length; k++) {
                  if (scopeDepth === 0)
                    excluded.add(forBinds[k])
                  else
                    addShadowScope(shadowScopes ??= new Map(), forBinds[k], sObj[scopeDepth] ??= { start: sStart[scopeDepth], end: len })
                }
              }
            }
            prevKind = K_RPAREN_CTRL
            prevEnd = i
            hadNewline = false
            continue
          }

          if (kind === PAREN_CTRL) {
            prevKind = K_RPAREN_CTRL
            prevEnd = i
            hadNewline = false
            continue
          }

          if (kind === PAREN_FN_PARAMS) {
            let np = skipWsAndComments(code, i, len)
            if (np < len && code.charCodeAt(np) === 58) {
              i = skipTypeAnnotation(code, np + 1, len, true)
              np = skipWsAndComments(code, i, len)
            }
            if (np < len && code.charCodeAt(np) === 123) {
              pendingBraceIsFn = true
              pendingBraceStart = openPos
              pendingBraceBindings = extractParamBindings(code, openPos + 1, closePos, importMap, filter, collectAllIdentifiers)
            }
            else {
              pendingBraceIsFn = false
              pendingBraceStart = -1
              pendingBraceBindings = undefined
              pendingFnName = undefined
            }
            prevKind = K_RPAREN_EXPR
            prevEnd = i
            hadNewline = false
            continue
          }

          // `PAREN_EXPR`: check for arrow `=>`, method `{`, or TS return type `: Type =>/{`
          let np = i
          let seenNL = false
          while (np < len) {
            const ch = code.charCodeAt(np)
            if (ch === 32 || ch === 9) {
              np++
            }
            else if (ch === 10 || ch === 13 || ch === 0x2028 || ch === 0x2029) {
              seenNL = true
              np++
            }
            else if (ch === 47 && (code.charCodeAt(np + 1) === 47 || code.charCodeAt(np + 1) === 42)) {
              const afterC = skipWsAndComments(code, np, len)
              for (let k = np; k < afterC; k++) {
                if (isLineTerminator(code.charCodeAt(k))) {
                  seenNL = true
                  break
                }
              }
              np = afterC
            }
            else {
              break
            }
          }

          if (!seenNL && np < len) {
            let nc = code.charCodeAt(np)
            let targetPos = np
            if (nc === 58) {
              targetPos = skipWsAndComments(code, skipTypeAnnotation(code, np + 1, len, true), len)
              nc = targetPos < len ? code.charCodeAt(targetPos) : -1
            }
            if (nc === 61 && code.charCodeAt(targetPos + 1) === 62) {
              const params = extractParamBindings(code, openPos + 1, closePos, importMap, filter, collectAllIdentifiers)
              i = targetPos + 2
              const bodyPos = skipWsAndComments(code, i, len)
              if (bodyPos < len && code.charCodeAt(bodyPos) === 123) {
                pendingBraceIsFn = true
                pendingBraceStart = openPos
                pendingBraceBindings = params
                pendingFnName = undefined
              }
              else if (params && params.length > 0) {
                const sc: Scope = { start: openPos, end: len }
                for (let k = 0; k < params.length; k++)
                  addShadowScope(shadowScopes ??= new Map(), params[k], sc)
                aScope[arrowTop] = sc
                aBrace[arrowTop] = braceDepth
                aParen[arrowTop] = parenDepth
                aBracket[arrowTop] = bracketDepth
                arrowTop++
              }
              prevKind = K_ARROW
              prevEnd = i
              hadNewline = false
              continue
            }
            if (canMethod && nc === 123) {
              i = targetPos
              pendingBraceIsFn = true
              pendingBraceStart = openPos
              pendingBraceBindings = extractParamBindings(code, openPos + 1, closePos, importMap, filter, collectAllIdentifiers)
              pendingFnName = undefined
              prevKind = K_RPAREN_EXPR
              prevEnd = i
              hadNewline = false
              continue
            }
          }
        }

        prevKind = K_RPAREN_EXPR
        prevEnd = i
        hadNewline = false
        continue
      }

      case 123: { // `{`
        const bracePos = i
        i++
        braceDepth++
        const isFn = pendingBraceIsFn || prevKind === K_ARROW
        const isExpr = !isFn && (((MASK_FN_EXPR_PREFIX >> prevKind) & 1) !== 0)
        scopeDepth++
        sStart[scopeDepth] = pendingBraceStart !== -1 ? pendingBraceStart : bracePos
        sIsExpr[scopeDepth] = isExpr ? 1 : 0
        sObj[scopeDepth] = undefined
        if (isFn)
          enclosingFnDepth = scopeDepth
        sEnclFn[scopeDepth] = enclosingFnDepth

        if (pendingBraceBindings || pendingFnName) {
          const sc: Scope = { start: sStart[scopeDepth], end: len }
          sObj[scopeDepth] = sc
          if (pendingBraceBindings) {
            for (let k = 0; k < pendingBraceBindings.length; k++)
              addShadowScope(shadowScopes ??= new Map(), pendingBraceBindings[k], sc)
          }
          if (pendingFnName)
            addShadowScope(shadowScopes ??= new Map(), pendingFnName, sc)
        }

        prevKind = K_LBRACE
        break
      }

      case 125: { // `}`
        const closePos = i
        i++
        braceDepth--

        if (tplTop > 0 && tBrace[tplTop - 1] === braceDepth) {
          tplTop--
          while (arrowTop > 0 && aBrace[arrowTop - 1] > braceDepth) {
            arrowTop--
            aScope[arrowTop]!.end = closePos
            aScope[arrowTop] = undefined
          }
          while (i < len) {
            const tc = code.charCodeAt(i)
            if (tc === 96) {
              i++
              prevKind = K_STRING
              prevEnd = i
              hadNewline = false
              break
            }
            if (tc === 92) {
              i += 2
              continue
            }
            if (tc === 36 && code.charCodeAt(i + 1) === 123) {
              i += 2
              tBrace[tplTop++] = braceDepth
              braceDepth++
              prevKind = K_REGEX_PUNCT
              prevEnd = i
              hadNewline = false
              break
            }
            i++
          }
          continue
        }

        while (declTop > 0 && dBrace[declTop - 1] > braceDepth)
          declTop--
        while (arrowTop > 0 && aBrace[arrowTop - 1] > braceDepth) {
          arrowTop--
          aScope[arrowTop]!.end = closePos
          aScope[arrowTop] = undefined
        }

        let closedExpr = false
        if (scopeDepth > 0) {
          const obj = sObj[scopeDepth]
          if (obj !== undefined) {
            obj.end = closePos
            sObj[scopeDepth] = undefined
          }
          closedExpr = sIsExpr[scopeDepth] === 1
          scopeDepth--
          enclosingFnDepth = sEnclFn[scopeDepth]
        }

        prevKind = closedExpr ? K_RBRACE_EXPR : K_RBRACE_BLOCK
        break
      }

      case 44: { // `,`
        const commaPos = i
        i++
        while (arrowTop > 0) {
          const at = arrowTop - 1
          if (braceDepth <= aBrace[at] && parenDepth <= aParen[at] && bracketDepth <= aBracket[at]) {
            aScope[at]!.end = commaPos
            aScope[at] = undefined
            arrowTop = at
          }
          else {
            break
          }
        }
        if (declTop > 0) {
          const dt = declTop - 1
          if (braceDepth === dBrace[dt] && parenDepth === dParen[dt] && bracketDepth === dBracket[dt]) {
            const nextDecl = skipWsAndComments(code, i, len)
            const nc = nextDecl < len ? code.charCodeAt(nextDecl) : 0
            if (nextDecl < len && (isIdentStart(nc) || nc === 123 || nc === 91)) {
              parseDeclFrom = nextDecl
              parseDeclTarget = dTarget[dt]
              parseDeclIsFor = dIsFor[dt] === 1
              pendingBraceIsFn = false
              pendingBraceStart = -1
              pendingBraceBindings = undefined
              pendingFnName = undefined
              continue
            }
          }
        }
        prevKind = K_REGEX_PUNCT
        break
      }

      case 59: { // `;`
        const semiPos = i
        i++
        while (arrowTop > 0) {
          const at = arrowTop - 1
          if (braceDepth <= aBrace[at] && parenDepth <= aParen[at] && bracketDepth <= aBracket[at]) {
            aScope[at]!.end = semiPos
            aScope[at] = undefined
            arrowTop = at
          }
          else {
            break
          }
        }
        if (declTop > 0) {
          const dt = declTop - 1
          if (braceDepth === dBrace[dt] && parenDepth === dParen[dt] && bracketDepth === dBracket[dt])
            declTop = dt
        }
        prevKind = K_SEMI
        break
      }

      case 39:
      case 34: { // `'...'` or `"..."`
        i = skipString(code, i, len, c)
        prevKind = K_STRING
        break
      }

      case 47: { // `/` comment, regex, or division
        const c2 = code.charCodeAt(i + 1)
        if (c2 === 47) {
          i += 2
          while (i < len && !isLineTerminator(code.charCodeAt(i)))
            i++
          continue
        }
        if (c2 === 42) {
          i += 2
          while (i < len && !(code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47)) {
            if (isLineTerminator(code.charCodeAt(i)))
              hadNewline = true
            i++
          }
          i = i < len ? i + 2 : len
          continue
        }
        if (!(prevKind === K_LT && prevEnd === i) && c2 !== 62 && ((MASK_CAN_START_REGEX >> prevKind) & 1)) {
          const regexEnd = tryScanRegex(code, i, len)
          if (regexEnd !== -1) {
            i = regexEnd
            prevKind = K_STRING
            prevEnd = i
            hadNewline = false
            pendingBraceIsFn = false
            pendingBraceStart = -1
            pendingBraceBindings = undefined
            pendingFnName = undefined
            continue
          }
        }
        if (c2 === 61) {
          i += 2
          prevKind = K_REGEX_PUNCT
        }
        else {
          i++
          prevKind = K_SLASH
        }
        prevEnd = i
        hadNewline = false
        pendingBraceIsFn = false
        pendingBraceStart = -1
        pendingBraceBindings = undefined
        pendingFnName = undefined
        continue
      }

      case 96: { // `` `...` ``
        i++
        pendingBraceIsFn = false
        pendingBraceStart = -1
        pendingBraceBindings = undefined
        pendingFnName = undefined
        while (i < len) {
          const tc = code.charCodeAt(i)
          if (tc === 96) {
            i++
            prevKind = K_STRING
            prevEnd = i
            hadNewline = false
            break
          }
          if (tc === 92) {
            i += 2
            continue
          }
          if (tc === 36 && code.charCodeAt(i + 1) === 123) {
            i += 2
            tBrace[tplTop++] = braceDepth
            braceDepth++
            prevKind = K_REGEX_PUNCT
            prevEnd = i
            hadNewline = false
            break
          }
          i++
        }
        continue
      }

      case 48: case 49: case 50: case 51: case 52:
      case 53: case 54: case 55: case 56: case 57: {
        if (hadNewline && declTop > 0 && ((MASK_EXPR_END >> prevKind) & 1)) {
          const dt = declTop - 1
          if (braceDepth === dBrace[dt] && parenDepth === dParen[dt] && bracketDepth === dBracket[dt])
            declTop = dt
        }
        i = scanNumberEnd(code, i, len)
        prevKind = K_NUMBER
        break
      }

      case 91: { // `[`
        i++
        bracketDepth++
        prevKind = K_REGEX_PUNCT
        break
      }

      case 93: { // `]`
        const closePos = i
        i++
        bracketDepth--
        while (declTop > 0 && dBracket[declTop - 1] > bracketDepth)
          declTop--
        while (arrowTop > 0 && aBracket[arrowTop - 1] > bracketDepth) {
          arrowTop--
          aScope[arrowTop]!.end = closePos
          aScope[arrowTop] = undefined
        }
        lastIdentWasMemberOrExtends = false
        prevKind = K_RBRACKET
        break
      }

      case 61: { // `=` / `=>` / `==` / `===`
        const c2 = code.charCodeAt(i + 1)
        if (c2 === 62) {
          i += 2
          prevKind = K_ARROW
        }
        else if (c2 === 61) {
          i += code.charCodeAt(i + 2) === 61 ? 3 : 2
          prevKind = K_REGEX_PUNCT
        }
        else {
          i++
          prevKind = K_REGEX_PUNCT
        }
        break
      }

      case 58: { // `:`
        i++
        prevKind = K_COLON
        break
      }

      case 63: { // `?` / `?.` / `??`
        const c2 = code.charCodeAt(i + 1)
        if (c2 === 46 && !(code.charCodeAt(i + 2) >= 48 && code.charCodeAt(i + 2) <= 57)) {
          i += 2
          prevKind = K_DOT
        }
        else if (c2 === 63) {
          i += code.charCodeAt(i + 2) === 61 ? 3 : 2
          prevKind = K_REGEX_PUNCT
        }
        else {
          i++
          prevKind = K_QUESTION
        }
        break
      }

      case 43:
      case 45: { // `+`/`++`/`-`/`--`
        const c2 = code.charCodeAt(i + 1)
        if (c2 === c) {
          i += 2
          prevKind = K_INCDEC
        }
        else if (c2 === 61) {
          i += 2
          prevKind = K_REGEX_PUNCT
        }
        else {
          i++
          prevKind = K_REGEX_PUNCT
        }
        break
      }

      case 60: { // `<`
        if (allowTypeArguments && prevKind === K_IDENT) {
          const afterTypeArgs = trySkipTypeArguments(code, i, len, typeArgCache)
          if (afterTypeArgs !== -1) {
            i = afterTypeArgs
            prevKind = K_IDENT
            break
          }
        }
        i++
        prevKind = K_LT
        break
      }

      case 62: { // `>`
        i++
        prevKind = K_GT
        break
      }

      default: {
        if (c >= 128 && isWhitespace(c)) {
          if (isLineTerminator(c))
            hadNewline = true
          i++
          continue
        }
        i++
        prevKind = K_REGEX_PUNCT
      }
    }

    prevEnd = i
    hadNewline = false
    pendingBraceIsFn = false
    pendingBraceStart = -1
    pendingBraceBindings = undefined
    pendingFnName = undefined
  }

  while (arrowTop > 0) {
    arrowTop--
    aScope[arrowTop]!.end = len
    aScope[arrowTop] = undefined
  }
  while (scopeDepth > 0) {
    sObj[scopeDepth] = undefined
    scopeDepth--
  }
  while (parenTop > 0) {
    parenTop--
    pForBind[parenTop] = undefined
  }

  const isCJSContext = hasCJS && !hasESM

  if (cjsHoistableFns) {
    for (let k = 0; k < cjsHoistableFns.length; k++) {
      const fn = cjsHoistableFns[k]
      if (isCJSContext) {
        if (fn.fnScope === null)
          excluded.add(fn.name)
        else
          addShadowScope(shadowScopes ??= new Map(), fn.name, fn.fnScope)
      }
      else {
        addShadowScope(shadowScopes ??= new Map(), fn.name, fn.blockScope)
      }
    }
  }

  const occurrenceMap = new Map<string, number>()
  for (const [name, occ] of rawOccurrences) {
    if (excluded.has(name))
      continue
    const scopes = shadowScopes?.get(name)
    if (!scopes) {
      occurrenceMap.set(name, typeof occ === 'number' ? occ : occ[0])
      continue
    }
    if (typeof occ === 'number') {
      let shadowed = false
      for (let k = 0; k < scopes.length; k++) {
        if (occ >= scopes[k].start && occ <= scopes[k].end) {
          shadowed = true
          break
        }
      }
      if (!shadowed)
        occurrenceMap.set(name, occ)
    }
    else if (scopes.length === 1) {
      const scStart = scopes[0].start
      const scEnd = scopes[0].end
      for (let m = 0; m < occ.length; m++) {
        const pos = occ[m]
        if (pos < scStart || pos > scEnd) {
          occurrenceMap.set(name, pos)
          break
        }
      }
    }
    else {
      // Normalize shadow ranges once and run an O(M + K) two-pointer sweep
      const sortedScopes = scopes.slice().sort((a, b) => a.start - b.start || a.end - b.end)
      const merged: Scope[] = []
      let curStart = sortedScopes[0].start
      let curEnd = sortedScopes[0].end
      for (let k = 1; k < sortedScopes.length; k++) {
        const sc = sortedScopes[k]
        if (sc.start <= curEnd) {
          if (sc.end > curEnd)
            curEnd = sc.end
        }
        else {
          merged.push({ start: curStart, end: curEnd })
          curStart = sc.start
          curEnd = sc.end
        }
      }
      merged.push({ start: curStart, end: curEnd })

      let sorted = true
      for (let m = 1; m < occ.length; m++) {
        if (occ[m] < occ[m - 1]) {
          sorted = false
          break
        }
      }
      const positions = sorted ? occ : occ.slice().sort((a, b) => a - b)

      let si = 0
      for (let m = 0; m < positions.length; m++) {
        const pos = positions[m]
        while (si < merged.length && merged[si].end < pos)
          si++
        if (si >= merged.length || pos < merged[si].start) {
          occurrenceMap.set(name, pos)
          break
        }
      }
    }
  }

  return {
    isCJSContext,
    staticImports,
    occurrenceMap,
  }
}

/**
 * Lightweight standalone single-pass static import scanner (comment/string/template/regex aware).
 */
export function scanStaticImports(code: string): ScannedStaticImport[] {
  if (!code.includes('import'))
    return []

  const len = code.length
  const result: ScannedStaticImport[] = []
  let tplTop = 0
  let parenTop = 0
  let braceDepth = 0
  let prevKind = K_START
  let prevEnd = 0
  let i = 0

  if (len >= 2 && code.charCodeAt(0) === 35 && code.charCodeAt(1) === 33) {
    i = 2
    while (i < len && !isLineTerminator(code.charCodeAt(i)))
      i++
  }

  while (i < len) {
    const c = code.charCodeAt(i)
    if (c <= 32) {
      i++
      continue
    }
    if ((c < 128 && IDENT_START[c]) || (c >= 128 && isIdentStart(c))) {
      const idStart = i
      const idEnd = scanIdentEnd(code, i, len)
      const idLen = idEnd - idStart
      i = idEnd
      if (prevKind !== K_DOT) {
        if (c === 105 && idLen === 6 && matchWord(code, idStart, idEnd, 'import')) {
          const parsed = tryParseStaticImport(code, idStart, idEnd, len, null, null, null, false)
          if (parsed) {
            result.push(parsed.imp)
            i = parsed.nextPos
            prevKind = K_SEMI
            prevEnd = i
            continue
          }
        }
        if (
          (c === 105 && idLen === 2 && code.charCodeAt(idStart + 1) === 102) // if
          || (c === 102 && idLen === 3 && code.charCodeAt(idStart + 1) === 111 && code.charCodeAt(idStart + 2) === 114) // for
          || (c === 119 && ((idLen === 5 && matchWord(code, idStart, idEnd, 'while')) || (idLen === 4 && matchWord(code, idStart, idEnd, 'with'))))
        ) {
          // Handle `for await (`
          if (c === 102) {
            const np = skipWsAndComments(code, idEnd, len)
            if (np < len && code.charCodeAt(np) === 97 && matchWord(code, np, scanIdentEnd(code, np, len), 'await'))
              i = np + 5
          }
          prevKind = K_KW_CONTROL
          prevEnd = i
          continue
        }
        if (
          (c === 114 && idLen === 6 && matchWord(code, idStart, idEnd, 'return'))
          || (c === 116 && ((idLen === 5 && matchWord(code, idStart, idEnd, 'throw')) || (idLen === 6 && matchWord(code, idStart, idEnd, 'typeof'))))
          || (c === 99 && idLen === 4 && matchWord(code, idStart, idEnd, 'case'))
          || (c === 101 && idLen === 4 && matchWord(code, idStart, idEnd, 'else'))
          || (c === 100 && ((idLen === 2 && code.charCodeAt(idStart + 1) === 111) || (idLen === 6 && matchWord(code, idStart, idEnd, 'delete'))))
          || (c === 118 && idLen === 4 && matchWord(code, idStart, idEnd, 'void'))
          || (c === 110 && idLen === 3 && code.charCodeAt(idStart + 1) === 101 && code.charCodeAt(idStart + 2) === 119)
          || (c === 97 && idLen === 5 && matchWord(code, idStart, idEnd, 'await'))
          || (c === 121 && idLen === 5 && matchWord(code, idStart, idEnd, 'yield'))
          || (c === 105 && ((idLen === 2 && code.charCodeAt(idStart + 1) === 110) || (idLen === 10 && matchWord(code, idStart, idEnd, 'instanceof'))))
        ) {
          prevKind = K_KW_EXPR_ONLY
          prevEnd = idEnd
          continue
        }
      }
      prevKind = K_IDENT
      prevEnd = idEnd
      continue
    }
    switch (c) {
      case 47: {
        const c2 = code.charCodeAt(i + 1)
        if (c2 === 47) {
          i += 2
          while (i < len && !isLineTerminator(code.charCodeAt(i)))
            i++
          continue
        }
        if (c2 === 42) {
          i += 2
          while (i < len && !(code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47))
            i++
          i = i < len ? i + 2 : len
          continue
        }
        if (!(prevKind === K_LT && prevEnd === i) && c2 !== 62 && ((MASK_CAN_START_REGEX >> prevKind) & 1)) {
          const rEnd = tryScanRegex(code, i, len)
          if (rEnd !== -1) {
            i = rEnd
            prevKind = K_STRING
            prevEnd = i
            continue
          }
        }
        i++
        prevKind = K_SLASH
        prevEnd = i
        continue
      }
      case 39:
      case 34: {
        i = skipString(code, i, len, c)
        prevKind = K_STRING
        prevEnd = i
        continue
      }
      case 96: {
        i++
        while (i < len) {
          const tc = code.charCodeAt(i)
          if (tc === 96) {
            i++
            prevKind = K_STRING
            prevEnd = i
            break
          }
          if (tc === 92) {
            i += 2
            continue
          }
          if (tc === 36 && code.charCodeAt(i + 1) === 123) {
            i += 2
            tplBraceArr[tplTop++] = braceDepth
            braceDepth++
            prevKind = K_REGEX_PUNCT
            prevEnd = i
            break
          }
          i++
        }
        continue
      }
      case 123:
        braceDepth++
        i++
        prevKind = K_LBRACE
        prevEnd = i
        continue
      case 125:
        braceDepth--
        i++
        if (tplTop > 0 && tplBraceArr[tplTop - 1] === braceDepth) {
          tplTop--
          while (i < len) {
            const tc = code.charCodeAt(i)
            if (tc === 96) {
              i++
              prevKind = K_STRING
              prevEnd = i
              break
            }
            if (tc === 92) {
              i += 2
              continue
            }
            if (tc === 36 && code.charCodeAt(i + 1) === 123) {
              i += 2
              tplBraceArr[tplTop++] = braceDepth
              braceDepth++
              prevKind = K_REGEX_PUNCT
              prevEnd = i
              break
            }
            i++
          }
          continue
        }
        prevKind = K_RBRACE_BLOCK
        prevEnd = i
        continue
      case 46:
        i++
        prevKind = K_DOT
        prevEnd = i
        continue
      case 40:
        parenKindArr[parenTop++] = prevKind === K_KW_CONTROL ? PAREN_CTRL : PAREN_EXPR
        i++
        prevKind = K_REGEX_PUNCT
        prevEnd = i
        continue
      case 41:
        i++
        prevKind = parenTop > 0 && parenKindArr[--parenTop] === PAREN_CTRL ? K_RPAREN_CTRL : K_RPAREN_EXPR
        prevEnd = i
        continue
      case 93:
        i++
        prevKind = K_RBRACKET
        prevEnd = i
        continue
      case 60:
        i++
        prevKind = K_LT
        prevEnd = i
        continue
      case 62:
        i++
        prevKind = K_GT
        prevEnd = i
        continue
      case 59:
        i++
        prevKind = K_SEMI
        prevEnd = i
        continue
      case 61:
        if (code.charCodeAt(i + 1) === 62) {
          i += 2
          prevKind = K_ARROW
        }
        else {
          i++
          prevKind = K_REGEX_PUNCT
        }
        prevEnd = i
        continue
      default:
        i++
        prevKind = K_REGEX_PUNCT
        prevEnd = i
    }
  }

  return result
}

function stringifyImportAliasLocal(item: Import, isCJS = false) {
  return (item.as === undefined || item.name === item.as)
    ? item.name
    : isCJS
      ? `${item.name}: ${item.as}`
      : `${item.name} as ${item.as}`
}

function hasNonWhitespace(str: string, start: number, end: number): boolean {
  const limit = Math.min(end, str.length)
  for (let i = start; i < limit; i++) {
    if (!isWhitespace(str.charCodeAt(i)))
      return true
  }
  return false
}

export function addImportToCodeInternal(
  code: string | MagicString,
  imports: Import[],
  isCJS = false,
  mergeExisting = false,
  injectAtLast = false,
  firstOccurrence = Number.POSITIVE_INFINITY,
  onResolved?: (imports: Import[]) => void | Import[],
  onStringified?: (str: string, imports: Import[]) => void | string,
  preScannedStaticImports?: ScannedStaticImport[],
  strippedMask?: string,
): InternalMagicStringResult {
  let s: MagicString | undefined = typeof code === 'string' ? undefined : code
  const original = s ? s.original : (code as string)

  if (imports.length === 0 && !onResolved && !onStringified) {
    if (s) {
      return {
        s,
        get code() { return s!.toString() },
      }
    }
    let _s: MagicString | undefined
    const res: InternalMagicStringResult = {
      get s() { return _s ??= new MagicString(original) },
      get code() { return _s ? _s.toString() : original },
    }
    res[TRANSFORM_META] = { unchanged: true }
    return res
  }

  let _staticImports = preScannedStaticImports
  function getStaticImports(): ScannedStaticImport[] {
    if (!_staticImports) {
      const scanned = scanStaticImports(original)
      _staticImports = strippedMask !== undefined
        ? scanned.filter(imp => hasNonWhitespace(strippedMask, imp.start, imp.end))
        : scanned
    }
    return _staticImports
  }

  let newImports: Import[] = []

  if (imports.length > 0 && mergeExisting && !isCJS) {
    const existingImports = getStaticImports()
    let mergeMap: Map<ScannedStaticImport, Import[]> | undefined

    for (let idx = 0; idx < imports.length; idx++) {
      const imp = imports[idx]
      let target: ScannedStaticImport | undefined
      for (let j = 0; j < existingImports.length; j++) {
        const e = existingImports[j]
        if (e.namedBraceEnd !== -1 && e.specifier === imp.from) {
          target = e
          break
        }
      }
      if (!target) {
        newImports.push(imp)
        continue
      }
      mergeMap ??= new Map()
      let list = mergeMap.get(target)
      if (!list) {
        list = []
        mergeMap.set(target, list)
      }
      list.push(imp)
    }

    if (mergeMap) {
      s ??= new MagicString(original)
      for (const [target, items] of mergeMap) {
        let str = ''
        for (let idx = 0; idx < items.length; idx++)
          str += `${stringifyImportAliasLocal(items[idx])}, `
        s.appendLeft(target.namedBraceEnd, ` ${str.trim()}`)
      }
    }
  }
  else {
    newImports = imports
  }

  if (onResolved)
    newImports = onResolved(newImports) ?? newImports

  let newEntries = newImports.length > 0 ? stringifyImports(newImports, isCJS) : ''
  if (onStringified)
    newEntries = onStringified(newEntries, newImports) ?? newEntries

  if (newEntries) {
    let insertionIndex = 0
    if (injectAtLast && firstOccurrence > 0) {
      const existingImports = getStaticImports()
      for (let j = existingImports.length - 1; j >= 0; j--) {
        if (existingImports[j].end <= firstOccurrence) {
          insertionIndex = existingImports[j].end
          break
        }
      }
    }

    if (insertionIndex > 0) {
      s ??= new MagicString(original)
      s.appendRight(insertionIndex, `\n${newEntries}\n`)
    }
    else if (original.length >= 2 && original.charCodeAt(0) === 35 && original.charCodeAt(1) === 33) {
      s ??= new MagicString(original)
      s.appendLeft(original.indexOf('\n') + 1, `\n${newEntries}\n`)
    }
    else if (s) {
      s.prepend(`${newEntries}\n`)
    }
    else {
      const prefix = `${newEntries}\n`
      let _s: MagicString | undefined
      const res: InternalMagicStringResult = {
        get s() {
          if (!_s) {
            _s = new MagicString(original)
            _s.prepend(prefix)
          }
          return _s
        },
        get code() {
          return _s ? _s.toString() : prefix + original
        },
      }
      res[TRANSFORM_META] = { prepend: prefix }
      return res
    }
  }

  if (s) {
    return {
      s,
      get code() { return s!.toString() },
    }
  }

  let _s: MagicString | undefined
  const res: InternalMagicStringResult = {
    get s() { return _s ??= new MagicString(original) },
    get code() { return _s ? _s.toString() : original },
  }
  res[TRANSFORM_META] = { unchanged: true }
  return res
}

// =============================================================================
// Fast pure-prepend `hires: 'boundary'` VLQ SourceMap generator (byte-buffer)
// =============================================================================

const VLQ_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VLQ_BYTES = new Uint8Array(64)
for (let i = 0; i < 64; i++)
  VLQ_BYTES[i] = VLQ_CHARS.charCodeAt(i)

// eslint-disable-next-line node/prefer-global/buffer
const HAS_BUFFER = typeof Buffer !== 'undefined'
const textDecoder = HAS_BUFFER ? null : new TextDecoder('latin1')

const INITIAL_VLQ_BUF = 65536
const MAX_RETAINED_VLQ_BUF = 256 * 1024 // 256 KiB retained between files
const MAX_VLQ_BUF = 0x1FFFFFE8 // ~512 MiB (V8 max string length)

function allocVlqBuf(size: number): Uint8Array {
  // eslint-disable-next-line node/prefer-global/buffer
  return HAS_BUFFER ? Buffer.allocUnsafe(size) : new Uint8Array(size)
}

let vlqBuf: Uint8Array = allocVlqBuf(INITIAL_VLQ_BUF)

function growVlqBuf(current: Uint8Array, used: number, minSize: number): Uint8Array {
  if (minSize > MAX_VLQ_BUF)
    throw new RangeError(`[unimport] sourcemap mappings exceed maximum buffer size (${MAX_VLQ_BUF} bytes)`)
  let nextSize = current.length
  while (nextSize < minSize) {
    const doubled = nextSize * 2
    nextSize = doubled > MAX_VLQ_BUF ? MAX_VLQ_BUF : doubled
  }
  const next = allocVlqBuf(nextSize)
  if (used > 0)
    next.set(current.subarray(0, used), 0)
  return next
}

function writeVLQ(buf: Uint8Array, pos: number, value: number): number {
  let vlq = value < 0 ? ((-value) << 1) | 1 : value << 1
  do {
    let digit = vlq & 31
    vlq >>>= 5
    if (vlq > 0)
      digit |= 32
    buf[pos++] = VLQ_BYTES[digit]
  } while (vlq > 0)
  return pos
}

function toBase64(str: string): string {
  if (typeof globalThis.btoa === 'function')
    return globalThis.btoa(unescape(encodeURIComponent(str)))
  // eslint-disable-next-line node/prefer-global/buffer
  return Buffer.from(str, 'utf-8').toString('base64')
}

export class PrependSourceMap {
  version = 3 as const
  file: string | undefined = undefined
  sources: string[]
  sourcesContent: string[] | undefined = undefined
  names: string[] = []
  mappings: string

  constructor(source: string, mappings: string) {
    this.sources = [source]
    this.mappings = mappings
  }

  toString() {
    return JSON.stringify(this)
  }

  toUrl() {
    return `data:application/json;charset=utf-8;base64,${toBase64(this.toString())}`
  }
}

export function generatePrependBoundarySourceMap(
  original: string,
  prefix: string,
  source: string,
): PrependSourceMap {
  let prependLines = 0
  for (let i = 0; i < prefix.length; i++) {
    if (prefix.charCodeAt(i) === 10)
      prependLines++
  }

  const normalizedSource = source ? source.replaceAll('\\', '/') : ''
  const len = original.length
  if (len === 0)
    return new PrependSourceMap(normalizedSource, prependLines > 0 ? ';'.repeat(prependLines) : '')

  // Start with the reusable buffer (growing only as segments are actually emitted).
  let buf = vlqBuf
  if (prependLines + 32 > buf.length)
    buf = growVlqBuf(buf, 0, prependLines + 32)
  let pos = 0
  for (let i = 0; i < prependLines; i++)
    buf[pos++] = 59

  let origLine = 0
  let col = 0
  let prevOrigLine = 0
  let prevOrigCol = 0
  let inWord = false
  let lineHasSeg = false

  for (let i = 0; i < len; i++) {
    const c = original.charCodeAt(i)
    if (c === 10) {
      if (pos + 1 > buf.length)
        buf = growVlqBuf(buf, pos, pos + 1)
      buf[pos++] = 59
      origLine++
      col = 0
      inWord = false
      lineHasSeg = false
      continue
    }

    if (c < 128 && WORD_CHAR[c] === 1) {
      if (inWord) {
        col++
        continue
      }
      inWord = true
    }
    else {
      inWord = false
    }

    // Worst-case single segment is 16 ASCII bytes (',' + 6B VLQ + 'AA' + 6B VLQ)
    if (pos + 24 > buf.length)
      buf = growVlqBuf(buf, pos, pos + 24)

    if (!lineHasSeg) {
      buf[pos++] = 65
      buf[pos++] = 65
      const dLine = origLine - prevOrigLine
      if (dLine === 1)
        buf[pos++] = 67
      else if (dLine === 0)
        buf[pos++] = 65
      else
        pos = writeVLQ(buf, pos, dLine)
      if (prevOrigCol === 0)
        buf[pos++] = 65
      else
        pos = writeVLQ(buf, pos, -prevOrigCol)
      prevOrigLine = origLine
      prevOrigCol = 0
      lineHasSeg = true
    }
    else {
      const d = col - prevOrigCol
      buf[pos++] = 44
      if (d < 16) {
        const b = VLQ_BYTES[d << 1]
        buf[pos++] = b
        buf[pos++] = 65
        buf[pos++] = 65
        buf[pos++] = b
      }
      else {
        pos = writeVLQ(buf, pos, d)
        buf[pos++] = 65
        buf[pos++] = 65
        pos = writeVLQ(buf, pos, d)
      }
      prevOrigCol = col
    }

    col++
  }

  const mappings = HAS_BUFFER
    // eslint-disable-next-line node/prefer-global/buffer
    ? (buf as Buffer).toString('latin1', 0, pos)
    : textDecoder!.decode(buf.subarray(0, pos))

  // Retain only reasonably-sized buffers between files; let oversized allocations be GC'd
  if (buf.length <= MAX_RETAINED_VLQ_BUF)
    vlqBuf = buf

  return new PrependSourceMap(normalizedSource, mappings)
}
