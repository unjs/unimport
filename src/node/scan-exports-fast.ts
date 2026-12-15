export interface FastExport {
  type: 'named' | 'declaration' | 'star'
  names?: string[]
  name?: string
  specifier?: string
  declarationType?: 'class' | 'enum' | 'const enum'
  isDefault?: boolean
}

export interface FastScanResult {
  hasDefault: boolean
  valueExports: FastExport[]
  starExports: FastExport[]
  typeExports: FastExport[]
  typeStarExports: FastExport[]
}

const EMPTY_RESULT: FastScanResult = {
  hasDefault: false,
  valueExports: [],
  starExports: [],
  typeExports: [],
  typeStarExports: [],
}

// ASCII character codes
const CH_TAB = 9
const CH_LF = 10
const CH_VT = 11
const CH_FF = 12
const CH_CR = 13
const CH_SPACE = 32
const CH_BANG = 33
const CH_DQUOTE = 34
const CH_HASH = 35
const CH_DOLLAR = 36
const CH_PERCENT = 37
const CH_AMP = 38
const CH_SQUOTE = 39
const CH_LPAREN = 40
const CH_RPAREN = 41
const CH_STAR = 42
const CH_PLUS = 43
const CH_COMMA = 44
const CH_MINUS = 45
const CH_DOT = 46
const CH_SLASH = 47
const CH_0 = 48
const CH_9 = 57
const CH_COLON = 58
const CH_SEMI = 59
const CH_LT = 60
const CH_EQ = 61
const CH_GT = 62
const CH_QUESTION = 63
const CH_AT = 64
const CH_A = 65
const CH_Z = 90
const CH_LBRACKET = 91
const CH_BACKSLASH = 92
const CH_RBRACKET = 93
const CH_CARET = 94
const CH_UNDERSCORE = 95
const CH_BACKTICK = 96
const CH_a = 97
const CH_e = 101
const CH_z = 122
const CH_LBRACE = 123
const CH_PIPE = 124
const CH_RBRACE = 125
const CH_TILDE = 126

// Precomputed ASCII lookup table: bit 1 = identStart, bit 2 = identPart, bit 4 = whitespace
const CHAR_FLAGS = new Uint8Array(128)
CHAR_FLAGS[CH_TAB] = 4
CHAR_FLAGS[CH_LF] = 4
CHAR_FLAGS[CH_VT] = 4
CHAR_FLAGS[CH_FF] = 4
CHAR_FLAGS[CH_CR] = 4
CHAR_FLAGS[CH_SPACE] = 4
CHAR_FLAGS[CH_DOLLAR] = 3
CHAR_FLAGS[CH_UNDERSCORE] = 3
for (let c = CH_A; c <= CH_Z; c++) CHAR_FLAGS[c] = 3
for (let c = CH_a; c <= CH_z; c++) CHAR_FLAGS[c] = 3
for (let c = CH_0; c <= CH_9; c++) CHAR_FLAGS[c] = 2

function isNonAsciiWhitespace(c: number): boolean {
  return c === 0x00A0 || c === 0x1680
    || (c >= 0x2000 && c <= 0x200A)
    || c === 0x2028 || c === 0x2029
    || c === 0x202F || c === 0x205F || c === 0x3000 || c === 0xFEFF
}

function isLineTerminator(c: number): boolean {
  return c === CH_LF || c === CH_CR || c === 0x2028 || c === 0x2029
}

function hasLineTerminator(code: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (isLineTerminator(code.charCodeAt(i)))
      return true
  }
  return false
}

function isWhitespace(c: number): boolean {
  return c < 128 ? (CHAR_FLAGS[c] & 4) !== 0 : isNonAsciiWhitespace(c)
}

function isIdentStart(c: number): boolean {
  return c < 128 ? (CHAR_FLAGS[c] & 1) !== 0 : !isNonAsciiWhitespace(c)
}

function isIdentPart(c: number): boolean {
  return c < 128 ? (CHAR_FLAGS[c] & 2) !== 0 : !isNonAsciiWhitespace(c)
}

function matchWord(code: string, start: number, len: number, word: string): boolean {
  if (len !== word.length)
    return false
  for (let i = 0; i < len; i++) {
    if (code.charCodeAt(start + i) !== word.charCodeAt(i))
      return false
  }
  return true
}

/**
 * Zero-allocation check for JS/TS keywords after which `/` starts a RegExp literal.
 */
const REGEX_KEYWORDS = new Set([
  'as',
  'await',
  'case',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'satisfies',
  'throw',
  'typeof',
  'void',
  'yield',
])

const CONTINUATION_KEYWORDS = new Set([
  'as',
  'await',
  'delete',
  'extends',
  'in',
  'infer',
  'instanceof',
  'keyof',
  'new',
  'readonly',
  'satisfies',
  'typeof',
  'void',
  'yield',
])

const LINE_START_CONTINUATION_KEYWORDS = new Set([
  'as',
  'extends',
  'in',
  'instanceof',
  'satisfies',
])

const CONTROL_PAREN_KEYWORDS = new Set([
  'for',
  'if',
  'while',
  'with',
])

const STATEMENT_ONLY_KEYWORDS = new Set([
  'const',
  'declare',
  'enum',
  'export',
  'import',
  'interface',
  'let',
  'var',
])

function skipString(code: string, pos: number, quote: number): number {
  const len = code.length
  let i = pos + 1
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === CH_BACKSLASH) {
      i += 2
      continue
    }
    if (c === quote)
      return i + 1
    i++
  }
  return len
}

/**
 * Skip a regex literal starting at `/` (pos). Returns index after closing `/flags`,
 * or -1 if unclosed before newline/EOF (so caller treats `/` as division).
 */
function trySkipRegex(code: string, pos: number): number {
  const len = code.length
  let i = pos + 1
  let inClass = false
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === CH_BACKSLASH) {
      i += 2
      continue
    }
    if (isLineTerminator(c))
      return -1
    if (inClass) {
      if (c === CH_RBRACKET)
        inClass = false
      i++
      continue
    }
    if (c === CH_LBRACKET) {
      inClass = true
      i++
      continue
    }
    if (c === CH_SLASH) {
      i++
      while (i < len && isIdentPart(code.charCodeAt(i)))
        i++
      return i
    }
    i++
  }
  return -1
}

function skipLineComment(code: string, pos: number): number {
  const len = code.length
  let i = pos + 2
  while (i < len && !isLineTerminator(code.charCodeAt(i)))
    i++
  return i
}

function skipBlockComment(code: string, pos: number): number {
  const idx = code.indexOf('*/', pos + 2)
  return idx === -1 ? code.length : idx + 2
}

function skipWsAndComments(code: string, pos: number): number {
  const len = code.length
  let i = pos
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c < 128 ? (CHAR_FLAGS[c] & 4) !== 0 : isWhitespace(c)) {
      i++
      continue
    }
    if (c === CH_SLASH) {
      const next = code.charCodeAt(i + 1)
      if (next === CH_SLASH) {
        i = skipLineComment(code, i)
        continue
      }
      if (next === CH_STAR) {
        i = skipBlockComment(code, i)
        continue
      }
    }
    break
  }
  return i
}

function scanIdentEnd(code: string, pos: number): number {
  const len = code.length
  let i = pos
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c < 128 ? (CHAR_FLAGS[c] & 2) !== 0 : isIdentPart(c))
      i++
    else
      break
  }
  return i
}

function skipNumber(code: string, pos: number): number {
  const len = code.length
  let i = pos
  while (i < len) {
    const c = code.charCodeAt(i)
    if (isIdentPart(c) || c === CH_DOT) {
      if ((c === 101 || c === 69) && (code.charCodeAt(i + 1) === CH_PLUS || code.charCodeAt(i + 1) === CH_MINUS))
        i += 2
      else
        i++
    }
    else {
      break
    }
  }
  return i
}

function parseHex(code: string, start: number, count: number): number {
  if (start + count > code.length)
    return -1
  let val = 0
  for (let i = 0; i < count; i++) {
    const c = code.charCodeAt(start + i)
    let digit: number
    if (c >= CH_0 && c <= CH_9)
      digit = c - CH_0
    else if (c >= CH_a && c <= 102)
      digit = c - CH_a + 10
    else if (c >= CH_A && c <= 70)
      digit = c - CH_A + 10
    else
      return -1
    val = (val << 4) | digit
  }
  return val
}

