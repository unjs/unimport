import { unlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { join, relative } from 'pathe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createUnimport, dedupeDtsExports, normalizeScanDirs, scanDirExports, scanFilesFromDir, stringifyImports } from '../src'
import { scanExports } from '../src/node/scan-dirs'

describe('scan-dirs', () => {
  it('scanDirExports', async () => {
    const dir = join(__dirname, '../playground/composables')
    expect((await scanDirExports([dir]))
      .map(i => ({
        ...i,
        from: relative(dir, i.from),
      }))
      .sort((a, b) => a.as!.localeCompare(b.as!)),
    )
      .toMatchInlineSnapshot(`
        [
          {
            "as": "BAR",
            "from": "comma-separated.ts",
            "name": "BAR",
          },
          {
            "as": "bump",
            "from": "index.ts",
            "name": "bump",
          },
          {
            "as": "CustomEnum",
            "from": "index.ts",
            "name": "CustomEnum",
          },
          {
            "as": "CustomEnum",
            "declarationType": "enum",
            "from": "index.ts",
            "name": "CustomEnum",
            "type": true,
          },
          {
            "as": "CustomInterface1",
            "from": "index.ts",
            "name": "CustomInterface1",
            "type": true,
          },
          {
            "as": "CustomType1",
            "from": "index.ts",
            "name": "CustomType1",
            "type": true,
          },
          {
            "as": "foo",
            "from": "foo.ts",
            "name": "default",
          },
          {
            "as": "FOO",
            "from": "comma-separated.ts",
            "name": "FOO",
          },
          {
            "as": "localA",
            "from": "index.ts",
            "name": "localA",
          },
          {
            "as": "localBAlias",
            "from": "index.ts",
            "name": "localBAlias",
          },
          {
            "as": "multiplier",
            "from": "index.ts",
            "name": "multiplier",
          },
          {
            "as": "PascalCased",
            "from": "PascalCased.ts",
            "name": "PascalCased",
          },
          {
            "as": "PascalCased",
            "declarationType": "class",
            "from": "PascalCased.ts",
            "name": "PascalCased",
            "type": true,
          },
          {
            "as": "useDoubled",
            "from": "index.ts",
            "name": "useDoubled",
          },
          {
            "as": "useSleep",
            "from": "async-value.ts",
            "name": "useSleep",
          },
          {
            "as": "vanillaA",
            "from": "vanilla.js",
            "name": "vanillaA",
          },
          {
            "as": "vanillaAMJS",
            "from": "vanilla.mjs",
            "name": "vanillaAMJS",
          },
          {
            "as": "vanillaB",
            "from": "vanilla.js",
            "name": "vanillaB",
          },
          {
            "as": "vanillaBMJS",
            "from": "vanilla.mjs",
            "name": "vanillaBMJS",
          },
          {
            "as": "VanillaInterface",
            "from": "vanilla.d.ts",
            "name": "VanillaInterface",
            "type": true,
          },
          {
            "as": "VanillaInterfaceAlias",
            "from": "vanilla.d.ts",
            "name": "VanillaInterfaceAlias",
            "type": true,
          },
          {
            "as": "vanillaTypeOnlyFunction",
            "from": "vanilla.d.ts",
            "name": "vanillaTypeOnlyFunction",
            "type": true,
          },
        ]
      `)
  })

  it('scanDirExports exclude glob', async () => {
    const dir = join(__dirname, '../playground/composables/nested')
    expect((await scanDirExports([dir, `!${join(dir, 'bar')}`]))
      .map(i => ({
        ...i,
        from: relative(dir, i.from),
      }))
      .sort((a, b) => a.as!.localeCompare(b.as!)),
    )
      .toMatchInlineSnapshot(`
        [
          {
            "as": "CustomType3",
            "from": "index.ts",
            "name": "CustomType3",
            "type": true,
          },
          {
            "as": "nested",
            "from": "index.ts",
            "name": "default",
          },
        ]
      `)
  })

  it('scanDirExports nested', async () => {
    const dir = join(__dirname, '../playground/composables')
    expect((await scanDirExports([dir], {
      filePatterns: [
        '*.{ts,js,mjs,cjs,mts,cts}',
        '*/index.{ts,js,mjs,cjs,mts,cts}',
      ],
    }))
      .map(i => relative(dir, i.from))
      .sort(),
    )
      .toContain('nested/index.ts')
  })

  it('scanDirExports star', async () => {
    const dir = join(__dirname, '../playground/composables')
    const importsResult = (await scanDirExports([dir], {
      filePatterns: [
        'nested/bar/index.ts',
      ],
    }))
      .map((i) => {
        i.from = relative(dir, i.from)
        return i
      })

    expect(importsResult).toMatchInlineSnapshot(`
      [
        {
          "as": "bar",
          "from": "nested/bar/index.ts",
          "name": "bar",
        },
        {
          "as": "myBazFunction",
          "from": "nested/bar/baz.ts",
          "name": "myBazFunction",
        },
        {
          "as": "named",
          "from": "nested/bar/index.ts",
          "name": "named",
        },
        {
          "as": "named",
          "from": "nested/bar/index.ts",
          "name": "named",
          "type": true,
        },
        {
          "as": "subFoo",
          "from": "nested/bar/sub/index.ts",
          "name": "subFoo",
        },
        {
          "as": "CustomType2",
          "from": "nested/bar/sub/index.ts",
          "name": "CustomType2",
          "type": true,
        },
      ]
    `)

    expect(stringifyImports(importsResult)).toMatchInlineSnapshot(`
      "import { bar, named } from 'nested/bar/index.ts';
      import { myBazFunction } from 'nested/bar/baz.ts';
      import { subFoo } from 'nested/bar/sub/index.ts';"
    `)
  })

  it('should resolve re-exports through a custom resolveId', async () => {
    // `export * from '#shared/types/test'` cannot be resolved by the file system or by
    // module resolution, so the file it points at is never scanned without a resolver.
    const root = await mkdtemp(join(tmpdir(), 'unimport-resolve-id-'))
    const typesDir = join(root, 'shared/types')
    await mkdir(typesDir, { recursive: true })
    await writeFile(join(typesDir, 'index.ts'), `export * from '#shared/types/test'\n`)
    await writeFile(join(typesDir, 'test.ts'), `export interface Test { name: string }\nexport const testConst = 1\n`)

    try {
      const withoutResolver = await scanDirExports([{ glob: join(typesDir, 'index.ts') }])
      expect(withoutResolver.some(i => i.name === 'testConst')).toBe(false)

      const withResolver = await scanDirExports([{ glob: join(typesDir, 'index.ts') }], {
        resolveId: id => id.startsWith('#shared/')
          ? join(root, 'shared', id.slice('#shared/'.length))
          : undefined,
      })

      expect(withResolver.some(i => i.name === 'testConst')).toBe(true)
      expect(withResolver.find(i => i.name === 'Test')).toMatchObject({ type: true })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('should resolve bare specifiers re-exported by an alias target', async () => {
    // `#shared` resolves to `consumer/shared.ts`, which in turn re-exports a bare
    // package. That package only exists in `consumer/node_modules`, so module
    // resolution has to start from the file being scanned instead of the cwd.
    const root = await mkdtemp(join(tmpdir(), 'unimport-alias-bare-'))
    const consumerDir = join(root, 'consumer')
    const depDir = join(consumerDir, 'node_modules/fixture-dep')
    await mkdir(depDir, { recursive: true })
    await writeFile(join(depDir, 'package.json'), JSON.stringify({
      name: 'fixture-dep',
      type: 'module',
      exports: './index.js',
    }))
    await writeFile(join(depDir, 'index.js'), `export const nestedMarker = 2\n`)
    await writeFile(join(consumerDir, 'public.ts'), `export * from '#shared'\n`)
    await writeFile(
      join(consumerDir, 'shared.ts'),
      `export const localMarker = 1\nexport * from 'fixture-dep'\n`,
    )

    try {
      const imports = await scanExports(join(consumerDir, 'public.ts'), false, new Set(), {
        resolveId: id => id === '#shared' ? join(consumerDir, 'shared.ts') : undefined,
      })

      expect(imports.map(i => i.name).sort()).toEqual(['localMarker', 'nestedMarker'])
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('should handle relative paths, declaration indexes, and non-file directories from resolveId', async () => {
    const root = await mkdtemp(join(tmpdir(), 'unimport-resolve-edge-'))
    const entryDir = join(root, 'src')
    const dtsDir = join(root, 'dts-only')
    const emptyDir = join(root, 'empty-dir')
    await mkdir(entryDir, { recursive: true })
    await mkdir(dtsDir, { recursive: true })
    await mkdir(emptyDir, { recursive: true })
    await writeFile(join(entryDir, 'index.ts'), [
      `export * from '#rel'`,
      `export * from '#dts'`,
      `export * from '#empty'`,
    ].join('\n'))
    await writeFile(join(entryDir, 'target.ts'), `export const relConst = 1\n`)
    await writeFile(join(dtsDir, 'index.d.ts'), `export interface DtsOnly { ok: boolean }\n`)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const imports = await scanDirExports([{ glob: join(entryDir, 'index.ts') }], {
        resolveId: (id) => {
          if (id === '#rel')
            return './target'
          if (id === '#dts')
            return dtsDir
          if (id === '#empty')
            return emptyDir
        },
      })

      expect(imports.some(i => i.name === 'relConst')).toBe(true)
      expect(imports.find(i => i.name === 'DtsOnly')).toMatchObject({ type: true })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('failed to resolve "#empty"'))
    }
    finally {
      warn.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('should use dirsScanOptions.resolveId in createUnimport without forwarding UnimportOptions.resolveId', async () => {
    const root = await mkdtemp(join(tmpdir(), 'unimport-context-scan-'))
    const dir = join(root, 'shared')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'index.ts'), `export * from '#shared/item'\n`)
    await writeFile(join(dir, 'item.ts'), `export const itemValue = 42\n`)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const injectResolveId = vi.fn((id: string) =>
        id === '#shared/item' ? join(dir, 'item.ts') : undefined,
      )
      const unimportWithoutScanResolver = createUnimport({
        dirs: [{ glob: join(dir, 'index.ts') }],
        resolveId: injectResolveId,
      })

      const fromDirWithout = await unimportWithoutScanResolver.scanImportsFromDir()
      const fromFileWithout = await unimportWithoutScanResolver.scanImportsFromFile(join(dir, 'index.ts'))
      expect(fromDirWithout).toEqual([])
      expect(fromFileWithout).toEqual([])
      expect(injectResolveId).not.toHaveBeenCalled()

      const scanResolveId = vi.fn((id: string) =>
        id === '#shared/item' ? join(dir, 'item.ts') : undefined,
      )
      const unimportWithScanResolver = createUnimport({
        dirs: [{ glob: join(dir, 'index.ts') }],
        resolveId: injectResolveId,
        dirsScanOptions: {
          resolveId: scanResolveId,
        },
      })

      const fromDir = await unimportWithScanResolver.scanImportsFromDir()
      const fromFile = await unimportWithScanResolver.scanImportsFromFile(join(dir, 'index.ts'))
      expect(fromDir.some(i => i.name === 'itemValue')).toBe(true)
      expect(fromFile.some(i => i.name === 'itemValue')).toBe(true)
      expect(injectResolveId).not.toHaveBeenCalled()
      expect(scanResolveId).toHaveBeenCalledTimes(2)
    }
    finally {
      warn.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('scanDirs should respect dirs order', async () => {
    const firstFolder = join(__dirname, '../playground/composables')
    const secondFolder = join(__dirname, '../playground/composables-override')
    const options = {
      filePatterns: [
        '*.{ts,js,mjs,cjs,mts,cts}',
        '*/index.{ts,js,mjs,cjs,mts,cts}',
      ],
    }

    const [result1, result2] = await Promise.all([
      scanDirExports([firstFolder, secondFolder], options),
      scanDirExports([secondFolder, firstFolder], options),
    ])

    expect(result1.at(-1)?.from).toBe(join(secondFolder, 'foo.ts'))
    expect(result2.at(0)?.from).toBe(join(secondFolder, 'foo.ts'))
  })

  it('scanDirs specific dirs types disable/enable', async () => {
    const dir = join(__dirname, '../playground/composables/nested')
    const barDir = join(__dirname, '../playground/composables/nested/bar')

    const exports1 = await scanDirExports([dir, { glob: barDir, types: false }])
    expect(exports1.some(i => i.name === 'CustomType2')).toEqual(false)
    expect(exports1.some(i => i.name === 'CustomType3')).toEqual(true)
    expect(exports1.some(i => i.name === 'named' && !i.type)).toEqual(true)
    expect(exports1.some(i => i.name === 'named' && i.type)).toEqual(false)

    const exports2 = await scanDirExports([dir, { glob: barDir, types: true }], { types: false })

    expect(exports2.some(i => i.name === 'CustomType2')).toEqual(true)
    expect(exports2.some(i => i.name === 'CustomType3')).toEqual(false)
    expect(exports2.some(i => i.name === 'named' && i.type)).toEqual(true)
  })

  it('scanDirs default file pattern', async () => {
    const dir = join(__dirname, '../playground/composables/nested')
    const exports = await scanDirExports([dir])
    expect(exports.some(i => i.name === 'CustomType3')).toEqual(true)

    const dirWithSingleAsterisk = join(__dirname, '../playground/composables/nested/*')
    const singleAsteriskExports = await scanDirExports([dirWithSingleAsterisk])
    expect(singleAsteriskExports.some(i => i.name === 'CustomType3')).toEqual(true)

    const dirWithDoubleAsterisk = join(__dirname, '../playground/composables/nested/**')
    const doubleAsteriskExports = await scanDirExports([dirWithDoubleAsterisk])
    expect(doubleAsteriskExports.some(i => i.name === 'CustomType3')).toEqual(true)
    expect(doubleAsteriskExports.some(i => i.name === 'CustomType2')).toEqual(true)
  })

  it('scanDirs original dirs glob', async () => {
    const dir = join(__dirname, '../playground/composables/nested/index.ts')
    const exports = await scanDirExports([dir])
    expect(exports.some(i => i.name === 'CustomType3')).toEqual(true)

    const dirWithSingleAsterisk = join(__dirname, '../playground/composables/nested/*/index.ts')
    const singleAsteriskExports = await scanDirExports([dirWithSingleAsterisk])
    expect(singleAsteriskExports.some(i => i.name === 'CustomType2')).toEqual(true)
  })

  describe('directories with glob-special characters in path', () => {
    let root: string

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), 'unimport-scan-'))
    })

    afterAll(async () => {
      await rm(root, { recursive: true, force: true })
    })

    for (const dirName of ['my (project)', 'a [x] b', 'c {y} z', 'd +(e) f']) {
      it(`scans a directory named ${JSON.stringify(dirName)}`, async () => {
        const dir = join(root, dirName, 'composables')
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, 'fooBar.ts'), 'export default function () {}\n')

        const exports = await scanDirExports([dir])
        expect(exports.map(i => i.as)).toContain('fooBar')
      })
    }

    it('scans when the working directory contains glob-special characters', async () => {
      const projectRoot = join(root, 'project (dev)')
      const dir = join(projectRoot, 'composables')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'fooBar.ts'), 'export default function () {}\n')

      const exports = await scanDirExports([dir], { cwd: projectRoot })
      expect(exports.map(i => i.as)).toContain('fooBar')
    })

    it('supports wildcard and exclude globs inside directories with glob-special characters', async () => {
      const projectRoot = join(root, 'nested [app]')
      const dir = join(projectRoot, 'composables')
      const subDir = join(dir, 'sub')
      const excludedDir = join(dir, 'excluded')
      await mkdir(subDir, { recursive: true })
      await mkdir(excludedDir, { recursive: true })
      await writeFile(join(dir, 'root.ts'), 'export const fromRoot = 1\nexport type RootType = string\n')
      await writeFile(join(subDir, 'nested.ts'), 'export const fromSub = 1\n')
      await writeFile(join(excludedDir, 'ignored.ts'), 'export const fromExcluded = 1\n')

      const exports = await scanDirExports([join(dir, '**'), `!${excludedDir}`], { cwd: projectRoot })
      const names = exports.map(i => i.as)
      expect(names).toContain('fromRoot')
      expect(names).toContain('RootType')
      expect(names).toContain('fromSub')
      expect(names).not.toContain('fromExcluded')
    })
  })

  it('should not register JS reserved words as exports from declaration expressions', async () => {
    // mlly's regex parser incorrectly captures `async` from arrow function
    // bodies (e.g. `export const x = () => foo(async () => {})`) as an export
    // name. unimport should filter these out.
    const filepath = join(__dirname, '../playground/composables/async-value.ts')
    const exports = await scanExports(filepath, false)
    const names = exports.map(i => i.name)
    expect(names).toContain('useSleep')
    expect(names).not.toContain('async')
  })

  it('should preserve type exports when value and type share the same name in non-dts files', () => {
    const exports = dedupeDtsExports([
      { name: 'MyValue', as: 'MyValue', from: '/app/foo.ts' },
      { name: 'MyValue', as: 'MyValue', from: '/app/foo.ts', type: true },
      { name: 'vanillaA', as: 'vanillaA', from: '/app/vanilla.js' },
      { name: 'vanillaA', as: 'vanillaA', from: '/app/vanilla.d.ts', type: true },
    ])

    expect(exports).toEqual([
      { name: 'MyValue', as: 'MyValue', from: '/app/foo.ts' },
      { name: 'MyValue', as: 'MyValue', from: '/app/foo.ts', type: true },
      { name: 'vanillaA', as: 'vanillaA', from: '/app/vanilla.js' },
    ])
  })

  it('should drop a class a declaration file only restates', () => {
    // `export class Widget` survives the build, so `widget.mjs` declares the class itself
    const exports = dedupeDtsExports([
      { name: 'Widget', as: 'Widget', from: '/app/widget.mjs' },
      { name: 'Widget', as: 'Widget', from: '/app/widget.mjs', type: true, declarationType: 'class' },
      { name: 'Widget', as: 'Widget', from: '/app/widget.d.ts', type: true },
      { name: 'Widget', as: 'Widget', from: '/app/widget.d.ts', type: true, declarationType: 'class' },
    ])

    expect(exports).toEqual([
      { name: 'Widget', as: 'Widget', from: '/app/widget.mjs' },
      { name: 'Widget', as: 'Widget', from: '/app/widget.mjs', type: true, declarationType: 'class' },
    ])
  })

  it('should keep a class only the declaration file declares', () => {
    // a build emitting `const Legacy = class {}` leaves a named export behind, so the class is
    // not recognised in `legacy.mjs` and `legacy.d.ts` holds the only type half there is
    const exports = dedupeDtsExports([
      { name: 'Legacy', as: 'Legacy', from: '/app/legacy.mjs' },
      { name: 'Legacy', as: 'Legacy', from: '/app/legacy.d.ts', type: true },
      { name: 'Legacy', as: 'Legacy', from: '/app/legacy.d.ts', type: true, declarationType: 'class' },
    ])

    expect(exports).toEqual([
      { name: 'Legacy', as: 'Legacy', from: '/app/legacy.mjs' },
      { name: 'Legacy', as: 'Legacy', from: '/app/legacy.d.ts', type: true, declarationType: 'class' },
    ])
  })

  it('should handle enums, distinct declarationTypes, undefined aliases, and mismatched names in dedupeDtsExports', () => {
    const exports = dedupeDtsExports([
      // Matching enum in non-dts drops the .d.mts enum, but keeps const enum (different declarationType)
      { name: 'Status', as: 'Status', from: '/app/status.ts', type: true, declarationType: 'enum' },
      { name: 'Status', as: 'Status', from: '/app/status.d.mts', type: true, declarationType: 'enum' },
      { name: 'Status', as: 'Status', from: '/app/status.d.mts', type: true, declarationType: 'const enum' },
      // Undefined `as` must match undefined `as`, not the literal string `"undefined"`
      { name: 'NoAlias', from: '/app/no-alias.js' },
      { name: 'NoAlias', from: '/app/no-alias.d.cts', type: true },
      { name: 'NoAlias', as: 'undefined', from: '/app/no-alias.d.cts', type: true },
      // Same `as` but different `name` must not dedupe
      { name: 'default', as: 'Foo', from: '/app/foo.js' },
      { name: 'Foo', as: 'Foo', from: '/app/foo.d.ts', type: true },
    ])

    expect(exports).toEqual([
      { name: 'Status', as: 'Status', from: '/app/status.ts', type: true, declarationType: 'enum' },
      { name: 'Status', as: 'Status', from: '/app/status.d.mts', type: true, declarationType: 'const enum' },
      { name: 'NoAlias', from: '/app/no-alias.js' },
      { name: 'NoAlias', as: 'undefined', from: '/app/no-alias.d.cts', type: true },
      { name: 'default', as: 'Foo', from: '/app/foo.js' },
      { name: 'Foo', as: 'Foo', from: '/app/foo.d.ts', type: true },
    ])
  })

  describe('single-pass export scanner forms', () => {
    let root: string

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), 'unimport-fast-scan-'))
    })

    afterAll(async () => {
      await rm(root, { recursive: true, force: true })
    })

    async function scanCode(filename: string, code: string, includeTypes = true) {
      const filepath = join(root, filename)
      await writeFile(filepath, code, 'utf-8')
      return (await scanExports(filepath, includeTypes)).map(({ from, ...rest }) => rest)
    }

    it('extracts function, class, abstract class, enum, const enum, type, interface, namespace, decorators, and deduplicates overloads', async () => {
      const result = await scanCode('decls.ts', `
        export function plainFn() {}
        export function* genFn() {}
        export async function asyncFn() {}
        export async function* asyncGenFn() {}
        export function genericFn<T extends string, U>(x: T, y: U): T { return x }
        export function overloaded(x: string): string
        export function overloaded(x: number): number
        export function overloaded(x: string | number) { return x }
        export class PlainClass {}
        export abstract class AbstractClass {}
        @dec
        export class DecoratedA {}
        export @dec.foo(1, 2) class DecoratedB {}
        export enum PlainEnum { A, B }
        export const enum FastEnum { X = 1 }
        export type AliasType<T> = Record<string, T>
        export interface MyInterface<T> { value: T }
        export namespace MyNs {
          export const nestedShouldNotLeak = 1
        }
      `)

      expect(result).toEqual([
        { name: 'plainFn', as: 'plainFn' },
        { name: 'genFn', as: 'genFn' },
        { name: 'asyncFn', as: 'asyncFn' },
        { name: 'asyncGenFn', as: 'asyncGenFn' },
        { name: 'genericFn', as: 'genericFn' },
        { name: 'overloaded', as: 'overloaded' },
        { name: 'PlainClass', as: 'PlainClass' },
        { name: 'PlainClass', as: 'PlainClass', type: true, declarationType: 'class' },
        { name: 'AbstractClass', as: 'AbstractClass' },
        { name: 'AbstractClass', as: 'AbstractClass', type: true, declarationType: 'class' },
        { name: 'DecoratedA', as: 'DecoratedA' },
        { name: 'DecoratedA', as: 'DecoratedA', type: true, declarationType: 'class' },
        { name: 'DecoratedB', as: 'DecoratedB' },
        { name: 'DecoratedB', as: 'DecoratedB', type: true, declarationType: 'class' },
        { name: 'PlainEnum', as: 'PlainEnum' },
        { name: 'PlainEnum', as: 'PlainEnum', type: true, declarationType: 'enum' },
        { name: 'FastEnum', as: 'FastEnum' },
        { name: 'FastEnum', as: 'FastEnum', type: true, declarationType: 'const enum' },
        { name: 'MyNs', as: 'MyNs' },
        { name: 'AliasType', as: 'AliasType', type: true },
        { name: 'MyInterface', as: 'MyInterface', type: true },
      ])
    })

    it('extracts destructuring, multi-declarator, TS annotations, and generic arrows without leaking params', async () => {
      const result = await scanCode('vars.ts', `
        export const single = 1
        export let m1 = 1, m2 = { a: 1, b: 2 }, m3 = [1, 2]
        export var multiLineA = foo()
          .bar(),
          multiLineB = 2
        const localNotExported = 99
        export const {
          d1,
          d2: d2Renamed,
          d3 = (1, 2),
          d4: { d5, d6: [d7 = 3] },
          [computedKey]: d8,
          'str-key': d9,
          ...dRest
        } = obj
        export const [a1, , a2 = 2, [a3], { a4 }, ...aRest] = arr
        export const typedMap: Map<string, number> = new Map(), afterMap = 1
        export const { td1, td2 }: { td1: string, td2: number } = obj
        export const fnTyped: (a: string, b: number) => Record<string, number> = () => ({}), afterFnTyped = 2
        export const genArrow = <T, U extends Record<string, T>>(x: T, y: U): Record<T, U> => ({} as any)
        export const asyncGenArrow = async <T, U>(x: T, y: U): Promise<Map<T, U>> => new Map()
        export const curriedArrow = <T, U>(x: T): (y: U) => Map<T, U> => () => new Map()
        export const cmp1 = a < b, cmp2 = c > d
        export const tern1 = ok ? fn() : a < b, tern2 = c > d
      `)

      expect(result.map(i => i.name)).toEqual([
        'single',
        'm1',
        'm2',
        'm3',
        'multiLineA',
        'multiLineB',
        'd1',
        'd2Renamed',
        'd3',
        'd5',
        'd7',
        'd8',
        'd9',
        'dRest',
        'a1',
        'a2',
        'a3',
        'a4',
        'aRest',
        'typedMap',
        'afterMap',
        'td1',
        'td2',
        'fnTyped',
        'afterFnTyped',
        'genArrow',
        'asyncGenArrow',
        'curriedArrow',
        'cmp1',
        'cmp2',
        'tern1',
        'tern2',
      ])
    })

    it('handles named, inline type, type-only, string-key, default-alias, and empty export clauses', async () => {
      const result = await scanCode('named-clause.ts', `
        export {}
        export { n1, n2 as n2Alias, type t1, type t2 as t2Alias }
        export { type, type as typeAlias }
        export { type as as asTypeAlias }
        export { r1, r2 as r2Alias, type rt1, type rt2 as rt2Alias } from './other'
        export type { onlyT1, onlyT2 as onlyT2Alias } from './other'
        export { default as reexportedDefault } from './other'
        export { 'string-key' as fromString } from './other'
        export { foo as default }
      `)

      expect(result).toEqual([
        { name: 'default', as: 'namedClause' },
        { name: 'n1', as: 'n1' },
        { name: 'n2Alias', as: 'n2Alias' },
        { name: 'type', as: 'type' },
        { name: 'typeAlias', as: 'typeAlias' },
        { name: 'r1', as: 'r1' },
        { name: 'r2Alias', as: 'r2Alias' },
        { name: 'reexportedDefault', as: 'reexportedDefault' },
        { name: 'fromString', as: 'fromString' },
        { name: 't1', as: 't1', type: true },
        { name: 't2Alias', as: 't2Alias', type: true },
        { name: 'asTypeAlias', as: 'asTypeAlias', type: true },
        { name: 'rt1', as: 'rt1', type: true },
        { name: 'rt2Alias', as: 'rt2Alias', type: true },
        { name: 'onlyT1', as: 'onlyT1', type: true },
        { name: 'onlyT2Alias', as: 'onlyT2Alias', type: true },
      ])
    })

    it('ignores fake exports in comments, strings, nested templates, regexes, member access, nested blocks, and JSX', async () => {
      const result = await scanCode('hazards.tsx', `#!/usr/bin/env node
        // export const fakeLine = 1
        /* export function fakeBlock() {} */
        const s1 = 'export const fakeSingle = 1'
        const s2 = "export default class FakeDouble {}"
        const s3 = 'escaped \\\\' ; export const afterEscapedBackslash = 1
        const tpl = \`export const fakeTpl = \${\`nested \${ { a: 1 } } export const fakeNested = 2\`}\`
        const re1 = /export const fakeRegex = 1/g
        const re2 = /["'\`{]/; export const afterRegex = 1
        const re3 = /[/"']/; export const afterCharClassRegex = 1
        const div = a / b / c; export const afterDiv = 1
        const obj = { export: 1 }
        obj.export = 2
        class Inner { export() {} }
        declare module 'other-pkg' {
          export interface AugmentedNotExported { ok: boolean }
        }
        export const Comp = () => <div><span>hello</span><Item a={1} /><Item b={2} /></div>
        export const afterJsx = 1
      `)

      expect(result).toEqual([
        { name: 'afterEscapedBackslash', as: 'afterEscapedBackslash' },
        { name: 'afterRegex', as: 'afterRegex' },
        { name: 'afterCharClassRegex', as: 'afterCharClassRegex' },
        { name: 'afterDiv', as: 'afterDiv' },
        { name: 'Comp', as: 'Comp' },
        { name: 'afterJsx', as: 'afterJsx' },
      ])
    })

    it('handles export declare forms and .d.ts files', async () => {
      const declareCode = `
        export declare const dc: number, dc2: string
        export declare let dl: string
        export declare var dv: boolean
        export declare function df(): void
        export declare async function daf(): Promise<void>
        export declare class DClass {}
        export declare abstract class DAbsClass {}
        export declare enum DEnum {}
        export declare const enum DConstEnum {}
        export declare type DType = string
        export declare interface DInterface {}
        export declare namespace DNamespace {
          export const hidden: number
        }
        export declare module DModule {}
      `

      const withTypes = await scanCode('decl-forms.ts', declareCode, true)
      expect(withTypes).toEqual([
        { name: 'dc', as: 'dc', type: true },
        { name: 'dc2', as: 'dc2', type: true },
        { name: 'dl', as: 'dl', type: true },
        { name: 'dv', as: 'dv', type: true },
        { name: 'df', as: 'df', type: true },
        { name: 'daf', as: 'daf', type: true },
        { name: 'DClass', as: 'DClass', type: true },
        { name: 'DClass', as: 'DClass', type: true, declarationType: 'class' },
        { name: 'DAbsClass', as: 'DAbsClass', type: true },
        { name: 'DAbsClass', as: 'DAbsClass', type: true, declarationType: 'class' },
        { name: 'DEnum', as: 'DEnum', type: true },
        { name: 'DEnum', as: 'DEnum', type: true, declarationType: 'enum' },
        { name: 'DConstEnum', as: 'DConstEnum', type: true },
        { name: 'DConstEnum', as: 'DConstEnum', type: true, declarationType: 'const enum' },
        { name: 'DType', as: 'DType', type: true },
        { name: 'DInterface', as: 'DInterface', type: true },
        { name: 'DNamespace', as: 'DNamespace', type: true },
        { name: 'DModule', as: 'DModule', type: true },
      ])

      const withoutTypes = await scanCode('decl-forms-no-types.ts', declareCode, false)
      expect(withoutTypes).toEqual([])

      const dtsWithTypes = await scanCode('ambient.d.ts', `
        export const ambientVal: number
        export function ambientFn(): void
        export interface AmbientIface {}
        export type { AmbientIface as AmbientAlias }
      `, true)
      expect(dtsWithTypes).toEqual([
        { name: 'ambientVal', as: 'ambientVal', type: true },
        { name: 'ambientFn', as: 'ambientFn', type: true },
        { name: 'AmbientIface', as: 'AmbientIface', type: true },
        { name: 'AmbientAlias', as: 'AmbientAlias', type: true },
      ])

      const dtsWithoutTypes = await scanCode('ambient-skip.d.ts', `
        export const ambientVal: number
        export interface AmbientIface {}
      `, false)
      expect(dtsWithoutTypes).toEqual([])
    })

    it('handles export *, export * as, export type *, and export type * as', async () => {
      await writeFile(join(root, 'star-target.ts'), `
        export const targetVal = 1
        export type TargetType = string
      `, 'utf-8')
      await writeFile(join(root, 'star-type-target.ts'), `
        export const typeTargetVal = 2
        export interface TypeTargetIface { ok: boolean }
      `, 'utf-8')

      const starCode = `
        export * from './star-target'
        export * as ns from './star-target'
        export type * from './star-type-target'
        export type * as typeNs from './star-type-target'
      `

      const withTypes = await scanCode('star-barrel.ts', starCode, true)
      expect(withTypes).toEqual([
        { name: 'targetVal', as: 'targetVal' },
        { name: 'TargetType', as: 'TargetType', type: true },
        { name: 'ns', as: 'ns' },
        { name: 'ns', as: 'ns', type: true },
        { name: 'typeTargetVal', as: 'typeTargetVal', type: true },
        { name: 'TypeTargetIface', as: 'TypeTargetIface', type: true },
        { name: 'typeNs', as: 'typeNs', type: true },
      ])

      const withoutTypes = await scanCode('star-barrel-no-types.ts', starCode, false)
      expect(withoutTypes).toEqual([
        { name: 'targetVal', as: 'targetVal' },
        { name: 'ns', as: 'ns' },
      ])
    })

    it('handles export default abstract class, commented default class, and anonymous default class extends', async () => {
      const absResult = await scanCode('AbstractDefault.ts', 'export default abstract class AbstractDefault {}\n')
      expect(absResult).toEqual([
        { name: 'default', as: 'AbstractDefault' },
        { name: 'default', as: 'AbstractDefault', type: true, declarationType: 'class' },
      ])

      const commentedResult = await scanCode('CommentedDefault.ts', 'export /* c */ default /* c */ class /* c */ InnerName {}\n')
      expect(commentedResult).toEqual([
        { name: 'default', as: 'CommentedDefault' },
        { name: 'default', as: 'CommentedDefault', type: true, declarationType: 'class' },
      ])

      const anonExtends = await scanCode('AnonExtends.ts', 'export default class extends Base {}\n')
      expect(anonExtends).toEqual([
        { name: 'default', as: 'AnonExtends' },
      ])
    })

    it('handles non-ASCII ECMAScript whitespace, all line terminators, and multi-line block comment ASI', async () => {
      const wsResult = await scanCode('unicode-ws.ts', [
        `export\u2003const emSpaceExport = 1`,
        `export\u3000const ideographicSpaceExport = 2`,
        `// line comment ended by LS\u2028export const afterLsComment = 3`,
        `// line comment ended by PS\u2029export const afterPsComment = 4`,
        `export const beforeBlockNl = 1 /*\n*/ export const afterBlockNl = 5;`,
        `export const beforeInlineBlock = 1 /* inline */ + 2, afterInlineBlock = 6`,
      ].join('\n'))
      expect(wsResult.map(i => i.name)).toEqual([
        'emSpaceExport',
        'ideographicSpaceExport',
        'afterLsComment',
        'afterPsComment',
        'beforeBlockNl',
        'afterBlockNl',
        'beforeInlineBlock',
        'afterInlineBlock',
      ])

      const crShebang = await scanCode('cr-shebang.ts', '#!/usr/bin/env node\rexport const afterCrShebang = 1\r')
      expect(crShebang).toEqual([
        { name: 'afterCrShebang', as: 'afterCrShebang' },
      ])
    })

    it('decodes escaped quoted export names and star specifiers without trimming', async () => {
      await writeFile(join(root, 'escaped-target.ts'), 'export const escapedTarget = 1\n', 'utf-8')
      const result = await scanCode('escaped-strings.ts', [
        `export * from './escaped-\\\ntarget'`,
        `export * from './escaped-\\\u2028target'`,
        `export { a as '\\u0066oo', b as '\\x62ar' } from './other'`,
        `export { c as ' padded ' } from './other'`,
      ].join('\n'))

      expect(result).toEqual([
        { name: 'foo', as: 'foo' },
        { name: 'bar', as: 'bar' },
        { name: ' padded ', as: ' padded ' },
        { name: 'escapedTarget', as: 'escapedTarget' },
      ])
    })

    it('skips regex literals inside destructuring defaults, template interpolations, control heads, and member divisions', async () => {
      const result = await scanCode('regex-edge.ts', `
        export const [rx = /]/, ry] = []
        const tpl = \`\${/}/} export const fakeInTpl = 1\`
        export const afterTplRegex = 1
        if (ok) /export const fakeCtrl = 1/.test(s)
        export const afterCtrlRegex = 1
        while (ok) /export const fakeWhile = 1/.test(s)
        export const afterWhileRegex = 1
        const n = (obj.return / 2) / 3
        export const afterMemberDiv = 1
        const m = (obj.if(x) / 2) / 3
        export const afterMemberIfDiv = 1
      `)

      expect(result.map(i => i.name)).toEqual([
        'rx',
        'ry',
        'afterTplRegex',
        'afterCtrlRegex',
        'afterWhileRegex',
        'afterMemberDiv',
        'afterMemberIfDiv',
      ])
    })

    it('handles TS instantiation expressions, comparisons followed by > (d), and linear-time comparison chains', async () => {
      const result = await scanCode('generics-edge.ts', `
        export const factory = make<A, B>;
        export const factory2 = make<A, B>, sibling = 1
        export const factoryNl = make<A, B>
        export const afterFactoryNl = 2
        export const cmpX = a < b, cmpY = c > (d)
        export const cmpAnd = a < b && c > (d), cmpAfterAnd = 3
      `)

      expect(result.map(i => i.name)).toEqual([
        'factory',
        'factory2',
        'sibling',
        'factoryNl',
        'afterFactoryNl',
        'cmpX',
        'cmpY',
        'cmpAnd',
        'cmpAfterAnd',
      ])

      const chain = `export const chain = ${Array.from({ length: 10000 }, (_, i) => `v${i}`).join(' < ')};\nexport const afterChain = 1\n`
      const t0 = performance.now()
      const chainRes = await scanCode('comparison-chain.ts', chain)
      const elapsed = performance.now() - t0
      expect(chainRes.map(i => i.name)).toEqual(['chain', 'afterChain'])
      expect(elapsed).toBeLessThan(200)
    })

    it('distinguishes short `export { type as }` and `export { type as as }` forms', async () => {
      const result = await scanCode('type-as-short.ts', `
        export { type as }
        export { type as as }
        export { type as as Alias }
      `)

      expect(result).toEqual([
        { name: 'as', as: 'as' },
        { name: 'as', as: 'as', type: true },
        { name: 'Alias', as: 'Alias', type: true },
      ])
    })

    it('ignores apostrophes and quotes in JSX text inside .tsx files', async () => {
      const result = await scanCode('jsx-apostrophe.tsx', `
        const el = <div>don't say "hi"</div>
        export const afterJsxApostrophe = 1
        export const GenericComp = () => <Card<Record<string, number>> title="it's">can't {<span>won't</span>}</Card>
        export const afterGenericJsx = 2
        export const FragComp = () => <>we're {foo('export const fake = 1')}</>
        export const afterFrag = 3
      `)

      expect(result.map(i => i.name)).toEqual([
        'afterJsxApostrophe',
        'GenericComp',
        'afterGenericJsx',
        'FragComp',
        'afterFrag',
      ])
    })

    it('does not leave unhandled rejections if a later synchronous file read fails after a star scan starts', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'unimport-unhandled-'))
      const aFile = join(dir, 'a.ts')
      const depFile = join(dir, 'dep.ts')
      const zFile = join(dir, 'z.ts')
      await writeFile(aFile, `export * from '#dep'\n`, 'utf-8')
      await writeFile(depFile, `export const depVal = 1\n`, 'utf-8')
      await writeFile(zFile, `export const zVal = 2\n`, 'utf-8')

      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason)
      }
      process.on('unhandledRejection', onUnhandled)

      try {
        let deletedZ = false
        await expect(scanDirExports([dir], {
          fileFilter: (file) => {
            if (!deletedZ && file.endsWith('z.ts')) {
              deletedZ = true
              unlinkSync(zFile)
            }
            return true
          },
          resolveId: async (id) => {
            if (id === '#dep') {
              await new Promise(resolve => setTimeout(resolve, 10))
              // Delete dep.ts right after resolveSubfile's statSync runs, before nested scanExports reads it
              queueMicrotask(() => {
                queueMicrotask(() => {
                  try {
                    unlinkSync(depFile)
                  }
                  catch {}
                })
              })
              return depFile
            }
          },
        })).rejects.toThrow()

        // Allow pending async star scan to settle
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(unhandled).toEqual([])
      }
      finally {
        process.off('unhandledRejection', onUnhandled)
        await rm(dir, { recursive: true, force: true })
      }
    })
  })

  describe('directory resolution, missing dirs, overlaps, and negations', () => {
    let root: string

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), 'unimport-dir-opt-'))
      await mkdir(join(root, 'composables/sub'), { recursive: true })
      await mkdir(join(root, 'composables/excluded/deep'), { recursive: true })
      await mkdir(join(root, 'utils'), { recursive: true })
      await writeFile(join(root, 'composables/a.ts'), 'export const compA = 1\n')
      await writeFile(join(root, 'composables/a.ignore.ts'), 'export const ignoredRoot = 1\n')
      await writeFile(join(root, 'composables/sub/b.ts'), 'export const compB = 2\n')
      await writeFile(join(root, 'composables/sub/b.ignore.ts'), 'export const ignoredSub = 2\n')
      await writeFile(join(root, 'composables/excluded/c.ts'), 'export const excludedC = 3\n')
      await writeFile(join(root, 'composables/excluded/deep/d.ts'), 'export const excludedD = 4\n')
      await writeFile(join(root, 'utils/u.ts'), 'export const utilU = 5\n')
      await symlink(join(root, 'utils'), join(root, 'utils-link'))
    })

    afterAll(async () => {
      await rm(root, { recursive: true, force: true })
    })

    it('skips missing bases and scans existing absolute bases from their own cwd', async () => {
      vi.resetModules()
      const actualTinyglobby = await vi.importActual<typeof import('tinyglobby')>('tinyglobby')
      const cwds: Array<string | URL | undefined> = []
      const globSpy = vi.fn((patterns: any, opts?: any) => {
        cwds.push(opts?.cwd)
        return actualTinyglobby.glob(patterns, opts)
      })
      vi.doMock('tinyglobby', () => ({
        ...actualTinyglobby,
        glob: globSpy,
      }))
      try {
        const { scanDirExports: mockedScanDirExports } = await import('../src/node/scan-dirs')

        expect(await mockedScanDirExports([
          join(root, 'missing-composables'),
          join(root, 'missing-utils'),
          join(root, 'missing/nested/dir'),
        ])).toEqual([])
        expect(globSpy).not.toHaveBeenCalled()

        const exports = await mockedScanDirExports([
          join(root, 'missing-a'),
          join(root, 'utils'),
          join(root, 'composables/sub'),
        ])
        expect(exports.map(i => i.name)).toEqual(['utilU', 'ignoredSub', 'compB'])
        expect(cwds.sort())
          .toEqual([join(root, 'utils'), join(root, 'composables/sub')].sort())
      }
      finally {
        vi.doUnmock('tinyglobby')
        vi.resetModules()
      }
    })

    it('preserves positive and negated filename globs starting with !', async () => {
      const bangDir = await mkdtemp(join(tmpdir(), 'unimport-bang-'))
      try {
        const target = join(bangDir, '!special.ts')
        const ordinary = join(bangDir, 'ordinary.ts')
        await writeFile(target, 'export const special = 1\n')
        await writeFile(ordinary, 'export const ordinary = 1\n')

        expect(await scanFilesFromDir({ glob: `${bangDir}/!*.ts` })).toEqual([target])
        expect(await scanFilesFromDir([
          { glob: `${bangDir}/*.ts` },
          { glob: `!${bangDir}/!*.ts` },
        ])).toEqual([ordinary])
      }
      finally {
        await rm(bangDir, { recursive: true, force: true })
      }
    })

    it('scans existing directories when mixed with missing directories outside cwd', async () => {
      const exports = await scanDirExports([
        join(root, 'missing-a'),
        join(root, 'utils'),
        join(root, 'missing-b'),
      ])
      expect(exports.map(i => i.name)).toEqual(['utilU'])
    })

    it('deduplicates overlapping directories and preserves dir order', async () => {
      const exports = await scanDirExports([
        join(root, 'composables/sub'),
        join(root, 'composables/**'),
        `!${join(root, 'composables/excluded')}`,
        `!${join(root, 'composables/**/*.ignore.ts')}`,
      ])
      expect(exports.map(i => i.name)).toEqual(['compB', 'compA'])
    })

    it('excludes entire directory when negated statically or via dynamic ancestor glob', async () => {
      const staticNeg = await scanDirExports([
        join(root, 'composables/excluded'),
        `!${join(root, 'composables/excluded')}`,
      ])
      expect(staticNeg).toEqual([])

      const parentStaticNeg = await scanDirExports([
        join(root, 'composables/excluded/deep'),
        `!${join(root, 'composables/excluded')}`,
      ])
      expect(parentStaticNeg).toEqual([])

      const ancestorFileNeg = await scanDirExports([
        join(root, 'composables/sub'),
        `!${join(root, 'composables/**/*.ignore.ts')}`,
      ])
      expect(ancestorFileNeg.map(i => i.name)).toEqual(['compB'])

      const ancestorDirNeg = await scanDirExports([
        join(root, 'composables/sub'),
        `!${join(root, 'composables/**/sub')}`,
      ])
      expect(ancestorDirNeg).toEqual([])
    })

    it('respects negation patterns for static file entries', async () => {
      const exactNeg = await scanDirExports([
        join(root, 'composables/a.ts'),
        `!${join(root, 'composables/a.ts')}`,
      ])
      expect(exactNeg).toEqual([])

      const globNeg = await scanDirExports([
        join(root, 'composables/a.ts'),
        `!${join(root, 'composables/*.ts')}`,
      ])
      expect(globNeg).toEqual([])
    })

    it('supports symlinked directories and relative globs in scanFilesFromDir', async () => {
      const symlinkExports = await scanDirExports([join(root, 'utils-link')])
      expect(symlinkExports.map(i => i.name)).toEqual(['utilU'])
      expect(symlinkExports[0].from).toBe(join(root, 'utils-link/u.ts'))

      const relFiles = await scanFilesFromDir(
        [{ glob: 'composables/*.ts' }, { glob: '!composables/*.ignore.ts' }],
        { cwd: root },
      )
      expect(relFiles).toEqual([join(root, 'composables/a.ts')])

      const normalizedFiles = await scanFilesFromDir(
        [{ glob: 'missing/*/../../composables/*.ts' }, { glob: '!*/../composables/a.ignore.ts' }],
        { cwd: root },
      )
      expect(normalizedFiles).toEqual([join(root, 'composables/a.ts')])

      const multiRelFiles = await scanFilesFromDir(
        [{ glob: 'utils/*.ts' }, { glob: 'missing/*/../../composables/*.ts' }, { glob: '!composables/*.ignore.ts' }],
        { cwd: root },
      )
      expect(multiRelFiles).toEqual([join(root, 'utils/u.ts'), join(root, 'composables/a.ts')])
    })
  })
})

it('normalizeScanDirs', () => {
  expect(normalizeScanDirs(['playground/composables/nested'], {
    cwd: '/',
  }))
    .toMatchInlineSnapshot(`
      [
        {
          "glob": "/playground/composables/nested",
          "types": true,
        },
        {
          "glob": "/playground/composables/nested/*.{mts,cts,ts,tsx,mjs,cjs,js,jsx}",
          "types": true,
        },
      ]
    `)
  expect(normalizeScanDirs(['playground/composables/nested/*'], {
    cwd: '/',
    types: false,
  }))
    .toMatchInlineSnapshot(`
      [
        {
          "glob": "/playground/composables/nested/*",
          "types": false,
        },
        {
          "glob": "/playground/composables/nested/*.{mts,cts,ts,tsx,mjs,cjs,js,jsx}",
          "types": false,
        },
      ]
    `)
  expect(normalizeScanDirs(['playground/composables/nested/**'], {
    cwd: '/',
  }))
    .toMatchInlineSnapshot(`
      [
        {
          "glob": "/playground/composables/nested/**",
          "types": true,
        },
        {
          "glob": "/playground/composables/nested/**/*.{mts,cts,ts,tsx,mjs,cjs,js,jsx}",
          "types": true,
        },
      ]
    `)
})
