import type { UnimportContext } from './types'
import escapeRE from 'escape-string-regexp'
import { VUE_DIRECTIVES_NAME } from './addons/vue-directives'
import { VUE_TEMPLATE_NAME } from './addons/vue-template'

export interface NativeInject {
  inject: Record<string, string | [string, string]>
  transformFilter?: RegExp
}

/**
 * Builds the values for Rolldown's `injectPlugin` from the auto-imports.
 *
 * Returns `undefined` when the options need the JS transform for every module.
 */
export async function getNativeInject(ctx: UnimportContext): Promise<NativeInject | undefined> {
  // Rolldown doesn't report which imports it added, so `resolveId` and the usage metadata need the JS transform
  if (ctx.options.resolveId || ctx.options.collectMeta)
    return

  const triggers: string[] = []
  for (const addon of ctx.addons) {
    if (addon.matchImports || addon.injectImportsResolved || addon.injectImportsStringified)
      return
    if (!addon.transform)
      continue
    if (addon.name === VUE_TEMPLATE_NAME)
      triggers.push('_ctx\\.')
    else if (addon.name === VUE_DIRECTIVES_NAME)
      triggers.push('resolveDirective as _resolveDirective')
    else
      return
  }

  for (const name of ctx.options.virtualImports || [])
    triggers.push(escapeRE(name))

  // no prototype, so an import named `__proto__` stays an own entry
  const inject: NativeInject['inject'] = Object.create(null)
  const skipped: string[] = []
  for (const i of await ctx.getImports()) {
    if (i.type)
      continue
    const as = i.as ?? i.name
    if (i.with) {
      skipped.push(as)
      continue
    }
    inject[as] = i.name === 'default' || i.name === '=' ? i.from : [i.from, i.name]
  }

  if (skipped.length) {
    triggers.push(`(?:^|[^\\w$.]|\\.\\.\\.)(?:${skipped.map(n => escapeRE(n)).join('|')})(?:[^\\w$]|$)`)
    // an identifier can spell these names with escapes, such as `\u0064ata`
    triggers.push('\\\\u')
  }

  return {
    inject,
    transformFilter: triggers.length ? new RegExp(triggers.join('|')) : undefined,
  }
}
