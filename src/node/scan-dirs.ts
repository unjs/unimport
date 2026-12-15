import type { ESMExport } from 'mlly'
import type { Import, ScanDir, ScanDirExportsOptions } from '../types'

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { findExports, findTypeExports, resolve as mllyResolve } from 'mlly'
import { basename, dirname, isAbsolute, join, normalize, parse as parsePath, resolve } from 'pathe'
import pm from 'picomatch'
import { camelCase } from 'scule'
import { glob } from 'tinyglobby'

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

const FileLookupPatterns = `*.{${FileExtensionLookup.join(',')}}`

const RE_EXCLAMATION_PREFIX = /^!/
const RE_FILE_EXT = /\.\w+$/
const RE_NAME_SEPARATOR = /[-_.]/
const RE_DTS_EXT = /\.d\.[mc]?ts$/
const RE_GLOB_SPECIAL_CHARS = /[*?(){}[\]]/g

function resolveGlobsExclude(glob: string, cwd: string) {
  return `${glob.startsWith('!') ? '!' : ''}${resolve(cwd, glob.replace(RE_EXCLAMATION_PREFIX, ''))}`
}

function escapeGlobBase(pattern: string): string {
  const negated = pattern.startsWith('!')
  const path = negated ? pattern.slice(1) : pattern

  const segments = path.split('/')
  let baseLength = 0
  let current = ''
  for (let i = 0; i < segments.length; i++) {
    current = i === 0 ? (segments[i] || '/') : join(current, segments[i])
    if (!existsSync(current))
      break
    baseLength = i + 1
  }

  const escaped = segments
    .map((segment, i) => i < baseLength ? segment.replace(RE_GLOB_SPECIAL_CHARS, match => `[${match}]`) : segment)
    .join('/')

  return negated ? `!${escaped}` : escaped
}

function joinGlobFilePattern(glob: string, filePattern: string) {
  return join(basename(glob) === '*' ? dirname(glob) : glob, filePattern)
}

function globCwd(globs: string[], fallback: string): string {
  for (const glob of globs) {
    const path = glob.startsWith('!') ? glob.slice(1) : glob
    if (isAbsolute(path))
      return parsePath(path).root
  }
  return fallback
}

export function normalizeScanDirs(dirs: (string | ScanDir)[], options?: ScanDirExportsOptions): Required<ScanDir>[] {
  const topLevelTypes = options?.types ?? true
  const cwd = options?.cwd ?? process.cwd()
  const filePatterns = options?.filePatterns || [FileLookupPatterns]

  return dirs.map((dir) => {
    const isString = typeof dir === 'string'
    const glob = escapeGlobBase(resolveGlobsExclude(isString ? dir : dir.glob, cwd))
    const types = isString ? topLevelTypes : (dir.types ?? topLevelTypes)

    // Ends with a extension, consider as a file
    if (RE_FILE_EXT.test(glob))
      return { glob, types }

    // Otherwise, append the default file patterns `*.{mts,cts,ts,tsx,mjs,cjs,js,jsx}`
    const withFilePatterns = filePatterns.map(filePattern => ({ glob: joinGlobFilePattern(glob, filePattern), types }))
    return [{ glob, types }, ...withFilePatterns]
  }).flat()
}

export async function scanFilesFromDir(dir: ScanDir | ScanDir[], options?: ScanDirExportsOptions) {
  const dirGlobs = (Array.isArray(dir) ? dir : [dir]).map(i => i.glob)
  const files = (await glob(
    dirGlobs,
    {
      absolute: true,
      cwd: globCwd(dirGlobs, options?.cwd || process.cwd()),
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

  const imports = (await Promise.all(files.map(file => scanExports(file, isIncludeTypes(file))))).flat()
  const deduped = dedupeDtsExports(imports)
  return deduped
}

export function dedupeDtsExports(exports: Import[]) {
  // Dedupe imports for the same export name exists in both `.js` and `.d.ts` file,
  // We remove the type-only entry from `.d.ts`
  return exports.filter((i) => {
    if (!i.type)
      return true

    // Only dedupe if the type-only export comes from a .d.ts file
    if (!RE_DTS_EXT.test(i.from))
      return true

    // import enum and class as both value and type, unless the non-dts file already declares one
    if (i.declarationType === 'enum' || i.declarationType === 'const enum' || i.declarationType === 'class')
      return !exports.some(e => e.as === i.as && e.name === i.name && e.type && e.declarationType === i.declarationType && !RE_DTS_EXT.test(e.from))

    return !exports.some(e => e.as === i.as && e.name === i.name && !e.type)
  })
}

export async function scanExports(filepath: string, includeTypes: boolean, seen = new Set<string>()): Promise<Import[]> {
  if (seen.has(filepath)) {
    console.warn(`[unimport] "${filepath}" is already scanned, skipping`)
    return []
  }

  seen.add(filepath)
  const imports: Import[] = []
  const code = await readFile(filepath, 'utf-8')
  const exports = findExports(code)
  const defaultExport = exports.find(i => i.type === 'default')

  if (defaultExport) {
    let name = parsePath(filepath).name
    if (name === 'index')
      name = parsePath(filepath.split('/').slice(0, -1).join('/')).name

    // Only camel-case name if it contains separators by which scule would split,
    // see STR_SPLITTERS: https://github.com/unjs/scule/blob/main/src/index.ts
    const as = RE_NAME_SEPARATOR.test(name) ? camelCase(name) : name
    imports.push({ name: 'default', as, from: filepath })
  }

  async function toImport(exports: ESMExport[], additional?: Partial<Import>) {
    for (const exp of exports) {
      if (exp.type === 'named') {
        for (const name of exp.names)
          imports.push({ name, as: name, from: filepath, ...additional })
      }
      else if (exp.type === 'declaration') {
        for (const name of exp.names) {
          if (JS_RESERVED_WORDS.has(name))
            continue
          imports.push({ name, as: name, from: filepath, ...additional })
          if (exp.declarationType === 'enum' || exp.declarationType === 'const enum' || exp.declarationType === 'class') {
            imports.push({ name, as: name, from: filepath, type: true, declarationType: exp.declarationType, ...additional })
          }
        }
      }
      else if (exp.type === 'star' && exp.specifier) {
        if (exp.name) {
          // export * as foo from './foo'
          imports.push({ name: exp.name, as: exp.name, from: filepath, ...additional })
        }
        else {
          // export * from './foo', scan deeper
          const subfile = exp.specifier
          let subfilepath = resolve(dirname(filepath), subfile)
          let subfilepathResolved = false

          for (const ext of FileExtensionLookup) {
            if (existsSync(`${subfilepath}.${ext}`)) {
              subfilepath = `${subfilepath}.${ext}`
              break
            }
            else if (existsSync(`${subfilepath}/index.${ext}`)) {
              subfilepath = `${subfilepath}/index.${ext}`
              break
            }
          }

          if (existsSync(subfilepath)) {
            subfilepathResolved = true
          }
          else {
            // Try to resolve the module
            try {
              subfilepath = await mllyResolve(exp.specifier)
              subfilepath = normalize(fileURLToPath(subfilepath))
              if (existsSync(subfilepath)) {
                subfilepathResolved = true
              }
            }
            catch {}
          }

          if (!subfilepathResolved) {
            console.warn(`[unimport] failed to resolve "${subfilepath}", skip scanning`)
            continue
          }

          const nested = await scanExports(subfilepath, includeTypes, seen)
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
