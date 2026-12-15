import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { createUnimport, stripFileExtension, toTypeDeclarationFile, toTypeDeclarationItems } from '../src'

it('dts', async () => {
  const cwd = process.cwd().replace(/\\/g, '/')
  const { generateTypeDeclarations, init } = createUnimport({
    imports: [
      { name: 'default', from: 'default', as: 'customDefault' },
      { name: 'foobar', from: 'foobar', as: 'foobar' },
      { name: 'doTheThing', from: 'my-macro-library', with: { type: 'macro' } },
    ],
    presets: [
      {
        from: 'vue',
        imports: [
          'ref',
          'reactive',
          'computed',
          'toRefs',
          {
            name: 'Ref',
            type: true,
          },
          {
            name: 'ComputedRef',
            type: true,
          },
        ],
      },
      {
        from: 'three',
        imports: [['*', 'THREE']],
      },
      {
        from: 'react',
        imports: ['useState', 'useEffect', 'useRef'],
      },
      {
        from: 'jquery',
        imports: [
          '$',
          {
            name: 'JQuery',
            type: true,
          },
        ],
      },
      {
        from: 'pkg/src',
        typeFrom: 'pkg/dts',
        imports: ['pkg'],
      },
    ],
    dirs: [
      './playground/composables/**',
    ],
    dirsScanOptions: {
      cwd,
    },
  })

  await init()

  expect(
    (await generateTypeDeclarations()).replaceAll(cwd, '<root>'),
  )
    .toMatchInlineSnapshot(`
      "export {}
      declare global {
        const $: typeof import('jquery').$
        const BAR: typeof import('<root>/playground/composables/comma-separated').BAR
        const CustomEnum: typeof import('<root>/playground/composables/index').CustomEnum
        const FOO: typeof import('<root>/playground/composables/comma-separated').FOO
        const PascalCased: typeof import('<root>/playground/composables/PascalCased').PascalCased
        const THREE: typeof import('three')
        const bar: typeof import('<root>/playground/composables/nested/bar/index').bar
        const bump: typeof import('<root>/playground/composables/index').bump
        const computed: typeof import('vue').computed
        const customDefault: typeof import('default').default
        const doTheThing: typeof import('my-macro-library', { with: { type: "macro" } }).doTheThing
        const foo: typeof import('<root>/playground/composables/foo').default
        const foobar: typeof import('foobar').foobar
        const localA: typeof import('<root>/playground/composables/index').localA
        const localBAlias: typeof import('<root>/playground/composables/index').localBAlias
        const multiplier: typeof import('<root>/playground/composables/index').multiplier
        const myBazFunction: typeof import('<root>/playground/composables/nested/bar/baz').myBazFunction
        const myfunc1: typeof import('<root>/playground/composables/nested/bar/named').myfunc1
        const myfunc2: typeof import('<root>/playground/composables/nested/bar/named').myfunc2
        const named: typeof import('<root>/playground/composables/nested/bar/index').named
        const nested: typeof import('<root>/playground/composables/nested/index').default
        const pkg: typeof import('pkg/dts').pkg
        const reactive: typeof import('vue').reactive
        const ref: typeof import('vue').ref
        const subFoo: typeof import('<root>/playground/composables/nested/bar/sub/index').subFoo
        const toRefs: typeof import('vue').toRefs
        const useDoubled: typeof import('<root>/playground/composables/index').useDoubled
        const useEffect: typeof import('react').useEffect
        const useRef: typeof import('react').useRef
        const useSleep: typeof import('<root>/playground/composables/async-value').useSleep
        const useState: typeof import('react').useState
        const vanillaA: typeof import('<root>/playground/composables/vanilla').vanillaA
        const vanillaAMJS: typeof import('<root>/playground/composables/vanilla').vanillaAMJS
        const vanillaB: typeof import('<root>/playground/composables/vanilla').vanillaB
        const vanillaBMJS: typeof import('<root>/playground/composables/vanilla').vanillaBMJS
      }
      // for type re-export
      declare global {
        // @ts-ignore
        export type { Ref, ComputedRef } from 'vue'
        // @ts-ignore
        import('vue')
        // @ts-ignore
        export type { JQuery } from 'jquery'
        // @ts-ignore
        import('jquery')
        // @ts-ignore
        export type { PascalCased } from '<root>/playground/composables/PascalCased'
        // @ts-ignore
        import('<root>/playground/composables/PascalCased')
        // @ts-ignore
        export type { CustomEnum, CustomType1, CustomInterface1 } from '<root>/playground/composables/index'
        // @ts-ignore
        import('<root>/playground/composables/index')
        // @ts-ignore
        export type { named } from '<root>/playground/composables/nested/bar/index'
        // @ts-ignore
        import('<root>/playground/composables/nested/bar/index')
        // @ts-ignore
        export type { CustomType2 } from '<root>/playground/composables/nested/bar/sub/index'
        // @ts-ignore
        import('<root>/playground/composables/nested/bar/sub/index')
        // @ts-ignore
        export type { CustomType3 } from '<root>/playground/composables/nested/index'
        // @ts-ignore
        import('<root>/playground/composables/nested/index')
        // @ts-ignore
        export type { vanillaTypeOnlyFunction, VanillaInterface, VanillaInterfaceAlias } from '<root>/playground/composables/vanilla.d'
        // @ts-ignore
        import('<root>/playground/composables/vanilla.d')
      }"
    `)
})

