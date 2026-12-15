import { describe, expect, it } from 'vitest'
import { createUnimport } from '../src'

describe('context', () => {
  it('should not re-export types', async () => {
    const unimport = createUnimport({
      imports: [
        { name: 'default', from: 'jquery', as: '$' },
        { name: 'foo', from: 'foo', as: 'disabled', disabled: true },
        { name: 'FOO', from: 'vue', type: true },
      ],
      presets: [
        {
          from: 'vue',
          imports: ['ref', 'reactive', 'computed', { name: 'Ref', type: true }],
        },
      ],
    })

    expect(await unimport.toExports()).toMatchInlineSnapshot(`
      "export { ref, reactive, computed } from 'vue';
      export { default as $ } from 'jquery';"
    `)
  })

  it('reads dynamic imports registered without awaiting', async () => {
    const unimport = createUnimport({
      imports: [{ name: 'foo', from: 'foo', as: 'foo' }],
    })

    await unimport.getImportMap()

    void unimport.modifyDynamicImports(imports => [
      ...imports,
      { name: 'bar', from: 'bar', as: 'bar' },
    ])

    const imports = await unimport.getImports()
    expect(imports.map(i => i.as)).toContain('bar')
    expect((await unimport.getImportMap()).has('bar')).toBe(true)
  })

  it('applies dynamic imports returned by an async callback', async () => {
    const unimport = createUnimport({
      imports: [{ name: 'foo', from: 'foo', as: 'foo' }],
    })

    await unimport.getImportMap()

    await unimport.modifyDynamicImports(async (imports) => {
      await Promise.resolve()
      return [...imports, { name: 'bar', from: 'bar', as: 'bar' }]
    })

    expect((await unimport.getImportMap()).has('bar')).toBe(true)
  })
})
