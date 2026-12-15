import type MagicString from 'magic-string'
import type { DetectImportResult, Import, InjectImportsOptions, UnimportContext } from './types'

import { detectSyntax, findStaticImports, parseStaticImport } from 'mlly'
import { RE_EXCLUDE, RE_IMPORT_AS, RE_MATCH, RE_SEPARATOR, stripCommentsAndStrings } from './regexp'
import { getMagicString } from './utils'

export async function detectImportsRegex(
  code: string | MagicString,
  ctx: UnimportContext,
  options?: InjectImportsOptions,
): Promise<DetectImportResult> {
  const s = getMagicString(code)
  // Strip comments so we don't match on them
  const original = s.original
  const strippedCode = stripCommentsAndStrings(
    original,
    // Do not strip comments if they are virtual import names
    options?.transformVirtualImports !== false && ctx.options.virtualImports?.length
      ? {
          filter: i => !(ctx.options.virtualImports!.includes(i)),
          fillChar: '-',
        }
      : undefined,
  )
  const syntax = detectSyntax(strippedCode)
  const isCJSContext = syntax.hasCJS && !syntax.hasESM
  let matchedImports: Import[] = []

  const occurrenceMap = new Map<string, number>()

  const map = await ctx.getImportMap()
  // Auto import, search for unreferenced usages
  if (options?.autoImport !== false) {
    // Collect identifiers already defined locally. Declarations nested in a
    // block (function body, loop body, plain block, ...) only shadow the
    // references inside that block, so those are tracked as ranges instead of
    // excluding the identifier outright — this keeps outer references with
    // the same name intact.
    const excluded = new Set<string>()
    const shadowRanges = new Map<string, [number, number][]>()
    for (const [ruleIndex, regex] of RE_EXCLUDE.entries()) {
      for (const match of strippedCode.matchAll(regex)) {
        const segments = [...match[1]?.split(RE_SEPARATOR) || [], ...match[2]?.split(RE_SEPARATOR) || []]
        // `import`/`export` (rule 0) is always module-scoped; other declarations
        // nested in a block only shadow references inside their scope.
        const range = ruleIndex === 0
          ? undefined
          : getDeclarationScopeRange(strippedCode, match, isCJSContext)
        for (const segment of segments) {
          const identifier = segment.replace(RE_IMPORT_AS, '').trim()
          if (!identifier)
            continue
          if (!range) {
            excluded.add(identifier)
            continue
          }
          const ranges = shadowRanges.get(identifier)
          if (ranges)
            ranges.push(range)
          else
            shadowRanges.set(identifier, [range])
        }
      }
    }

    // Find all possible injection
    for (const i of strippedCode.matchAll(RE_MATCH)) {
      // Remove dot access, but keep destructuring
      if (i[1] === '.')
        continue

      // Remove property, but keep `case x:` and `? x :`
      const end = strippedCode[i.index! + i[0].length]
      // also keeps deep ternary like `true ? false ? a : b : c`
      const before = strippedCode[i.index! - 1]
      if (end === ':' && !['?', 'case'].includes(i[1].trim()) && before !== ':')
        continue

      const name = i[2]
      if (excluded.has(name))
        continue

      const occurrence = i.index! + i[1].length
      const ranges = shadowRanges.get(name)
      if (ranges?.some(([start, rangeEnd]) => occurrence >= start && occurrence <= rangeEnd))
        continue

      const prev = occurrenceMap.get(name)
      if (prev === undefined || occurrence < prev)
        occurrenceMap.set(name, occurrence)
    }

    const identifiers = new Set(occurrenceMap.keys())
    matchedImports = Array.from(identifiers)
      .map((name) => {
        const item = map.get(name)
        if (item && !item.disabled)
          return item

        occurrenceMap.delete(name)
        return null
      })
      .filter(Boolean) as Import[]

    for (const addon of ctx.addons)
      matchedImports = await addon.matchImports?.call(ctx, identifiers, matchedImports) || matchedImports
  }

  // Transform virtual imports like `import { foo } from '#imports'`
  if (options?.transformVirtualImports !== false && ctx.options.virtualImports?.length) {
    const virtualImports = parseVirtualImportsRegex(strippedCode, map, ctx.options.virtualImports)

    virtualImports.ranges.forEach(([start, end]) => {
      s.remove(start, end)
    })

    matchedImports.push(...virtualImports.imports)
  }

  const firstOccurrence = Math.min(...occurrenceMap.values())

  return {
    s,
    strippedCode,
    isCJSContext,
    matchedImports,
    firstOccurrence,
  }
}