function decodeStringContent(code: string, start: number, end: number): string {
  const raw = code.slice(start, end)
  if (!raw.includes('\\'))
    return raw

  let out = ''
  let i = start
  while (i < end) {
    const c = code.charCodeAt(i)
    if (c !== CH_BACKSLASH || i + 1 >= end) {
      out += code[i]
      i++
      continue
    }
    const next = code.charCodeAt(i + 1)
    // Line continuations: \<LF>, \<CR><LF>, \<CR>, \<LS>, \<PS>
    if (isLineTerminator(next)) {
      i += (next === CH_CR && i + 2 < end && code.charCodeAt(i + 2) === CH_LF) ? 3 : 2
      continue
    }
    switch (next) {
      case 110: // n
        out += '\n'
        i += 2
        continue
      case 114: // r
        out += '\r'
        i += 2
        continue
      case 116: // t
        out += '\t'
        i += 2
        continue
      case 98: // b
        out += '\b'
        i += 2
        continue
      case 102: // f
        out += '\f'
        i += 2
        continue
      case 118: // v
        out += '\v'
        i += 2
        continue
      case CH_0: // 0
        out += '\0'
        i += 2
        continue
      case 120: { // xHH
        const hex = parseHex(code, i + 2, 2)
        if (hex !== -1) {
          out += String.fromCharCode(hex)
          i += 4
          continue
        }
        break
      }
      case 117: { // uHHHH or u{...}
        if (i + 2 < end && code.charCodeAt(i + 2) === CH_LBRACE) {
          const close = code.indexOf('}', i + 3)
          if (close !== -1 && close < end && close > i + 3) {
            const cp = parseHex(code, i + 3, close - (i + 3))
            if (cp >= 0 && cp <= 0x10FFFF) {
              out += String.fromCodePoint(cp)
              i = close + 1
              continue
            }
          }
        }
        else {
          const hex = parseHex(code, i + 2, 4)
          if (hex !== -1) {
            out += String.fromCharCode(hex)
            i += 6
            continue
          }
        }
        break
      }
    }
    out += code[i + 1]
    i += 2
  }
  return out
}

function readStringLiteral(code: string, pos: number): { value: string, end: number } | undefined {
  const quote = code.charCodeAt(pos)
  if (quote !== CH_SQUOTE && quote !== CH_DQUOTE)
    return undefined
  const end = skipString(code, pos, quote)
  const contentEnd = end > pos + 1 && code.charCodeAt(end - 1) === quote ? end - 1 : end
  return { value: decodeStringContent(code, pos + 1, contentEnd), end }
}

function readExportName(code: string, pos: number): { name: string, end: number } | undefined {
  const c = code.charCodeAt(pos)
  if (c === CH_SQUOTE || c === CH_DQUOTE) {
    const str = readStringLiteral(code, pos)
    return str ? { name: str.value, end: str.end } : undefined
  }
  if (isIdentStart(c)) {
    const end = scanIdentEnd(code, pos + 1)
    return { name: code.slice(pos, end), end }
  }
  return undefined
}

// Token kind for lazy regex / JSX / ASI-continuation checks
const TOK_VALUE = 0
const TOK_OP = 1
const TOK_OPEN = 2
const TOK_IDENT = 3
const TOK_RBRACE = 4

function canExprStartAfter(
  code: string,
  lastTok: number,
  lastIdentStart: number,
  lastIdentEnd: number,
  parenDepth: number,
  bracketDepth: number,
  nextChar: number,
): boolean {
  return lastTok === TOK_OP
    || lastTok === TOK_OPEN
    || (lastTok === TOK_IDENT && REGEX_KEYWORDS.has(code.slice(lastIdentStart, lastIdentEnd)))
    || (lastTok === TOK_RBRACE && parenDepth === 0 && bracketDepth === 0 && nextChar !== CH_GT)
}

function skipJsxTagName(code: string, pos: number): number {
  const len = code.length
  let i = pos
  if (i >= len || !isIdentStart(code.charCodeAt(i)))
    return pos
  i = scanIdentEnd(code, i + 1)
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === CH_DOT || c === CH_COLON || c === CH_MINUS) {
      i++
      while (i < len && (isIdentPart(code.charCodeAt(i)) || code.charCodeAt(i) === CH_MINUS))
        i++
    }
    else {
      break
    }
  }
  return i
}

/**
 * Parse a JSX opening tag `<Tag ...>` or fragment `<>` starting at `<`.
 * Returns `{ pos, selfClosing }` or `undefined` if not a valid JSX opening tag.
 */
function parseJsxOpeningTag(code: string, pos: number): { pos: number, selfClosing: boolean } | undefined {
  const len = code.length
  let i = skipWsAndComments(code, pos + 1)
  if (i >= len)
    return undefined

  // Fragment `<>`
  if (code.charCodeAt(i) === CH_GT)
    return { pos: i + 1, selfClosing: false }

  if (!isIdentStart(code.charCodeAt(i)))
    return undefined

  i = skipJsxTagName(code, i)

  // Optional TSX type arguments on component: `<Comp<T, U> prop={1}>`
  const afterName = skipWsAndComments(code, i)
  if (afterName < len && code.charCodeAt(afterName) === CH_LT) {
    let j = afterName + 1
    let ad = 1
    let d = 0
    while (j < len && ad > 0) {
      const ch = code.charCodeAt(j)
      if (ch === CH_SEMI && d === 0)
        return undefined
      if (ch === CH_SQUOTE || ch === CH_DQUOTE) {
        j = skipString(code, j, ch)
      }
      else if (ch === CH_BACKTICK) {
        j = skipTemplateLiteral(code, j + 1, true)
      }
      else if (ch === CH_SLASH && code.charCodeAt(j + 1) === CH_SLASH) {
        j = skipLineComment(code, j)
      }
      else if (ch === CH_SLASH && code.charCodeAt(j + 1) === CH_STAR) {
        j = skipBlockComment(code, j)
      }
      else if (ch === CH_LPAREN || ch === CH_LBRACKET || ch === CH_LBRACE) {
        d++
        j++
      }
      else if (ch === CH_RPAREN || ch === CH_RBRACKET || ch === CH_RBRACE) {
        if (d === 0)
          return undefined
        d--
        j++
      }
      else if (ch === CH_EQ && code.charCodeAt(j + 1) === CH_GT) {
        j += 2
      }
      else if (ch === CH_LT && d === 0) {
        ad++
        j++
      }
      else if (ch === CH_GT && d === 0) {
        ad--
        j++
      }
      else {
        j++
      }
    }
    if (ad !== 0)
      return undefined
    i = j
  }

  // Attributes until `>` or `/>`
  while (i < len) {
    i = skipWsAndComments(code, i)
    if (i >= len)
      return undefined
    const c = code.charCodeAt(i)
    if (c === CH_GT)
      return { pos: i + 1, selfClosing: false }
    if (c === CH_SLASH && code.charCodeAt(i + 1) === CH_GT)
      return { pos: i + 2, selfClosing: true }
    if (c === CH_LBRACE) {
      i = skipBalanced(code, i, CH_LBRACE, CH_RBRACE, true)
      continue
    }
    if (c === CH_SQUOTE || c === CH_DQUOTE) {
      i = skipString(code, i, c)
      continue
    }
    if (c === CH_COMMA || c === CH_SEMI || c === CH_LT)
      return undefined
    if (isIdentStart(c)) {
      i = skipJsxTagName(code, i)
      continue
    }
    if (c === CH_EQ) {
      i++
      continue
    }
    return undefined
  }
  return undefined
}

/**
 * Skip a complete JSX element or fragment starting at `<`.
 * Treats JSX children text (including apostrophes like `don't`) as opaque text
 * while recursing into `{...}` JS expressions and nested JSX tags.
 */
function trySkipJsxElement(code: string, pos: number): number {
  const open = parseJsxOpeningTag(code, pos)
  if (!open)
    return -1
  if (open.selfClosing)
    return open.pos

  const len = code.length
  let i = open.pos
  let jsxDepth = 1

  while (i < len && jsxDepth > 0) {
    const c = code.charCodeAt(i)
    if (c === CH_LBRACE) {
      i = skipBalanced(code, i, CH_LBRACE, CH_RBRACE, true)
      continue
    }
    if (c === CH_LT) {
      if (code.charCodeAt(i + 1) === CH_SLASH) {
        let j = skipWsAndComments(code, i + 2)
        if (j < len && isIdentStart(code.charCodeAt(j)))
          j = skipWsAndComments(code, skipJsxTagName(code, j))
        if (j < len && code.charCodeAt(j) === CH_GT) {
          i = j + 1
          jsxDepth--
          continue
        }
        return -1
      }
      const nested = parseJsxOpeningTag(code, i)
      if (!nested)
        return -1
      i = nested.pos
      if (!nested.selfClosing)
        jsxDepth++
      continue
    }
    i++
  }

  return jsxDepth === 0 ? i : -1
}

