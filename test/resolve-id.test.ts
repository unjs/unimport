import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { join, resolve } from 'pathe'
import { describe, expect, it } from 'vitest'
import { createUnimport, resolveIdAbsolute } from '../src'

describe('resolve-id', () => {
  const input = `
let a = ref(0)
let b = computed(() => a.value)
const path = resolvePath()
  `

  it('inject', async () => {
    const calls: (string | undefined)[][] = []
    const ctx = createUnimport({
      presets: [
        'vue',
        'vue-router',
      ],
      async resolveId(id, parentId) {
        await Promise.resolve()
        calls.push([id, parentId])
        return `${id}?from=${parentId}`
      },
    })

    expect((await ctx.injectImports(input, 'a.vue')).code.toString())
      .toMatchInlineSnapshot(`
        "import { ref, computed } from 'vue?from=a.vue';

        let a = ref(0)
        let b = computed(() => a.value)
        const path = resolvePath()
          "
      `)

    expect(calls).toMatchInlineSnapshot(`
      [
        [
          "vue",
          "a.vue",
        ],
        [
          "vue",
          "a.vue",
        ],
      ]
    `)
  })

  it('resolveAbsolute', async () => {
    const cwd = process.cwd()
    const path = resolve(cwd, 'a.vue')
    const ctx = createUnimport({
      presets: [
        'vue',
        {
          from: 'pathe',
          imports: [['resolve', 'resolvePath']],
        },
      ],
      resolveId: resolveIdAbsolute,
    })

    const transformed = (await ctx.injectImports(input, path)).code.toString()
    expect(transformed).toContain('node_modules/vue')
    expect(transformed).toContain('node_modules/pathe')
  })

  it('resolveIdAbsolute resolves relative, extensionless and package specifiers', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'unimport-resolve-id-')))
    try {
      await mkdir(join(root, 'utils'), { recursive: true })
      await mkdir(join(root, 'node_modules/fixture-pkg'), { recursive: true })
      await writeFile(join(root, 'entry.ts'), '')
      await writeFile(join(root, 'helper.mjs'), '')
      await writeFile(join(root, 'utils/index.js'), '')
      await writeFile(join(root, 'node_modules/fixture-pkg/package.json'), JSON.stringify({ name: 'fixture-pkg', exports: './main.mjs' }))
      await writeFile(join(root, 'node_modules/fixture-pkg/main.mjs'), '')

      const parent = join(root, 'entry.ts')
      expect(resolveIdAbsolute('./helper.mjs', parent)).toBe(join(root, 'helper.mjs'))
      expect(resolveIdAbsolute('./helper', parent)).toBe(join(root, 'helper.mjs'))
      expect(resolveIdAbsolute('./utils', parent)).toBe(join(root, 'utils/index.js'))
      expect(resolveIdAbsolute('fixture-pkg', parent)).toBe(join(root, 'node_modules/fixture-pkg/main.mjs'))
      expect(() => resolveIdAbsolute('./missing', parent)).toThrow()
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('resolveIdAbsolute returns builtin and URL specifiers as they are', () => {
    expect(resolveIdAbsolute('node:fs')).toBe('node:fs')
    expect(resolveIdAbsolute('fs')).toBe('node:fs')
    expect(resolveIdAbsolute('data:text/javascript,1')).toBe('data:text/javascript,1')
    expect(resolveIdAbsolute('https://esm.sh/vue')).toBe('https://esm.sh/vue')
  })

  it.skipIf(process.platform === 'win32')('resolveIdAbsolute keeps existing absolute paths as they are', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'unimport-resolve-id-')))
    try {
      await writeFile(join(root, 'target.mjs'), '')
      await symlink(join(root, 'target.mjs'), join(root, 'linked.mjs'))
      expect(resolveIdAbsolute(join(root, 'linked.mjs'))).toBe(join(root, 'linked.mjs'))
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('exclude self', async () => {
    const calls: (string | undefined)[][] = []
    const ctx = createUnimport({
      presets: [{
        from: 'a.vue',
        imports: ['foo'],
      }],
    })

    expect((await ctx.injectImports('console.log(foo)', 'a.vue')).code.toString())
      .toMatchInlineSnapshot('"console.log(foo)"')

    expect((await ctx.injectImports('console.log(foo)', 'b.vue')).code.toString())
      .toMatchInlineSnapshot(`
        "import { foo } from 'a.vue';
        console.log(foo)"
      `)

    expect(calls).toMatchInlineSnapshot('[]')
  })
})
