import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'pathe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dedupeDtsExports, normalizeScanDirs, scanDirExports, stringifyImports } from '../src'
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

    const exports2 = await scanDirExports([dir, { glob: barDir, types: true }], { types: false })

    expect(exports2.some(i => i.name === 'CustomType2')).toEqual(true)
    expect(exports2.some(i => i.name === 'CustomType3')).toEqual(false)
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
