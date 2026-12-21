import type { Addon, Import } from '../types'
import {
  compareStrings,
  findAsTieEnd,
  formatDeclarationItems,
  sortImportsByAs,
  sortImportsByAsColon,
  sortTieLines,
} from '../dts'
import { SHOULD_TRANSFORM } from '../scan-code'
import { stringifyImports } from '../utils'

const RE_CONTEXT = /\b_ctx\.([$\w]+)\b/g
const UNREF_KEY = '__unimport_unref_'
const importMapCache = new WeakMap<Import[], Map<string, Import>>()
const sortedDtsImportsCache = new WeakMap<Import[], Import[] | null>()

export const VUE_TEMPLATE_NAME = 'unimport:vue-template'

export function vueTemplateAddon(): Addon {
  const self: Addon & { [SHOULD_TRANSFORM]?: (code: string) => boolean } = {
    name: VUE_TEMPLATE_NAME,
    [SHOULD_TRANSFORM](code: string) {
      return code.includes('_ctx.') && !code.includes(UNREF_KEY)
    },
    async transform(s, id) {
      if (!s.original.includes('_ctx.') || s.original.includes(UNREF_KEY))
        return s

      RE_CONTEXT.lastIndex = 0
      let match = RE_CONTEXT.exec(s.original)
      if (!match)
        return s

      const matches: [string, number, number][] = []
      do {
        matches.push([match[1], match.index, match.index + match[0].length])
        match = RE_CONTEXT.exec(s.original)
      } while (match)

      const imports = await this.getImports()
      let importMap = importMapCache.get(imports)
      if (!importMap) {
        importMap = new Map<string, Import>()
        for (const item of imports) {
          if (!item.type && item.as && !importMap.has(item.as))
            importMap.set(item.as, item)
        }
        importMapCache.set(imports, importMap)
      }

      let targets: Import[] = []
      const seen = new Set<string>()

      for (const [name, start, end] of matches) {
        const item = importMap.get(name)
        if (!item)
          continue

        const tempName = `__unimport_${name}`
        s.overwrite(start, end, `("${name}" in _ctx ? _ctx.${name} : ${UNREF_KEY}(${tempName}))`)
        if (!seen.has(name)) {
          seen.add(name)
          targets.push({
            ...item,
            as: tempName,
          })
        }
      }

      if (targets.length) {
        targets.push({
          name: 'unref',
          from: 'vue',
          as: UNREF_KEY,
        })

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
      }

      return s
    },
    async declaration(dts, options) {
      const imports = await this.getImports()
      const resolvePath = options?.resolvePath
      const formatLine = (i: Import, from: string) =>
        `readonly ${i.as}: UnwrapRef<typeof import('${from}')${i.name !== '*' ? `['${i.name}']` : ''}>`

      let extendItems = ''
      if (!options?.groupBySource) {
        let sorted = sortedDtsImportsCache.get(imports)
        if (sorted === undefined) {
          const valueImports: Import[] = []
          for (const i of imports) {
            if (!i.type && !i.dtsDisabled)
              valueImports.push(i)
          }
          sorted = sortImportsByAsColon(valueImports)
          sortedDtsImportsCache.set(imports, sorted)
        }

        if (sorted) {
          const n = sorted.length
          for (let idx = 0; idx < n; idx++) {
            if (idx + 1 < n && sorted[idx + 1].as === sorted[idx].as) {
              const end = findAsTieEnd(sorted, idx)
              const run = sortTieLines(sorted, idx, end, i => formatLine(i, resolvePath?.(i) || i.from))
              for (let k = 0; k < run.length; k++)
                extendItems += `${extendItems ? '\n' : ''}    ${run[k]}`
              idx = end - 1
            }
            else {
              const i = sorted[idx]
              extendItems += `${idx > 0 ? '\n' : ''}    ${formatLine(i, resolvePath?.(i) || i.from)}`
            }
          }
        }
        else {
          const lines: string[] = []
          for (const i of imports) {
            if (!i.type && !i.dtsDisabled)
              lines.push(formatLine(i, resolvePath?.(i) || i.from))
          }
          lines.sort(compareStrings)
          extendItems = lines.length ? `    ${lines.join('\n    ')}` : ''
        }
      }
      else {
        let allStringAs = true
        const groups: Record<string, Import[]> = Object.create(null)
        const sources: string[] = []
        const valueImports: Import[] = []
        for (const i of imports) {
          if (i.type || i.dtsDisabled)
            continue
          valueImports.push(i)
          if (allStringAs && typeof i.as !== 'string')
            allStringAs = false
          const from = resolvePath?.(i) || i.from
          let group = groups[from]
          if (!group) {
            group = []
            groups[from] = group
            sources.push(from)
          }
          group.push(i)
        }
        if (allStringAs) {
          sources.sort()
          for (let s = 0; s < sources.length; s++) {
            const from = sources[s]
            extendItems += `${s > 0 ? '\n\n    // ' : '    // '}${from}`
            const group = groups[from]
            const len = group.length
            if (len === 1) {
              extendItems += `\n    ${formatLine(group[0], from)}`
              continue
            }
            sortImportsByAs(group)
            for (let idx = 0; idx < len; idx++) {
              if (idx + 1 < len && group[idx + 1].as === group[idx].as) {
                const end = findAsTieEnd(group, idx)
                const run = sortTieLines(group, idx, end, i => formatLine(i, from))
                for (let k = 0; k < run.length; k++)
                  extendItems += `\n    ${run[k]}`
                idx = end - 1
              }
              else {
                extendItems += `\n    ${formatLine(group[idx], from)}`
              }
            }
          }
        }
        else {
          const entries = valueImports.map((i) => {
            const from = resolvePath?.(i) || i.from
            return { from, as: String(i.as ?? i.name), line: formatLine(i, from) }
          })
          extendItems = formatDeclarationItems(entries, true).map(i => i ? `    ${i}` : '').join('\n')
        }
      }

      return `${dts}
// for vue template auto import
import { UnwrapRef } from 'vue'
declare module 'vue' {
  interface ComponentCustomProperties {
${extendItems}
  }
}`
    },
  }

  return self
}
