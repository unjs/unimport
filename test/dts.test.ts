import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { createUnimport } from '../src'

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
      import { named as __unimport_named } from '<root>/playground/composables/nested/bar/index'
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
        export import named = __unimport_named
      }
      // for type re-export
      declare global {
        // @ts-ignore
        export type { Ref, ComputedRef } from 'vue'
        import('vue')
        // @ts-ignore
        export type { JQuery } from 'jquery'
        import('jquery')
        // @ts-ignore
        export type { PascalCased } from '<root>/playground/composables/PascalCased'
        import('<root>/playground/composables/PascalCased')
        // @ts-ignore
        export type { CustomEnum, CustomType1, CustomInterface1 } from '<root>/playground/composables/index'
        import('<root>/playground/composables/index')
        // @ts-ignore
        export type { CustomType2 } from '<root>/playground/composables/nested/bar/sub/index'
        import('<root>/playground/composables/nested/bar/sub/index')
        // @ts-ignore
        export type { CustomType3 } from '<root>/playground/composables/nested/index'
        import('<root>/playground/composables/nested/index')
        // @ts-ignore
        export type { vanillaTypeOnlyFunction, VanillaInterface, VanillaInterfaceAlias } from '<root>/playground/composables/vanilla.d'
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
      import('module')
    }"
  `)
})

it('should re-export namespace exports so they can be used in type positions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unimport-namespace-dts-'))
  try {
    await writeFile(join(dir, 'inner.ts'), 'export type Item = { value: number }\n', 'utf-8')
    await writeFile(join(dir, 'barrel.ts'), `export * as api from './inner'\n`, 'utf-8')

    // `export * as api from './inner.ts'` produces a namespace. Declaring it as
    // `const api: typeof import('./barrel').api` only exposes a value, which
    // breaks namespace usages such as `api.Item` with `TS2503`.
    const { generateTypeDeclarations, scanImportsFromFile } = createUnimport({})
    await scanImportsFromFile(join(dir, 'barrel.ts'))

    await expect(generateTypeDeclarations({
      resolvePath: () => './barrel',
    })).resolves.toMatchInlineSnapshot(`
      "export {}
      import { api as __unimport_api } from './barrel'
      declare global {
        export import api = __unimport_api
      }"
    `)
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// The alias has to be a named import: the namespace name is a named export of
// the scanned file, not the file's module object. `import * as` describes the
// barrel one level too high, so `api.Item` resolves against the barrel and
// fails with TS2694/TS2339.
it('should emit namespace declarations a strict consumer can type-check', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unimport-namespace-consumer-'))
  try {
    for (const [name, content] of [
      ['inner.ts', 'export type Item = { value: number }\nexport function make(): Item { return { value: 42 } }\n'],
      ['barrel.ts', `export * as api from './inner'\n`],
    ] as const) {
      await writeFile(join(dir, name), content, 'utf-8')
    }

    const { generateTypeDeclarations, scanImportsFromFile } = createUnimport({})
    await scanImportsFromFile(join(dir, 'barrel.ts'))

    const dtsFile = join(dir, 'auto-imports.d.ts')
    const consumerFile = join(dir, 'consumer.ts')

    await writeFile(
      dtsFile,
      await generateTypeDeclarations({ resolvePath: () => './barrel' }),
      'utf-8',
    )
    await writeFile(
      consumerFile,
      [
        'const item: api.Item = api.make()',
        'item.value.toFixed()',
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
