import type { Program } from 'estree'
import type MagicString from 'magic-string'
import type { InternalDetectImportResult } from './detect-regex'
import type { Import, InjectImportsOptions, UnimportContext } from './types'
import { pathToFileURL } from 'node:url'
import { importModule, isPackageExists, resolveModule } from 'local-pkg'
import { createEstreeDetector } from './detect-estree'

interface OxcParseOptions {
  sourceType?: 'module' | 'script'
  rawTransfer?: boolean
  experimentalRawTransfer?: boolean
}

type ParseSync = (
  filename: string,
  sourceText: string,
  options?: OxcParseOptions | null,
) => { program: unknown }

interface OxcParserModule {
  parseSync: ParseSync
  rawTransferSupported?: () => boolean
}

type Detector = ReturnType<typeof createEstreeDetector>

let detector: Detector | undefined
let detectorPromise: Promise<Detector> | undefined

async function loadDetector(): Promise<Detector> {
  const paths = [new URL('.', import.meta.url).href]
  let parseSync: ParseSync | undefined
  let useRawTransfer = false
  let oxcError: unknown

  if (isPackageExists('oxc-parser', { paths })) {
    try {
      const resolved = resolveModule('oxc-parser', { paths })
      const url = resolved ? pathToFileURL(resolved).href : 'oxc-parser'
      const oxc = await importModule<OxcParserModule>(url)
      parseSync = oxc.parseSync
      useRawTransfer = typeof oxc.rawTransferSupported === 'function' && oxc.rawTransferSupported()
    }
    catch (err) {
      oxcError = err
    }
  }

  if (!parseSync && isPackageExists('rolldown', { paths })) {
    try {
      const resolved = resolveModule('rolldown/utils', { paths })
      const url = resolved ? pathToFileURL(resolved).href : 'rolldown/utils'
      parseSync = (await importModule<{ parseSync: ParseSync }>(url)).parseSync
    }
    catch (err) {
      throw oxcError ?? err
    }
  }

  if (!parseSync) {
    if (oxcError)
      throw oxcError
    throw new Error(
      '[unimport] the `oxc` parser requires either `rolldown` or `oxc-parser` to be installed.',
    )
  }

  const defaultOptions: OxcParseOptions = { sourceType: 'module' }
  const rawTransferOptions: OxcParseOptions = useRawTransfer && readsRawTransferOption(parseSync)
    ? { sourceType: 'module', rawTransfer: true }
    : { sourceType: 'module', experimentalRawTransfer: true }

  return createEstreeDetector((code, id) => {
    let filename = ''
    if (id) {
      const queryIndex = id.indexOf('?')
      filename = queryIndex === -1 ? id : id.slice(0, queryIndex)
    }

    if (useRawTransfer) {
      try {
        return parseSync(filename, code, rawTransferOptions).program as Program
      }
      catch (err) {
        // Raw transfer allocates a large aligned ArrayBuffer (~6 GiB virtual
        // memory) which can fail with RangeError on memory-constrained
        // Windows systems (oxc-project/oxc#11834), or throw on oversized files.
        if (err instanceof RangeError)
          useRawTransfer = false
        return parseSync(filename, code, defaultOptions).program as Program
      }
    }

    return parseSync(filename, code, defaultOptions).program as Program
  })
}

// oxc-parser < 0.163 ignores `rawTransfer`, and >= 0.163 warns on `experimentalRawTransfer`.
function readsRawTransferOption(parseSync: ParseSync): boolean {
  let read = false
  parseSync('', '', {
    get rawTransfer() {
      read = true
      return false
    },
  })
  return read
}

export function detectImportsOxcSync(
  code: string | MagicString,
  ctx: UnimportContext,
  map: Map<string, Import>,
  options?: InjectImportsOptions,
  id?: string,
): InternalDetectImportResult | undefined {
  return detector?.sync(code, ctx, map, options, id)
}

export function detectImportsOxc(
  code: string | MagicString,
  ctx: UnimportContext,
  options?: InjectImportsOptions,
  id?: string,
) {
  if (detector)
    return detector(code, ctx, options, id)
  detectorPromise ??= loadDetector().then((loaded) => {
    detector = loaded
    return loaded
  })
  return detectorPromise.then(loaded => loaded(code, ctx, options, id))
}
