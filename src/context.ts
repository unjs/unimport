import type { InternalDetectImportResult } from './detect-regex'
import type { InternalMagicStringResult } from './scan-code'
import type {
  Addon,
  Import,
  ImportInjectionResult,
  InjectImportsOptions,
  Thenable,
  TypeDeclarationOptions,
  Unimport,
  UnimportContext,
  UnimportMeta,
  UnimportOptions,
} from './types'
import MagicString from 'magic-string'
import { version } from '../package.json'
import { configureAddons } from './addons/addons'
import { detectImports, detectImportsSync } from './detect'
import { detectImportsRegexSync } from './detect-regex'
import { scanDirExports, scanExports } from './node/scan-dirs'
import { resolveBuiltinPresets } from './preset'
import {
  addImportToCodeInternal,
  buildImportMapFilter,
  getImportMapFilter,
  hasAnyImportCandidate,
  invalidateImportMapFilter,
  SCANNED_STATIC_IMPORTS,
  setImportMapFilter,
  SHOULD_TRANSFORM,
  TRANSFORM_META,
  VIRTUAL_MUTATED,
} from './scan-code'
import { dedupeImports, normalizeImports, stripFileExtension, toExports, toTypeDeclarationFile, toTypeReExports } from './utils'

const syncImportMapGetters = new WeakMap<UnimportContext, () => Map<string, Import> | undefined>()

export function createUnimport(opts: Partial<UnimportOptions>): Unimport {
  const ctx = createInternalContext(opts)

  async function generateTypeDeclarations(options?: TypeDeclarationOptions) {
    const opts: TypeDeclarationOptions = {
      resolvePath: i => stripFileExtension(i.typeFrom || i.from),
      ...options,
    }
    const {
      typeReExports = true,
    } = opts
    const imports = await ctx.getImports()
    let dts = toTypeDeclarationFile(imports.filter(i => !i.type && !i.dtsDisabled), opts)
    const typeOnly = imports.filter(i => i.type)
    if (typeReExports && typeOnly.length)
      dts += `\n${toTypeReExports(typeOnly, opts)}`

    for (const addon of ctx.addons)
      dts = await addon.declaration?.call(ctx, dts, opts) ?? dts

    return dts
  }

  async function scanImportsFromFile(filepath: string, includeTypes = true) {
    const additions = await scanExports(filepath, includeTypes, undefined, ctx.options.dirsScanOptions)
    await ctx.modifyDynamicImports(imports => imports.filter(i => i.from !== filepath).concat(additions))
    return additions
  }

  async function scanImportsFromDir(dirs = ctx.options.dirs || [], options = ctx.options.dirsScanOptions) {
    const imports = await scanDirExports(dirs, options)
    const files = new Set(imports.map(f => f.from))
    await ctx.modifyDynamicImports(i => i.filter(i => !files.has(i.from)).concat(imports))
    return imports
  }

  async function injectImportsWithContext(code: string | MagicString, id?: string, options?: InjectImportsOptions) {
    const mergedOptions = options ? { ...opts, ...options } : opts
    const result = await injectImports(code, id, ctx, mergedOptions)

    // Collect metadata
    const metadata = ctx.getMetadata()
    if (metadata && result.imports.length > 0) {
      result.imports.forEach((i) => {
        let record = metadata.injectionsUsageMap.get(i.name)
        if (!record) {
          metadata.injectionsUsageMap.set(i.name, record = { import: i, count: 0, moduleIds: [] })
        }
        record.count++
        if (id && !record.moduleIds.includes(id))
          record.moduleIds.push(id)
      })
    }

    return result
  }

  /**
   * Initialize unimport:
   * - scan imports from dirs
   */
  async function init() {
    if (ctx.options.dirs?.length)
      await scanImportsFromDir()
  }

  // Public API
  return {
    version,
    init,
    clearDynamicImports: () => ctx.clearDynamicImports(),
    modifyDynamicImports: fn => ctx.modifyDynamicImports(fn),
    scanImportsFromDir,
    scanImportsFromFile,
    getImports: () => ctx.getImports(),
    getImportMap: () => ctx.getImportMap(),
    detectImports: (code: string | MagicString) => detectImports(code, ctx),
    injectImports: injectImportsWithContext,
    generateTypeDeclarations: (options?: TypeDeclarationOptions) => generateTypeDeclarations(options),
    getMetadata: () => ctx.getMetadata(),
    getInternalContext: () => ctx,

    // Deprecated
    toExports: async (filepath?: string, includeTypes = false) => toExports(await ctx.getImports(), filepath, includeTypes),
  }
}

