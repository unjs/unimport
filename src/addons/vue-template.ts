import type { Addon, Import } from '../types'
import { formatDeclarationItems } from '../dts'
import { stringifyImports } from '../utils'

const RE_CONTEXT = /\b_ctx\.([$\w]+)\b/g
const UNREF_KEY = '__unimport_unref_'

export const VUE_TEMPLATE_NAME = 'unimport:vue-template'

export function vueTemplateAddon(): Addon {
  const self: Addon = {
    name: VUE_TEMPLATE_NAME,
    async transform(s, id) {
      if (!s.original.includes('_ctx.') || s.original.includes(UNREF_KEY))
        return s

      const matches = Array.from(s.original.matchAll(RE_CONTEXT))
      if (!matches.length)
        return s

      const imports = await this.getImports()
      const importMap = new Map<string, Import>()
      for (const item of imports) {
        if (!item.type && item.as && !importMap.has(item.as))
          importMap.set(item.as, item)
      }

      let targets: Import[] = []
      const seen = new Set<string>()

      for (const match of matches) {
        const name = match[1]
        const item = importMap.get(name)
        if (!item)
          continue

        const start = match.index!
        const end = start + match[0].length

        const tempName = `__unimport_${name}`
        s.overwrite(start, end, `(${JSON.stringify(name)} in _ctx ? _ctx.${name} : ${UNREF_KEY}(${tempName}))`)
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
      const entries = imports
        .filter(i => !i.type && !i.dtsDisabled)
        .map((i) => {
          const from = options?.resolvePath?.(i) || i.from
          return {
            from,
            as: String(i.as ?? i.name),
            line: `readonly ${i.as}: UnwrapRef<typeof import('${from}')${i.name !== '*' ? `['${i.name}']` : ''}>`,
          }
        })

      const items = formatDeclarationItems(entries, options?.groupBySource)
      const extendItems = items.map(i => i ? `    ${i}` : '').join('\n')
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
