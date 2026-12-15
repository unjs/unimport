import type { RolldownPlugin } from 'unplugin'
import type { FilterPattern } from 'unplugin-utils'
import type { NativeInject } from './native-inject'
import type { InternalMagicStringResult } from './scan-code'
import type { UnimportOptions } from './types'

import { promises as fs } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { importModule, resolveModule } from 'local-pkg'
import { detectSyntax } from 'mlly'
import { isAbsolute, join, resolve } from 'pathe'
import picomatch from 'picomatch'
import { createUnplugin } from 'unplugin'
import { createFilter } from 'unplugin-utils'
import { createUnimport } from './context'
import { getNativeInject } from './native-inject'
import { stripCommentsAndStrings } from './regexp'
import { generatePrependBoundarySourceMap, TRANSFORM_META } from './scan-code'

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

type RolldownOptionsHook = NonNullable<RolldownPlugin['options']>
type InjectPlugin = (
  values: Record<string, string | [string, string]>,
  options: { include?: RegExp[], exclude?: RegExp[] },
) => RolldownPlugin

let injectPluginPromise: Promise<InjectPlugin | undefined> | undefined

function loadInjectPlugin() {
  return injectPluginPromise ??= (async () => {
    const resolved = resolveModule('rolldown/plugins', { paths: [import.meta.url] })
    if (!resolved)
      return
    const { injectPlugin } = await importModule<{ injectPlugin?: InjectPlugin }>(pathToFileURL(resolved).href)
    return typeof injectPlugin === 'function' ? injectPlugin : undefined
  })().catch((err) => {
    injectPluginPromise = undefined
    throw err
  })
}

// Compile string globs with picomatch so Rolldown matches the same ids as `createFilter`
function toRolldownPatterns(patterns: FilterPattern): RegExp[] {
  // `join` turns backslashes into `/`, so mark the escapes and add the backslashes after
  const base = resolve().replace(/[-^$*+?.()|[\]{}]/g, '\0$&')
  return toArray(patterns as string | RegExp | (string | RegExp)[])
    .map((p) => {
      if (typeof p !== 'string')
        return p
      const normalized = p.replaceAll('\\', '/')
      const glob = isAbsolute(normalized) || normalized.startsWith('**')
        ? normalized
        : join(base, normalized).replaceAll('\0', '\\')
      return picomatch.makeRe(glob, { dot: true, windows: true })
    })
}

// Rolldown's `injectPlugin` only parses these module types
const NATIVE_MODULE_TYPES = new Set(['js', 'jsx', 'ts', 'tsx'])
// Cheap pre-filter for mlly's CJS tokens before stripping comments and strings
const RE_CJS_HINT = /\b(?:module\.exports\b|exports\.\w|require\b|global\.\w)/

function needsJsTransform(code: string, id: string, moduleType: string | undefined, transformFilter: RegExp | undefined) {
  if (transformFilter?.test(code))
    return true
  if (moduleType && !NATIVE_MODULE_TYPES.has(moduleType))
    return true
  // `injectPlugin` skips `.cjs` files
  if (id.replace(/\?.*$/, '').endsWith('.cjs'))
    return true
  // `injectPlugin` adds `import` where the JS transform adds `require`. Same check as the JS transform, which strips comments and strings first.
  if (!RE_CJS_HINT.test(code))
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
  let native: NativeInject | undefined
  let initialized = false
  let isViteServe = false

  const setupNativeInject: RolldownOptionsHook = async function (inputOptions) {
    native = undefined
    initialized = false
    // In watch mode `buildStart` rescans `dirs` on each rebuild, but this hook runs once, so new exports would be missed
    if (!nativeInject || !autoImport || isViteServe || this.meta.watchMode || !(meta.framework === 'rolldown' || this.meta.rolldownVersion))
      return

    const injectPlugin = await loadInjectPlugin()
    if (!injectPlugin) {
      this.warn('`nativeInject` needs Rolldown 1.3.4 or later, so the JS transform adds the imports')
      return
    }

    await ctx.init()
    initialized = true
    const values = await getNativeInject(ctx.getInternalContext())
    if (!values)
      return

    native = values
    return {
      ...inputOptions,
      // Last, so it sees the code after Vue and TypeScript plugins
      plugins: [
        inputOptions.plugins,
        injectPlugin(values.inject, {
          include: toRolldownPatterns(include),
          exclude: [...toRolldownPatterns(exclude), /\0/],
        }),
      ],
    }
  }

  return {
    name: 'unimport',
    enforce: 'post',
    transformInclude(id) {
      return filter(id)
    },
    async transform(code, id, ...args: unknown[]) {
      const moduleType = (args[0] as { moduleType?: string } | undefined)?.moduleType
      if (native && !needsJsTransform(code, id, moduleType, native.transformFilter))
        return

      const result = await ctx.injectImports(
        code,
        id,
        autoImport === false ? { autoImport: false } : undefined,
      ) as InternalMagicStringResult

      const fastMeta = result[TRANSFORM_META]
      if (fastMeta?.unchanged)
        return

      if (fastMeta?.prepend) {
        return {
          code: fastMeta.prepend + code,
          map: generatePrependBoundarySourceMap(code, fastMeta.prepend, id),
        }
      }

      if (!result.s.hasChanged())
        return

      return {
        code: result.code,
        map: result.s.generateMap({ hires: 'boundary', source: id }),
      }
    },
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
      if (!initialized)
        await ctx.init()
      initialized = false

      if (dts)
        return fs.writeFile(dts, await ctx.generateTypeDeclarations(), 'utf-8')
    },
  }
})