function skipTemplateLiteral(code: string, pos: number, isJsx = false): number {
  const len = code.length
  let i = pos
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === CH_BACKSLASH) {
      i += 2
      continue
    }
    if (c === CH_BACKTICK)
      return i + 1
    if (c === CH_DOLLAR && code.charCodeAt(i + 1) === CH_LBRACE) {
      i = skipBalanced(code, i + 1, CH_LBRACE, CH_RBRACE, isJsx)
      continue
    }
    i++
  }
  return len
}

/**
 * Skip balanced brackets `[...]`, `(...)`, or `{...}` starting at `pos`,
 * skipping comments, strings, templates, regex literals, and (in JSX files) JSX elements.
 */
function skipBalanced(code: string, pos: number, open: number, close: number, isJsx = false): number {
  const len = code.length
  let i = pos + 1
  let depth = 1
  let parenDepth = open === CH_LPAREN ? 1 : 0
  let bracketDepth = open === CH_LBRACKET ? 1 : 0
  let lastTok = TOK_OPEN
  let lastIdentStart = 0
  let lastIdentEnd = 0
  let afterDot = false
  let controlParenMask = 0

  while (i < len && depth > 0) {
    const c = code.charCodeAt(i)
    if (c < 128 ? (CHAR_FLAGS[c] & 1) !== 0 : isIdentStart(c)) {
      lastIdentStart = i
      i = scanIdentEnd(code, i + 1)
      lastIdentEnd = i
      lastTok = afterDot ? TOK_VALUE : TOK_IDENT
      afterDot = false
      continue
    }
    if (isWhitespace(c)) {
      i++
      continue
    }
    if (c === open) {
      if (c === CH_LPAREN) {
        if (lastTok === TOK_IDENT && parenDepth < 31 && CONTROL_PAREN_KEYWORDS.has(code.slice(lastIdentStart, lastIdentEnd)))
          controlParenMask |= (1 << parenDepth)
        parenDepth++
      }
      else if (c === CH_LBRACKET) {
        bracketDepth++
      }
      depth++
      i++
      lastTok = TOK_OPEN
      afterDot = false
    }
    else if (c === close) {
      depth--
      i++
      if (c === CH_RPAREN && parenDepth > 0) {
        parenDepth--
        const isCtrl = parenDepth < 31 && (controlParenMask & (1 << parenDepth)) !== 0
        if (parenDepth < 31)
          controlParenMask &= ~(1 << parenDepth)
        lastTok = isCtrl ? TOK_OPEN : TOK_VALUE
      }
      else if (c === CH_RBRACKET && bracketDepth > 0) {
        bracketDepth--
        lastTok = TOK_VALUE
      }
      else {
        lastTok = c === CH_RBRACE ? TOK_RBRACE : TOK_VALUE
      }
      afterDot = false
    }
    else if (c === CH_LPAREN) {
      if (lastTok === TOK_IDENT && parenDepth < 31 && CONTROL_PAREN_KEYWORDS.has(code.slice(lastIdentStart, lastIdentEnd)))
        controlParenMask |= (1 << parenDepth)
      parenDepth++
      i++
      lastTok = TOK_OPEN
      afterDot = false
    }
    else if (c === CH_RPAREN) {
      if (parenDepth > 0) {
        parenDepth--
        const isCtrl = parenDepth < 31 && (controlParenMask & (1 << parenDepth)) !== 0
        if (parenDepth < 31)
          controlParenMask &= ~(1 << parenDepth)
        lastTok = isCtrl ? TOK_OPEN : TOK_VALUE
      }
      else {
        lastTok = TOK_VALUE
      }
      i++
      afterDot = false
    }
    else if (c === CH_LBRACKET) {
      bracketDepth++
      i++
      lastTok = TOK_OPEN
      afterDot = false
    }
    else if (c === CH_RBRACKET) {
      if (bracketDepth > 0)
        bracketDepth--
      i++
      lastTok = TOK_VALUE
      afterDot = false
    }
    else if (c === CH_SQUOTE || c === CH_DQUOTE) {
      i = skipString(code, i, c)
      lastTok = TOK_VALUE
      afterDot = false
    }
    else if (c === CH_BACKTICK) {
      i = skipTemplateLiteral(code, i + 1, isJsx)
      lastTok = TOK_VALUE
      afterDot = false
    }
    else if (c === CH_SLASH) {
      const next = code.charCodeAt(i + 1)
      if (next === CH_SLASH) {
        i = skipLineComment(code, i)
        continue
      }
      if (next === CH_STAR) {
        i = skipBlockComment(code, i)
        continue
      }
      if (
        canExprStartAfter(code, lastTok, lastIdentStart, lastIdentEnd, parenDepth, bracketDepth, next)
        && !(i > 0 && code.charCodeAt(i - 1) === CH_LT)
      ) {
        const reEnd = trySkipRegex(code, i)
        if (reEnd !== -1) {
          i = reEnd
          lastTok = TOK_VALUE
          afterDot = false
          continue
        }
      }
      i++
      lastTok = TOK_OP
      afterDot = false
    }
    else if (c === CH_LT && isJsx && canExprStartAfter(code, lastTok, lastIdentStart, lastIdentEnd, parenDepth, bracketDepth, code.charCodeAt(i + 1))) {
      const jsxEnd = trySkipJsxElement(code, i)
      if (jsxEnd !== -1) {
        i = jsxEnd
        lastTok = TOK_VALUE
        afterDot = false
        continue
      }
      i++
      lastTok = TOK_OP
      afterDot = false
    }
    else if (c === CH_DOT) {
      i++
      lastTok = TOK_VALUE
      afterDot = true
    }
    else if (c >= CH_0 && c <= CH_9) {
      i = skipNumber(code, i)
      lastTok = TOK_VALUE
      afterDot = false
    }
    else if ((c === CH_PLUS || c === CH_MINUS) && code.charCodeAt(i + 1) === c) {
      i += 2
      lastTok = TOK_VALUE
      afterDot = false
    }
    else {
      i++
      lastTok = c === CH_RBRACE ? TOK_RBRACE : TOK_OP
      afterDot = false
    }
  }
  return i
}

/**
 * Skip decorators like `@dec` or `@dec.foo(a, b)` that may appear after `export` / `export default`.
 */
function skipDecorators(code: string, pos: number): number {
  const len = code.length
  let i = skipWsAndComments(code, pos)
  while (i < len && code.charCodeAt(i) === CH_AT) {
    i++
    i = skipWsAndComments(code, i)
    if (i < len && code.charCodeAt(i) === CH_LPAREN) {
      i = skipBalanced(code, i, CH_LPAREN, CH_RPAREN)
    }
    else {
      while (i < len && isIdentStart(code.charCodeAt(i))) {
        i = scanIdentEnd(code, i + 1)
        const next = skipWsAndComments(code, i)
        if (next < len && code.charCodeAt(next) === CH_DOT) {
          i = skipWsAndComments(code, next + 1)
          continue
        }
        i = next
        break
      }
      if (i < len && code.charCodeAt(i) === CH_LPAREN)
        i = skipBalanced(code, i, CH_LPAREN, CH_RPAREN)
    }
    i = skipWsAndComments(code, i)
  }
  return i
}

