import type { ResolveOptions } from 'exsolve'
import { createRequire } from 'node:module'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveModulePath } from 'exsolve'

export function resolveModule(id: string, from?: ResolveOptions['from']): string | undefined {
  // exsolve only searches `node_modules`, so Yarn Plug'n'Play needs its patched `require.resolve`
  if (process.versions.pnp) {
    try {
      return createRequire(import.meta.url).resolve(id, { paths: toRequirePaths(from) })
    }
    catch {}
  }
  return resolveModulePath(id, { from, try: true, cache: false })
}

export function importModule<T>(path: string): Promise<T> {
  return import(pathToFileURL(path).href)
}

function toRequirePaths(from: ResolveOptions['from']): string[] {
  const bases = from === undefined ? [process.cwd()] : Array.isArray(from) ? from : [from]
  return bases.map(base => typeof base === 'string' && !base.startsWith('file:') ? base : fileURLToPath(base))
}
