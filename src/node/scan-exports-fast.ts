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

function isWhitespace(c: number): boolean {
  if (c < 128)
    return (CHAR_FLAGS[c] & 4) !== 0
  return c === 0x00A0 || c === 0xFEFF || c === 0x2028 || c === 0x2029
}

function isIdentStart(c: number): boolean {
  if (c < 128)
    return (CHAR_FLAGS[c] & 1) !== 0
  return c !== 0x00A0 && c !== 0xFEFF && c !== 0x2028 && c !== 0x2029
}

function isIdentPart(c: number): boolean {
  if (c < 128)
    return (CHAR_FLAGS[c] & 2) !== 0
  return c !== 0x00A0 && c !== 0xFEFF && c !== 0x2028 && c !== 0x2029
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
    if (c === CH_LF || c === CH_CR)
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
  while (i < len) {
    const c = code.charCodeAt(i)
    if (c === CH_LF || c === CH_CR)
      return i
    i++
  }
  return len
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

function readStringLiteral(code: string, pos: number): { value: string, end: number } | undefined {
  const quote = code.charCodeAt(pos)
  if (quote !== CH_SQUOTE && quote !== CH_DQUOTE)
    return undefined
  const end = skipString(code, pos, quote)
  const raw = code.slice(pos + 1, end > pos + 1 && code.charCodeAt(end - 1) === quote ? end - 1 : end)
  return { value: raw.trim(), end }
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

function skipTemplateLiteral(code: string, pos: number): number {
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
      i = skipBalanced(code, i + 1, CH_LBRACE, CH_RBRACE)
      continue
    }
    i++
  }
  return len
}

/**
 * Skip balanced brackets `[...]`, `(...)`, or `{...}` starting at `pos`.
 */
