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
