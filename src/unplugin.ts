import type { RolldownPlugin, UnpluginOptions } from 'unplugin'
import type { FilterPattern } from 'unplugin-utils'
import type { UnimportOptions } from './types'

import { promises as fs } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { importModule, resolveModule } from 'local-pkg'
import MagicString from 'magic-string'
import { detectSyntax } from 'mlly'
import { isAbsolute, join, resolve } from 'pathe'
import { createUnplugin } from 'unplugin'
import { createFilter } from 'unplugin-utils'
import { createUnimport } from './context'
import { stripCommentsAndStrings } from './regexp'

export interface UnimportPluginOptions extends UnimportOptions {
  include: FilterPattern
  exclude: FilterPattern
  dts: boolean | string
  /**
   * Enable implicit auto import.
   * Generate global TypeScript definitions.
   *
   * @default true
   */
  autoImport?: boolean
  /**
   * Let Rolldown add the auto-imports with its builtin `injectPlugin`, so most modules skip the JS transform.
   * Needs Rolldown 1.3.4 or later.
   * Only applies to Rolldown builds and to `vite build` on Rolldown. `vite` dev and watch mode keep the JS transform.
   *
   * @default false
   */
  nativeInject?: boolean
}

export const defaultIncludes = [/\.[jt]sx?$/, /\.vue$/, /\.vue\?vue/, /\.svelte$/]
export const defaultExcludes = [/[\\/]node_modules[\\/]/, /[\\/]\.git[\\/]/]

type TransformHook = Extract<NonNullable<UnpluginOptions['transform']>, { handler: unknown }>
type RolldownOptionsHook = NonNullable<RolldownPlugin['options']>
type InjectPlugin = (
  values: Record<string, string | [string, string]>,
  options: { include?: (string | RegExp)[], exclude?: (string | RegExp)[] },
) => RolldownPlugin

let injectPluginPromise: Promise<InjectPlugin | undefined> | undefined

async function loadInjectPlugin() {
  const resolved = resolveModule('rolldown/plugins', { paths: [import.meta.url] })
  if (!resolved)
    return
  const { injectPlugin } = await importModule<{ injectPlugin?: InjectPlugin }>(pathToFileURL(resolved).href)
  return typeof injectPlugin === 'function' ? injectPlugin : undefined
}

// Rolldown resolves relative globs against its `cwd`, `createFilter` against the escaped `process.cwd()`
function toRolldownPatterns(patterns: FilterPattern) {
  // `join` turns backslashes into `/`, so mark the escapes and add the backslashes after
  const base = resolve().replace(/[-^$*+?.()|[\]{}]/g, '\0$&')
  return toArray(patterns as string | RegExp | (string | RegExp)[])
    .map(p => typeof p === 'string' && !isAbsolute(p) && !p.startsWith('**') ? join(base, p).replaceAll('\0', '\\') : p)
}

// Rolldown's `injectPlugin` only parses these module types
const NATIVE_MODULE_TYPES = new Set(['js', 'jsx', 'ts', 'tsx'])

function needsJsTransform(code: string, id: string, moduleType: string | undefined, transformFilter: RegExp | undefined) {
  if (transformFilter?.test(code))
    return true
  if (moduleType && !NATIVE_MODULE_TYPES.has(moduleType))
    return true
  // `injectPlugin` skips `.cjs` files
  if (id.replace(/\?.*$/, '').endsWith('.cjs'))
    return true
  // `injectPlugin` adds `import` where the JS transform adds `require`. Same check as the JS transform, which strips comments and strings first.
  if (!detectSyntax(code).hasCJS)
    return false
  const syntax = detectSyntax(stripCommentsAndStrings(code))
  return syntax.hasCJS && !syntax.hasESM
}

function toArray<T>(x: T | T[] | undefined | null): T[] {
  return x == null ? [] : Array.isArray(x) ? x : [x]
}

export default createUnplugin<Partial<UnimportPluginOptions>, false>((options = {}, meta) => {
  const ctx = createUnimport(options)
  const include = toArray(options.include as string[] || []).length
    ? options.include!
    : defaultIncludes
  const exclude = options.exclude || defaultExcludes
  const filter = createFilter(include, exclude)
  const dts = options.dts === true
    ? 'unimport.d.ts'
    : options.dts

  const {
    autoImport = true,
    nativeInject = false,
  } = options

  // Set by the `options` hook when `injectPlugin` adds the imports
  let native: { transformFilter?: RegExp } | undefined

  const transform: TransformHook = {
    async handler(code, id, ...args: unknown[]) {
      const moduleType = (args[0] as { moduleType?: string } | undefined)?.moduleType
      if (native && !needsJsTransform(code, id, moduleType, native.transformFilter))
        return

      const s = new MagicString(code)

      await ctx.injectImports(s, id, {
        autoImport,
      })

      if (!s.hasChanged())
        return

      return {
        code: s.toString(),
        map: s.generateMap({ hires: 'boundary', source: id }),
      }
    },
  }

  let isViteServe = false

  const setupNativeInject: RolldownOptionsHook = async function (inputOptions) {
    native = undefined
    // In watch mode `buildStart` rescans `dirs` on each rebuild, but this hook runs once, so new exports would be missed
    if (!nativeInject || !autoImport || isViteServe || this.meta.watchMode || !(meta.framework === 'rolldown' || this.meta.rolldownVersion))
      return

    const injectPlugin = await (injectPluginPromise ??= loadInjectPlugin())
    if (!injectPlugin) {
      this.warn('`nativeInject` needs Rolldown 1.3.4 or later, so the JS transform adds the imports')
      return
    }

    await ctx.init()
    const values = await ctx.getNativeInject()
    if (!values)
      return

    native = values
    return {
      ...inputOptions,
      // Last, so it sees the code after Vue and TypeScript plugins
      plugins: [
        inputOptions.plugins,
        injectPlugin(values.inject, { include: toRolldownPatterns(include), exclude: toRolldownPatterns(exclude) }),
      ],
    }
  }

  return {
    name: 'unimport',
    enforce: 'post',
    transformInclude(id) {
      return filter(id)
    },
    transform,
    rolldown: {
      options: setupNativeInject,
    },
    vite: {
      configResolved(config) {
        isViteServe = config.command === 'serve'
      },
      options: setupNativeInject,
    },
    async buildStart() {
      await ctx.init()

      if (dts)
        return fs.writeFile(dts, await ctx.generateTypeDeclarations(), 'utf-8')
    },
  }
})
