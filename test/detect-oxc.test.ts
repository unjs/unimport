import type { Program } from 'estree'
import { statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseSync as parseWithOxc, rawTransferSupported } from 'oxc-parser'
import { parseSync as parseWithRolldown } from 'rolldown/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUnimport } from '../src'
import { traveseScopes } from '../src/detect-estree'

describe('detect-oxc', () => {
  const ctx = createUnimport({
    parser: 'oxc',
    imports: [
      { name: 'defineEventHandler', from: 'h3' },
      { name: 'ref', from: 'vue' },
    ],
  })

  it('should inject imports for modules with TypeScript-only syntax', async () => {
    const code = `const value: number = 1\nexport default defineEventHandler(() => ({ a: value }) as { a: number })`

    const result = await ctx.injectImports(code, '/x/handler.ts')

    expect(result.s.hasChanged()).toBe(true)
    expect(result.code).toMatchInlineSnapshot(`
      "import { defineEventHandler } from 'h3';
      const value: number = 1
      export default defineEventHandler(() => ({ a: value }) as { a: number })"
    `)
  })

  it('should strip a query suffix from the module id', async () => {
    const code = `const value: number = 1\nexport default defineEventHandler(() => value)`

    const result = await ctx.injectImports(code, '/x/handler.ts?macro=true')

    expect(result.s.hasChanged()).toBe(true)
  })

  it('should not inject imports for locally shadowed names', async () => {
    const code = `export function f(ref: unknown) { return ref }\nexport default defineEventHandler(() => 1)`

    const result = await ctx.injectImports(code, '/x/handler.ts')

    expect(result.code).toMatchInlineSnapshot(`
      "import { defineEventHandler } from 'h3';
      export function f(ref: unknown) { return ref }
      export default defineEventHandler(() => 1)"
    `)
  })

  it('should not inject imports when a name only appears inside strings', async () => {
    const code = `const label = 'ref'\nconst count = "ref"\nconsole.log(\`ref\`)`

    const result = await ctx.injectImports(code, '/x/string.ts')

    expect(result.imports).toEqual([])
    expect(result.code).toBe(code)
  })

  it('should not inject imports when a name only appears inside a comment', async () => {
    const code = `// ref and computed are mentioned here\n/* ref */\nconst value = 1`

    const result = await ctx.injectImports(code, '/x/comment.ts')

    expect(result.imports).toEqual([])
    expect(result.code).toBe(code)
  })

  it('should not inject a loop-local shadow while still injecting the outer reference', async () => {
    const code = `const state = ref(0)\nfunction walk(items) {\n  for (const ref of items) {\n    console.log(ref)\n  }\n}`

    const result = await ctx.injectImports(code, '/x/shadow.ts')

    expect(result.code).toMatchInlineSnapshot(`
      "import { ref } from 'vue';
      const state = ref(0)
      function walk(items) {
        for (const ref of items) {
          console.log(ref)
        }
      }"
    `)
  })

  it('should inject imports for unicode identifier names', async () => {
    const unicode = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'café', from: 'test-id' }],
    })

    const result = await unicode.injectImports('console.log(café)', '/x/café.ts')

    expect(result.code).toMatchInlineSnapshot(`
      "import { café } from 'test-id';
      console.log(café)"
    `)
  })

  it('should inject imports for escaped identifiers', async () => {
    const escaped = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    })

    for (const code of [
      'console.log(\\u0072ef(0))',
      'console.log(\\u{72}ef(0))',
      'console.log(r\\u0065f(0))',
    ]) {
      const result = await escaped.injectImports(code, '/x/escaped.js')
      expect(result.code).toBe(`import { ref } from 'vue';\n${code}`)
    }
  })

  it('injects before existing imports when injectAtEnd is set with the oxc parser', async () => {
    const injectAtEnd = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'fooBar', from: 'test-id' }],
      injectAtEnd: true,
    })

    const result = await injectAtEnd.injectImports('import { foo } from \'foo\'\nconsole.log(fooBar())')

    expect(result.code).toMatchInlineSnapshot(`
      "import { fooBar } from 'test-id';
      import { foo } from 'foo'
      console.log(fooBar())"
    `)
  })

  it('skips AST parsing for non-unicode backslashes when no virtual imports apply', async () => {
    // Acorn cannot parse TypeScript annotations, so succeeding proves `canSkipImportDetection` skipped parsing.
    const acornCtx = createUnimport({
      parser: 'acorn',
      imports: [{ name: 'ref', from: 'vue' }],
    })

    for (const code of [
      'const msg: string = "hello\\nworld"',
      'const hex: string = "\\x72ef"',
    ]) {
      const result = await acornCtx.injectImports(code, '/x/skip.ts')
      expect(result.imports).toEqual([])
      expect(result.code).toBe(code)
    }

    // With virtualImports configured, a file without `import` still skips AST parsing.
    const acornVirtualCtx = createUnimport({
      parser: 'acorn',
      imports: [{ name: 'ref', from: 'vue' }],
      virtualImports: ['#imports'],
    })
    const noImportCode = 'const msg: string = "hello\\nworld"'
    const noImportResult = await acornVirtualCtx.injectImports(noImportCode, '/x/no-import.ts')
    expect(noImportResult.imports).toEqual([])
    expect(noImportResult.code).toBe(noImportCode)
  })

  it('still parses virtual imports with backslash-escaped specifiers', async () => {
    for (const parser of ['oxc', 'acorn'] as const) {
      const virtualCtx = createUnimport({
        parser,
        imports: [{ name: 'ref', from: 'vue' }],
        virtualImports: ['#imports'],
      })

      const hexResult = await virtualCtx.injectImports(
        'import { ref as myRef } from \'\\x23imports\'\nconsole.log(myRef(1))',
        '/x/virtual-hex.js',
        { autoImport: false },
      )
      expect(hexResult.code).toBe('import { ref as myRef } from \'vue\';\n\nconsole.log(myRef(1))')

      const continuationResult = await virtualCtx.injectImports(
        'import { ref as myRef } from \'#im\\\nports\'\nconsole.log(myRef(1))',
        '/x/virtual-cont.js',
        { autoImport: false },
      )
      expect(continuationResult.code).toBe('import { ref as myRef } from \'vue\';\n\nconsole.log(myRef(1))')
    }
  })

  it('transforms nested virtual imports in TypeScript module declarations when autoImport is false', async () => {
    const virtualCtx = createUnimport({
      parser: 'oxc',
      imports: [
        { name: 'ref', from: 'vue' },
        { name: 'computed', from: 'vue' },
      ],
      virtualImports: ['#imports'],
    })

    const code = `declare module 'm' {\n  import { ref as myRef } from '#imports'\n  export function f() { return computed(myRef) }\n}`
    const result = await virtualCtx.injectImports(code, '/x/ambient.ts', { autoImport: false })

    // Explicit virtual import is transformed & removed; implicit `computed` is NOT auto-imported
    expect(result.imports).toEqual([{ from: 'vue', name: 'ref', as: 'myRef' }])
    expect(result.code).toBe(
      `import { ref as myRef } from 'vue';\ndeclare module 'm' {\n  \n  export function f() { return computed(myRef) }\n}`,
    )
  })

  it('produces identical scope traversal across raw transfer, JSON oxc-parser, and rolldown/utils', () => {
    const samples: Array<{ id: string, code: string }> = [
      {
        id: '/x/composable.ts',
        code: `
          import { dep } from './dep'
          import type { Ref } from 'vue'
          export interface State { ref: Ref<number> }
          export type Alias = Ref<string>
          export function useCounter(initial: number, { step = defaultStep } = {}) {
            const count = ref<number>(initial) as unknown as number
            const doubled = computed(() => count * 2) satisfies number
            return { count, doubled, dep, step }
          }
        `,
      },
      {
        id: '/x/component.tsx',
        code: `
          export function App({ title = defaultTitle }: { title?: string }) {
            const state = ref(0)
            return (
              <>
                <div title={title} onClick={() => track(state)}>
                  <span>{computed(() => state.value)}</span>
                </div>
              </>
            )
          }
        `,
      },
      {
        id: '/x/ts-constructs.ts',
        code: `
          enum Kind {
            A = ref(1),
          }
          namespace Helpers {
            export const val = defineEventHandler(() => 1)
          }
          class Service extends Base {
            [computedKey] = initialVal
            constructor(public x = ref(2)) {
              super()
            }
          }
        `,
      },
    ]

    for (const sample of samples) {
      const jsonAst = parseWithOxc(sample.id, sample.code, { sourceType: 'module' }).program as Program
      const rolldownAst = parseWithRolldown(sample.id, sample.code, { sourceType: 'module' }).program as Program
      const jsonScopes = traveseScopes(jsonAst)
      const rolldownScopes = traveseScopes(rolldownAst)

      expect([...jsonScopes.unmatched].sort()).toEqual([...rolldownScopes.unmatched].sort())
      expect(jsonScopes.scopes.map(s => ({
        declarations: [...s.declarations].sort(),
        references: [...s.references].sort(),
      }))).toEqual(rolldownScopes.scopes.map(s => ({
        declarations: [...s.declarations].sort(),
        references: [...s.references].sort(),
      })))

      if (rawTransferSupported()) {
        const rawAst = parseWithOxc(sample.id, sample.code, {
          sourceType: 'module',
          rawTransfer: true,
        }).program as Program
        const rawScopes = traveseScopes(rawAst)

        expect([...rawScopes.unmatched].sort()).toEqual([...jsonScopes.unmatched].sort())
        expect(rawScopes.scopes.map(s => ({
          declarations: [...s.declarations].sort(),
          references: [...s.references].sort(),
        }))).toEqual(jsonScopes.scopes.map(s => ({
          declarations: [...s.declarations].sort(),
          references: [...s.references].sort(),
        })))
      }
    }
  })

  it('handles JSX/TSX and TypeScript value vs type-only positions', async () => {
    const tsxCtx = createUnimport({
      parser: 'oxc',
      imports: [
        { name: 'ref', from: 'vue' },
        { name: 'computed', from: 'vue' },
        { name: 'defineEventHandler', from: 'h3' },
      ],
    })

    // Type-only positions should not inject value imports
    const typeOnlyCode = `
      interface Box { ref: string; computed: number }
      type Handler = defineEventHandler
      const x = 1 as unknown as Box
      export type { Box, Handler }
      export { x }
    `
    const typeOnlyRes = await tsxCtx.injectImports(typeOnlyCode, '/x/types.ts')
    expect(typeOnlyRes.imports).toEqual([])
    expect(typeOnlyRes.code).toBe(typeOnlyCode)

    // Value positions inside TSX & TS expressions should inject imports
    const tsxCode = `
      export const View = ({ fallback = ref(0) }: { fallback?: unknown }) => (
        <>
          <div data-val={computed(() => fallback)}>{fallback}</div>
        </>
      )
    `
    const tsxRes = await tsxCtx.injectImports(tsxCode, '/x/view.tsx')
    expect(tsxRes.imports.map(i => i.name).sort()).toEqual(['computed', 'ref'])
  })

  it('respects nested scope shadowing across blocks, params, catch, and defaults', async () => {
    const shadowCtx = createUnimport({
      parser: 'oxc',
      imports: [
        { name: 'ref', from: 'vue' },
        { name: 'computed', from: 'vue' },
      ],
    })

    const code = `
      const shadowFn = (ref: number) => ref + 1
      {
        const computed = 42
        console.log(computed)
      }
      try {
        console.log(shadowFn(1))
      }
      catch (ref) {
        console.log(ref)
      }
    `
    const res = await shadowCtx.injectImports(code, '/x/shadow-all.ts')
    expect(res.imports).toEqual([])

    // Default value expression in destructuring / params still sees outer ref
    const defaultCode = `
      export function f(x = ref(0)) {
        const { y = computed(() => x) } = {}
        return y
      }
    `
    const defaultRes = await shadowCtx.injectImports(defaultCode, '/x/defaults.ts')
    expect(defaultRes.imports.map(i => i.name).sort()).toEqual(['computed', 'ref'])
  })

  it('supports traveseScopes with additionalWalk callbacks', () => {
    const ast = parseWithOxc('/x/walk.ts', `
      import { a } from './a'
      const b = ref(a)
      console.log(b)
    `, { sourceType: 'module' }).program as Program

    const visitedTypes: string[] = []
    const leftTypes: string[] = []
    const { unmatched } = traveseScopes(ast, {
      enter(node) {
        if (node.type === 'ImportDeclaration' || node.type === 'CallExpression')
          visitedTypes.push(node.type)
      },
      leave(node) {
        if (node.type === 'CallExpression')
          leftTypes.push(node.type)
      },
    })

    expect(visitedTypes).toEqual(['ImportDeclaration', 'CallExpression', 'CallExpression'])
    expect(leftTypes).toEqual(['CallExpression', 'CallExpression'])
    expect([...unmatched].sort()).toEqual(['console', 'ref'])
  })

  it('skips detection for member access while still importing spread identifiers', async () => {
    const memberCode = 'export const x: number = obj.ref + _ctx.defineEventHandler'
    const acornCtx = createUnimport({
      parser: 'acorn',
      imports: [
        { name: 'defineEventHandler', from: 'h3' },
        { name: 'ref', from: 'vue' },
      ],
    })
    const acornMember = await acornCtx.injectImports(memberCode, '/x/member.ts')
    expect(acornMember.imports).toEqual([])
    expect(acornMember.code).toBe(memberCode)

    const memberOnly = await ctx.injectImports(memberCode, '/x/member.ts')
    expect(memberOnly.imports).toEqual([])
    expect(memberOnly.code).toBe(memberCode)

    const spread = await ctx.injectImports('export const arr = [...ref]', '/x/spread.ts')
    expect(spread.imports.map(i => i.name)).toEqual(['ref'])
  })

  it.each(['acorn', 'oxc'] as const)('preserves explicit virtual imports when matchImports filters auto imports (%s)', async (parser) => {
    const virtualCtx = createUnimport({
      parser,
      imports: [{ name: 'ref', from: 'vue' }],
      virtualImports: ['#imports'],
      addons: [{ matchImports: () => [] }],
    })
    const result = await virtualCtx.injectImports(
      'import { ref as localRef } from \'#imports\';\nexport const value = localRef(0)',
      '/x/explicit-virtual.ts',
    )
    expect(result.imports.map(i => ({ name: i.name, as: i.as, from: i.from })))
      .toEqual([{ name: 'ref', as: 'localRef', from: 'vue' }])
    expect(result.code).toBe('import { ref as localRef } from \'vue\';\n\nexport const value = localRef(0)')
  })

  it('keeps default parameter evaluation separate from function body bindings', async () => {
    const defaultShadowCtx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    })

    const code = `export function f(x = ref(0)) { const ref = 1; return x + ref }`
    const res = await defaultShadowCtx.injectImports(code, '/x/param-body.ts')
    expect(res.imports.map(i => i.name)).toEqual(['ref'])
  })

  it('works with vueTemplate and vueDirectives addons across plain TS and Vue SFCs', async () => {
    const vueCtx = createUnimport({
      parser: 'oxc',
      imports: [
        { name: 'ref', from: 'vue' },
        { name: 'computed', from: 'vue' },
      ],
      addons: {
        vueTemplate: true,
        vueDirectives: true,
      },
      virtualImports: ['#imports'],
    })

    const plainTs = await vueCtx.injectImports('export const n: number = 1', '/x/plain.ts')
    expect(plainTs.imports).toEqual([])
    expect(plainTs.code).toBe('export const n: number = 1')

    const nonMatchingCtx = await vueCtx.injectImports(
      'export function render(_ctx) { const c = ref(0); return _ctx.localProp + c.value }',
      '/x/comp.vue',
    )
    expect(nonMatchingCtx.imports.map(i => i.name)).toEqual(['ref'])
    expect(nonMatchingCtx.code).toContain(`import { ref } from 'vue';`)

    const matchingCtx = await vueCtx.injectImports(
      'export function render(_ctx) { const c = ref(0); return _ctx.computed + c.value }',
      '/x/comp2.vue',
    )
    expect(matchingCtx.imports.map(i => i.name)).toEqual(['ref'])
    expect(matchingCtx.code).toContain('__unimport_computed')
    expect(matchingCtx.code).toContain(`import { ref } from 'vue';`)
  })
})