function trySkipGenericAngles(
  code: string,
  pos: number,
  isTypeParamList: boolean,
  isJsx = false,
): { end: number, unmatched?: number[] } {
  const len = code.length
  let i = pos + 1
  let angleDepth = 1
  let depth = 0
  let openStack: number[] | undefined

  while (i < len && angleDepth > 0) {
    const c = code.charCodeAt(i)
    if (c === CH_SEMI && depth === 0)
      return { end: -1, unmatched: openStack }
    if (c === CH_SQUOTE || c === CH_DQUOTE) {
      i = skipString(code, i, c)
    }
    else if (c === CH_BACKTICK) {
      i = skipTemplateLiteral(code, i + 1, isJsx)
    }
    else if (c === CH_SLASH) {
      const next = code.charCodeAt(i + 1)
      if (next === CH_SLASH) {
        i = skipLineComment(code, i)
      }
      else if (next === CH_STAR) {
        i = skipBlockComment(code, i)
      }
      else if (!isTypeParamList && depth === 0) {
        return { end: -1, unmatched: openStack }
      }
      else {
        i++
      }
    }
    else if (c === CH_LPAREN || c === CH_LBRACKET || c === CH_LBRACE) {
      depth++
      i++
    }
    else if (c === CH_RPAREN || c === CH_RBRACKET || c === CH_RBRACE) {
      if (depth === 0)
        return { end: -1, unmatched: openStack }
      depth--
      i++
    }
    else if (c === CH_EQ) {
      if (code.charCodeAt(i + 1) === CH_GT) {
        i += 2
      }
      else if (!isTypeParamList && depth === 0) {
        return { end: -1, unmatched: openStack }
      }
      else {
        i++
      }
    }
    else if (!isTypeParamList && depth === 0 && (
      c === CH_PLUS || c === CH_STAR || c === CH_PERCENT || c === CH_CARET || c === CH_TILDE || c === CH_BANG
      || (c === CH_AMP && code.charCodeAt(i + 1) === CH_AMP)
      || (c === CH_PIPE && code.charCodeAt(i + 1) === CH_PIPE)
      || (c === CH_QUESTION && code.charCodeAt(i + 1) === CH_QUESTION)
      || (c === CH_MINUS && !(code.charCodeAt(i + 1) >= CH_0 && code.charCodeAt(i + 1) <= CH_9))
    )) {
      return { end: -1, unmatched: openStack }
    }
    else if (c === CH_LT && depth === 0) {
      if (!openStack)
        openStack = [pos]
      openStack.push(i)
      angleDepth++
      i++
    }
    else if (c === CH_GT && depth === 0) {
      if (openStack && openStack.length > 0)
        openStack.pop()
      angleDepth--
      i++
    }
    else {
      i++
    }
  }
  if (angleDepth !== 0)
    return { end: -1, unmatched: openStack }

  const next = skipWsAndComments(code, i)
  if (isTypeParamList) {
    if (next < len && code.charCodeAt(next) === CH_LPAREN)
      return { end: i }
    return { end: -1 }
  }

  if (next >= len)
    return { end: i }
  const nc = code.charCodeAt(next)
  if (
    nc === CH_LPAREN
    || nc === CH_BACKTICK
    || nc === CH_SEMI
    || nc === CH_COMMA
    || nc === CH_DOT
    || (nc === CH_QUESTION && code.charCodeAt(next + 1) === CH_DOT)
    || (nc === CH_EQ && code.charCodeAt(next + 1) === CH_GT)
    || hasLineTerminator(code, i, next)
  ) {
    return { end: i }
  }
  return { end: -1 }
}

function skipDestructuringDefault(code: string, pos: number, stopChar: number, isJsx = false): number {
  const len = code.length
  let i = pos
  let depth = 0
  let parenDepth = 0
  let bracketDepth = 0
  let lastTok = TOK_OPEN
  let lastIdentStart = 0
  let lastIdentEnd = 0
  let afterDot = false
  let controlParenMask = 0

  while (i < len) {
    const c = code.charCodeAt(i)
    if (depth === 0 && (c === CH_COMMA || c === stopChar))
      return i
    if (c < 128 ? (CHAR_FLAGS[c] & 1) !== 0 : isIdentStart(c)) {
      lastIdentStart = i
      i = scanIdentEnd(code, i + 1)
      lastIdentEnd = i
      lastTok = afterDot ? TOK_VALUE : TOK_IDENT
      afterDot = false
      continue
    }
    if (isWhitespace(c)) {
      i++
      continue
    }
    if (c === CH_LPAREN) {
      if (lastTok === TOK_IDENT && parenDepth < 31 && CONTROL_PAREN_KEYWORDS.has(code.slice(lastIdentStart, lastIdentEnd)))
        controlParenMask |= (1 << parenDepth)
      depth++
      parenDepth++
      i++
      lastTok = TOK_OPEN
      afterDot = false
    }
    else if (c === CH_RPAREN) {
      if (depth > 0)
        depth--
      if (parenDepth > 0) {
        parenDepth--
        const isCtrl = parenDepth < 31 && (controlParenMask & (1 << parenDepth)) !== 0
        if (parenDepth < 31)
          controlParenMask &= ~(1 << parenDepth)
        lastTok = isCtrl ? TOK_OPEN : TOK_VALUE
      }
      else {
        lastTok = TOK_VALUE
      }
      i++
      afterDot = false
    }
    else if (c === CH_LBRACKET) {
      depth++
      bracketDepth++
      i++
      lastTok = TOK_OPEN
      afterDot = false
    }
    else if (c === CH_RBRACKET) {
      if (depth > 0)
        depth--
      if (bracketDepth > 0)
        bracketDepth--
      i++
      lastTok = TOK_VALUE
      afterDot = false
    }
    else if (c === CH_LBRACE) {
      depth++
      i++
      lastTok = TOK_OPEN
      afterDot = false
    }
    else if (c === CH_RBRACE) {
      if (depth > 0)
        depth--
      i++
      lastTok = TOK_RBRACE
      afterDot = false
    }
    else if (c === CH_SQUOTE || c === CH_DQUOTE) {
      i = skipString(code, i, c)
      lastTok = TOK_VALUE
      afterDot = false
    }
    else if (c === CH_BACKTICK) {
      i = skipTemplateLiteral(code, i + 1, isJsx)
      lastTok = TOK_VALUE
      afterDot = false
    }
    else if (c === CH_SLASH) {
      const next = code.charCodeAt(i + 1)
      if (next === CH_SLASH) {
        i = skipLineComment(code, i)
        continue
      }
      if (next === CH_STAR) {
        i = skipBlockComment(code, i)
        continue
      }
      if (
        canExprStartAfter(code, lastTok, lastIdentStart, lastIdentEnd, parenDepth, bracketDepth, next)
        && !(i > 0 && code.charCodeAt(i - 1) === CH_LT)
      ) {
        const reEnd = trySkipRegex(code, i)
        if (reEnd !== -1) {
          i = reEnd
          lastTok = TOK_VALUE
          afterDot = false
          continue
        }
      }
      i++
      lastTok = TOK_OP
      afterDot = false
    }
    else if (c === CH_LT && isJsx && canExprStartAfter(code, lastTok, lastIdentStart, lastIdentEnd, parenDepth, bracketDepth, code.charCodeAt(i + 1))) {
      const jsxEnd = trySkipJsxElement(code, i)
      if (jsxEnd !== -1) {
        i = jsxEnd
        lastTok = TOK_VALUE
        afterDot = false
        continue
      }
      i++
      lastTok = TOK_OP
      afterDot = false
    }
    else if (c === CH_DOT) {
      i++
      lastTok = TOK_VALUE
      afterDot = true
    }
    else if (c >= CH_0 && c <= CH_9) {
      i = skipNumber(code, i)
      lastTok = TOK_VALUE
      afterDot = false
    }
    else if ((c === CH_PLUS || c === CH_MINUS) && code.charCodeAt(i + 1) === c) {
      i += 2
      lastTok = TOK_VALUE
      afterDot = false
    }
    else {
      i++
      lastTok = TOK_OP
      afterDot = false
    }
  }
  return len
}

/**
 * Parse a JS/TS variable binding pattern (identifier, object destructuring, or array destructuring)
 * and push all bound identifier names into `names`.
 */