function createInternalContext(opts: Partial<UnimportOptions>) {
  // Cache for combine imports
  let _combinedImports: Import[] | undefined
  let updatingMap = false
  const _map = new Map<string, Import>()
  const _rawSet = _map.set.bind(_map)
  const _rawDelete = _map.delete.bind(_map)
  const _rawClear = _map.clear.bind(_map)
  _map.set = (key, value) => {
    if (!updatingMap)
      invalidateImportMapFilter(_map)
    return _rawSet(key, value)
  }
  _map.delete = (key) => {
    if (!updatingMap)
      invalidateImportMapFilter(_map)
    return _rawDelete(key)
  }
  _map.clear = () => {
    if (!updatingMap)
      invalidateImportMapFilter(_map)
    _rawClear()
  }

  const addons = configureAddons(opts)

  opts.addons = addons
  opts.commentsDisable = opts.commentsDisable ?? ['@unimport-disable', '@imports-disable']
  opts.commentsDebug = opts.commentsDebug ?? ['@unimport-debug', '@imports-debug']

  let metadata: UnimportMeta | undefined

  if (opts.collectMeta) {
    metadata = {
      injectionsUsageMap: new Map(),
    } as UnimportMeta
    Object.defineProperty(metadata, 'injectionUsage', {
      enumerable: false,
      configurable: true,
      get() {
        // eslint-disable-next-line unicorn/error-message
        const stack = new Error().stack
        console.warn('[unimport] `injectionUsage` is deprecated, use `injectionsUsageMap` instead', stack)
        return Object.fromEntries(this.injectionsUsageMap)
      },
    })
  }

  let resolvePromise: Promise<void>
  let presetsResolved = false

  const ctx: UnimportContext = {
    version,
    options: opts,
    addons,
    staticImports: [...(opts.imports || [])].filter(Boolean),
    dynamicImports: [],
    modifyDynamicImports,
    clearDynamicImports,
    async getImports() {
      if (!presetsResolved)
        await resolvePromise
      return updateImports()
    },
    async replaceImports(imports: UnimportOptions['imports']) {
      ctx.staticImports = [...(imports || [])].filter(Boolean)
      ctx.invalidate()
      if (!presetsResolved)
        await resolvePromise
      return updateImports()
    },
    async getImportMap() {
      if (!presetsResolved)
        await resolvePromise
      updateImports()
      return _map
    },
    getMetadata() {
      return metadata
    },
    invalidate() {
      _combinedImports = undefined
    },
    resolveId: (id, parentId) => opts.resolveId?.(id, parentId),
  }

  syncImportMapGetters.set(ctx, () => {
    if (!presetsResolved)
      return undefined
    updateImports()
    return _map
  })

  // Resolve presets
  resolvePromise = resolveBuiltinPresets(opts.presets || [])
    .then((r) => {
      ctx.staticImports.unshift(...r)
      _combinedImports = undefined
      presetsResolved = true
      updateImports()
    })

  function updateImports() {
    if (!_combinedImports) {
      // Combine static and dynamic imports

      let imports = normalizeImports(dedupeImports([...ctx.staticImports, ...ctx.dynamicImports], opts.warn || console.warn))

      for (const addon of ctx.addons) {
        if (addon.extendImports)
          imports = addon.extendImports.call(ctx, imports) ?? imports
      }

      imports = imports.filter(i => !i.disabled)

      // Create map
      updatingMap = true
      try {
        _rawClear()
        for (const _import of imports) {
          if (!_import.type)
            _rawSet(_import.as ?? _import.name, _import)
        }
      }
      finally {
        updatingMap = false
      }
      setImportMapFilter(_map, buildImportMapFilter(_map))

      _combinedImports = imports
    }
    return _combinedImports
  }

  async function modifyDynamicImports(fn: (imports: Import[]) => Thenable<void | Import[]>) {
    // Only awaited when needed, so a synchronous update is visible to a read that
    // follows an un-awaited call.
    let result = fn(ctx.dynamicImports)
    if (result && typeof (result as PromiseLike<unknown>).then === 'function')
      result = await result
    if (Array.isArray(result))
      ctx.dynamicImports = result
    ctx.invalidate()
  }

  function clearDynamicImports() {
    ctx.dynamicImports.length = 0
    ctx.invalidate()
  }

  return ctx
}

function hasAnySubstring(str: string, list: string[] | undefined): boolean {
  if (!list || list.length === 0)
    return false
  for (let i = 0; i < list.length; i++) {
    if (str.includes(list[i]))
      return true
  }
  return false
}

function createUnchangedResult(original: string, s?: MagicString): ImportInjectionResult {
  if (s) {
    return {
      s,
      get code() { return s.toString() },
      imports: [],
    }
  }
  let _s: MagicString | undefined
  const res: ImportInjectionResult & InternalMagicStringResult = {
    get s() { return _s ??= new MagicString(original) },
    get code() { return _s ? _s.toString() : original },
    imports: [],
  }
  res[TRANSFORM_META] = { unchanged: true }
  return res
}

