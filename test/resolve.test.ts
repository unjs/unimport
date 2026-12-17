import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { join } from 'pathe'
import { describe, expect, it } from 'vitest'
import { importModule, resolveModule } from '../src/resolve'

describe('resolveModule', () => {
  it('resolves installed packages from the current working directory', () => {
    expect(resolveModule('magic-string')).toMatch(/[\\/]magic-string[\\/]/)
  })

  it('returns undefined for missing packages', () => {
    expect(resolveModule('unimport-missing-package')).toBeUndefined()
    expect(resolveModule('./missing-file.mjs')).toBeUndefined()
  })

  it('resolves from the given directories in order', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'unimport-resolve-')))
    try {
      const pkgDir = join(root, 'node_modules/fixture-pkg')
      await mkdir(pkgDir, { recursive: true })
      await writeFile(join(pkgDir, 'package.json'), JSON.stringify({
        name: 'fixture-pkg',
        exports: { '.': './index.mjs', './sub': './sub.mjs' },
      }))
      await writeFile(join(pkgDir, 'index.mjs'), 'export const value = 1\n')
      await writeFile(join(pkgDir, 'sub.mjs'), 'export const sub = 2\n')

      expect(resolveModule('fixture-pkg')).toBeUndefined()
      expect(resolveModule('fixture-pkg', root)).toBe(join(pkgDir, 'index.mjs'))
      expect(resolveModule('fixture-pkg/sub', pathToFileURL(`${root}/`).href)).toBe(join(pkgDir, 'sub.mjs'))
      expect(resolveModule('fixture-pkg', [tmpdir(), root])).toBe(join(pkgDir, 'index.mjs'))

      const mod = await importModule<{ value: number }>(resolveModule('fixture-pkg', root)!)
      expect(mod.value).toBe(1)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