function parseBindingPattern(code: string, pos: number, names: string[], isJsx = false): number {
  const len = code.length
  let i = skipWsAndComments(code, pos)
  if (i >= len)
    return i

  const c = code.charCodeAt(i)
  if (c === CH_LBRACE) {
    // Object destructuring: { a, b: c, d = 1, [k]: v, ...rest }
    i++
    while (i < len) {
      i = skipWsAndComments(code, i)
      if (i >= len)
        return len
      const ch = code.charCodeAt(i)
      if (ch === CH_RBRACE)
        return i + 1
      if (ch === CH_COMMA) {
        i++
        continue
      }
      if (ch === CH_DOT && code.charCodeAt(i + 1) === CH_DOT && code.charCodeAt(i + 2) === CH_DOT) {
        i = parseBindingPattern(code, i + 3, names, isJsx)
      }
      else if (ch === CH_LBRACKET) {
        // Computed property key: [expr]: binding
        i = skipBalanced(code, i, CH_LBRACKET, CH_RBRACKET, isJsx)
        i = skipWsAndComments(code, i)
        if (i < len && code.charCodeAt(i) === CH_COLON)
          i = parseBindingPattern(code, i + 1, names, isJsx)
      }
      else if (ch === CH_SQUOTE || ch === CH_DQUOTE) {
        i = skipString(code, i, ch)
        i = skipWsAndComments(code, i)
        if (i < len && code.charCodeAt(i) === CH_COLON)
          i = parseBindingPattern(code, i + 1, names, isJsx)
      }
      else if (ch >= CH_0 && ch <= CH_9) {
        i = skipNumber(code, i)
        i = skipWsAndComments(code, i)
        if (i < len && code.charCodeAt(i) === CH_COLON)
          i = parseBindingPattern(code, i + 1, names, isJsx)
      }
      else if (isIdentStart(ch)) {
        const end = scanIdentEnd(code, i + 1)
        const key = code.slice(i, end)
        i = skipWsAndComments(code, end)
        if (i < len && code.charCodeAt(i) === CH_COLON)
          i = parseBindingPattern(code, i + 1, names, isJsx)
        else
          names.push(key)
      }
      else {
        // Unexpected char, bail out cleanly
        return i
      }

      i = skipWsAndComments(code, i)
      if (i < len && code.charCodeAt(i) === CH_EQ && code.charCodeAt(i + 1) !== CH_GT)
        i = skipDestructuringDefault(code, i + 1, CH_RBRACE, isJsx)

      i = skipWsAndComments(code, i)
      if (i < len && code.charCodeAt(i) === CH_COMMA)
        i++
    }
    return i
  }

  if (c === CH_LBRACKET) {
    // Array destructuring: [x, , y = 2, [z], { w }, ...rest]
    i++
    while (i < len) {
      i = skipWsAndComments(code, i)
      if (i >= len)
        return len
      const ch = code.charCodeAt(i)
      if (ch === CH_RBRACKET)
        return i + 1
      if (ch === CH_COMMA) {
        i++
        continue
      }
      if (ch === CH_DOT && code.charCodeAt(i + 1) === CH_DOT && code.charCodeAt(i + 2) === CH_DOT)
        i += 3
      const before = i
      i = parseBindingPattern(code, i, names, isJsx)
      if (i === before)
        return i
      i = skipWsAndComments(code, i)
      if (i < len && code.charCodeAt(i) === CH_EQ && code.charCodeAt(i + 1) !== CH_GT)
        i = skipDestructuringDefault(code, i + 1, CH_RBRACKET, isJsx)
      i = skipWsAndComments(code, i)
      if (i < len && code.charCodeAt(i) === CH_COMMA)
        i++
    }
    return i
  }

  if (isIdentStart(c)) {
    const end = scanIdentEnd(code, i + 1)
    names.push(code.slice(i, end))
    return end
  }

  return i
}

function isLineStartContinuation(code: string, pos: number): boolean {
  const c = code.charCodeAt(pos)
  switch (c) {
    case CH_DOT:
    case CH_QUESTION:
    case CH_COLON:
    case CH_PLUS:
    case CH_MINUS:
    case CH_STAR:
    case CH_PERCENT:
    case CH_AMP:
    case CH_PIPE:
    case CH_CARET:
    case CH_EQ:
    case CH_LT:
    case CH_GT:
      return true
  }
  if (isIdentStart(c))
    return LINE_START_CONTINUATION_KEYWORDS.has(code.slice(pos, scanIdentEnd(code, pos + 1)))
  return false
}

function isStatementOnlyKeyword(code: string, pos: number): boolean {
  const c = code.charCodeAt(pos)
  if (!(c < 128 ? (CHAR_FLAGS[c] & 1) !== 0 : isIdentStart(c)))
    return false
  return STATEMENT_ONLY_KEYWORDS.has(code.slice(pos, scanIdentEnd(code, pos + 1)))
}

/**
 * Skip optional TS type annotation and initializer of one variable declarator.
 * Stops at `,` (hasMore: true), `;`, EOF, or ASI newline (hasMore: false).
 */
