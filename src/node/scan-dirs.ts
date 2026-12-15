import type { ESMExport } from 'mlly'
import type { Import, ScanDir, ScanDirExportsOptions } from '../types'

import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { findExports, findTypeExports, resolve as mllyResolve } from 'mlly'
import { basename, dirname, join, normalize, parse as parsePath, resolve } from 'pathe'
import pm from 'picomatch'
import { camelCase } from 'scule'
import { escapePath, glob } from 'tinyglobby'

// JavaScript reserved words and keywords that mlly's regex parser may
// incorrectly capture as export names from declaration expressions.
// See: https://github.com/unjs/unimport/issues/303
const JS_RESERVED_WORDS = new Set([
  // Keywords
  'abstract',
  'arguments',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'eval',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'of',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
])

const FileExtensionLookup = [
  'mts',
  'cts',
  'ts',
  'tsx',
  'mjs',
  'cjs',
  'js',
  'jsx',
]

const SubfileExtensionLookup = [
  ...FileExtensionLookup,
  'd.mts',
  'd.cts',
  'd.ts',
]

const FileLookupPatterns = `*.{${FileExtensionLookup.join(',')}}`

const RE_EXCLAMATION_PREFIX = /^!/
const RE_FILE_EXT = /\.\w+$/
const RE_NAME_SEPARATOR = /[-_.]/
const RE_DTS_EXT = /\.d\.[mc]?ts$/
const RE_EXPORT_DEFAULT = /^export\s+default\b/

function resolveGlobsExclude(glob: string, cwd: string) {
  return `${glob.startsWith('!') ? '!' : ''}${resolve(cwd, glob.replace(RE_EXCLAMATION_PREFIX, ''))}`
}

function escapeGlobBase(pattern: string): string {
  const negated = pattern.startsWith('!')
  const path = negated ? pattern.slice(1) : pattern

  let base = path
  while (base && !existsSync(base)) {
    const parent = dirname(base)
    if (parent === base || !path.startsWith(parent))
      return pattern
    base = parent
  }

  if (!base)
    return pattern

  const escaped = escapePath(base) + path.slice(base.length)
  return negated ? `!${escaped}` : escaped
}

function joinGlobFilePattern(glob: string, filePattern: string) {
  return join(basename(glob) === '*' ? dirname(glob) : glob, filePattern)
}

export function normalizeScanDirs(dirs: (string | ScanDir)[], options?: ScanDirExportsOptions): Required<ScanDir>[] {
  const topLevelTypes = options?.types ?? true
  const cwd = options?.cwd ?? process.cwd()
  const filePatterns = options?.filePatterns || [FileLookupPatterns]

  return dirs.map((dir) => {
    const isString = typeof dir === 'string'
    const glob = resolveGlobsExclude(isString ? dir : dir.glob, cwd)
    const types = isString ? topLevelTypes : (dir.types ?? topLevelTypes)

    // Ends with a extension, consider as a file
    if (RE_FILE_EXT.test(glob))
      return { glob: escapeGlobBase(glob), types }

    // Otherwise, append the default file patterns `*.{mts,cts,ts,tsx,mjs,cjs,js,jsx}`
    const withFilePatterns = filePatterns.map(filePattern => ({ glob: escapeGlobBase(joinGlobFilePattern(glob, filePattern)), types }))
    return [{ glob: escapeGlobBase(glob), types }, ...withFilePatterns]
  }).flat()
}