function skipBalanced(code: string, pos: number, open: number, close: number): number {
  const len = code.length
  let i = pos + 1
  let depth = 1
  while (i < len && depth > 0) {
    const c = code.charCodeAt(i)
    if (c === open) {
      depth++
      i++
    }
    else if (c === close) {
      depth--
      i++
    }
    else if (c === CH_SQUOTE || c === CH_DQUOTE) {
      i = skipString(code, i, c)
    }
    else if (c === CH_BACKTICK) {
      i = skipTemplateLiteral(code, i + 1)
    }
    else if (c === CH_SLASH) {
      const next = code.charCodeAt(i + 1)
      if (next === CH_SLASH)
        i = skipLineComment(code, i)
      else if (next === CH_STAR)
        i = skipBlockComment(code, i)
      else
        i++
    }
    else {
      i++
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

/**
 * Try to skip a generic type parameter/argument list `<...>` inside an initializer expression
 * (e.g. `<T, U>(x: T) => x`, `new Map<string, number>()`, `tag<A, B>\`...\``, `Map<A, B> => ...`).
 * Returns position right after `>`, or -1 if `<` is a comparison operator.
 */
function trySkipGenericAngles(code: string, pos: number): number {
  const len = code.length
  let i = pos + 1
  let angleDepth = 1
  let depth = 0
  while (i < len && angleDepth > 0) {
    const c = code.charCodeAt(i)
    if (c === CH_SEMI && depth === 0)
      return -1
    if (c === CH_SQUOTE || c === CH_DQUOTE) {
      i = skipString(code, i, c)
    }
    else if (c === CH_BACKTICK) {
      i = skipTemplateLiteral(code, i + 1)
    }
    else if (c === CH_SLASH) {
      const next = code.charCodeAt(i + 1)
      if (next === CH_SLASH)
        i = skipLineComment(code, i)
      else if (next === CH_STAR)
        i = skipBlockComment(code, i)
      else
        i++
    }
    else if (c === CH_LPAREN || c === CH_LBRACKET || c === CH_LBRACE) {
      depth++
      i++
    }
    else if (c === CH_RPAREN || c === CH_RBRACKET || c === CH_RBRACE) {
      if (depth === 0)
        return -1
      depth--
      i++
    }
    else if (c === CH_EQ && code.charCodeAt(i + 1) === CH_GT) {
      i += 2
    }
    else if (c === CH_LT && depth === 0) {
      angleDepth++
      i++
    }
    else if (c === CH_GT && depth === 0) {
      angleDepth--
      i++
    }
    else {
      i++
    }
  }
  if (angleDepth !== 0)
    return -1
  const next = skipWsAndComments(code, i)
  if (next >= len)
    return -1
  const nc = code.charCodeAt(next)
  if (nc === CH_LPAREN || nc === CH_BACKTICK)
    return i
  if (nc === CH_EQ && code.charCodeAt(next + 1) === CH_GT)
    return i
  return -1
}

/**
 * Skip a default value expression inside a destructuring pattern until `,` or `stopChar` (`}` or `]`) at depth 0.
 */
function skipDestructuringDefault(code: string, pos: number, stopChar: number): number {
  const len = code.length
  let i = pos
  let depth = 0
  while (i < len) {
    const c = code.charCodeAt(i)
    if (depth === 0 && (c === CH_COMMA || c === stopChar))
      return i
    if (c === CH_LPAREN || c === CH_LBRACKET || c === CH_LBRACE) {
      depth++
      i++
    }
    else if (c === CH_RPAREN || c === CH_RBRACKET || c === CH_RBRACE) {
      depth--
      i++
    }
    else if (c === CH_SQUOTE || c === CH_DQUOTE) {
      i = skipString(code, i, c)
    }
    else if (c === CH_BACKTICK) {
      i = skipTemplateLiteral(code, i + 1)
    }
    else if (c === CH_SLASH) {
      const next = code.charCodeAt(i + 1)
      if (next === CH_SLASH)
        i = skipLineComment(code, i)
      else if (next === CH_STAR)
        i = skipBlockComment(code, i)
      else
        i++
    }
    else {
      i++
    }
  }
  return len
}

/**
 * Parse a JS/TS variable binding pattern (identifier, object destructuring, or array destructuring)
 * and push all bound identifier names into `names`.
 */
function parseBindingPattern(code: string, pos: number, names: string[]): number {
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
        i = parseBindingPattern(code, i + 3, names)
      }
      else if (ch === CH_LBRACKET) {
        // Computed property key: [expr]: binding
        i = skipBalanced(code, i, CH_LBRACKET, CH_RBRACKET)
        i = skipWsAndComments(code, i)
        if (i < len && code.charCodeAt(i) === CH_COLON)
          i = parseBindingPattern(code, i + 1, names)
      }
      else if (ch === CH_SQUOTE || ch === CH_DQUOTE) {
        i = skipString(code, i, ch)
        i = skipWsAndComments(code, i)
        if (i < len && code.charCodeAt(i) === CH_COLON)
          i = parseBindingPattern(code, i + 1, names)
      }
      else if (ch >= CH_0 && ch <= CH_9) {
        i = skipNumber(code, i)
        i = skipWsAndComments(code, i)
        if (i < len && code.charCodeAt(i) === CH_COLON)
          i = parseBindingPattern(code, i + 1, names)
      }
      else if (isIdentStart(ch)) {
        const end = scanIdentEnd(code, i + 1)
        const key = code.slice(i, end)
        i = skipWsAndComments(code, end)
        if (i < len && code.charCodeAt(i) === CH_COLON)
          i = parseBindingPattern(code, i + 1, names)
        else
          names.push(key)
      }
      else {
        // Unexpected char, bail out cleanly
        return i
      }

      i = skipWsAndComments(code, i)
      if (i < len && code.charCodeAt(i) === CH_EQ && code.charCodeAt(i + 1) !== CH_GT)
        i = skipDestructuringDefault(code, i + 1, CH_RBRACE)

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
      i = parseBindingPattern(code, i, names)
      if (i === before)
        return i
      i = skipWsAndComments(code, i)
      if (i < len && code.charCodeAt(i) === CH_EQ && code.charCodeAt(i + 1) !== CH_GT)
        i = skipDestructuringDefault(code, i + 1, CH_RBRACKET)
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

// Token kind for lazy regex / ASI-continuation checks
const TOK_VALUE = 0
const TOK_OP = 1
const TOK_OPEN = 2
const TOK_IDENT = 3
const TOK_RBRACE = 4

/**
 * Skip optional TS type annotation and initializer of one variable declarator.
 * Stops at `,` (hasMore: true), `;`, EOF, or ASI newline (hasMore: false).
 */
function skipDeclaratorTail(code: string, pos: number): { pos: number, hasMore: boolean } {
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

  while (i < len) {
    const c = code.charCodeAt(i)

    if (c < 128 ? (CHAR_FLAGS[c] & 1) !== 0 : isIdentStart(c)) {
      lastIdentStart = i
      i = scanIdentEnd(code, i + 1)
      lastIdentEnd = i
      lastTok = TOK_IDENT
      prevWasRParen = false
      continue
    }

    if (c === CH_SPACE || c === CH_TAB) {
      i++
      continue
    }

    if (c === CH_LF || c === CH_CR) {
      if (depth === 0 && angleDepth === 0) {
        const nextPos = skipWsAndComments(code, i)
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
          continue
        }
        return { pos: nextPos, hasMore: false }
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
          i = skipBlockComment(code, i)
          continue
        }
        const canRegex = lastTok === TOK_OP || lastTok === TOK_OPEN
          || (lastTok === TOK_IDENT && REGEX_KEYWORDS.has(code.slice(lastIdentStart, lastIdentEnd)))
          || (lastTok === TOK_RBRACE && parenDepth === 0 && bracketDepth === 0 && next !== CH_GT)
        if (canRegex && !(i > 0 && code.charCodeAt(i - 1) === CH_LT)) {
          const reEnd = trySkipRegex(code, i)
          if (reEnd !== -1) {
            i = reEnd
            lastTok = TOK_VALUE
            prevWasRParen = false
            continue
          }
        }
        i++
        lastTok = TOK_OP
        prevWasRParen = false
        continue
      }
      case CH_SQUOTE:
      case CH_DQUOTE:
        i = skipString(code, i, c)
        lastTok = TOK_VALUE
        prevWasRParen = false
        continue
      case CH_BACKTICK:
        i = skipTemplateLiteral(code, i + 1)
        lastTok = TOK_VALUE
        prevWasRParen = false
        continue
      case CH_SEMI:
        if (depth === 0 && angleDepth === 0)
          return { pos: i + 1, hasMore: false }
        i++
        lastTok = TOK_OPEN
        prevWasRParen = false
        continue
      case CH_COMMA:
        if (depth === 0 && angleDepth === 0)
          return { pos: i + 1, hasMore: true }
        i++
        lastTok = TOK_OP
        prevWasRParen = false
        continue
      case CH_LBRACE:
        depth++
        i++
        lastTok = TOK_OPEN
        prevWasRParen = false
        continue
      case CH_RBRACE:
        if (depth === 0)
          return { pos: i, hasMore: false }
        depth--
        i++
        lastTok = TOK_RBRACE
        prevWasRParen = false
        continue
      case CH_LPAREN:
        depth++
        parenDepth++
        i++
        lastTok = TOK_OPEN
        prevWasRParen = false
        continue
      case CH_RPAREN:
        if (depth > 0)
          depth--
        if (parenDepth > 0)
          parenDepth--
        i++
        lastTok = TOK_VALUE
        prevWasRParen = depth === 0 && angleDepth === 0
        continue
      case CH_LBRACKET:
        depth++
        bracketDepth++
        i++
        lastTok = TOK_OPEN
        prevWasRParen = false
        continue
      case CH_RBRACKET:
        if (depth > 0)
          depth--
        if (bracketDepth > 0)
          bracketDepth--
        i++
        lastTok = TOK_VALUE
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
        prevWasRParen = false
        continue
      }
      case CH_LT:
        // JSX closing tag `</tag>` or fragment close `</>`
        if (code.charCodeAt(i + 1) === CH_SLASH) {
          const gt = code.indexOf('>', i + 2)
          if (gt !== -1) {
            i = gt + 1
            lastTok = TOK_VALUE
            prevWasRParen = false
            continue
          }
        }
        if (depth === 0) {
          if (inTypeAnnotation) {
            angleDepth++
            i++
            lastTok = TOK_OP
            prevWasRParen = false
            continue
          }
          const afterAngle = trySkipGenericAngles(code, i)
          if (afterAngle !== -1) {
            i = afterAngle
            lastTok = TOK_VALUE
            prevWasRParen = false
            continue
          }
        }
        i++
        lastTok = TOK_OP
        prevWasRParen = false
        continue
      case CH_GT:
        if (depth === 0 && angleDepth > 0) {
          angleDepth--
          i++
          lastTok = TOK_VALUE
          prevWasRParen = false
          continue
        }
        lastTok = i > 0 && code.charCodeAt(i - 1) === CH_SLASH ? TOK_VALUE : TOK_OP
        i++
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
        prevWasRParen = false
        continue
      case CH_STAR:
      case CH_PERCENT:
      case CH_AMP:
      case CH_PIPE:
      case CH_CARET:
      case CH_BANG:
      case CH_TILDE:
      case CH_DOT:
        i++
        lastTok = TOK_OP
        prevWasRParen = false
        continue
      default:
        if (c >= CH_0 && c <= CH_9) {
          i = skipNumber(code, i)
          lastTok = TOK_VALUE
          prevWasRParen = false
        }
        else if (isWhitespace(c)) {
          i++
        }
        else {
          i++
          lastTok = TOK_VALUE
          prevWasRParen = false
        }
    }
  }

  return { pos: len, hasMore: false }
}