function skipDeclaratorTail(code: string, pos: number, isJsx = false): { pos: number, hasMore: boolean } {
  const len = code.length
  let i = pos
  let depth = 0
  let parenDepth = 0
  let bracketDepth = 0
  let angleDepth = 0
  let ternaryDepth = 0
  let inTypeAnnotation = false
  let seenEquals = false
  let prevWasRParen = false
  let lastTok = TOK_OPEN
  let lastIdentStart = 0
  let lastIdentEnd = 0
  let afterDot = false
  let controlParenMask = 0
  let unmatchedLts: number[] | undefined
  let unmatchedIdx = 0

  function checkAsiAt(lineBreakPos: number): { pos: number, hasMore: boolean } | undefined {
    const nextPos = skipWsAndComments(code, lineBreakPos)
    if (nextPos >= len)
      return { pos: nextPos, hasMore: false }
    const nc = code.charCodeAt(nextPos)
    if (nc === CH_COMMA)
      return { pos: nextPos + 1, hasMore: true }
    if (nc === CH_SEMI || isStatementOnlyKeyword(code, nextPos))
      return { pos: nc === CH_SEMI ? nextPos + 1 : nextPos, hasMore: false }
    const continues = lastTok === TOK_OP
      || (lastTok === TOK_IDENT && CONTINUATION_KEYWORDS.has(code.slice(lastIdentStart, lastIdentEnd)))
      || isLineStartContinuation(code, nextPos)
    if (continues) {
      i = nextPos
      return undefined
    }
    return { pos: nextPos, hasMore: false }
  }

  while (i < len) {
    const c = code.charCodeAt(i)

    if (c < 128 ? (CHAR_FLAGS[c] & 1) !== 0 : isIdentStart(c)) {
      lastIdentStart = i
      i = scanIdentEnd(code, i + 1)
      lastIdentEnd = i
      lastTok = afterDot ? TOK_VALUE : TOK_IDENT
      afterDot = false
      prevWasRParen = false
      continue
    }

    if (c === CH_SPACE || c === CH_TAB) {
      i++
      continue
    }

    if (isLineTerminator(c)) {
      if (depth === 0 && angleDepth === 0) {
        const stop = checkAsiAt(i)
        if (stop)
          return stop
        continue
      }
      i++
      continue
    }

    switch (c) {
      case CH_SLASH: {
        const next = code.charCodeAt(i + 1)
        if (next === CH_SLASH) {
          i = skipLineComment(code, i)
          continue
        }
        if (next === CH_STAR) {
          const end = skipBlockComment(code, i)
          if (depth === 0 && angleDepth === 0 && hasLineTerminator(code, i + 2, end - 2)) {
            const stop = checkAsiAt(end)
            if (stop)
              return stop
            continue
          }
          i = end
          continue
        }
        if (
          canExprStartAfter(code, lastTok, lastIdentStart, lastIdentEnd, parenDepth, bracketDepth, next)
          && !(i > 0 && code.charCodeAt(i - 1) === CH_LT)
        ) {
          const reEnd = trySkipRegex(code, i)
          if (reEnd !== -1) {
            i = reEnd
            lastTok = TOK_VALUE
            afterDot = false
            prevWasRParen = false
            continue
          }
        }
        i++
        lastTok = TOK_OP
        afterDot = false
        prevWasRParen = false
        continue
      }
      case CH_SQUOTE:
      case CH_DQUOTE:
        i = skipString(code, i, c)
        lastTok = TOK_VALUE
        afterDot = false
        prevWasRParen = false
        continue
      case CH_BACKTICK:
        i = skipTemplateLiteral(code, i + 1, isJsx)
        lastTok = TOK_VALUE
        afterDot = false
        prevWasRParen = false
        continue
      case CH_SEMI:
        if (depth === 0 && angleDepth === 0)
          return { pos: i + 1, hasMore: false }
        i++
        lastTok = TOK_OPEN
        afterDot = false
        prevWasRParen = false
        continue
      case CH_COMMA:
        if (depth === 0 && angleDepth === 0)
          return { pos: i + 1, hasMore: true }
        i++
        lastTok = TOK_OP
        afterDot = false
        prevWasRParen = false
        continue
      case CH_LBRACE:
        depth++
        i++
        lastTok = TOK_OPEN
        afterDot = false
        prevWasRParen = false
        continue
      case CH_RBRACE:
        if (depth === 0)
          return { pos: i, hasMore: false }
        depth--
        i++
        lastTok = TOK_RBRACE
        afterDot = false
        prevWasRParen = false
        continue
      case CH_LPAREN:
        if (lastTok === TOK_IDENT && parenDepth < 31 && CONTROL_PAREN_KEYWORDS.has(code.slice(lastIdentStart, lastIdentEnd)))
          controlParenMask |= (1 << parenDepth)
        depth++
        parenDepth++
        i++
        lastTok = TOK_OPEN
        afterDot = false
        prevWasRParen = false
        continue
      case CH_RPAREN:
        if (depth > 0)
          depth--
        if (parenDepth > 0) {
          parenDepth--
          const isCtrl = parenDepth < 31 && (controlParenMask & (1 << parenDepth)) !== 0
          if (parenDepth < 31)
            controlParenMask &= ~(1 << parenDepth)
          lastTok = isCtrl ? TOK_OPEN : TOK_VALUE
        }
        else {
          lastTok = TOK_VALUE
        }
        i++
        afterDot = false
        prevWasRParen = depth === 0 && angleDepth === 0
        continue
      case CH_LBRACKET:
        depth++
        bracketDepth++
        i++
        lastTok = TOK_OPEN
        afterDot = false
        prevWasRParen = false
        continue
      case CH_RBRACKET:
        if (depth > 0)
          depth--
        if (bracketDepth > 0)
          bracketDepth--
        i++
        lastTok = TOK_VALUE
        afterDot = false
        prevWasRParen = false
        continue
      case CH_QUESTION: {
        const next = code.charCodeAt(i + 1)
        if (next === CH_QUESTION || next === CH_DOT) {
          i += 2
        }
        else {
          if (depth === 0 && angleDepth === 0 && !inTypeAnnotation && seenEquals)
            ternaryDepth++
          i++
        }
        lastTok = TOK_OP
        afterDot = false
        prevWasRParen = false
        continue
      }
      case CH_COLON:
        if (depth === 0 && angleDepth === 0) {
          if (ternaryDepth > 0)
            ternaryDepth--
          else if (!seenEquals || prevWasRParen)
            inTypeAnnotation = true
        }
        i++
        lastTok = TOK_OP
        afterDot = false
        prevWasRParen = false
        continue
      case CH_EQ: {
        const next = code.charCodeAt(i + 1)
        if (next === CH_GT) {
          if (depth === 0 && angleDepth === 0 && seenEquals)
            inTypeAnnotation = false
          i += 2
        }
        else if (next === CH_EQ) {
          i += code.charCodeAt(i + 2) === CH_EQ ? 3 : 2
        }
        else {
          if (depth === 0 && angleDepth === 0) {
            inTypeAnnotation = false
            seenEquals = true
          }
          i++
        }
        lastTok = TOK_OP
        afterDot = false
        prevWasRParen = false
        continue
      }
      case CH_LT: {
        const nextChar = code.charCodeAt(i + 1)
        const isExprStart = canExprStartAfter(code, lastTok, lastIdentStart, lastIdentEnd, parenDepth, bracketDepth, nextChar)
          || (lastTok === TOK_IDENT && matchWord(code, lastIdentStart, lastIdentEnd - lastIdentStart, 'async'))

        if (depth === 0) {
          if (inTypeAnnotation) {
            angleDepth++
            i++
            lastTok = TOK_OP
            afterDot = false
            prevWasRParen = false
            continue
          }
          // Skip `<` positions already proven unclosed by an earlier failed scan (O(n) guarantee)
          if (unmatchedLts) {
            while (unmatchedIdx < unmatchedLts.length && unmatchedLts[unmatchedIdx] < i)
              unmatchedIdx++
          }
          const knownUnmatched = unmatchedLts !== undefined
            && unmatchedIdx < unmatchedLts.length
            && unmatchedLts[unmatchedIdx] === i
          if (!knownUnmatched) {
            const generic = trySkipGenericAngles(code, i, isExprStart, isJsx)
            if (generic.end !== -1) {
              i = generic.end
              lastTok = TOK_VALUE
              afterDot = false
              prevWasRParen = false
              continue
            }
            if (generic.unmatched && generic.unmatched.length > 0) {
              unmatchedLts = generic.unmatched
              unmatchedIdx = 0
            }
          }
        }
        if (isJsx && isExprStart) {
          const jsxEnd = trySkipJsxElement(code, i)
          if (jsxEnd !== -1) {
            i = jsxEnd
            lastTok = TOK_VALUE
            afterDot = false
            prevWasRParen = false
            continue
          }
        }
        if (nextChar === CH_SLASH) {
          const gt = code.indexOf('>', i + 2)
          if (gt !== -1) {
            i = gt + 1
            lastTok = TOK_VALUE
            afterDot = false
            prevWasRParen = false
            continue
          }
        }
        i++
        lastTok = TOK_OP
        afterDot = false
        prevWasRParen = false
        continue
      }
      case CH_GT:
        if (depth === 0 && angleDepth > 0) {
          angleDepth--
          i++
          lastTok = TOK_VALUE
          afterDot = false
          prevWasRParen = false
          continue
        }
        lastTok = i > 0 && code.charCodeAt(i - 1) === CH_SLASH ? TOK_VALUE : TOK_OP
        i++
        afterDot = false
        prevWasRParen = false
        continue
      case CH_DOT:
        i++
        lastTok = TOK_OP
        afterDot = true
        prevWasRParen = false
        continue
      case CH_PLUS:
      case CH_MINUS:
        if (code.charCodeAt(i + 1) === c) {
          i += 2
          lastTok = TOK_VALUE
        }
        else {
          i++
          lastTok = TOK_OP
        }
        afterDot = false
        prevWasRParen = false
        continue
      case CH_STAR:
      case CH_PERCENT:
      case CH_AMP:
      case CH_PIPE:
      case CH_CARET:
      case CH_BANG:
      case CH_TILDE:
        i++
        lastTok = TOK_OP
        afterDot = false
        prevWasRParen = false
        continue
      default:
        if (c >= CH_0 && c <= CH_9) {
          i = skipNumber(code, i)
          lastTok = TOK_VALUE
          afterDot = false
          prevWasRParen = false
        }
        else if (isWhitespace(c)) {
          i++
        }
        else {
          i++
          lastTok = TOK_VALUE
          afterDot = false
          prevWasRParen = false
        }
    }
  }

  return { pos: len, hasMore: false }
}

function parseVarDeclarators(code: string, pos: number, target: FastExport[], isJsx = false): number {
  const len = code.length
  const names: string[] = []
  let i = pos

  while (i < len) {
    const before = i
    i = parseBindingPattern(code, i, names, isJsx)
    if (i === before)
      break
    const tail = skipDeclaratorTail(code, i, isJsx)
    i = tail.pos
    if (!tail.hasMore)
      break
  }

  if (names.length > 0)
    target.push({ type: 'declaration', names })
  return i
}

