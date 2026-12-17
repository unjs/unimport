import type { Program } from 'estree'
import type MagicString from 'magic-string'
import type { InjectImportsOptions, UnimportContext } from './types'
import process from 'node:process'
import { createEstreeDetector } from './detect-estree'
import { importModule, resolveModule } from './resolve'

type Parse = (code: string, options: { sourceType: 'module', ecmaVersion: 'latest', locations: boolean }) => unknown

let detectorPromise: ReturnType<typeof loadDetector> | undefined

async function loadDetector() {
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

export async function detectImportsAcorn(
  code: string | MagicString,
  ctx: UnimportContext,
  options?: InjectImportsOptions,
  // eslint-disable-next-line unused-imports/no-unused-vars
  id?: string,
) {
  detectorPromise ??= loadDetector()
  const detector = await detectorPromise
  return detector(code, ctx, options)
}