function parseVarDeclarators(code: string, pos: number, target: FastExport[]): number {
  const len = code.length
  const names: string[] = []
  let i = pos

  while (i < len) {
    const before = i
    i = parseBindingPattern(code, i, names)
    if (i === before)
      break
    const tail = skipDeclaratorTail(code, i)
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

    // Handle inline `type` modifier in `export { type Foo, type Bar as Baz }`
    // while preserving `export { type }` and `export { type as foo }`.
    if (!isTypeClause && first.name === 'type' && i < len) {
      const nc = code.charCodeAt(i)
      if (nc !== CH_COMMA && nc !== CH_RBRACE) {
        const second = readExportName(code, i)
        if (second) {
          if (second.name === 'as') {
            // `type as foo` (value export of `type`) vs `type as as foo` (type export of `as`)
            const afterAs = skipWsAndComments(code, second.end)
            const third = readExportName(code, afterAs)
            if (third && third.name === 'as') {
              isItemType = true
              first = second
              i = afterAs
            }
          }
          else {
            isItemType = true
            first = second
            i = skipWsAndComments(code, second.end)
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
    return parseVarDeclarators(code, i, target)
  }

  if (word === 'let' || word === 'var')
    return parseVarDeclarators(code, i, target)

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

function parseExportStatement(code: string, pos: number, result: FastScanResult): number {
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
    return parseDeclaration(code, afterWord, result.typeExports, true)

  // Value declarations: `const`, `let`, `var`, `function`, `async function`, `class`, `abstract class`, `enum`, `const enum`, `namespace`
  return parseDeclaration(code, wordStart, result.valueExports, false)
}

/**
 * Single-pass, comment/string/template/regex-aware JS/TS export scanner.
 */
export function scanExportsFast(code: string): FastScanResult {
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
    const nl = code.indexOf('\n', 2)
    i = nl === -1 ? len : nl + 1
  }

  let braceDepth = 0
  let parenDepth = 0
  let bracketDepth = 0
  let lastTok = TOK_OPEN
  let lastIdentStart = 0
  let lastIdentEnd = 0
  let afterDot = false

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
        i = parseExportStatement(code, i, result)
        lastTok = TOK_OPEN
        afterDot = false
        continue
      }
      lastIdentStart = start
      lastIdentEnd = i
      lastTok = TOK_IDENT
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
        const canRegex = lastTok === TOK_OP || lastTok === TOK_OPEN
          || (lastTok === TOK_IDENT && REGEX_KEYWORDS.has(code.slice(lastIdentStart, lastIdentEnd)))
          || (lastTok === TOK_RBRACE && parenDepth === 0 && bracketDepth === 0 && next !== CH_GT)
        if (canRegex && !(i > 0 && code.charCodeAt(i - 1) === CH_LT)) {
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
        i = skipTemplateLiteral(code, i + 1)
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
        parenDepth++
        i++
        lastTok = TOK_OPEN
        afterDot = false
        continue
      case CH_RPAREN:
        if (parenDepth > 0)
          parenDepth--
        i++
        lastTok = TOK_VALUE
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
      case CH_LT:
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