it('should compat with `export =`', async () => {
  const { generateTypeDeclarations, init } = createUnimport({
    imports: [
      { name: '=', as: 'browser', from: 'webextension-polyfill' },
    ],
  })

  await init()

  await expect(generateTypeDeclarations()).resolves.toMatchInlineSnapshot(`
    "export {}
    declare global {
      const browser: typeof import('webextension-polyfill')
    }"
  `)
})

it('should dedupe duplicate type re-exports for class/enum declarations', async () => {
  // Class/enum/const enum imports are kept un-collapsed by dedupeImports so a
  // value and a type entry can coexist, so the same type can reach the
  // re-export step more than once (e.g. when two presets expose it). Without
  // deduping, the generated re-export is `export type { Foo, Foo } from ...`.
  const { generateTypeDeclarations, init } = createUnimport({
    imports: [{
      name: 'Foo',
      from: 'module.js',
      type: true,
      declarationType: 'class',
    }, {
      name: 'Foo',
      from: 'module.js',
      type: true,
      declarationType: 'class',
    }],
  })

  await init()

  await expect(generateTypeDeclarations()).resolves.toMatchInlineSnapshot(`
    "export {}
    declare global {

    }
    // for type re-export
    declare global {
      // @ts-ignore
      export type { Foo } from 'module'
      // @ts-ignore
      import('module')
    }"
  `)
})

it('should generate value and type declarations for complementary imports', async () => {
  const { generateTypeDeclarations, init } = createUnimport({
    imports: [{
      name: 'Test',
      from: 'module.js',
    }, {
      name: 'Test',
      from: 'module.js',
      type: true,
    }],
  })

  await init()

  await expect(generateTypeDeclarations()).resolves.toMatchInlineSnapshot(`
    "export {}
    declare global {
      const Test: typeof import('module').Test
    }
    // for type re-export
    declare global {
      // @ts-ignore
      export type { Test } from 'module'
      // @ts-ignore
      import('module')
    }"
  `)
})

