import type { Import, UnimportOptions } from '../src'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, normalize, relative } from 'pathe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createUnimport } from '../src'
import { getNativeInject } from '../src/native-inject'
import Unimport from '../src/unplugin'

function nativeInjectFor(options: Partial<UnimportOptions>) {
  return getNativeInject(createUnimport(options).getInternalContext())
}

describe('getNativeInject', () => {
  it('stays internal to unplugin and is not exposed on createUnimport', () => {
    expect('getNativeInject' in createUnimport({})).toBe(false)
  })

  it('maps imports to `transform.inject` entries', async () => {
    const native = await nativeInjectFor({
      imports: [
        { name: 'ref', from: 'vue' },
        { name: 'default', as: 'dayjs', from: 'dayjs' },
        { name: '*', as: 'path', from: 'pathe' },
        { name: '=', as: 'browser', from: 'webextension-polyfill' },
        { name: 'useFoo', as: 'useBar', from: '~/foo' },
        { name: 'Ref', from: 'vue', type: true },
        { name: 'data', from: './data.json', with: { type: 'json' } },
        { name: 'off', from: 'off', disabled: true },
      ],
    })
    expect(native?.inject).toEqual({
      ref: ['vue', 'ref'],
      dayjs: 'dayjs',
      path: ['pathe', '*'],
      browser: 'webextension-polyfill',
      useBar: ['~/foo', 'useFoo'],
    })
    expect(native?.transformFilter?.test('const x = data')).toBe(true)
    expect(native?.transformFilter?.test('const x = { ...data }')).toBe(true)
    expect(native?.transformFilter?.test('const x = obj.data')).toBe(false)
    expect(native?.transformFilter?.test('const x = database')).toBe(false)
  })

  it('keeps `__proto__` as an own entry', async () => {
    const native = await nativeInjectFor({ imports: [{ name: 'x', as: '__proto__', from: 'x' }] })
    expect(Object.entries(native!.inject)).toEqual([['__proto__', ['x', 'x']]])
  })

  it('sends escaped identifiers to the JS transform when imports have `with`', async () => {
    const native = await nativeInjectFor({
      imports: [{ name: 'data', from: './data.json', with: { type: 'json' } }],
    })
    expect(native?.transformFilter?.test('export const result = \\u0064ata')).toBe(true)
  })

  it('leaves no transform filter when every import can be injected', async () => {
    const native = await nativeInjectFor({ imports: [{ name: 'ref', from: 'vue' }] })
    expect(native?.transformFilter).toBeUndefined()
  })

  it('keeps virtual imports, templates and directives on the JS transform', async () => {
    const native = await nativeInjectFor({
      imports: [{ name: 'ref', from: 'vue' }],
      virtualImports: ['#imports'],
      addons: { vueTemplate: true, vueDirectives: true },
    })

    const filter = native!.transformFilter!
    expect(filter.test(`import { ref } from '#imports'`)).toBe(true)
    expect(filter.test('return _ctx.ref')).toBe(true)
    expect(filter.test('import { resolveDirective as _resolveDirective } from "vue"')).toBe(true)
    expect(filter.test('const a = ref(1)')).toBe(false)
  })

  it('returns undefined when every module needs the JS transform', async () => {
    const imports: Import[] = [{ name: 'ref', from: 'vue' }]
    expect(await nativeInjectFor({ imports, resolveId: id => id })).toBeUndefined()
    expect(await nativeInjectFor({ imports, collectMeta: true })).toBeUndefined()
    expect(await nativeInjectFor({ imports, addons: [{ transform: s => s }] })).toBeUndefined()
    expect(await nativeInjectFor({ imports, addons: [{ matchImports: () => {} }] })).toBeUndefined()
  })
})

