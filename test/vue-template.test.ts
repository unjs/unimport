import { describe, expect, it, vi } from 'vitest'
import { compileTemplate } from 'vue/compiler-sfc'
import { createUnimport, vueTemplateAddon } from '../src'
import { functionWrapAddon } from './share'

const result = compileTemplate({
  id: 'template.vue',
  filename: 'template.vue',
  source: `
    <div>{{ foo }}</div>
    <div>{{ foo + 1 }}</div>
    <div v-if="foo"></div>
    <div v-if="foo === 1"></div>
    <div @click="foo"></div>
  `,
  compilerOptions: {
    hoistStatic: false,
  },
})

describe('vue-template', () => {
  const ctx = createUnimport({
    imports: [
      { name: 'foo', from: 'foo', as: 'foo' },
    ],
    addons: {
      vueTemplate: true,
    },
  })

  it('inject', async () => {
    expect(result.code).toMatchInlineSnapshot(`
      "import { toDisplayString as _toDisplayString, createElementVNode as _createElementVNode, openBlock as _openBlock, createElementBlock as _createElementBlock, createCommentVNode as _createCommentVNode, Fragment as _Fragment } from "vue"

      export function render(_ctx, _cache) {
        return (_openBlock(), _createElementBlock(_Fragment, null, [
          _createElementVNode("div", null, _toDisplayString(_ctx.foo), 1 /* TEXT */),
          _createElementVNode("div", null, _toDisplayString(_ctx.foo + 1), 1 /* TEXT */),
          (_ctx.foo)
            ? (_openBlock(), _createElementBlock("div", { key: 0 }))
            : _createCommentVNode("v-if", true),
          (_ctx.foo === 1)
            ? (_openBlock(), _createElementBlock("div", { key: 1 }))
            : _createCommentVNode("v-if", true),
          _createElementVNode("div", {
            onClick: _cache[0] || (_cache[0] = (...args) => (_ctx.foo && _ctx.foo(...args)))
          })
        ], 64 /* STABLE_FRAGMENT */))
      }"
    `)
    expect((await ctx.injectImports(result.code, 'a.vue')).code.toString()).toMatchInlineSnapshot(`
      "import { foo as __unimport_foo } from 'foo';
      import { unref as __unimport_unref_ } from 'vue';import { toDisplayString as _toDisplayString, createElementVNode as _createElementVNode, openBlock as _openBlock, createElementBlock as _createElementBlock, createCommentVNode as _createCommentVNode, Fragment as _Fragment } from "vue"

      export function render(_ctx, _cache) {
        return (_openBlock(), _createElementBlock(_Fragment, null, [
          _createElementVNode("div", null, _toDisplayString(("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo))), 1 /* TEXT */),
          _createElementVNode("div", null, _toDisplayString(("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)) + 1), 1 /* TEXT */),
          (("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)))
            ? (_openBlock(), _createElementBlock("div", { key: 0 }))
            : _createCommentVNode("v-if", true),
          (("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)) === 1)
            ? (_openBlock(), _createElementBlock("div", { key: 1 }))
            : _createCommentVNode("v-if", true),
          _createElementVNode("div", {
            onClick: _cache[0] || (_cache[0] = (...args) => (("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)) && ("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo))(...args)))
          })
        ], 64 /* STABLE_FRAGMENT */))
      }"
    `)
  })

  it('dts', async () => {
    expect(await ctx.generateTypeDeclarations()).toMatchInlineSnapshot(`
      "export {}
      declare global {
        const foo: typeof import('foo').foo
      }
      // for vue template auto import
      import { UnwrapRef } from 'vue'
      declare module 'vue' {
        interface ComponentCustomProperties {
          readonly foo: UnwrapRef<typeof import('foo')['foo']>
        }
      }"
    `)
  })

  it('dts with groupBySource', async () => {
    const groupedCtx = createUnimport({
      imports: [
        { name: 'ref2', from: 'vue', as: 'ref2' },
        { name: 'ref', from: 'vue', as: 'ref' },
        { name: 'computed', from: 'vue', as: 'computed' },
        { name: 'Ref', from: 'vue', as: 'Ref', type: true },
        { name: 'foo', from: 'foo', as: 'foo' },
        { name: '*', from: 'three', as: 'THREE' },
        { name: 'hidden', from: 'disabled-pkg', as: 'hidden', dtsDisabled: true },
      ],
      addons: {
        vueTemplate: true,
      },
    })

    const defaultDts = await groupedCtx.generateTypeDeclarations()
    expect(await groupedCtx.generateTypeDeclarations({ groupBySource: false })).toBe(defaultDts)

    expect(await groupedCtx.generateTypeDeclarations({ groupBySource: true })).toMatchInlineSnapshot(`
      "export {}
      declare global {
        // foo
        const foo: typeof import('foo').foo

        // three
        const THREE: typeof import('three')

        // vue
        const computed: typeof import('vue').computed
        const ref: typeof import('vue').ref
        const ref2: typeof import('vue').ref2
      }
      // for type re-export
      declare global {
        // @ts-ignore
        export type { Ref } from 'vue'
        // @ts-ignore
        import('vue')
      }
      // for vue template auto import
      import { UnwrapRef } from 'vue'
      declare module 'vue' {
        interface ComponentCustomProperties {
          // foo
          readonly foo: UnwrapRef<typeof import('foo')['foo']>

          // three
          readonly THREE: UnwrapRef<typeof import('three')>

          // vue
          readonly computed: UnwrapRef<typeof import('vue')['computed']>
          readonly ref: UnwrapRef<typeof import('vue')['ref']>
          readonly ref2: UnwrapRef<typeof import('vue')['ref2']>
        }
      }"
    `)
  })

  it('dts with groupBySource and resolvePath', async () => {
    const groupedCtx = createUnimport({
      imports: [
        { name: 'useB', from: '/project/src/composables/b.ts', as: 'useB' },
        { name: 'useA', from: '/project/src/composables/a.ts', as: 'useA' },
        { name: 'ref', from: 'vue', as: 'ref' },
      ],
      addons: {
        vueTemplate: true,
      },
    })

    const dts = await groupedCtx.generateTypeDeclarations({
      groupBySource: true,
      resolvePath: i => i.from.startsWith('/project/src/')
        ? i.from.replace('/project/src/', './').replace(/\.ts$/, '')
        : undefined,
    })

    expect(dts).toMatchInlineSnapshot(`
      "export {}
      declare global {
        // ./composables/a
        const useA: typeof import('./composables/a').useA

        // ./composables/b
        const useB: typeof import('./composables/b').useB

        // vue
        const ref: typeof import('vue').ref
      }
      // for vue template auto import
      import { UnwrapRef } from 'vue'
      declare module 'vue' {
        interface ComponentCustomProperties {
          // ./composables/a
          readonly useA: UnwrapRef<typeof import('./composables/a')['useA']>

          // ./composables/b
          readonly useB: UnwrapRef<typeof import('./composables/b')['useB']>

          // vue
          readonly ref: UnwrapRef<typeof import('vue')['ref']>
        }
      }"
    `)
  })

  it('skip non-targets', async () => {
    const input = 'ctx.multiplier'
    expect((await ctx.injectImports(input, 'a.vue')).code.toString())
      .toEqual(input)
  })

  it('skip type-only entries', async () => {
    const ctx = createUnimport({
      imports: [
        { name: 'Tab', from: 'tab', as: 'Tab', type: true },
        { name: 'Tab', from: 'tab', as: 'Tab' },
        { name: 'Size', from: 'size', as: 'Size', type: true },
      ],
      addons: {
        vueTemplate: true,
      },
    })
    const input = 'const _sfc_render = (_ctx) => [_ctx.Tab.Details, _ctx.Size]'

    expect((await ctx.injectImports(input, 'a.vue')).code.toString()).toMatchInlineSnapshot(`
      "import { Tab as __unimport_Tab } from 'tab';
      import { unref as __unimport_unref_ } from 'vue';const _sfc_render = (_ctx) => [("Tab" in _ctx ? _ctx.Tab : __unimport_unref_(__unimport_Tab)).Details, _ctx.Size]"
    `)
  })

  it('without addon hooks', async () => {
    const ctx = createUnimport({
      imports: [
        { name: 'foo', from: 'vue', as: 'foo' },
      ],
      addons: [
        vueTemplateAddon(),
        functionWrapAddon(),
      ],
    })

    expect((await ctx.injectImports(result.code, 'a.vue')).code.toString()).toMatchInlineSnapshot(`
      "import { foo as _$___unimport_foo, unref as _$___unimport_unref_ } from 'vue';
      import { __helper } from "helper"
      const __unimport_foo = __helper(_$___unimport_foo)
      const __unimport_unref_ = __helper(_$___unimport_unref_)
      import { toDisplayString as _toDisplayString, createElementVNode as _createElementVNode, openBlock as _openBlock, createElementBlock as _createElementBlock, createCommentVNode as _createCommentVNode, Fragment as _Fragment } from "vue"

      export function render(_ctx, _cache) {
        return (_openBlock(), _createElementBlock(_Fragment, null, [
          _createElementVNode("div", null, _toDisplayString(("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo))), 1 /* TEXT */),
          _createElementVNode("div", null, _toDisplayString(("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)) + 1), 1 /* TEXT */),
          (("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)))
            ? (_openBlock(), _createElementBlock("div", { key: 0 }))
            : _createCommentVNode("v-if", true),
          (("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)) === 1)
            ? (_openBlock(), _createElementBlock("div", { key: 1 }))
            : _createCommentVNode("v-if", true),
          _createElementVNode("div", {
            onClick: _cache[0] || (_cache[0] = (...args) => (("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)) && ("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo))(...args)))
          })
        ], 64 /* STABLE_FRAGMENT */))
      }"
    `)
  })

  it('returns early when `_ctx.` has no regex matches', async () => {
    const localCtx = createUnimport({
      imports: [{ name: 'foo', from: 'foo', as: 'foo' }],
      addons: { vueTemplate: true },
    })
    const getImportsSpy = vi.spyOn(localCtx.getInternalContext(), 'getImports')

    const input = 'const x = my_ctx.foo; const y = "_ctx."'
    const res = await localCtx.injectImports(input, 'a.vue', { autoImport: false })

    expect(res.code).toBe(input)
    expect(getImportsSpy).not.toHaveBeenCalled()
  })

  it('dedupes multiple and duplicate `_ctx` references while preserving first-match semantics', async () => {
    const localCtx = createUnimport({
      imports: [
        { name: 'foo', from: 'foo', as: 'foo' },
        { name: 'bar', from: 'bar', as: 'bar' },
      ],
      addons: [
        vueTemplateAddon(),
        {
          extendImports(imports) {
            return [
              ...imports,
              { name: 'dup', from: 'first', as: 'dup' },
              { name: 'dup', from: 'second', as: 'dup' },
            ]
          },
        },
      ],
    })

    const input = 'const render = (_ctx) => [_ctx.foo, _ctx.dup, _ctx.bar, _ctx.foo, _ctx.unknown, _ctx.dup]'
    const res = await localCtx.injectImports(input, 'a.vue', { autoImport: false })

    expect(res.code).toBe(
      `import { foo as __unimport_foo } from 'foo';\n`
      + `import { dup as __unimport_dup } from 'first';\n`
      + `import { bar as __unimport_bar } from 'bar';\n`
      + `import { unref as __unimport_unref_ } from 'vue';`
      + `const render = (_ctx) => [`
      + `("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)), `
      + `("dup" in _ctx ? _ctx.dup : __unimport_unref_(__unimport_dup)), `
      + `("bar" in _ctx ? _ctx.bar : __unimport_unref_(__unimport_bar)), `
      + `("foo" in _ctx ? _ctx.foo : __unimport_unref_(__unimport_foo)), `
      + `_ctx.unknown, `
      + `("dup" in _ctx ? _ctx.dup : __unimport_unref_(__unimport_dup))]`,
    )
  })

  it('invalidates cached import maps and declarations when dynamic imports change', async () => {
    const localCtx = createUnimport({
      imports: [
        { name: 'foo', from: 'foo', as: 'foo' },
      ],
      addons: { vueTemplate: true },
    })

    const input = 'const render = (_ctx) => [_ctx.foo, _ctx.bar]'
    const before = await localCtx.injectImports(input, 'a.vue', { autoImport: false })
    expect(before.code).toContain('__unimport_foo')
    expect(before.code).not.toContain('__unimport_bar')
    expect(await localCtx.generateTypeDeclarations()).not.toContain('readonly bar:')

    await localCtx.modifyDynamicImports(imports => [
      ...imports,
      { name: 'bar', from: 'bar', as: 'bar' },
    ])

    const after = await localCtx.injectImports(input, 'a.vue', { autoImport: false })
    expect(after.code).toContain('__unimport_foo')
    expect(after.code).toContain('__unimport_bar')
    expect(await localCtx.generateTypeDeclarations()).toContain('readonly bar:')
  })

  it('picks up dynamic imports registered without awaiting', async () => {
    const localCtx = createUnimport({
      imports: [
        { name: 'foo', from: 'foo', as: 'foo' },
      ],
      addons: { vueTemplate: true },
    })

    const input = 'const render = (_ctx) => [_ctx.foo, _ctx.bar]'
    await localCtx.getImportMap()

    void localCtx.modifyDynamicImports(imports => [
      ...imports,
      { name: 'bar', from: 'bar', as: 'bar' },
    ])

    const result = await localCtx.injectImports(input, 'a.vue', { autoImport: false })
    expect(result.code).toContain('__unimport_bar')
  })
})