it('should re-export namespace exports so they can be used in type positions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unimport-namespace-dts-'))
  try {
    await writeFile(join(dir, 'core.ts'), 'export type Issue = { message: string }\n', 'utf-8')
    await writeFile(
      join(dir, 'inner.ts'),
      'export * as core from \'./core\'\nexport type Item = { value: number }\nexport function make(): Item { return { value: 42 } }\n',
      'utf-8',
    )
    await writeFile(join(dir, 'barrel.ts'), `export * as api from './inner'\n`, 'utf-8')

    const { generateTypeDeclarations, scanImportsFromFile } = createUnimport({})
    await scanImportsFromFile(join(dir, 'barrel.ts'))

    const dts = await generateTypeDeclarations({
      resolvePath: () => './barrel',
    })
    expect(dts).toMatchInlineSnapshot(`
      "export {}
      declare global {
        const api: typeof import('./barrel').api
      }
      // for type re-export
      declare global {
        // @ts-ignore
        export type { api } from './barrel'
        // @ts-ignore
        import('./barrel')
      }"
    `)

    const dtsFile = join(dir, 'auto-imports.d.ts')
    const consumerFile = join(dir, 'consumer.ts')
    await writeFile(dtsFile, dts, 'utf-8')
    await writeFile(
      consumerFile,
      [
        'const item: api.Item = api.make()',
        'item.value.toFixed()',
        'const issue: api.core.Issue = { message: \'ok\' }',
        'issue.message.toUpperCase()',
        '',
      ].join('\n'),
      'utf-8',
    )

    const program = ts.createProgram({
      rootNames: [consumerFile, dtsFile],
      options: {
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ESNext,
      },
    })

    const messages = ts.getPreEmitDiagnostics(program).map((diagnostic) => {
      const text = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')
      const file = diagnostic.file?.fileName
      return file ? `${file}: ${text}` : text
    })

    expect(messages).toEqual([])
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('should produce no diagnostics when typechecked with skipLibCheck disabled', async () => {
  const { generateTypeDeclarations, init } = createUnimport({
    imports: [
      { name: 'Foo', from: './virtual-types', type: true },
      { name: '*', as: 'VirtualTypes', from: './virtual-types', type: true },
    ],
  })

  await init()

  const dts = await generateTypeDeclarations()
  const options: ts.CompilerOptions = {
    noEmit: true,
    skipLibCheck: false,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es5.d.ts', 'lib.es2015.promise.d.ts'],
    types: [],
  }
  const baseHost = ts.createCompilerHost(options)
  const normalize = (p: string) => baseHost.getCanonicalFileName(p.replace(/\\/g, '/'))
  const dir = baseHost.getCurrentDirectory().replace(/\\/g, '/')
  const dtsFile = `${dir}/virtual-imports.d.ts`
  const consumerFile = `${dir}/virtual-consumer.ts`
  const files = new Map([
    [normalize(`${dir}/virtual-types.ts`), 'export interface Foo { bar: string }\nexport type Bar = number\n'],
    [normalize(dtsFile), dts],
    [
      normalize(consumerFile),
      [
        'export const a: Foo = { bar: "ok" }',
        '// @ts-expect-error Foo.bar is string',
        'export const badA: Foo = { bar: 1 }',
        'export const b: VirtualTypes.Bar = 1',
        '// @ts-expect-error VirtualTypes.Bar is number',
        'export const badB: VirtualTypes.Bar = "no"',
      ].join('\n'),
    ],
  ])
  const host: ts.CompilerHost = {
    ...baseHost,
    fileExists: f => files.has(normalize(f)) || baseHost.fileExists(f),
    readFile: f => files.get(normalize(f)) ?? baseHost.readFile(f),
    getSourceFile: (f, lv, onErr, create) => {
      const content = files.get(normalize(f))
      return content !== undefined
        ? ts.createSourceFile(f, content, lv)
        : baseHost.getSourceFile(f, lv, onErr, create)
    },
  }
  const program = ts.createProgram([dtsFile, consumerFile], options, host)
  const diagnostics = ts.getPreEmitDiagnostics(program)
    .map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))

  expect(diagnostics).toEqual([])
})

