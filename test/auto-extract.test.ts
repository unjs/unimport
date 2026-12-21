import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolvePreset } from '../src/preset'

describe('auto-extract', () => {
  it('h3', async () => {
    const result1 = await resolvePreset({
      package: 'h3',
      cache: false,
      ignore: ['isStream', /^[A-Z]/, /^[a-z]*$/, r => r.length > 8],
    })

    const result2 = await resolvePreset({
      package: 'h3',
      ignore: ['isStream', /^[A-Z]/, /^[a-z]*$/, r => r.length > 8],
    })

    expect(result1).toEqual(result2)
    expect(
      result1.slice(0, 5),
    ).toMatchInlineSnapshot(`
      [
        {
          "from": "h3",
          "name": "appendCorsHeaders",
        },
        {
          "from": "h3",
          "name": "appendCorsPreflightHeaders",
        },
        {
          "from": "h3",
          "name": "appendHeader",
        },
        {
          "from": "h3",
          "name": "appendHeaders",
        },
        {
          "from": "h3",
          "name": "appendResponseHeader",
        },
      ]
    `)
  })

  it('extracts exports from untranspiled TypeScript packages with extensionless re-exports', async () => {
    const root = await mkdtemp(join(tmpdir(), 'unimport-auto-extract-ts-'))
    const pkgDir = join(root, 'node_modules/ts-fixture-pkg')
    try {
      await mkdir(pkgDir, { recursive: true })
      await writeFile(join(pkgDir, 'package.json'), JSON.stringify({
        name: 'ts-fixture-pkg',
        version: '1.0.0',
        main: './index.ts',
      }))
      await writeFile(join(pkgDir, 'index.ts'), `
export * from './sub'

export function function1<A, B = string>(a: A, b: B) {
  return [a, b]
}
`)
      await writeFile(join(pkgDir, 'sub.ts'), `
export function function2<C, D>(c: C, d: D) {
  return [c, d]
}

export function function3<E>(e: E, f: E) {
  return [e, f]
}

type F = number

export function function4(g: F, h: F) {
  return [g, h]
}
`)

      const result = await resolvePreset({
        package: 'ts-fixture-pkg',
        url: root,
        cache: false,
      })

      expect(result).toEqual([
        { from: 'ts-fixture-pkg', name: 'function1' },
        { from: 'ts-fixture-pkg', name: 'function2' },
        { from: 'ts-fixture-pkg', name: 'function3' },
        { from: 'ts-fixture-pkg', name: 'function4' },
      ])
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('extracts only the names a package exports', async () => {
    const root = await mkdtemp(join(tmpdir(), 'unimport-auto-extract-names-'))
    const pkgDir = join(root, 'node_modules/names-fixture-pkg')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await mkdir(pkgDir, { recursive: true })
      await writeFile(join(pkgDir, 'package.json'), JSON.stringify({
        name: 'names-fixture-pkg',
        version: '1.0.0',
        type: 'module',
        exports: './index.js',
      }))
      await writeFile(join(pkgDir, 'index.js'), [
        `export * as ns from './ns.js'`,
        `export * from './shared.js'`,
        `export * from './more.js'`,
        `export default class Widget {}`,
        `export const { a, b: renamed } = {}`,
        `export function parse(C,g="@"){if(!E)return init.then(()=>parse(C,g))}`,
        `/* export const commented = 1 */`,
        `const s = 'export const inString = 1'`,
      ].join('\n'))
      await writeFile(join(pkgDir, 'ns.js'), `export const nsOnly = 1\n`)
      await writeFile(join(pkgDir, 'shared.js'), `export const shared = 1\n`)
      await writeFile(join(pkgDir, 'more.js'), `export * from './shared'\nexport const more = 1\n`)

      const result = await resolvePreset({
        package: 'names-fixture-pkg',
        url: root,
        cache: false,
      })

      expect(result.map(i => i.name).sort()).toEqual(['a', 'default', 'more', 'ns', 'parse', 'renamed', 'shared'])
      expect(warn).not.toHaveBeenCalled()
    }
    finally {
      warn.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('caches extracted names by package version', async () => {
    const cacheRoot = join(tmpdir(), 'unimport')
    const createdCacheRoot = !existsSync(cacheRoot)
    await mkdir(cacheRoot, { recursive: true })
    const root = await mkdtemp(join(tmpdir(), 'unimport-auto-extract-cache-'))
    const name = `cache-fixture-${basename(root)}`
    const pkgDir = join(root, 'node_modules', name)
    const cacheDir = join(cacheRoot, `${name}@1.2.3`)
    try {
      await mkdir(join(pkgDir, 'dist/esm'), { recursive: true })
      await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name, version: '1.2.3', main: './dist/esm/index.mjs' }))
      // Subdirectory marker package.json without version/name (common in dual ESM/CJS packages)
      await writeFile(join(pkgDir, 'dist/esm/package.json'), JSON.stringify({ type: 'module' }))
      await writeFile(join(pkgDir, 'dist/esm/index.mjs'), 'export const first = 1\n')

      vi.resetModules()
      const { resolvePreset } = await import('../src/preset')
      expect(await resolvePreset({ package: name, url: root })).toEqual([{ from: name, name: 'first' }])
      expect(existsSync(join(cacheDir, 'exports.json'))).toBe(true)

      await writeFile(join(pkgDir, 'dist/esm/index.mjs'), 'export const second = 1\n')
      expect(await resolvePreset({ package: name, url: root })).toEqual([{ from: name, name: 'first' }])
      expect(await resolvePreset({ package: name, url: root, cache: false })).toEqual([{ from: name, name: 'second' }])
    }
    finally {
      await rm(root, { recursive: true, force: true })
      await rm(createdCacheRoot ? cacheRoot : cacheDir, { recursive: true, force: true })
    }
  })
})
