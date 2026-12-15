import { describe, expect, it } from 'vitest'
import { resolveBuiltinPresets, resolvePreset } from '../src/preset'
import { defineUnimportPreset } from '../src/utils'

describe('preset', () => {
  it('resolve', async () => {
    expect(
      await resolvePreset(defineUnimportPreset({
        from: 'vue',
        imports: [
          'ref',
          'reactive',
          // alias
          ['ref', 'ref2'],
          ['computed'],
          // full options
          {
            name: 'toRefs',
            from: 'vue-alias',
          },
          // nested preset
          {
            from: 'vue-nested',
            imports: [
              'toRef',
            ],
            disabled: true,
          },
        ],
      })),
    ).toMatchInlineSnapshot(`
      [
        {
          "as": "ref",
          "from": "vue",
          "name": "ref",
        },
        {
          "as": "reactive",
          "from": "vue",
          "name": "reactive",
        },
        {
          "as": "ref2",
          "from": "vue",
          "name": "ref",
        },
        {
          "as": "computed",
          "from": "vue",
          "name": "computed",
        },
        {
          "from": "vue-alias",
          "name": "toRefs",
        },
        {
          "as": "toRef",
          "disabled": true,
          "from": "vue-nested",
          "name": "toRef",
        },
      ]
    `)
  })

  it('built-in presets', async () => {
    expect(
      await resolveBuiltinPresets([
        'vue-router',
      ]),
    ).toMatchInlineSnapshot(`
      [
        {
          "as": "useRouter",
          "from": "vue-router",
          "name": "useRouter",
        },
        {
          "as": "useRoute",
          "from": "vue-router",
          "name": "useRoute",
        },
        {
          "as": "useLink",
          "from": "vue-router",
          "name": "useLink",
        },
        {
          "as": "onBeforeRouteLeave",
          "from": "vue-router",
          "name": "onBeforeRouteLeave",
        },
        {
          "as": "onBeforeRouteUpdate",
          "from": "vue-router",
          "name": "onBeforeRouteUpdate",
        },
      ]
    `)
  })

  it('resolve with meta', async () => {
    expect(
      await resolvePreset(defineUnimportPreset({
        from: 'vue',
        imports: [
          'ref',
          {
            name: 'toRefs',
            from: 'vue-alias',
            meta: {
              docsUrl: 'https://vuejs.org/api/reactivity-utilities.html#torefs',
            },
          },
        ],
        meta: {
          docsUrl: 'https://vuejs.org',
        },
      })),
    ).toMatchInlineSnapshot(`
      [
        {
          "as": "ref",
          "from": "vue",
          "meta": {
            "docsUrl": "https://vuejs.org",
          },
          "name": "ref",
        },
        {
          "from": "vue-alias",
          "meta": {
            "docsUrl": "https://vuejs.org/api/reactivity-utilities.html#torefs",
          },
          "name": "toRefs",
        },
      ]
    `)
  })

  it('solid v1 and v2 built-in presets', async () => {
    const solidV1 = await resolveBuiltinPresets(['solid-js', 'solid-app-router'])
    expect(solidV1).toContainEqual({ as: 'createSignal', from: 'solid-js', name: 'createSignal' })
    expect(solidV1).toContainEqual({ as: 'createStore', from: 'solid-js/store', name: 'createStore' })
    expect(solidV1).toContainEqual({ as: 'Dynamic', from: 'solid-js/web', name: 'Dynamic' })
    expect(solidV1).toContainEqual({ as: 'useNavigate', from: 'solid-app-router', name: 'useNavigate' })

    const solidV2 = await resolveBuiltinPresets(['solid-js/v2'])
    expect(solidV2).toContainEqual({ as: 'createSignal', from: 'solid-js', name: 'createSignal' })
    expect(solidV2).toContainEqual({ as: 'createStore', from: 'solid-js', name: 'createStore' })
    expect(solidV2).toContainEqual({ as: 'createOptimistic', from: 'solid-js', name: 'createOptimistic' })
    expect(solidV2).toContainEqual({ from: 'solid-js', name: 'Component', type: true })

    const solidWeb = await resolveBuiltinPresets(['@solidjs/web'])
    expect(solidWeb).toContainEqual({ as: 'Dynamic', from: '@solidjs/web', name: 'Dynamic' })
    expect(solidWeb).toContainEqual({ as: 'Portal', from: '@solidjs/web', name: 'Portal' })
    expect(solidWeb).toContainEqual({ as: 'useHead', from: '@solidjs/web', name: 'useHead' })
    expect(solidWeb).toContainEqual({ from: '@solidjs/web', name: 'JSX', type: true })

    const solidRouter = await resolveBuiltinPresets(['@solidjs/router'])
    expect(solidRouter).toContainEqual({ as: 'useNavigate', from: '@solidjs/router', name: 'useNavigate' })
    expect(solidRouter).toContainEqual({ as: 'query', from: '@solidjs/router', name: 'query' })
    expect(solidRouter).toContainEqual({ from: '@solidjs/router', name: 'RouteDefinition', type: true })
    expect(solidRouter.some(i => i.name === 'createRouter')).toBe(false)

    const solidMeta = await resolveBuiltinPresets(['@solidjs/meta'])
    expect(solidMeta).toContainEqual({ as: 'Title', from: '@solidjs/meta', name: 'Title' })
    expect(solidMeta).toContainEqual({ as: 'Meta', from: '@solidjs/meta', name: 'Meta' })
  })
})