it('should group declarations by source when groupBySource is true', async () => {
  const { generateTypeDeclarations, init } = createUnimport({
    imports: [
      { name: 'useState', from: 'react' },
      { name: 'useEffect', from: 'react' },
      { name: 'ref2', from: 'vue' },
      { name: 'ref', from: 'vue' },
      { name: 'computed', from: 'vue' },
      { name: 'Ref', from: 'vue', type: true },
      { name: '*', as: 'THREE', from: 'three' },
      { name: 'pkg', from: 'pkg/src', typeFrom: 'pkg/dts' },
      { name: 'OnlyType', from: 'type-only-pkg', type: true },
      { name: 'hidden', from: 'disabled-pkg', dtsDisabled: true },
    ],
  })

  await init()

  const defaultDts = await generateTypeDeclarations()
  const falseDts = await generateTypeDeclarations({ groupBySource: false })
  expect(falseDts).toBe(defaultDts)

  const groupedDts = await generateTypeDeclarations({ groupBySource: true })
  expect(groupedDts).toMatchInlineSnapshot(`
    "export {}
    declare global {
      // pkg/dts
      const pkg: typeof import('pkg/dts').pkg

      // react
      const useEffect: typeof import('react').useEffect
      const useState: typeof import('react').useState

      // three
      const THREE: typeof import('three')

      // vue
      const computed: typeof import('vue').computed
      const ref: typeof import('vue').ref
      const ref2: typeof import('vue').ref2
    }
    // for type re-export
    declare global {
      // @ts-ignore
      export type { Ref } from 'vue'
      // @ts-ignore
      import('vue')
      // @ts-ignore
      export type { OnlyType } from 'type-only-pkg'
      // @ts-ignore
      import('type-only-pkg')
    }"
  `)
})

it('should group declarations by resolved path when resolvePath is provided', async () => {
  const { generateTypeDeclarations, init } = createUnimport({
    imports: [
      { name: 'useB', from: '/project/src/utils/b.ts' },
      { name: 'useA2', from: '/project/src/utils/a.js' },
      { name: 'useA1', from: '/project/src/utils/a.ts' },
      { name: 'ref', from: 'vue' },
    ],
  })

  await init()

  const dts = await generateTypeDeclarations({
    groupBySource: true,
    resolvePath: i => i.from.startsWith('/project/src/')
      ? i.from.replace('/project/src/', './').replace(/\.[jt]s$/, '')
      : undefined,
  })

  expect(dts).toMatchInlineSnapshot(`
    "export {}
    declare global {
      // ./utils/a
      const useA1: typeof import('./utils/a').useA1
      const useA2: typeof import('./utils/a').useA2

      // ./utils/b
      const useB: typeof import('./utils/b').useB

      // vue
      const ref: typeof import('vue').ref
    }"
  `)
})

it('should handle empty imports with groupBySource', async () => {
  expect(toTypeDeclarationItems([], { groupBySource: true })).toEqual([])

  const { generateTypeDeclarations, init } = createUnimport({
    imports: [
      { name: 'OnlyType', from: 'type-only', type: true },
    ],
  })

  await init()

  expect(await generateTypeDeclarations({ groupBySource: true })).toBe(
    await generateTypeDeclarations(),
  )
})