async function injectImports(
  code: string | MagicString,
  id: string | undefined,
  ctx: UnimportContext,
  options?: InjectImportsOptions,
): Promise<ImportInjectionResult> {
  let s: MagicString | undefined = typeof code === 'string' ? undefined : code
  const original = s ? s.original : (code as string)

  if (hasAnySubstring(original, ctx.options.commentsDisable))
    return createUnchangedResult(original, s)

  const addons = ctx.addons
  let hasMatchImportsAddon = false
  let hasResolvedHook = false
  let hasStringifiedHook = false
  if (addons.length > 0) {
    for (let i = 0; i < addons.length; i++) {
      const addon = addons[i] as Addon & { [SHOULD_TRANSFORM]?: (code: string) => boolean }
      if (addon.transform) {
        const shouldTransform = addon[SHOULD_TRANSFORM]
        if (!shouldTransform || shouldTransform(original)) {
          const allocatedHere = !s
          s ??= new MagicString(original)
          await addon.transform.call(ctx, s, id)
          if (allocatedHere && shouldTransform && !s.hasChanged())
            s = undefined
        }
      }
      if (addon.matchImports)
        hasMatchImportsAddon = true
      if (addon.injectImportsResolved)
        hasResolvedHook = true
      if (addon.injectImportsStringified)
        hasStringifiedHook = true
    }
  }

  const map = syncImportMapGetters.get(ctx)?.() ?? await ctx.getImportMap()

  if (canSkipImportDetectionSync(original, ctx, map, hasMatchImportsAddon || hasResolvedHook || hasStringifiedHook, options)) {
    if (hasAnySubstring(original, ctx.options.commentsDebug)) {
      // eslint-disable-next-line no-console
      const log = ctx.options.debugLog || console.log
      log(`[unimport] 0 imports detected in "${id}"`)
    }
    return createUnchangedResult(original, s)
  }

  const isRegexParser = !options?.parser || options.parser === 'regex'
  const detectResult = (
    !hasMatchImportsAddon
      ? (isRegexParser
          ? detectImportsRegexSync(s ?? original, ctx, map, options, id)
          : detectImportsSync(s ?? original, ctx, map, options, id) ?? await detectImports(s ?? original, ctx, options, id))
      : await detectImports(s ?? original, ctx, options, id)
  ) as InternalDetectImportResult

  const { isCJSContext, matchedImports, firstOccurrence } = detectResult
  if (detectResult[VIRTUAL_MUTATED])
    s = detectResult.s

  const imports = ctx.options.resolveId
    ? await resolveImports(ctx, matchedImports, id)
    : filterImportsSync(matchedImports, id)
  const staticImports = isRegexParser ? detectResult[SCANNED_STATIC_IMPORTS] : undefined

  if (hasAnySubstring(original, ctx.options.commentsDebug)) {
    // eslint-disable-next-line no-console
    const log = ctx.options.debugLog || console.log
    log(`[unimport] ${imports.length} imports detected in "${id}"${imports.length ? `: ${imports.map(i => i.name).join(', ')}` : ''}`)
  }

  if (hasResolvedHook || hasStringifiedHook)
    s ??= new MagicString(original)

  const onResolved = hasResolvedHook
    ? (imps: Import[]) => {
        for (const addon of addons)
          imps = addon.injectImportsResolved?.call(ctx, imps, s!, id) ?? imps
        return imps
      }
    : undefined

  const onStringified = hasStringifiedHook
    ? (str: string, imps: Import[]) => {
        for (const addon of addons)
          str = addon.injectImportsStringified?.call(ctx, str, imps, s!, id) ?? str
        return str
      }
    : undefined

  const added = addImportToCodeInternal(
    s ?? original,
    imports,
    isCJSContext,
    options?.mergeExisting,
    options?.injectAtEnd,
    firstOccurrence,
    onResolved,
    onStringified,
    staticImports,
  ) as ImportInjectionResult & InternalMagicStringResult

  added.imports = imports
  return added
}

function canSkipImportDetectionSync(
  code: string,
  ctx: UnimportContext,
  map: Map<string, Import>,
  hasImportHook: boolean,
  options?: InjectImportsOptions,
) {
  if (options?.parser && options.parser !== 'regex' && code.includes('\\')) {
    if (code.includes('\\u'))
      return false
    if (
      options?.transformVirtualImports !== false
      && (ctx.options.virtualImports?.length || ctx.addons.some(addon => addon.extendImports))
      && code.includes('import')
    ) {
      return false
    }
  }

  if (hasImportHook)
    return false

  if (
    options?.transformVirtualImports !== false
    && hasAnySubstring(code, ctx.options.virtualImports)
  ) {
    return false
  }

  if (options?.autoImport === false)
    return true

  return !hasAnyImportCandidate(code, map, getImportMapFilter(map))
}

function filterImportsSync(imports: Import[], id: string | undefined): Import[] {
  if (imports.length === 0)
    return []
  const out: Import[] = []
  for (let idx = 0; idx < imports.length; idx++) {
    const i = imports[idx]
    const from = i.from
    if (from === id || !from || from === '.')
      continue
    out.push({ ...i })
  }
  return out
}

async function resolveImports(ctx: UnimportContext, imports: Import[], id: string | undefined) {
  if (imports.length === 0)
    return imports

  const resolveCache = new Map<string, string>()

  const _imports = await Promise.all(imports.map(async (i) => {
    if (!resolveCache.has(i.from))
      resolveCache.set(i.from, await ctx.resolveId(i.from, id) || i.from)

    const from = resolveCache.get(i.from)!

    // reference to self
    if (i.from === id || !from || from === '.' || from === id)
      return

    return <Import>{
      ...i,
      from,
    }
  }))

  return _imports.filter(Boolean) as Import[]
}
