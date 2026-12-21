import type { Program } from 'estree'
import type MagicString from 'magic-string'
import type { InternalDetectImportResult } from './detect-regex'
import type { Import, InjectImportsOptions, UnimportContext } from './types'
import process from 'node:process'
import { createEstreeDetector } from './detect-estree'
import { importModule, resolveModule } from './resolve'

type Parse = (code: string, options: { sourceType: 'module', ecmaVersion: 'latest', locations: boolean }) => unknown
type Detector = ReturnType<typeof createEstreeDetector>

let detector: Detector | undefined
let detectorPromise: Promise<Detector> | undefined

async function loadDetector(): Promise<Detector> {
  const acornPath = resolveModule('acorn', [new URL('.', import.meta.url).href, process.cwd()])
  if (!acornPath) {
    throw new Error(
      '[unimport] the `acorn` parser requires `acorn` to be installed.',
    )
  }
  const { parse } = await importModule<{ parse: Parse }>(acornPath)
  return createEstreeDetector(code => parse(code, {
    sourceType: 'module',
    ecmaVersion: 'latest',
    locations: true,
  }) as Program)
}

export function detectImportsAcornSync(
  code: string | MagicString,
  ctx: UnimportContext,
  map: Map<string, Import>,
  options?: InjectImportsOptions,
  // eslint-disable-next-line unused-imports/no-unused-vars
  id?: string,
): InternalDetectImportResult | undefined {
  return detector?.sync(code, ctx, map, options)
}

export function detectImportsAcorn(
  code: string | MagicString,
  ctx: UnimportContext,
  options?: InjectImportsOptions,
  // eslint-disable-next-line unused-imports/no-unused-vars
  id?: string,
) {
  if (detector)
    return detector(code, ctx, options)
  detectorPromise ??= loadDetector().then((loaded) => {
    detector = loaded
    return loaded
  })
  return detectorPromise.then(loaded => loaded(code, ctx, options))
}
