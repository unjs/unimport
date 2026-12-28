import MagicString from 'magic-string'
import { describe, expect, it } from 'vitest'
import { addImportToCode, createUnimport } from '../src'
import { generatePrependBoundarySourceMap, scanStaticImports } from '../src/scan-code'

function createVueUnimport(extra: Parameters<typeof createUnimport>[0] = {}) {
  return createUnimport({
    imports: [
      { name: 'ref', from: 'vue' },
      { name: 'computed', from: 'vue' },
      { name: 'watch', from: 'vue' },
      { name: 'reactive', from: 'vue' },
    ],
    ...extra,
  })
}

describe('single-pass scanner edge cases', () => {
  describe('regex literals vs division', () => {
    it('recognizes regexes after keywords, control-flow parens, and blocks', async () => {
      const { injectImports } = createVueUnimport()
      const cases = [
        `function f(s) { return /ref/.test(s) }`,
        `function f() { throw /ref/ }`,
        `const t = typeof /ref/`,
        `if (ok) /ref/.test(s)`,
        `while (ok) /ref/.test(s)`,
        `if (ok) { run() }\n/ref/.test(s)`,
        `const r = /[/"'\`]ref/gim`,
        `const r = /a\\/ref\\/b/g`,
      ]
      for (const code of cases)
        expect((await injectImports(code)).code).toBe(code)
    })

    it('recognizes division (not regex) after values and delimiters', async () => {
      const { injectImports } = createVueUnimport()
      const cases = [
        `const x = a / ref() / b`,
        `const y = (a + b) / ref() / 2`,
        `const z = arr[0] / ref() / 2`,
        `const w = n++ / ref() / 2`,
        `const q = 10 / ref() / 5`,
      ]
      for (const code of cases) {
        expect((await injectImports(code)).code)
          .toBe(`import { ref } from 'vue';\n${code}`)
      }
    })

    it('does not treat JSX closing or self-closing tags as regex literals', async () => {
      const { injectImports } = createVueUnimport()
      const code = `const el = <div><span>ok</span><img src="x" /></div>\nconst state = ref(1)`
      expect((await injectImports(code)).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    })
  })

  describe('nested template literals', () => {
    it('handles deeply nested templates, object braces inside ${}, and escaped interpolations', async () => {
      const { injectImports } = createVueUnimport()
      const code = [
        // eslint-disable-next-line no-template-curly-in-string
        'const escaped = `\\${watch()} \\`reactive()\\``',
        // eslint-disable-next-line no-template-curly-in-string
        'const nested = `a ${ref(`b ${computed(() => ({ k: 1 }))}`)} c`',
      ].join('\n')
      expect((await injectImports(code)).code)
        .toBe(`import { ref, computed } from 'vue';\n${code}`)
    })
  })

  describe('destructuring, multi-declarator, TS annotations, and defaults', () => {
    it('excludes destructured bindings while importing default-value usages', async () => {
      const { injectImports } = createVueUnimport()
      const code = [
        'const { a: ref = computed(), b } = obj',
        'const [watch = reactive({}), ...rest] = arr',
        'console.log(ref, b, watch, rest)',
      ].join('\n')
      expect((await injectImports(code)).code)
        .toBe(`import { computed, reactive } from 'vue';\n${code}`)
    })

    it('handles multi-declarator statements including arrow initializers', async () => {
      const { injectImports } = createVueUnimport()
      const code = [
        'const fn = () => { const x = 1; return x }, ref = 2,',
        '  computed = 3',
        'console.log(fn, ref, computed)',
      ].join('\n')
      expect((await injectImports(code)).code).toBe(code)
    })

    it('handles TS function type annotations and const enums', async () => {
      const { injectImports } = createVueUnimport()
      const code = [
        'const enum watch { A = 1 }',
        'const fn: (x: number) => Record<string, number> = () => ({ a: ref(watch.A) })',
      ].join('\n')
      expect((await injectImports(code)).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    })
  })

  describe('parameter lists and catch bindings', () => {
    it('scopes arrow function parameters and imports default-value usages', async () => {
      const { injectImports } = createVueUnimport()
      const code = [
        'const f1 = (ref, { computed: c = watch() }, ...reactive) => ref + c + reactive.length',
        'const f2 = ref => ref + 1',
        'const f3 = (ref: number): string => { return String(ref) }',
      ].join('\n')
      expect((await injectImports(code)).code)
        .toBe(`import { watch } from 'vue';\n${code}`)
    })

    it('still imports outer usages when shadowed by arrow or method params', async () => {
      const { injectImports } = createVueUnimport()
      const code = [
        'const a = ref(0)',
        'const f = ref => ref + 1',
        'class Worker { run(ref) { return ref } }',
      ].join('\n')
      expect((await injectImports(code)).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    })

    it('scopes catch bindings to the catch block', async () => {
      const { injectImports } = createVueUnimport()
      const shadowedOnly = `try { run() } catch ({ ref }) { console.log(ref) }`
      expect((await injectImports(shadowedOnly)).code).toBe(shadowedOnly)

      const withOuter = `try { run() } catch (ref) { console.log(ref) }\nconst a = ref(1)`
      expect((await injectImports(withOuter)).code)
        .toBe(`import { ref } from 'vue';\n${withOuter}`)
    })
  })

  describe('cjs vs esm detection and hoisting', () => {
    it('hoists block function declarations when CJS syntax appears later in file', async () => {
      const { injectImports } = createVueUnimport()
      const code = [
        'if (flag) { function ref() { return 1 } }',
        'const y = computed()',
        'exports.result = ref() + y',
      ].join('\n')
      expect((await injectImports(code)).code)
        .toBe(`const { computed } = require('vue');\n${code}`)
    })

    it('ignores CJS/ESM keywords inside comments and strings', async () => {
      const { injectImports } = createVueUnimport()
      const esmWithFakeCjs = `// module.exports = 1\nconst s = "require('fs')"\nconst x = ref(1)`
      expect((await injectImports(esmWithFakeCjs)).code)
        .toBe(`import { ref } from 'vue';\n${esmWithFakeCjs}`)

      const cjsWithFakeEsm = `/* import 'fake' */\nconst s = "export default 1"\nmodule.exports = ref(1)`
      expect((await injectImports(cjsWithFakeEsm)).code)
        .toBe(`const { ref } = require('vue');\n${cjsWithFakeEsm}`)
    })
  })

  describe('static import scanner for mergeExisting / injectAtEnd', () => {
    it('ignores static imports inside comments, strings, templates, and regexes', () => {
      const code = [
        `// import { a } from 'vue'`,
        `/* import { b } from 'vue' */`,
        `const s1 = "import { c } from 'vue'"`,
        'const s2 = `import { d } from \'vue\'`',
        `const r = /import { e } from 'vue'/`,
        `import type { Ref } from 'vue'`,
        `import { computed } from 'vue'`,
        `const x = ref(computed(() => 1))`,
      ].join('\n')

      const found = scanStaticImports(code)
      expect(found.map(f => ({ specifier: f.specifier, mergeable: f.namedBraceEnd !== -1 }))).toEqual([
        { specifier: 'vue', mergeable: false },
        { specifier: 'vue', mergeable: true },
      ])

      const merged = addImportToCode(code, [{ name: 'ref', from: 'vue' }], false, true)
      expect(merged.code).toContain(`import { ref, computed } from 'vue'`)
      expect(merged.code).toContain(`import type { Ref } from 'vue'`)
    })

    it('handles zero-import addImportToCode with mergeExisting: true', () => {
      const code = `import { computed } from 'vue'\nconst x = 1`
      const result = addImportToCode(code, [], false, true, true)
      expect(result.code).toBe(code)
      expect(result.s.hasChanged()).toBe(false)
    })
  })

  describe('public API lazy getters', () => {
    it('preserves detectImports strippedCode and s contract', async () => {
      const unimport = createVueUnimport()
      const code = `// comment\nconst a = ref('hello')`
      const detected = await unimport.detectImports(code)
      expect(detected.isCJSContext).toBe(false)
      expect(detected.matchedImports.map(i => i.name)).toEqual(['ref'])
      expect(detected.strippedCode).not.toContain('comment')
      expect(detected.strippedCode).not.toContain('hello')
      expect(detected.s).toBeInstanceOf(MagicString)
      expect(detected.s.original).toBe(code)
    })

    it('keeps injectImports result.s and result.code synchronized when s is mutated', async () => {
      const unimport = createVueUnimport()
      const res = await unimport.injectImports(`const a = ref(1)`)
      expect(res.code).toBe(`import { ref } from 'vue';\nconst a = ref(1)`)
      expect(res.s).toBeInstanceOf(MagicString)
      expect(res.s.hasChanged()).toBe(true)
      res.s.append('\n// appended')
      expect(res.code).toBe(`import { ref } from 'vue';\nconst a = ref(1)\n// appended`)
    })
  })

  describe('review regression cases', () => {
    it('keeps candidate filter current when callers mutate the map returned by getImportMap', async () => {
      const unimport = createUnimport({ imports: [] })
      const map = await unimport.getImportMap()
      expect((await unimport.injectImports('ref()')).code).toBe('ref()')

      map.set('ref', { name: 'ref', as: 'ref', from: 'vue' })
      expect((await unimport.injectImports('ref()')).code)
        .toBe(`import { ref } from 'vue';\nref()`)

      map.delete('ref')
      expect((await unimport.injectImports('ref()')).code).toBe('ref()')
    })

    it('shares the same MagicString editor with injectImportsResolved and injectImportsStringified on string input', async () => {
      const unimport = createVueUnimport({
        addons: [{
          injectImportsResolved(imports, s) {
            s.append('\n// resolved-hook')
            return imports
          },
          injectImportsStringified(str, _imports, s) {
            s.append('\n// stringified-hook')
            return str
          },
        }],
      })

      const res = await unimport.injectImports('const a = ref(1)')
      expect(res.code).toBe(`import { ref } from 'vue';\nconst a = ref(1)\n// resolved-hook\n// stringified-hook`)

      const onlyComment = await unimport.injectImports('const plain = 1')
      expect(onlyComment.code).toBe('const plain = 1\n// resolved-hook\n// stringified-hook')
      expect(onlyComment.s.hasChanged()).toBe(true)
    })

    it('isolates returned result.imports entries from the cached import map on the no-resolver path', async () => {
      const unimport = createVueUnimport()
      const first = await unimport.injectImports('ref(1)')
      first.imports[0].from = 'mutated-source'

      const second = await unimport.injectImports('ref(2)')
      expect(second.code).toBe(`import { ref } from 'vue';\nref(2)`)
      expect(second.imports[0].from).toBe('vue')
    })

    it('preserves named bindings in mixed default + named virtual imports', async () => {
      const unimport = createVueUnimport({ virtualImports: ['#imports'] })
      const code = `import unused, { ref } from '#imports'\nref(1)`
      expect((await unimport.injectImports(code)).code)
        .toBe(`import { ref } from 'vue';\nref(1)`)
    })

    it('accepts `from` as a default import binding without injecting a duplicate', async () => {
      const unimport = createUnimport({
        imports: [{ name: 'from', from: 'rxjs' }],
      })
      const code = `import from from 'pkg'\nfrom()`
      expect((await unimport.injectImports(code)).code).toBe(code)
    })

    it('treats `of` as a keyword only inside for...of headers so `of()` auto-imports', async () => {
      const unimport = createUnimport({
        imports: [{ name: 'of', from: 'rxjs' }],
      })
      expect((await unimport.injectImports('const stream = of(1)')).code)
        .toBe(`import { of } from 'rxjs';\nconst stream = of(1)`)
      expect((await unimport.injectImports('for (const item of items) { console.log(item) }')).code)
        .toBe('for (const item of items) { console.log(item) }')
    })

    it('filters many sibling shadowed blocks without quadratic scanning', async () => {
      const unimport = createVueUnimport()
      const blocks = '{ let ref = 1; ref; }\n'.repeat(2000)
      const code = `${blocks}ref()`
      const result = await unimport.injectImports(code)
      expect(result.imports.map(i => i.name)).toEqual(['ref'])
      expect(result.code.startsWith(`import { ref } from 'vue';\n`)).toBe(true)
    })

    it('does not merge imports into regex literals after control conditions in standalone addImportToCode', () => {
      const code = `if (ok) /import { other } from 'vue'/.test(s)\nref()`
      const res = addImportToCode(code, [{ name: 'ref', from: 'vue' }], false, true)
      expect(res.code).toBe(`import { ref } from 'vue';\n${code}`)

      const codeAfterReturn = `function f() { return /import { other } from 'vue'/ }\nref()`
      const res2 = addImportToCode(codeAfterReturn, [{ name: 'ref', from: 'vue' }], false, true)
      expect(res2.code).toBe(`import { ref } from 'vue';\n${codeAfterReturn}`)
    })

    it('honors caller-supplied strippedCode mask when selecting merge targets in addImportToCode', () => {
      const first = `import { a } from 'vue'`
      const second = `import { b } from 'vue'`
      const code = `${first}\n${second}\nref()`
      const masked = `${' '.repeat(first.length)}\n${second}\nref()`
      const res = addImportToCode(
        code,
        [{ name: 'ref', from: 'vue' }],
        false,
        true,
        false,
        Number.POSITIVE_INFINITY,
        undefined,
        undefined,
        masked,
      )
      expect(res.code).toBe(`${first}\nimport { ref, b } from 'vue'\nref()`)
    })

    it('grows the sourcemap buffer cleanly on large emitted mappings and matches MagicString', () => {
      // Exceeds initial 64 KiB VLQ buffer (~120 KiB of mappings)
      const largePunct = `${'()[]{}.,;+-*/= '.repeat(1800)}\n`.repeat(2)
      const prefix = `import { ref } from 'vue';\n`
      const expected = new MagicString(largePunct).prepend(prefix).generateMap({ hires: 'boundary', source: '/src/big.ts' })
      const actual = generatePrependBoundarySourceMap(largePunct, prefix, '/src/big.ts')
      expect(actual.mappings).toBe(expected.mappings)

      // Large single ASCII word emits only a tiny mapping (no oversized allocation)
      const hugeWord = `const s = "${'a'.repeat(500_000)}"\n`
      const expectedWord = new MagicString(hugeWord).prepend(prefix).generateMap({ hires: 'boundary', source: '/src/word.ts' })
      const actualWord = generatePrependBoundarySourceMap(hugeWord, prefix, '/src/word.ts')
      expect(actualWord.mappings).toBe(expectedWord.mappings)
    })
  })
})

describe('generatePrependBoundarySourceMap parity with MagicString', () => {
  const cases: [string, string, string, string][] = [
    ['single line no eol', `const a = ref(1)`, `import { ref } from 'vue';\n`, '/src/a.ts'],
    ['multiline with trailing eol', `export function f(n) {\n  return ref(n + 1)\n}\n`, `import { ref } from 'vue';\n`, '/src/b.ts'],
    ['empty file', ``, `import { ref } from 'vue';\n`, '/src/empty.ts'],
    ['leading and middle empty lines', `\n\nconst a = 1\n\n\nconst b = ref(a)\n`, `import { ref } from 'vue';\nimport { bar } from 'bar';\n`, '/src/lines.ts'],
    ['CRLF line endings', `const a = 1\r\nconst b = ref(a)\r\n`, `import { ref } from 'vue';\n`, '/src/crlf.ts'],
    ['long line (>300 chars) multi-byte VLQ', `${'  '.repeat(20)}const veryLongIdentifierNameToTestMultiByteVlqEncoding = ref(${'x + '.repeat(80)}1)\nconst next = 2\n`, `import { ref } from 'vue';\n`, '/src/long.ts'],
    ['Windows path normalization', `const a = ref(1)\n`, `import { ref } from 'vue';\n`, 'C:\\src\\app\\index.ts'],
    ['5 prepended lines', `const a = ref(1)\nconst b = computed(() => a.value)\n`, `import { ref } from 'vue';\nimport { a } from 'a';\nimport { b } from 'b';\nimport { c } from 'c';\nimport { d } from 'd';\n`, '/src/multi.ts'],
  ]

  for (const [label, original, prefix, source] of cases) {
    it(`matches MagicString byte-for-byte: ${label}`, () => {
      const s = new MagicString(original)
      s.prepend(prefix)
      const expected = s.generateMap({ hires: 'boundary', source })
      const actual = generatePrependBoundarySourceMap(original, prefix, source)

      expect(actual.version).toBe(expected.version)
      expect(actual.sources).toEqual(expected.sources)
      expect(actual.names).toEqual(expected.names)
      expect(actual.mappings).toBe(expected.mappings)
      expect(actual.toString()).toBe(expected.toString())
    })
  }
})

describe('ts type assertions and generic type arguments', () => {
  it('injects imports after type assertions with string-literal type arguments', async () => {
    const { injectImports } = createVueUnimport()
    const cases = [
      `const c = d as Pick<C, 'a'>\nconst state = ref(1)`,
      `const c = d as Pick<C, 'a' | 'b'>\nconst state = ref(1)`,
      `const c = d as Pick<C, "a">\nconst state = ref(1)`,
      `const s = new Box<Extract<T, { kind: 'a' }>>()\nconst state = ref(1)`,
    ]
    for (const code of cases) {
      expect((await injectImports(code, 'file.ts')).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    }
  })

  it('does not treat identifiers inside generic type arguments as variable declarators', async () => {
    const { injectImports } = createVueUnimport()
    const cases = [
      `const m = new Map<string, ref>()\nconst state = ref(1)`,
      `const m = x as Map<string, ref>\nconst state = ref(1)`,
    ]
    for (const code of cases) {
      expect((await injectImports(code, 'file.ts')).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    }
  })

  it('injects imports after as const without a semicolon', async () => {
    const { injectImports } = createVueUnimport()
    const cases = [
      `const a = 'x' as const\nref(a)`,
      `const a = 'x' as const\nconst state = ref(a)`,
    ]
    for (const code of cases) {
      expect((await injectImports(code, 'file.ts')).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    }
  })

  it('keeps identifiers inside comparisons that look like type arguments', async () => {
    const { injectImports } = createVueUnimport()
    const cases = [
      `const ok = test(a < ref(0).value, b > (0))\n`,
      `const ok = test(a < b(1).x, c > ref(0))\n`,
    ]
    for (const code of cases) {
      expect((await injectImports(code, 'file.ts')).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    }
  })

  it('injects imports after template literal type arguments with nested templates', async () => {
    const { injectImports } = createVueUnimport()
    // eslint-disable-next-line no-template-curly-in-string
    const code = 'const c = d as Foo<`${`>`}x`>\nconst state = ref(1)\n'
    expect((await injectImports(code, 'file.ts')).code)
      .toBe(`import { ref } from 'vue';\n${code}`)
  })

  it('keeps imports around comments and line breaks in comparisons and type arguments', async () => {
    const { injectImports } = createVueUnimport()
    const cases = [
      `const y = a < ref /* c */ (1), b > (2)\n`,
      `const y = a < ref\n(1) > (2)\n`,
      // eslint-disable-next-line no-template-curly-in-string
      'const c = d as Foo<`${ /* }`> */ string }`>\nconst state = ref(1)\n',
      `const c = d as Map<{ m(): void }, ref>\nref()\n`,
      `const y = a < foo<T, ref>(1) === true\nref()\n`,
      `const y = a < { x: ref(1) } > (2)\n`,
      `const y = ${Array.from({ length: 2000 }, (_, i) => `v${i}`).join(' < ')} > z; ref()\n`,
    ]
    for (const code of cases) {
      expect((await injectImports(code, 'file.ts')).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    }
    const typeOnly = `const y = a < (foo<ref>(1)) === true\n`
    expect((await injectImports(typeOnly, 'file.ts')).code).toBe(typeOnly)
  })

  it('injects imports after object type method signatures with comments, no return type, or nesting', async () => {
    const { injectImports } = createVueUnimport()
    const cases = [
      'const c = d as Map<{ /* note */ m(): void }, ref>\nref()\n',
      'const c = d as Map<{ // note\n m(): void }, ref>\nref()\n',
      'const c = d as Map<{ /* a\n b */ m(): void }, ref>\nref()\n',
      'const c = d as Map<{ m() }, ref>\nref()\n',
      'const c = d as Map<{ m(); n(): void }, ref>\nref()\n',
      'const c = d as Map<[{ m(): void }], ref>\nref()\n',
      'const c = d as Map<({ m(): void }), ref>\nref()\n',
      'const c = d as Map<[({ m() })], ref>\nref()\n',
    ]
    for (const code of cases) {
      expect((await injectImports(code, 'file.ts')).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    }
  })

  it('keeps calls inside object literals nested in comparisons', async () => {
    const { injectImports } = createVueUnimport()
    const cases = [
      'const y = a < { x: /* note */ ref(1) } > (2)\n',
      'const y = a < [{ x: ref(1) }] > (2)\n',
      'const y = a < ({ x: ref(1) }) > (2)\n',
      'const y = a < { m() { return ref(1) } } > (2)\n',
      'const y = a < { x: (0, ref(), 0) } > (2)\n',
    ]
    for (const code of cases) {
      expect((await injectImports(code, 'file.ts')).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    }
  })

  it('injects imports after template literal types with placeholders', async () => {
    const { injectImports } = createVueUnimport()
    const cases = [
      // eslint-disable-next-line no-template-curly-in-string
      'const u = a ? f(b) : `x${c}`\nconst state = ref(u)\n',
      // eslint-disable-next-line no-template-curly-in-string
      'function f(): `v${number}` { return g() }\nconst state = ref(1)\n',
      // eslint-disable-next-line no-template-curly-in-string
      'function f(x: `a${b}`) { ref(1) }\n',
    ]
    for (const code of cases) {
      expect((await injectImports(code, 'file.ts')).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    }
    // An auto-import inside the placeholder is still found.
    // eslint-disable-next-line no-template-curly-in-string
    const inner = 'const u = a ? f(b) : `x${ref(c)}`\n'
    expect((await injectImports(inner, 'file.ts')).code)
      .toBe(`import { ref } from 'vue';\n${inner}`)
  })

  it('preserves multi-declarator parsing after as const and comparisons', async () => {
    const { injectImports } = createVueUnimport()
    const code1 = `const a = 'x' as const, ref = 2\nconsole.log(a, ref)`
    expect((await injectImports(code1, 'file.ts')).code).toBe(code1)

    const code2 = `const x = a < ref(), watch = computed() > d\nconsole.log(x, watch)`
    expect((await injectImports(code2, 'file.ts')).code)
      .toBe(`import { ref, computed } from 'vue';\n${code2}`)
  })

  it('preserves JavaScript comparisons that resemble generic calls', async () => {
    const { injectImports } = createVueUnimport()
    const code = 'const y = a < ref > (b)\n'
    for (const id of ['file.js', 'file.mjs', 'file.cjs', 'file.jsx', 'file.js?v=1']) {
      expect((await injectImports(code, id)).code)
        .toBe(`import { ref } from 'vue';\n${code}`)
    }
    // In TypeScript files, generic call type arguments are still skipped.
    expect((await injectImports(code, 'file.ts')).code).toBe(code)
    expect((await injectImports('const y = fn<ref>(b)\n', 'file.ts')).code)
      .toBe('const y = fn<ref>(b)\n')
  })
})
