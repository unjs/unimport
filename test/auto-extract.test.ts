import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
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
})