function getDeclarationScopeRange(code: string, match: RegExpMatchArray, isCJSContext: boolean): [number, number] | undefined {
  // `var` is function-scoped (or module-scoped when not nested in a function).
  // CommonJS modules default to sloppy mode where block-level `function`
  // declarations hoist to the enclosing function/module scope (Annex B.3.3).
  if (/^var\b/.test(match[0]) || (isCJSContext && isHoistedCJSFunction(code, match)))
    return getEnclosingBlockRange(code, match.index!, i => isFunctionBody(code, i))

  return getForLoopDeclarationRange(code, match) ?? getEnclosingBlockRange(code, match.index!)
}

function isHoistedCJSFunction(code: string, match: RegExpMatchArray): boolean {
  if (!/^function\b/.test(match[0]))
    return false
  const before = code.slice(0, match.index!)
  // `async function` and named function expressions do not hoist under Annex B.3.3.
  return !/\basync[ \t]+$/.test(before)
    && !/(?:[!&(+,=?[|~-]|=>|\b(?:return|throw|yield|await|typeof|void|delete|new))\s*$/.test(before)
}

function getEnclosingBlockRange(
  code: string,
  position: number,
  predicate?: (braceIndex: number) => boolean,
): [number, number] | undefined {
  let depth = 0
  for (let i = position - 1; i >= 0; i--) {
    const char = code[i]
    if (char === '}') {
      depth++
    }
    else if (char === '{') {
      if (depth === 0) {
        if (!predicate || predicate(i)) {
          const end = findMatchingCharacter(code, i, '{', '}')
          return end === -1 ? undefined : [i, end]
        }
      }
      else {
        depth--
      }
    }
  }
  return undefined
}

function isFunctionBody(code: string, braceIndex: number): boolean {
  let i = braceIndex - 1
  while (i >= 0 && /\s/.test(code[i]))
    i--
  if (i < 0)
    return false

  // Arrow function: `=> {`
  if (code[i] === '>' && code[i - 1] === '=')
    return true

  if (code[i] !== ')')
    return false

  const open = findMatchingCharacterBackwards(code, i, '(', ')')
  if (open === -1)
    return false

  const before = code.slice(0, open)
  if (!/\S/.test(before))
    return false

  // Function declarations and expressions (including Allman-style newlines).
  if (/(?:^|[^\w$.?])function\s*(?:\*\s*)?(?:[\w$]+\s*)?$/.test(before))
    return true

  // A call expression followed by a bare block requires a line terminator for ASI
  // (e.g. `foo()\n{ ... }`, `console.log()\n{ ... }`, `foo()()\n{ ... }`, `obj['a']()\n{ ... }`).
  if (/[\r\n\u2028\u2029]/.test(code.slice(i + 1, braceIndex)))
    return false

  // Control-flow statements: `if (...) {`, `for (...) {`, ...
  if (/\b(?:if|for(?:\s+await)?|while|switch|catch|with)\s*$/.test(before))
    return false

  // Member calls, chained calls, or `class ... extends foo() {`.
  if (/\)\s*$/.test(before))
    return false
  const callee = /[\w$]+\s*$/.exec(before)
  if (callee && /(?:[.?]|\bextends)\s*$/.test(before.slice(0, callee.index)))
    return false

  return true
}

function findMatchingCharacterBackwards(code: string, start: number, open: string, close: string) {
  let depth = 0
  for (let i = start; i >= 0; i--) {
    if (code[i] === close) {
      depth++
    }
    else if (code[i] === open) {
      depth--
      if (depth === 0)
        return i
    }
  }
  return -1
}

function getForLoopDeclarationRange(code: string, match: RegExpMatchArray): [number, number] | undefined {
  const declarationStart = match.index!
  const beforeDeclaration = code.slice(0, declarationStart)
  if (!/\bfor\s*(?:await\s*)?\(\s*$/.test(beforeDeclaration))
    return

  const headerOpen = beforeDeclaration.lastIndexOf('(')
  const headerEnd = findMatchingCharacter(code, headerOpen, '(', ')')
  if (headerEnd === -1)
    return

  let bodyStart = headerEnd + 1
  while (/\s/.test(code[bodyStart] || ''))
    bodyStart++

  if (code[bodyStart] === '{') {
    const bodyEnd = findMatchingCharacter(code, bodyStart, '{', '}')
    if (bodyEnd !== -1)
      return [declarationStart, bodyEnd]
  }
}

function findMatchingCharacter(code: string, start: number, open: string, close: string) {
  let depth = 0
  for (let i = start; i < code.length; i++) {
    if (code[i] === open) {
      depth++
    }
    else if (code[i] === close) {
      depth--
      if (depth === 0)
        return i
    }
  }
  return -1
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
