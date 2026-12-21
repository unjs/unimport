import type { Addon, AddonVueDirectivesOptions, Import } from '../types'
import { basename } from 'node:path'
import process from 'node:process'
import { resolve } from 'pathe'
import { camelCase, kebabCase } from 'scule'
import { compareStrings } from '../dts'
import { SHOULD_TRANSFORM } from '../scan-code'
import { stringifyImports } from '../utils'

const RE_BACKSLASH = /\\/g
const CONTEXT_SOURCE = 'resolveDirective as _resolveDirective'
const contextText = `${CONTEXT_SOURCE}, `
const RE_DIRECTIVE = /(?:var|const) (\w+) = _resolveDirective\("([\w.-]+)"\);?\s*/g

export const VUE_DIRECTIVES_NAME = 'unimport:vue-directives'

export function vueDirectivesAddon(
  options: AddonVueDirectivesOptions = {},
): Addon {
  const directiveMapCache = new WeakMap<Import[], Map<string, Import>>()
  const declarationDirectivesCache = new WeakMap<Import[], { entries: [string, Import][], hasColon: boolean }>()

  function isDirective(importEntry: Import, cwd?: string) {
    if (importEntry.meta?.vueDirective === true)
      return true

    if (!options.isDirective)
      return false

    const matched = options.isDirective(normalizePath(cwd ?? process.cwd(), importEntry.from), importEntry) ?? false
    if (matched) {
      importEntry.meta ??= {}
      importEntry.meta.vueDirective = true
    }

    return matched
  }

  function getDirectiveMap(imports: Import[]) {
    let directiveMap = directiveMapCache.get(imports)
    if (directiveMap)
      return directiveMap

    directiveMap = new Map<string, Import>()
    const cwd = options.isDirective ? process.cwd() : ''
    for (const i of imports) {
      if (!isDirective(i, cwd))
        continue

      let resolvedName: string
      if (i.name === 'default' && (i.as === 'default' || !i.as)) {
        const file = basename(i.from)
        const idx = file.indexOf('.')
        resolvedName = kebabCase(idx > -1 ? file.slice(0, idx) : file)
      }
      else {
        resolvedName = kebabCase(i.as ?? i.name)
      }

      if (!directiveMap.has(resolvedName))
        directiveMap.set(resolvedName, i)

      if (resolvedName[0] === 'v') {
        const strippedName = resolvedName.slice(resolvedName[1] === '-' ? 2 : 1)
        if (!directiveMap.has(strippedName))
          directiveMap.set(strippedName, i)
      }
    }

    directiveMapCache.set(imports, directiveMap)
    return directiveMap
  }

  const self = {
    name: VUE_DIRECTIVES_NAME,
    [SHOULD_TRANSFORM](code: string) {
      return code.includes(CONTEXT_SOURCE)
    },
    async transform(s, id) {
      if (!s.original.includes(CONTEXT_SOURCE))
        return s

      const matches = Array.from(s.original.matchAll(RE_DIRECTIVE))
      if (!matches.length)
        return s

      const imports = await this.getImports()
      const directiveMap = getDirectiveMap(imports)
      if (!directiveMap.size)
        return s

      const seenSymbols = new Set<string>()
      let targets: Import[] = []
      for (let i = matches.length - 1; i >= 0; i--) {
        const match = matches[i]
        const [all, symbol, resolveDirectiveName] = match
        if (seenSymbols.has(symbol))
          continue
        seenSymbols.add(symbol)

        const importEntry = directiveMap.get(resolveDirectiveName) ?? directiveMap.get(kebabCase(resolveDirectiveName))
        if (!importEntry)
          continue

        const begin = match.index!
        // remove the directive declaration
        s.overwrite(begin, begin + all.length, '')
        targets.push({ ...importEntry, name: importEntry.name, as: symbol })
      }

      if (!targets.length)
        return s

      // Remove resolveDirective import only if there are no more directives.
      // User may be using missing directives or globally registered directives.
      // `search` keeps `lastIndex` of the global regex untouched, unlike `test`.
      if (targets.length === matches.length || s.toString().search(RE_DIRECTIVE) === -1)
        s.replace(contextText, '')

      for (const addon of this.addons) {
        if (addon === self)
          continue

        targets = await addon.injectImportsResolved?.call(this, targets, s, id) ?? targets
      }

      let injection = stringifyImports(targets)
      for (const addon of this.addons) {
        if (addon === self)
          continue

        injection = await addon.injectImportsStringified?.call(this, injection, targets, s, id) ?? injection
      }

      s.prepend(injection)

      return s
    },
    async declaration(dts, dtsOptions) {
      const imports = await this.getImports()
      let cached = declarationDirectivesCache.get(imports)
      if (!cached) {
        const cwd = options.isDirective ? process.cwd() : ''
        const directivesMap = new Map<string, Import>()

        for (const i of imports) {
          if (!isDirective(i, cwd))
            continue
          if (i.type || i.dtsDisabled)
            continue

          let name: string
          if (i.name === 'default' && (i.as === 'default' || !i.as)) {
            const file = basename(i.from)
            const idx = file.indexOf('.')
            name = idx > -1 ? file.slice(0, idx) : file
          }
          else {
            name = i.as ?? i.name
          }
          name = name[0] === 'v' ? camelCase(name) : camelCase(`v-${name}`)
          if (!directivesMap.has(name))
            directivesMap.set(name, i)
        }

        const entries = Array.from(directivesMap.entries())
        let hasColon = false
        for (const [name] of entries) {
          if (name.includes(':')) {
            hasColon = true
            break
          }
        }
        if (!hasColon && entries.length > 1)
          entries.sort((a, b) => compareStrings(`${a[0]}:`, `${b[0]}:`))
        cached = { entries, hasColon }
        declarationDirectivesCache.set(imports, cached)
      }

      const { entries, hasColon } = cached
      if (!entries.length)
        return dts

      const resolvePath = dtsOptions?.resolvePath
      let directives = ''
      if (hasColon) {
        directives = entries
          .map(([name, imp]) => `    ${name}: typeof import('${resolvePath?.(imp) || imp.from}')['${imp.name}']`)
          .sort(compareStrings)
          .join('\n')
      }
      else {
        for (let i = 0; i < entries.length; i++) {
          const [name, imp] = entries[i]
          directives += `${i > 0 ? '\n' : ''}    ${name}: typeof import('${resolvePath?.(imp) || imp.from}')['${imp.name}']`
        }
      }

      return `${dts}
// for vue directives auto import
declare module 'vue' {
  interface GlobalDirectives {
${directives}
  }
}`
    },
  } satisfies Addon & { [SHOULD_TRANSFORM]?: (code: string) => boolean }

  return self
}

function resolvePath(cwd: string, path: string) {
  return path[0] === '.' ? resolve(cwd, path) : path
}

function normalizePath(cwd: string, path: string) {
  return resolvePath(cwd, path).replace(RE_BACKSLASH, '/')
}
