import type { ResolveOptions } from 'exsolve'
import { pathToFileURL } from 'node:url'
import { resolveModulePath } from 'exsolve'

export function resolveModule(id: string, from?: ResolveOptions['from']): string | undefined {
  return resolveModulePath(id, { from, try: true, cache: false })
}

export function importModule<T>(path: string): Promise<T> {
  return import(pathToFileURL(path).href)
}