describe('detect-oxc loader and fallbacks', () => {
  afterEach(() => {
    vi.doUnmock('local-pkg')
    vi.resetModules()
  })

  const rawTransferOptionNames = ['rawTransfer', 'experimentalRawTransfer'] as const

  function createRawTransferParseSync(
    optionName: typeof rawTransferOptionNames[number],
    parseCalls: Array<Record<string, unknown>>,
    onRawTransfer?: () => void,
  ) {
    return (filename: string, code: string, options?: any) => {
      const rawTransfer = options?.[optionName] === true
      if (filename)
        parseCalls.push({ ...options })
      if (rawTransfer)
        onRawTransfer?.()
      return parseWithOxc(filename, code, { sourceType: 'module' })
    }
  }

  it.each(rawTransferOptionNames)('prefers oxc-parser with `%s` when it is the supported option', async (optionName) => {
    vi.resetModules()
    const parseCalls: Array<Record<string, unknown>> = []

    vi.doMock('local-pkg', () => ({
      isPackageExists: (name: string) => name === 'oxc-parser' || name === 'rolldown',
      resolveModule: () => undefined,
      importModule: async (id: string) => {
        if (id === 'oxc-parser') {
          return {
            rawTransferSupported: () => true,
            parseSync: createRawTransferParseSync(optionName, parseCalls),
          }
        }
        throw new Error(`unexpected import: ${id}`)
      },
    }))

    const { detectImportsOxc } = await import('../src/detect-oxc')
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    }).getInternalContext()

    const result = await detectImportsOxc('const x = ref(1)', ctx, undefined, '/x/a.ts?v=1')
    expect(result.matchedImports.map(i => i.name)).toEqual(['ref'])
    expect(parseCalls).toStrictEqual([{ sourceType: 'module', [optionName]: true }])
  })

  it.runIf(rawTransferSupported())('passes `rawTransfer` to the installed oxc-parser', async () => {
    vi.resetModules()
    const parseCalls: Array<Record<string, unknown>> = []

    vi.doMock('local-pkg', () => ({
      isPackageExists: (name: string) => name === 'oxc-parser',
      resolveModule: () => undefined,
      importModule: async () => ({
        rawTransferSupported,
        parseSync: (filename: string, code: string, options?: any) => {
          if (filename)
            parseCalls.push({ ...options })
          return parseWithOxc(filename, code, options)
        },
      }),
    }))

    const { detectImportsOxc } = await import('../src/detect-oxc')
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    }).getInternalContext()

    const result = await detectImportsOxc('const x = ref(1)', ctx, undefined, '/x/installed.ts')
    expect(result.matchedImports.map(i => i.name)).toEqual(['ref'])
    expect(parseCalls).toStrictEqual([{ sourceType: 'module', rawTransfer: true }])
  })

  it('resolves packages from the directory of the detector module', async () => {
    vi.resetModules()
    const recordedPaths: string[][] = []

    vi.doMock('local-pkg', () => ({
      isPackageExists: (name: string, options?: { paths?: string[] }) => {
        recordedPaths.push(options?.paths ?? [])
        return name === 'oxc-parser'
      },
      resolveModule: () => undefined,
      importModule: async () => ({
        parseSync: (filename: string, code: string) => parseWithOxc(filename, code, { sourceType: 'module' }),
      }),
    }))

    const { detectImportsOxc } = await import('../src/detect-oxc')
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    }).getInternalContext()

    await detectImportsOxc('const x = ref(1)', ctx, undefined, '/x/a.ts')

    expect(recordedPaths.length).toBeGreaterThan(0)
    for (const paths of recordedPaths) {
      const searchUrl = new URL(paths[0])
      expect(searchUrl.protocol).toBe('file:')
      expect(searchUrl.pathname.endsWith('/')).toBe(true)
      expect(statSync(fileURLToPath(searchUrl)).isDirectory()).toBe(true)
    }
  })

  it('skips raw transfer when rawTransferSupported is absent or false', async () => {
    vi.resetModules()
    const parseCalls: Array<Record<string, unknown> | null | undefined> = []

    vi.doMock('local-pkg', () => ({
      isPackageExists: (name: string) => name === 'oxc-parser',
      resolveModule: () => undefined,
      importModule: async () => ({
        // Simulates older oxc-parser without rawTransferSupported
        parseSync: (filename: string, code: string, options?: any) => {
          parseCalls.push(options)
          return parseWithOxc(filename, code, { sourceType: 'module' })
        },
      }),
    }))

    const { detectImportsOxc } = await import('../src/detect-oxc')
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    }).getInternalContext()

    const result = await detectImportsOxc('const x = ref(1)', ctx, undefined, '/x/legacy.ts')
    expect(result.matchedImports.map(i => i.name)).toEqual(['ref'])
    expect(parseCalls).toEqual([{ sourceType: 'module' }])
  })

  it.each(rawTransferOptionNames)('falls back to standard parseSync and disables `%s` on RangeError', async (optionName) => {
    vi.resetModules()
    const parseCalls: Array<Record<string, unknown>> = []

    vi.doMock('local-pkg', () => ({
      isPackageExists: (name: string) => name === 'oxc-parser',
      resolveModule: () => undefined,
      importModule: async () => ({
        rawTransferSupported: () => true,
        parseSync: createRawTransferParseSync(optionName, parseCalls, () => {
          throw new RangeError('Array buffer allocation failed')
        }),
      }),
    }))

    const { detectImportsOxc } = await import('../src/detect-oxc')
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    }).getInternalContext()

    const first = await detectImportsOxc('const x = ref(1)', ctx, undefined, '/x/win1.ts')
    const second = await detectImportsOxc('const y = ref(2)', ctx, undefined, '/x/win2.ts')
    expect(first.matchedImports.map(i => i.name)).toEqual(['ref'])
    expect(second.matchedImports.map(i => i.name)).toEqual(['ref'])
    expect(parseCalls).toStrictEqual([
      { sourceType: 'module', [optionName]: true },
      { sourceType: 'module' },
      { sourceType: 'module' },
    ])
  })

  it('falls back to rolldown/utils when oxc-parser is not installed', async () => {
    vi.resetModules()
    let importedId: string | undefined

    vi.doMock('local-pkg', () => ({
      isPackageExists: (name: string) => name === 'rolldown',
      resolveModule: () => undefined,
      importModule: async (id: string) => {
        importedId = id
        return { parseSync: parseWithRolldown }
      },
    }))

    const { detectImportsOxc } = await import('../src/detect-oxc')
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'defineEventHandler', from: 'h3' }],
    }).getInternalContext()

    const result = await detectImportsOxc(
      'export default defineEventHandler(() => 1 as number)',
      ctx,
      undefined,
      '/x/fallback.ts',
    )
    expect(importedId).toBe('rolldown/utils')
    expect(result.matchedImports.map(i => i.name)).toEqual(['defineEventHandler'])
  })

  it('falls back to rolldown/utils when oxc-parser resolves but fails to load', async () => {
    vi.resetModules()
    const importedIds: string[] = []

    vi.doMock('local-pkg', () => ({
      isPackageExists: (name: string) => name === 'oxc-parser' || name === 'rolldown',
      resolveModule: () => undefined,
      importModule: async (id: string) => {
        importedIds.push(id)
        if (id === 'oxc-parser')
          throw new Error('Cannot find native binding for oxc-parser')
        return { parseSync: parseWithRolldown }
      },
    }))

    const { detectImportsOxc } = await import('../src/detect-oxc')
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    }).getInternalContext()

    const result = await detectImportsOxc('const x = ref(1)', ctx, undefined, '/x/binding-fallback.ts')
    expect(importedIds).toEqual(['oxc-parser', 'rolldown/utils'])
    expect(result.matchedImports.map(i => i.name)).toEqual(['ref'])
  })

  it('preserves the original oxc-parser load error when rolldown fallback also fails', async () => {
    vi.resetModules()

    vi.doMock('local-pkg', () => ({
      isPackageExists: (name: string) => name === 'oxc-parser' || name === 'rolldown',
      resolveModule: () => undefined,
      importModule: async (id: string) => {
        if (id === 'oxc-parser')
          throw new Error('oxc native binding missing')
        throw new Error('rolldown load failed')
      },
    }))

    const { detectImportsOxc } = await import('../src/detect-oxc')
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    }).getInternalContext()

    await expect(detectImportsOxc('ref(1)', ctx, undefined, '/x/both-fail.ts'))
      .rejects
      .toThrow('oxc native binding missing')
  })

  it('throws a clear error when neither oxc-parser nor rolldown is installed', async () => {
    vi.resetModules()

    vi.doMock('local-pkg', () => ({
      isPackageExists: () => false,
      resolveModule: () => undefined,
      importModule: async () => {
        throw new Error('should not import')
      },
    }))

    const { detectImportsOxc } = await import('../src/detect-oxc')
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
    }).getInternalContext()

    await expect(detectImportsOxc('ref(1)', ctx, undefined, '/x/missing.ts'))
      .rejects
      .toThrow('[unimport] the `oxc` parser requires either `rolldown` or `oxc-parser` to be installed.')
  })
})
