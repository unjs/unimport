import type MagicString from 'magic-string'
import type { InternalDetectImportResult } from './detect-regex'
import type { Import, InjectImportsOptions, UnimportContext } from './types'
import { detectImportsRegex } from './detect-regex'

type AcornModule = typeof import('./detect-acorn')
type OxcModule = typeof import('./detect-oxc')

let acornMod: AcornModule | undefined
let acornPromise: Promise<AcornModule> | undefined
let oxcMod: OxcModule | undefined
let oxcPromise: Promise<OxcModule> | undefined

export function detectImportsSync(
  code: string | MagicString,
  ctx: UnimportContext,
  map: Map<string, Import>,
  options?: InjectImportsOptions,
  id?: string,
): InternalDetectImportResult | undefined {
  switch (options?.parser) {
    case 'oxc':
      return oxcMod?.detectImportsOxcSync(code, ctx, map, options, id)
    case 'acorn':
      return acornMod?.detectImportsAcornSync(code, ctx, map, options, id)
    default:
      return undefined
  }
}

export async function detectImports(
  code: string | MagicString,
  ctx: UnimportContext,
  options?: InjectImportsOptions,
  id?: string,
) {
  switch (options?.parser) {
    case 'acorn':
      if (acornMod)
        return acornMod.detectImportsAcorn(code, ctx, options, id)
      acornPromise ??= import('./detect-acorn').then((m) => {
        acornMod = m
        return m
      })
      return acornPromise.then(m => m.detectImportsAcorn(code, ctx, options, id))
    case 'oxc':
      if (oxcMod)
        return oxcMod.detectImportsOxc(code, ctx, options, id)
      oxcPromise ??= import('./detect-oxc').then((m) => {
        oxcMod = m
        return m
      })
      return oxcPromise.then(m => m.detectImportsOxc(code, ctx, options, id))
    default:
      return detectImportsRegex(code, ctx, options, id)
  }
}