export async function scanFilesFromDir(dir: ScanDir | ScanDir[], options?: ScanDirExportsOptions) {
  const dirGlobs = (Array.isArray(dir) ? dir : [dir]).map(i => i.glob)
  const files = (await glob(
    dirGlobs,
    {
      absolute: true,
      cwd: options?.cwd || process.cwd(),
      onlyFiles: true,
      followSymbolicLinks: true,
      expandDirectories: false,
    },
  ))
    .map(i => normalize(i))

  const fileFilter = options?.fileFilter || (() => true)

  const dirMatchers = dirGlobs.map(glob => pm(glob))
  const indexOfDirs = (file: string) => dirMatchers.findIndex(match => match(file))
  const fileSortByDirs = files.reduce((acc, file) => {
    const index = indexOfDirs(file)
    if (acc[index])
      acc[index].push(normalize(file))
    else
      acc[index] = [normalize(file)]
    return acc
  }, [] as string[][]).map(files => files.sort()).flat()

  return fileSortByDirs.filter(fileFilter)
}

export async function scanDirExports(dirs: (string | ScanDir)[], options?: ScanDirExportsOptions) {
  const normalizedDirs = normalizeScanDirs(dirs, options)
  const files = await scanFilesFromDir(normalizedDirs, options)

  const includeTypesDirs = normalizedDirs.filter(dir => !dir.glob.startsWith('!') && dir.types)
  const includeTypesMatchers = includeTypesDirs.map(dir => pm(dir.glob))
  const isIncludeTypes = (file: string) => includeTypesMatchers.some(match => match(file))

  const imports = (await Promise.all(files.map(file => scanExports(file, isIncludeTypes(file), undefined, options)))).flat()
  const deduped = dedupeDtsExports(imports)
  return deduped
}

function isDualDeclarationType(type: Import['declarationType']): type is 'enum' | 'const enum' | 'class' {
  return type === 'enum' || type === 'const enum' || type === 'class'
}

export function dedupeDtsExports(exports: Import[]) {
  // Dedupe imports for the same export name exists in both `.js` and `.d.ts` file,
  // We remove the type-only entry from `.d.ts`
  const valueExports = new Map<string | undefined, Set<string>>()
  const nonDtsTypedExports = new Map<string, Map<string | undefined, Set<string>>>()

  for (const e of exports) {
    if (!e.type) {
      let names = valueExports.get(e.as)
      if (!names)
        valueExports.set(e.as, names = new Set())
      names.add(e.name)
    }
    else if (isDualDeclarationType(e.declarationType) && !RE_DTS_EXT.test(e.from)) {
      let byAs = nonDtsTypedExports.get(e.declarationType)
      if (!byAs)
        nonDtsTypedExports.set(e.declarationType, byAs = new Map())
      let names = byAs.get(e.as)
      if (!names)
        byAs.set(e.as, names = new Set())
      names.add(e.name)
    }
  }

  return exports.filter((i) => {
    if (!i.type)
      return true

    // Only dedupe if the type-only export comes from a .d.ts file
    if (!RE_DTS_EXT.test(i.from))
      return true

    // import enum and class as both value and type, unless the non-dts file already declares one
    if (isDualDeclarationType(i.declarationType))
      return !nonDtsTypedExports.get(i.declarationType)?.get(i.as)?.has(i.name)

    return !valueExports.get(i.as)?.has(i.name)
  })
}

function isFile(filepath: string) {
  try {
    return statSync(filepath).isFile()
  }
  catch {
    return false
  }
}

function resolveSubfile(filepath: string): string | undefined {
  for (const ext of SubfileExtensionLookup) {
    if (isFile(`${filepath}.${ext}`))
      return `${filepath}.${ext}`
    if (isFile(`${filepath}/index.${ext}`))
      return `${filepath}/index.${ext}`
  }
  if (isFile(filepath))
    return filepath
}

async function resolveSubfileSpecifier(specifier: string, filepath: string, options?: ScanDirExportsOptions): Promise<string | undefined> {
  // 1. Relative to the file being scanned
  const relative = resolveSubfile(resolve(dirname(filepath), specifier))
  if (relative)
    return relative

  // 2. User provided resolver, so aliases (e.g. Nuxt's `#shared/...`) can be followed
  if (options?.resolveId) {
    try {
      const resolved = await options.resolveId(specifier, filepath)
      if (resolved) {
        const withExtension = resolveSubfile(resolve(dirname(filepath), resolved))
        if (withExtension)
          return withExtension
      }
    }
    catch {}
  }

  // 3. Module resolution, relative to the file being scanned so that bare
  //    specifiers re-exported by an alias target resolve from that target's
  //    location rather than from the current working directory.
  try {
    const resolved = normalize(fileURLToPath(await mllyResolve(specifier, { url: pathToFileURL(filepath) })))
    if (isFile(resolved))
      return resolved
  }
  catch {}

  return undefined
}