it('should preserve exact lexicographical ordering, tie-breaking, and special names in dts', () => {
  const imports = [
    { name: 'ref', as: 'ref', from: 'vue' },
    { name: 'ref2', as: 'ref2', from: 'vue' },
    { name: 'ref$', as: 'ref$', from: 'vue' },
    { name: 'refA', as: 'refA', from: 'vue' },
    { name: 'ref_a', as: 'ref_a', from: 'vue' },
    { name: 'dup', as: 'dup', from: 'b-pkg' },
    { name: 'dup', as: 'dup', from: 'a-pkg' },
    { name: 'foo-bar', as: 'fooBar', from: 'constructor' },
    { name: 'π', as: 'π', from: '__proto__' },
    { name: '123', as: 'numExport', from: 'toString' },
  ]

  const items = toTypeDeclarationItems(imports)
  const expectedItems = [...items].sort()
  expect(items).toEqual(expectedItems)
  // `:` (58) sorts after `$` (36) and `2` (50), and before `A` (65) and `_` (95)
  expect(items.indexOf('const ref$: typeof import(\'vue\').ref$')).toBeLessThan(items.indexOf('const ref2: typeof import(\'vue\').ref2'))
  expect(items.indexOf('const ref2: typeof import(\'vue\').ref2')).toBeLessThan(items.indexOf('const ref: typeof import(\'vue\').ref'))
  expect(items.indexOf('const ref: typeof import(\'vue\').ref')).toBeLessThan(items.indexOf('const refA: typeof import(\'vue\').refA'))
  // Tie-break on duplicate `as` by full line
  expect(items.indexOf('const dup: typeof import(\'a-pkg\').dup')).toBeLessThan(items.indexOf('const dup: typeof import(\'b-pkg\').dup'))
  // Non-identifiers and non-ASCII names use bracket notation
  expect(items).toContain('const fooBar: typeof import(\'constructor\')[\'foo-bar\']')
  expect(items).toContain('const π: typeof import(\'__proto__\')[\'π\']')
  expect(items).toContain('const numExport: typeof import(\'toString\')[\'123\']')

  const file = toTypeDeclarationFile(imports)
  expect(file).toBe(`export {}\ndeclare global {\n${items.map(i => `  ${i}`).join('\n')}\n}`)

  // Grouped output matches items and safely handles prototype-property source names
  const groupedItems = toTypeDeclarationItems(imports, { groupBySource: true })
  const groupedFile = toTypeDeclarationFile(imports, { groupBySource: true })
  expect(groupedFile).toBe(`export {}\ndeclare global {\n${groupedItems.map(i => i ? `  ${i}` : '').join('\n')}\n}`)
  expect(groupedFile).toContain('// __proto__')
  expect(groupedFile).toContain('// constructor')
  expect(groupedFile).toContain('// toString')

  // Fallback when `as` is missing or contains `:`
  const fallbackImports = [
    { name: 'b', from: 'pkg' },
    { name: 'a', as: 'a:b', from: 'pkg' },
    { name: 'a', as: 'a', from: 'pkg' },
  ]
  const fallbackItems = toTypeDeclarationItems(fallbackImports)
  expect(fallbackItems).toEqual([...fallbackItems].sort())
  expect(toTypeDeclarationFile(fallbackImports)).toBe(`export {}\ndeclare global {\n${fallbackItems.map(i => `  ${i}`).join('\n')}\n}`)
})

it('should strip supported file extensions accurately', () => {
  expect(stripFileExtension('vue')).toBe('vue')
  expect(stripFileExtension('/a/b/foo.ts')).toBe('/a/b/foo')
  expect(stripFileExtension('/a/b/foo.TS')).toBe('/a/b/foo')
  expect(stripFileExtension('/a/b/foo.mts')).toBe('/a/b/foo')
  expect(stripFileExtension('/a/b/foo.cts')).toBe('/a/b/foo')
  expect(stripFileExtension('/a/b/foo.js')).toBe('/a/b/foo')
  expect(stripFileExtension('/a/b/foo.mjs')).toBe('/a/b/foo')
  expect(stripFileExtension('/a/b/foo.cjs')).toBe('/a/b/foo')
  expect(stripFileExtension('/a/b/foo.tsx')).toBe('/a/b/foo')
  expect(stripFileExtension('/a/b/foo.jsx')).toBe('/a/b/foo')
  expect(stripFileExtension('/a/b/Comp.vue')).toBe('/a/b/Comp')
  expect(stripFileExtension('/a/b/types.d.ts')).toBe('/a/b/types.d')
  expect(stripFileExtension('/a/b/data.json')).toBe('/a/b/data.json')
  expect(stripFileExtension('.ts')).toBe('')
})

it('should handle very long shared alias prefixes without exhausting the call stack', () => {
  const prefix = 'a'.repeat(20_000)
  const imports = Array.from({ length: 24 }, (_, idx) => {
    const suffix = String(23 - idx).padStart(2, '0')
    const name = `${prefix}${suffix}`
    return { name, as: name, from: 'long-prefix-pkg' }
  })

  const items = toTypeDeclarationItems(imports)
  expect(items).toEqual([...items].sort())
  expect(items[0]).toContain(`${prefix}00`)
  expect(items[23]).toContain(`${prefix}23`)
})