function parseExportClause(
  code: string,
  pos: number,
  isTypeClause: boolean,
  result: FastScanResult,
): number {
  const len = code.length
  let i = pos + 1 // skip `{`
  const valueNames: string[] = []
  const typeNames: string[] = []

  while (i < len) {
    i = skipWsAndComments(code, i)
    if (i >= len)
      break
    if (code.charCodeAt(i) === CH_RBRACE) {
      i++
      break
    }
    if (code.charCodeAt(i) === CH_COMMA) {
      i++
      continue
    }

    let isItemType = isTypeClause
    let first = readExportName(code, i)
    if (!first)
      break
    i = skipWsAndComments(code, first.end)

    // Handle inline `type` modifier in `export { ... }`:
    //   `export { type }` -> value `type`
    //   `export { type Foo }` / `export { type as }` -> type `Foo` / type `as`
    //   `export { type as Foo }` / `export { type as as }` -> value `Foo` / value `as`
    //   `export { type Foo as Bar }` / `export { type as as Alias }` -> type `Bar` / type `Alias`
    if (!isTypeClause && first.name === 'type' && i < len) {
      const nc = code.charCodeAt(i)
      if (nc !== CH_COMMA && nc !== CH_RBRACE) {
        const second = readExportName(code, i)
        if (second) {
          const afterSecond = skipWsAndComments(code, second.end)
          const afterSecondCh = afterSecond < len ? code.charCodeAt(afterSecond) : CH_RBRACE
          if (second.name === 'as') {
            if (afterSecondCh === CH_COMMA || afterSecondCh === CH_RBRACE) {
              // 2 tokens: `export { type as }` -> type-only export of `as`
              isItemType = true
              first = second
              i = afterSecond
            }
            else {
              const third = readExportName(code, afterSecond)
              if (third && third.name === 'as') {
                const afterThird = skipWsAndComments(code, third.end)
                const afterThirdCh = afterThird < len ? code.charCodeAt(afterThird) : CH_RBRACE
                if (afterThirdCh !== CH_COMMA && afterThirdCh !== CH_RBRACE) {
                  // 4 tokens: `export { type as as Alias }` -> type-only export of `as` aliased to `Alias`
                  isItemType = true
                  first = second
                  i = afterSecond
                }
                // Otherwise 3 tokens: `export { type as as }` -> value export of `type` aliased to `as`
              }
            }
          }
          else {
            isItemType = true
            first = second
            i = afterSecond
          }
        }
      }
    }

    let exportedName = first.name
    // Check optional `as exportedName`
    if (i < len && isIdentStart(code.charCodeAt(i))) {
      const asEnd = scanIdentEnd(code, i + 1)
      if (matchWord(code, i, asEnd - i, 'as')) {
        const aliasPos = skipWsAndComments(code, asEnd)
        const alias = readExportName(code, aliasPos)
        if (alias) {
          exportedName = alias.name
          i = skipWsAndComments(code, alias.end)
        }
      }
    }

    if (exportedName) {
      if (isItemType) {
        typeNames.push(exportedName)
      }
      else if (exportedName === 'default') {
        result.hasDefault = true
      }
      else {
        valueNames.push(exportedName)
      }
    }

    if (i < len && code.charCodeAt(i) === CH_COMMA)
      i++
  }

  // Skip optional `from '...'`
  const afterBrace = skipWsAndComments(code, i)
  if (afterBrace < len && isIdentStart(code.charCodeAt(afterBrace))) {
    const fromEnd = scanIdentEnd(code, afterBrace + 1)
    if (matchWord(code, afterBrace, fromEnd - afterBrace, 'from')) {
      const specPos = skipWsAndComments(code, fromEnd)
      const spec = readStringLiteral(code, specPos)
      if (spec)
        i = spec.end
    }
  }

  if (valueNames.length > 0)
    result.valueExports.push({ type: 'named', names: valueNames })
  if (typeNames.length > 0)
    result.typeExports.push({ type: 'named', names: typeNames })

  return i
}

function parseStarExport(
  code: string,
  pos: number,
  isType: boolean,
  result: FastScanResult,
): number {
  let i = skipWsAndComments(code, pos + 1) // skip `*`
  let nsName: string | undefined

  if (i < code.length && isIdentStart(code.charCodeAt(i))) {
    const end = scanIdentEnd(code, i + 1)
    if (matchWord(code, i, end - i, 'as')) {
      i = skipWsAndComments(code, end)
      const nameTok = readExportName(code, i)
      if (nameTok) {
        nsName = nameTok.name
        i = skipWsAndComments(code, nameTok.end)
      }
    }
  }

  if (i < code.length && isIdentStart(code.charCodeAt(i))) {
    const fromEnd = scanIdentEnd(code, i + 1)
    if (matchWord(code, i, fromEnd - i, 'from')) {
      const specPos = skipWsAndComments(code, fromEnd)
      const spec = readStringLiteral(code, specPos)
      if (spec && spec.value) {
        const target = isType ? result.typeStarExports : result.starExports
        target.push({ type: 'star', name: nsName, specifier: spec.value })
        return spec.end
      }
    }
  }

  return i
}

function pushDeclaration(
  target: FastExport[],
  name: string,
  declarationType?: 'class' | 'enum' | 'const enum',
): void {
  // Deduplicate consecutive identical declarations (e.g. TypeScript function overloads)
  const prev = target.length > 0 ? target[target.length - 1] : undefined
  if (
    prev
    && prev.type === 'declaration'
    && !prev.isDefault
    && prev.names?.length === 1
    && prev.names[0] === name
    && prev.declarationType === declarationType
  ) {
    return
  }
  target.push(declarationType
    ? { type: 'declaration', names: [name], declarationType }
    : { type: 'declaration', names: [name] })
}

function pushIdentDeclaration(
  code: string,
  pos: number,
  fallbackEnd: number,
  target: FastExport[],
  declarationType?: 'class' | 'enum' | 'const enum',
): number {
  if (pos < code.length && isIdentStart(code.charCodeAt(pos))) {
    const end = scanIdentEnd(code, pos + 1)
    pushDeclaration(target, code.slice(pos, end), declarationType)
    return end
  }
  return fallbackEnd
}

function parseDeclaration(
  code: string,
  pos: number,
  target: FastExport[],
  allowDeclareTypes: boolean,
  isJsx = false,
): number {
  const len = code.length
  let i = skipDecorators(code, pos)
  if (i >= len || !isIdentStart(code.charCodeAt(i)))
    return i

  const wordStart = i
  const wordEnd = scanIdentEnd(code, i + 1)
  const word = code.slice(wordStart, wordEnd)
  i = skipWsAndComments(code, wordEnd)

  if (word === 'const') {
    if (i < len && isIdentStart(code.charCodeAt(i))) {
      const nextEnd = scanIdentEnd(code, i + 1)
      if (matchWord(code, i, nextEnd - i, 'enum'))
        return pushIdentDeclaration(code, skipWsAndComments(code, nextEnd), nextEnd, target, 'const enum')
    }
    return parseVarDeclarators(code, i, target, isJsx)
  }

  if (word === 'let' || word === 'var')
    return parseVarDeclarators(code, i, target, isJsx)

  if (word === 'async') {
    if (i < len && isIdentStart(code.charCodeAt(i))) {
      const fnEnd = scanIdentEnd(code, i + 1)
      if (matchWord(code, i, fnEnd - i, 'function')) {
        let namePos = skipWsAndComments(code, fnEnd)
        if (namePos < len && code.charCodeAt(namePos) === CH_STAR)
          namePos = skipWsAndComments(code, namePos + 1)
        return pushIdentDeclaration(code, namePos, wordEnd, target)
      }
    }
    return wordEnd
  }

  if (word === 'function') {
    if (i < len && code.charCodeAt(i) === CH_STAR)
      i = skipWsAndComments(code, i + 1)
    return pushIdentDeclaration(code, i, wordEnd, target)
  }

  if (word === 'abstract') {
    if (i < len && isIdentStart(code.charCodeAt(i))) {
      const clsEnd = scanIdentEnd(code, i + 1)
      if (matchWord(code, i, clsEnd - i, 'class'))
        return pushIdentDeclaration(code, skipWsAndComments(code, clsEnd), wordEnd, target, 'class')
    }
    return wordEnd
  }

  if (word === 'class')
    return pushIdentDeclaration(code, i, wordEnd, target, 'class')

  if (word === 'enum')
    return pushIdentDeclaration(code, i, wordEnd, target, 'enum')

  if (
    word === 'namespace'
    || word === 'module'
    || (allowDeclareTypes && (word === 'type' || word === 'interface'))
  ) {
    return pushIdentDeclaration(code, i, wordEnd, target)
  }

  return wordEnd
}

