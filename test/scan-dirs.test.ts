import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'pathe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createUnimport, dedupeDtsExports, normalizeScanDirs, scanDirExports, stringifyImports } from '../src'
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
