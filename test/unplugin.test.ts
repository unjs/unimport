import MagicString from 'magic-string'
import { describe, expect, it, vi } from 'vitest'
import Unimport from '../src/unplugin'

const id = '/src/a.ts'
const code = [
  'export function classify(n) {',
  '  const h = helper();',
  '  if (n > 10) return h.big;',
  '  if (n > 0) return h.small;',
  '  return h.zero;',
  '}',
  '',
].join('\n')

function createPlugin() {
  return Unimport.raw(
    {
      imports: [{ name: 'helper', from: 'my-lib' }],
    },
    { framework: 'vite', versions: {} },
  )
}

async function transform(input: string, fileId = id) {
  const hook = createPlugin().transform
  const handler = typeof hook === 'function' ? hook : hook!.handler
  return handler.call(
    {} as never,
    input,
    fileId,
  ) as Promise<{ code: string, map: { mappings: string, sources: string[] } } | undefined>
}

/**
 * Sourcemap `mappings` are grouped by generated line (`;`), then by segment
 * (`,`). A line-only map has one segment per line, all at column 0.
 */
function segmentsPerLine(mappings: string) {
  return mappings.split(';').map(line => (line === '' ? 0 : line.split(',').length))
}

describe('unplugin', () => {
  it('injects auto-imports and emits a column-accurate sourcemap', async () => {
    const result = await transform(code)

    expect(result?.code).toContain(`import { helper } from 'my-lib';`)
    expect(result?.map.sources).toEqual([id])
    // Bare generateMap() emits one mapping per line. V8 coverage then drops
    // the file and reports 100% (0/0). See https://github.com/unjs/unimport/issues/562
    expect(Math.max(...segmentsPerLine(result!.map.mappings))).toBeGreaterThan(1)
  })

  it('skips files that do not use auto-imports', async () => {
    expect(await transform('export const one = 1;\n')).toBeUndefined()
  })

  it('matches MagicString generateMap on pure prepend and falls back on non-prepend edits', async () => {
    const pureResult = await transform(code)
    const msPure = new MagicString(code)
    msPure.prepend(`import { helper } from 'my-lib';\n`)
    expect(pureResult?.map.mappings).toBe(msPure.generateMap({ hires: 'boundary', source: id }).mappings)

    const mergePlugin = Unimport.raw(
      {
        imports: [{ name: 'helper', from: 'my-lib' }],
        mergeExisting: true,
      },
      { framework: 'vite', versions: {} },
    )
    const hook = mergePlugin.transform
    const handler = typeof hook === 'function' ? hook : hook!.handler
    const existingInput = `import { other } from 'my-lib'\nexport const v = helper(other)\n`
    const mergedResult = await handler.call({} as never, existingInput, id) as { code: string, map: { mappings: string, sources: string[] } }
    expect(mergedResult.code).toBe(`import { helper, other } from 'my-lib'\nexport const v = helper(other)\n`)
    expect(mergedResult.map.sources).toEqual([id])
    expect(Math.max(...segmentsPerLine(mergedResult.map.mappings))).toBeGreaterThan(1)
  })

  it('uses fast prepend sourcemap parity and skips unchanged files with oxc parser and vue addons', async () => {
    const plugin = Unimport.raw(
      {
        parser: 'oxc',
        imports: [{ name: 'helper', from: 'my-lib' }],
        addons: {
          vueTemplate: true,
          vueDirectives: true,
        },
        virtualImports: ['#imports'],
      },
      { framework: 'vite', versions: {} },
    )
    const hook = plugin.transform
    const handler = typeof hook === 'function' ? hook : hook!.handler

    expect(await handler.call({} as never, 'export const one = 1;\n', id)).toBeUndefined()
    expect(await handler.call({} as never, 'export function f(helper: number) { return helper }\n', id)).toBeUndefined()

    const msPure = new MagicString(code)
    msPure.prepend(`import { helper } from 'my-lib';\n`)
    const expectedMappings = msPure.generateMap({ hires: 'boundary', source: id }).mappings
    const generateMapSpy = vi.spyOn(MagicString.prototype, 'generateMap')
    try {
      const pureResult = await handler.call({} as never, code, id) as { code: string, map: { mappings: string, sources: string[] } }
      expect(pureResult.code).toBe(msPure.toString())
      expect(pureResult.map.mappings).toBe(expectedMappings)
      expect(pureResult.map.sources).toEqual([id])
      expect(generateMapSpy).not.toHaveBeenCalled()
    }
    finally {
      generateMapSpy.mockRestore()
    }

    const virtualInput = `import { helper as h } from '#imports'\nexport const v = h()\n`
    const virtualResult = await handler.call({} as never, virtualInput, id) as { code: string, map: { mappings: string, sources: string[] } }
    expect(virtualResult.code).toBe(`import { helper as h } from 'my-lib';\n\nexport const v = h()\n`)
    expect(virtualResult.map.sources).toEqual([id])
  })
})