function parseExportStatement(code: string, pos: number, result: FastScanResult, isJsx = false): number {
  const len = code.length
  const i = skipDecorators(code, pos)
  if (i >= len)
    return i

  const c = code.charCodeAt(i)

  // `export { ... } [from '...']`
  if (c === CH_LBRACE)
    return parseExportClause(code, i, false, result)

  // `export * [as ns] from '...'`
  if (c === CH_STAR)
    return parseStarExport(code, i, false, result)

  if (!isIdentStart(c))
    return i

  const wordStart = i
  const wordEnd = scanIdentEnd(code, i + 1)
  const wordLen = wordEnd - wordStart
  const afterWord = skipWsAndComments(code, wordEnd)

  // `export default ...`
  if (matchWord(code, wordStart, wordLen, 'default')) {
    result.hasDefault = true
    let j = skipDecorators(code, afterWord)
    if (j < len && isIdentStart(code.charCodeAt(j))) {
      let kwStart = j
      let kwEnd = scanIdentEnd(code, j + 1)
      let kwLen = kwEnd - kwStart
      if (matchWord(code, kwStart, kwLen, 'abstract')) {
        j = skipWsAndComments(code, kwEnd)
        if (j < len && isIdentStart(code.charCodeAt(j))) {
          kwStart = j
          kwEnd = scanIdentEnd(code, j + 1)
          kwLen = kwEnd - kwStart
        }
      }
      if (matchWord(code, kwStart, kwLen, 'class')) {
        const namePos = skipWsAndComments(code, kwEnd)
        if (namePos < len && isIdentStart(code.charCodeAt(namePos))) {
          const nameEnd = scanIdentEnd(code, namePos + 1)
          const nameLen = nameEnd - namePos
          if (!matchWord(code, namePos, nameLen, 'extends') && !matchWord(code, namePos, nameLen, 'implements')) {
            result.valueExports.push({
              type: 'declaration',
              names: [code.slice(namePos, nameEnd)],
              declarationType: 'class',
              isDefault: true,
            })
            return nameEnd
          }
        }
        return kwEnd
      }
    }
    return wordEnd
  }

  // `export type ...` (`export type { ... }`, `export type * ...`, `export type Foo = ...`)
  if (matchWord(code, wordStart, wordLen, 'type')) {
    if (afterWord < len) {
      const nc = code.charCodeAt(afterWord)
      if (nc === CH_LBRACE)
        return parseExportClause(code, afterWord, true, result)
      if (nc === CH_STAR)
        return parseStarExport(code, afterWord, true, result)
      if (isIdentStart(nc)) {
        const nameEnd = scanIdentEnd(code, afterWord + 1)
        pushDeclaration(result.typeExports, code.slice(afterWord, nameEnd))
        return nameEnd
      }
    }
    return wordEnd
  }

  // `export interface Name`
  if (matchWord(code, wordStart, wordLen, 'interface')) {
    if (afterWord < len && isIdentStart(code.charCodeAt(afterWord))) {
      const nameEnd = scanIdentEnd(code, afterWord + 1)
      pushDeclaration(result.typeExports, code.slice(afterWord, nameEnd))
      return nameEnd
    }
    return wordEnd
  }

  // `export declare ...`
  if (matchWord(code, wordStart, wordLen, 'declare'))
    return parseDeclaration(code, afterWord, result.typeExports, true, isJsx)

  // Value declarations: `const`, `let`, `var`, `function`, `async function`, `class`, `abstract class`, `enum`, `const enum`, `namespace`
  return parseDeclaration(code, wordStart, result.valueExports, false, isJsx)
}

/**
 * Single-pass, comment/string/template/regex-aware JS/TS export scanner.
 */
export function scanExportsFast(code: string, isJsx = false): FastScanResult {
  if (!code.includes('export'))
    return EMPTY_RESULT

  const len = code.length
  const result: FastScanResult = {
    hasDefault: false,
    valueExports: [],
    starExports: [],
    typeExports: [],
    typeStarExports: [],
  }

  let i = 0
  if (code.charCodeAt(0) === CH_HASH && code.charCodeAt(1) === CH_BANG) {
    i = 2
    while (i < len && !isLineTerminator(code.charCodeAt(i)))
      i++
  }

  let braceDepth = 0
  let parenDepth = 0
  let bracketDepth = 0
  let lastTok = TOK_OPEN
  let lastIdentStart = 0
  let lastIdentEnd = 0
  let afterDot = false
  let controlParenMask = 0

  while (i < len) {
    const c = code.charCodeAt(i)

    if (c < 128 ? (CHAR_FLAGS[c] & 1) !== 0 : isIdentStart(c)) {
      const start = i
      i = scanIdentEnd(code, i + 1)
      if (
        c === CH_e
        && i - start === 6
        && braceDepth === 0
        && parenDepth === 0
        && bracketDepth === 0
        && !afterDot
        && matchWord(code, start, 6, 'export')
      ) {
        i = parseExportStatement(code, i, result, isJsx)
        lastTok = TOK_OPEN
        afterDot = false
        continue
      }
      lastIdentStart = start
      lastIdentEnd = i
      lastTok = afterDot ? TOK_VALUE : TOK_IDENT
      afterDot = false
      continue
    }

    if (c < 128 && (CHAR_FLAGS[c] & 4) !== 0) {
      i++
      continue
    }

    switch (c) {
      case CH_SLASH: {
        const next = code.charCodeAt(i + 1)
        if (next === CH_SLASH) {
          i = skipLineComment(code, i)
          continue
        }
        if (next === CH_STAR) {
          i = skipBlockComment(code, i)
          continue
        }
        if (
          canExprStartAfter(code, lastTok, lastIdentStart, lastIdentEnd, parenDepth, bracketDepth, next)
          && !(i > 0 && code.charCodeAt(i - 1) === CH_LT)
        ) {
          const reEnd = trySkipRegex(code, i)
          if (reEnd !== -1) {
            i = reEnd
            lastTok = TOK_VALUE
            afterDot = false
            continue
          }
        }
        i++
        lastTok = TOK_OP
        afterDot = false
        continue
      }
      case CH_SQUOTE:
      case CH_DQUOTE:
        i = skipString(code, i, c)
        lastTok = TOK_VALUE
        afterDot = false
        continue
      case CH_BACKTICK:
        i = skipTemplateLiteral(code, i + 1, isJsx)
        lastTok = TOK_VALUE
        afterDot = false
        continue
      case CH_LBRACE:
        braceDepth++
        i++
        lastTok = TOK_OPEN
        afterDot = false
        continue
      case CH_RBRACE:
        if (braceDepth > 0)
          braceDepth--
        i++
        lastTok = TOK_RBRACE
        afterDot = false
        continue
      case CH_LPAREN:
        if (lastTok === TOK_IDENT && parenDepth < 31 && CONTROL_PAREN_KEYWORDS.has(code.slice(lastIdentStart, lastIdentEnd)))
          controlParenMask |= (1 << parenDepth)
        parenDepth++
        i++
        lastTok = TOK_OPEN
        afterDot = false
        continue
      case CH_RPAREN:
        if (parenDepth > 0) {
          parenDepth--
          const isCtrl = parenDepth < 31 && (controlParenMask & (1 << parenDepth)) !== 0
          if (parenDepth < 31)
            controlParenMask &= ~(1 << parenDepth)
          lastTok = isCtrl ? TOK_OPEN : TOK_VALUE
        }
        else {
          lastTok = TOK_VALUE
        }
        i++
        afterDot = false
        continue
      case CH_LBRACKET:
        bracketDepth++
        i++
        lastTok = TOK_OPEN
        afterDot = false
        continue
      case CH_RBRACKET:
        if (bracketDepth > 0)
          bracketDepth--
        i++
        lastTok = TOK_VALUE
        afterDot = false
        continue
      case CH_LT:
        if (isJsx && canExprStartAfter(code, lastTok, lastIdentStart, lastIdentEnd, parenDepth, bracketDepth, code.charCodeAt(i + 1))) {
          const jsxEnd = trySkipJsxElement(code, i)
          if (jsxEnd !== -1) {
            i = jsxEnd
            lastTok = TOK_VALUE
            afterDot = false
            continue
          }
        }
        i++
        lastTok = TOK_OP
        afterDot = false
        continue
      case CH_DOT:
        i++
        lastTok = TOK_VALUE
        afterDot = true
        continue
      case CH_PLUS:
      case CH_MINUS:
        if (code.charCodeAt(i + 1) === c) {
          i += 2
          lastTok = TOK_VALUE
        }
        else {
          i++
          lastTok = TOK_OP
        }
        afterDot = false
        continue
      case CH_SEMI:
      case CH_COMMA:
      case CH_COLON:
      case CH_QUESTION:
      case CH_EQ:
      case CH_STAR:
      case CH_PERCENT:
      case CH_AMP:
      case CH_PIPE:
      case CH_CARET:
      case CH_BANG:
      case CH_TILDE:
      case CH_GT:
        i++
        lastTok = TOK_OP
        afterDot = false
        continue
      default:
        if (c >= CH_0 && c <= CH_9) {
          i = skipNumber(code, i)
          lastTok = TOK_VALUE
          afterDot = false
        }
        else if (isWhitespace(c)) {
          i++
        }
        else {
          i++
          lastTok = TOK_VALUE
          afterDot = false
        }
    }
  }

  return result
}
