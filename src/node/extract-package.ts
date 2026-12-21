import type { Import, PackagePreset } from '../types'
import { accessSync, constants, existsSync, promises as fsp } from 'node:fs'
import os from 'node:os'
import { resolveModulePath } from 'exsolve'
import { basename, dirname, join } from 'pathe'
import { scanExportsFast } from './scan-exports-fast'

const CACHE_PATH = /* #__PURE__ */ join(os.tmpdir(), 'unimport')
const RESOLVE_EXTENSIONS = ['.mjs', '.cjs', '.js', '.mts', '.cts', '.ts', '.tsx', '.jsx', '.json']
const RE_JSX_EXT = /\.[jt]sx$/
let CACHE_WRITEABLE: boolean | undefined

export async function resolvePackagePreset(preset: PackagePreset): Promise<Import[]> {
  const scanned: string[] = await extractExports(preset.package, preset.url, preset.cache)

  const filtered = scanned.filter((name) => {
    for (const item of preset.ignore || []) {
      if (typeof item === 'string' && item === name)
        return false

      if (item instanceof RegExp && item.test(name))
        return false

      if (typeof item === 'function' && item(name) === false)
        return false
    }
    return true
  })

  return filtered.map(name => (<Import>{
    from: preset.package,
    name,
  }))
}

async function extractExports(name: string, url?: string, cache = true) {
  const entry = resolveExportsEntry(name, url)

  /* c8 ignore next 8 */
  if (cache && CACHE_WRITEABLE === undefined) {
    try {
      CACHE_WRITEABLE = isWritable(CACHE_PATH)
    }
    catch {
      CACHE_WRITEABLE = false
    }
  }

  const version = cache && CACHE_WRITEABLE ? await readPackageVersion(entry) : undefined
  const cachePath = version && join(CACHE_PATH, `${name}@${version}`, 'exports.json')
  if (cachePath && existsSync(cachePath))
    return JSON.parse(await fsp.readFile(cachePath, 'utf-8'))

  const names = new Set<string>()
  await collectExportNames(entry, names, new Set())
  const scanned = [...names]
  /* c8 ignore next 4 */
  if (cachePath) {
    await fsp.mkdir(dirname(cachePath), { recursive: true })
    await fsp.writeFile(cachePath, JSON.stringify(scanned), 'utf-8')
  }
  return scanned
}

function resolveExportsEntry(id: string, from?: string) {
  return resolveModulePath(id, {
    from,
    extensions: RESOLVE_EXTENSIONS,
    suffixes: ['', '/index'],
    cache: false,
  })
}

async function readPackageVersion(entry: string): Promise<string | undefined> {
  let dir = dirname(entry)
  while (true) {
    const packageJsonPath = join(dir, 'package.json')
    if (existsSync(packageJsonPath)) {
      const pkg = JSON.parse(await fsp.readFile(packageJsonPath, 'utf-8'))
      if (pkg.version || pkg.name)
        return pkg.version
    }
    const parent = dirname(dir)
    if (parent === dir || basename(parent) === 'node_modules')
      return undefined
    dir = parent
  }
}

async function collectExportNames(filepath: string, names: Set<string>, seen: Set<string>) {
  if (seen.has(filepath))
    return
  seen.add(filepath)

  const code = await fsp.readFile(filepath, 'utf-8')
  const scanned = scanExportsFast(code, RE_JSX_EXT.test(filepath))

  for (const exp of scanned.valueExports) {
    if (exp.isDefault)
      continue
    for (const name of exp.names || [])
      names.add(name)
  }
  if (scanned.hasDefault)
    names.add('default')

  for (const exp of scanned.starExports) {
    if (exp.name)
      names.add(exp.name)
    else if (exp.specifier)
      await collectExportNames(resolveExportsEntry(exp.specifier, filepath), names, seen)
  }
}

function isWritable(filename: string): boolean {
  /* c8 ignore next 7 */
  try {
    accessSync(filename, constants.W_OK)
    return true
  }
  catch {
    return false
  }
}