describe('unplugin nativeInject with Rolldown', () => {
  let dir: string

  beforeAll(async () => {
    // inside the project, so the relative `exclude` glob below has no `..`
    dir = normalize(await mkdtemp(join(__dirname, '.tmp-native-inject-')))
    const files: Record<string, string> = {
      'utils.ts': `export function helper() { return 'helper' }\nexport default function greet() { return 'hi' }\n`,
      'ns.ts': `export const value = 1\n`,
      'main.ts': [
        '// @unimport-debug',
        `import { other } from './other'`,
        `import dep from 'dep'`,
        `import { skipped } from './skipped'`,
        `import legacyCjs from './legacy.cjs'`,
        `import legacyJs from './legacy.js'`,
        `import commentedCjs from './commented-cjs.js'`,
        'export default [helper(), greet(), ns.value, other(), dep(), skipped(), legacyCjs(), legacyJs(), commentedCjs()]',
      ].join('\n'),
      'other.ts': [
        '// @unimport-debug',
        `import { helper } from '#imports'`,
        'export const other = () => helper()',
      ].join('\n'),
      'skipped.ts': 'export const skipped = () => typeof helper\n',
      // `injectPlugin` skips `.cjs`
      'legacy.cjs': '// @unimport-debug\nmodule.exports = () => helper()\n',
      // CommonJS gets `require`, so `nsAll` is the namespace, not a default import that `ns.ts` doesn't have
      'legacy.js': '// @unimport-debug\nmodule.exports = () => nsAll.value\n',
      // comment directly preceding `module.exports` must still be detected as CJS
      'commented-cjs.js': '// @unimport-debug\n/* header */module.exports = () => nsAll.value\n',
      'scanned/auto.ts': 'export function fromDir() { return "dir" }\n',
      'node_modules/dep/package.json': JSON.stringify({ name: 'dep', type: 'module', main: 'index.js' }),
      'node_modules/dep/index.js': '// @unimport-debug\nexport default () => typeof helper\n',
    }
    for (const [file, content] of Object.entries(files)) {
      await mkdir(join(dir, file, '..'), { recursive: true })
      await writeFile(join(dir, file), content)
    }
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function build(
    nativeInject: boolean,
    opts: { autoImport?: boolean, include?: (string | RegExp)[], exclude?: (string | RegExp)[] } = {},
  ) {
    const { rolldown } = await import('rolldown')
    const logs: string[] = []
    const bundle = await rolldown({
      cwd: dir,
      input: join(dir, 'main.ts'),
      plugins: [Unimport.rolldown({
        nativeInject,
        autoImport: opts.autoImport ?? true,
        // relative to `process.cwd()`, like `createFilter`, not to Rolldown's `cwd`
        include: opts.include ?? [/\.c?[jt]s$/],
        exclude: opts.exclude ?? [/[\\/]node_modules[\\/]/, relative(process.cwd(), join(dir, 'skipped.ts'))],
        virtualImports: ['#imports'],
        imports: [
          { name: 'helper', from: join(dir, 'utils.ts') },
          { name: 'default', as: 'greet', from: join(dir, 'utils.ts') },
          { name: '*', as: 'ns', from: join(dir, 'ns.ts') },
          { name: '=', as: 'nsAll', from: join(dir, 'ns.ts') },
        ],
        debugLog: msg => logs.push(msg.replaceAll('\\', '/').replace(dir, '<dir>')),
      })],
    })
    const { output } = await bundle.generate({ format: 'esm' })
    await bundle.close()
    const mod = await import(`data:text/javascript,${encodeURIComponent(output[0].code)}`)
    return { result: mod.default, logs }
  }

  it('injects through Rolldown and runs the JS transform only where needed', async () => {
    const native = await build(true)
    expect(native.result).toEqual(['helper', 'hi', 1, 'helper', 'undefined', 'undefined', 'helper', 1, 1])
    expect(native.logs.sort()).toEqual([
      '[unimport] 1 imports detected in "<dir>/commented-cjs.js": =',
      '[unimport] 1 imports detected in "<dir>/legacy.cjs": helper',
      '[unimport] 1 imports detected in "<dir>/legacy.js": =',
      '[unimport] 1 imports detected in "<dir>/other.ts": helper',
    ])
  })

  it('preserves picomatch extglob semantics in `include` and `exclude`', async () => {
    const native = await build(true, {
      include: ['**/*.@(ts|js|cjs)'],
      exclude: ['**/node_modules/**', '**/skipped.@(ts|js)'],
    })
    expect(native.result).toEqual(['helper', 'hi', 1, 'helper', 'undefined', 'undefined', 'helper', 1, 1])
    expect(native.logs.sort()).toEqual([
      '[unimport] 1 imports detected in "<dir>/commented-cjs.js": =',
      '[unimport] 1 imports detected in "<dir>/legacy.cjs": helper',
      '[unimport] 1 imports detected in "<dir>/legacy.js": =',
      '[unimport] 1 imports detected in "<dir>/other.ts": helper',
    ])
  })

  it('scans `dirs` only once across `options` and `buildStart`', async () => {
    const { rolldown } = await import('rolldown')
    let scanCalls = 0
    const bundle = await rolldown({
      cwd: dir,
      input: join(dir, 'utils.ts'),
      plugins: [Unimport.rolldown({
        nativeInject: true,
        dirs: [join(dir, 'scanned')],
        dirsScanOptions: {
          fileFilter: () => {
            scanCalls++
            return true
          },
        },
      })],
    })
    await bundle.generate({ format: 'esm' })
    await bundle.close()
    expect(scanCalls).toBe(1)
  })

  it('leaves auto-imports out with `autoImport: false`', async () => {
    await expect(build(true, { autoImport: false })).rejects.toThrow('helper is not defined')
  })

  it('gives the same result as the JS transform', async () => {
    const js = await build(false)
    expect(js.result).toEqual(['helper', 'hi', 1, 'helper', 'undefined', 'undefined', 'helper', 1, 1])
    expect(js.logs).toHaveLength(5)
  })
})