export async function scanExports(filepath: string, includeTypes: boolean, seen = new Set<string>(), options?: ScanDirExportsOptions): Promise<Import[]> {
  if (seen.has(filepath)) {
    console.warn(`[unimport] "${filepath}" is already scanned, skipping`)
    return []
  }

  seen.add(filepath)
  const imports: Import[] = []
  const code = await readFile(filepath, 'utf-8')
  const exports = findExports(code)
  const defaultExport = exports.find(i => i.type === 'default')

  let defaultAs: string | undefined
  if (defaultExport) {
    let name = parsePath(filepath).name
    if (name === 'index')
      name = parsePath(filepath.split('/').slice(0, -1).join('/')).name

    // Only camel-case name if it contains separators by which scule would split,
    // see STR_SPLITTERS: https://github.com/unjs/scule/blob/main/src/index.ts
    defaultAs = RE_NAME_SEPARATOR.test(name) ? camelCase(name) : name
    imports.push({ name: 'default', as: defaultAs, from: filepath })
  }

  async function toImport(exports: ESMExport[], additional?: Partial<Import>) {
    for (const exp of exports) {
      if (exp.type === 'named') {
        for (const name of exp.names)
          imports.push({ name, as: name, from: filepath, ...additional })
      }
      else if (exp.type === 'declaration') {
        // `export default class X` is reported by `findExports` as both a default
        // export and a declaration, but it has no named export. Skip the named
        // value import so it does not shadow the default import, and emit the
        // type entry under `default` with the default export's alias.
        const isDefaultExport = RE_EXPORT_DEFAULT.test(exp.code)
        for (const name of exp.names) {
          if (JS_RESERVED_WORDS.has(name))
            continue
          if (!isDefaultExport)
            imports.push({ name, as: name, from: filepath, ...additional })
          if (exp.declarationType === 'enum' || exp.declarationType === 'const enum' || exp.declarationType === 'class') {
            imports.push({
              name: isDefaultExport ? 'default' : name,
              as: isDefaultExport ? (defaultAs ?? name) : name,
              from: filepath,
              type: true,
              declarationType: exp.declarationType,
              ...additional,
            })
          }
        }
      }
      else if (exp.type === 'star' && exp.specifier) {
        if (exp.name) {
          // export * as foo from './foo'
          imports.push({ name: exp.name, as: exp.name, from: filepath, ...additional })
          if (includeTypes && !additional?.type) {
            imports.push({ name: exp.name, as: exp.name, from: filepath, type: true, ...additional })
          }
        }
        else {
          // export * from './foo', scan deeper
          const subfilepath = await resolveSubfileSpecifier(exp.specifier, filepath, options)

          if (!subfilepath) {
            console.warn(`[unimport] failed to resolve "${exp.specifier}" from "${filepath}", skip scanning`)
            continue
          }

          const nested = await scanExports(subfilepath, includeTypes, seen, options)
          imports.push(...(additional
            ? nested.map(i => ({ ...i, ...additional }))
            : nested
          ))
        }
      }
    }
  }

  const isDts = filepath.match(RE_DTS_EXT)

  if (isDts) {
    if (includeTypes) {
      await toImport(exports, { type: true })
      await toImport(findTypeExports(code), { type: true })
    }
  }
  else {
    await toImport(exports)
    if (includeTypes)
      await toImport(findTypeExports(code), { type: true })
  }

  return imports
}
