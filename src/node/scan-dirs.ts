import type { Import, ScanDir, ScanDirExportsOptions } from '../types'
import type { FastExport } from './scan-exports-fast'

import { existsSync, readFileSync, statSync } from 'node:fs'
import { posix } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve as mllyResolve } from 'mlly'
import { basename, dirname, join, normalize, parse as parsePath, resolve } from 'pathe'
import pm from 'picomatch'
import { camelCase } from 'scule'
import { escapePath, glob } from 'tinyglobby'
import { scanExportsFast } from './scan-exports-fast'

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
const RE_JSX_EXT = /\.[jt]sx$/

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

interface ScannedDirFiles {
  files: string[]
  fileDirIndices: number[] | undefined
  dirMatchers: (((input: string) => boolean) | undefined)[] | undefined
}

interface ParsedGlobPattern {
  base: string
  remainder: string
  isDynamic: boolean
}

interface ParsedNegation {
  absBase: string
  remainder: string
  isDynamic: boolean
  getMatcher: () => (input: string) => boolean
}

const RE_WIN_DRIVE = /^[A-Z]:$/i
const RE_WIN32_NON_ESCAPE_BACKSLASH = /\\(?![()[\]{}!*+?@|])/g
const IS_WIN = process.platform === 'win32'

function isGlobMeta(str: string, index: number): boolean {
  const ch = str.charCodeAt(index)
  if (
    ch === 42 || ch === 63 || ch === 91 || ch === 93
    || ch === 123 || ch === 125 || ch === 40 || ch === 41 || ch === 124
  ) {
    return true
  }
  if ((ch === 33 || ch === 43 || ch === 64) && str.charCodeAt(index + 1) === 40)
    return true
  return false
}

function extractStaticBase(pattern: string): ParsedGlobPattern {
  if (!pattern)
    return { base: '', remainder: '', isDynamic: false }

  const slashNormalized = IS_WIN ? pattern.replace(RE_WIN32_NON_ESCAPE_BACKSLASH, '/') : pattern
  const normalized = posix.normalize(slashNormalized)
  const trimmed = normalized.length > 1 && normalized.endsWith('/') && !(normalized.length === 3 && normalized[1] === ':')
    ? normalized.slice(0, -1)
    : normalized

  if (!trimmed)
    return { base: '', remainder: '', isDynamic: false }

  const staticSegments: string[] = []
  const len = trimmed.length
  let segStart = 0

  while (segStart <= len) {
    const slashIdx = trimmed.indexOf('/', segStart)
    const segEnd = slashIdx === -1 ? len : slashIdx

    let unescaped = ''
    let dynamic = false
    for (let i = segStart; i < segEnd; i++) {
      const ch = trimmed.charCodeAt(i)
      if (ch === 92 && i + 1 < segEnd) {
        unescaped += trimmed[i + 1]
        i++
        continue
      }
      if (isGlobMeta(trimmed, i)) {
        dynamic = true
        break
      }
      unescaped += trimmed[i]
    }

    if (dynamic) {
      let base = ''
      if (staticSegments.length === 1 && staticSegments[0] === '')
        base = '/'
      else if (staticSegments.length === 1 && RE_WIN_DRIVE.test(staticSegments[0]))
        base = `${staticSegments[0]}/`
      else if (staticSegments.length > 0)
        base = staticSegments.join('/')
      return { base, remainder: trimmed.slice(segStart), isDynamic: true }
    }

    staticSegments.push(unescaped)
    if (slashIdx === -1)
      break
    segStart = slashIdx + 1
  }

  let base = ''
  if (staticSegments.length === 1 && staticSegments[0] === '')
    base = '/'
  else if (staticSegments.length === 1 && RE_WIN_DRIVE.test(staticSegments[0]))
    base = `${staticSegments[0]}/`
  else
    base = staticSegments.join('/')

  return { base, remainder: '', isDynamic: false }
}

function escapeLeadingBang(pattern: string): string {
  return pattern[0] === '!' && pattern[1] !== '(' ? `\\${pattern}` : pattern
}

function buildAbsolutePattern(absBase: string, remainder: string, isDynamic: boolean): string {
  const escapedBase = escapePath(absBase)
  if (!isDynamic)
    return escapedBase
  return escapedBase.endsWith('/') ? `${escapedBase}${remainder}` : `${escapedBase}/${remainder}`
}

function isSubpath(child: string, parent: string): boolean {
  if (child === parent)
    return false
  if (parent.endsWith('/'))
    return child.startsWith(parent)
  return child.startsWith(`${parent}/`)
}

function isPathExcluded(file: string, neg: ParsedNegation): boolean {
  if (!neg.isDynamic)
    return file === neg.absBase || isSubpath(file, neg.absBase)
  if (file !== neg.absBase && !isSubpath(file, neg.absBase))
    return false
  const matcher = neg.getMatcher()
  if (matcher(file))
    return true
  let current = dirname(file)
  while (current !== file && isSubpath(current, neg.absBase)) {
    if (matcher(current))
      return true
    const parent = dirname(current)
    if (parent === current)
      break
    current = parent
  }
  return false
}

async function scanDirFiles(dirs: ScanDir[], options?: ScanDirExportsOptions, trackDirIndices = false): Promise<ScannedDirFiles> {
  const dirGlobs = dirs.map(i => i.glob)
  const fallbackCwd = resolve(options?.cwd || process.cwd())

  const positives: Array<{ parsed: ParsedGlobPattern, absBase: string }> = []
  const positiveAbsPatterns: (string | undefined)[] = Array.from({ length: dirGlobs.length })
  const negations: ParsedNegation[] = []

  for (let i = 0; i < dirGlobs.length; i++) {
    const pattern = dirGlobs[i]
    if (!pattern)
      continue
    if (pattern[0] !== '!' || pattern[1] === '(') {
      const parsed = extractStaticBase(pattern)
      const absBase = parsed.base ? resolve(fallbackCwd, parsed.base) : fallbackCwd
      positives.push({ parsed, absBase })
      positiveAbsPatterns[i] = buildAbsolutePattern(absBase, parsed.remainder, parsed.isDynamic)
    }
    else if (pattern[1] !== '!' || pattern[2] === '(') {
      const parsed = extractStaticBase(pattern.slice(1))
      const absBase = parsed.base ? resolve(fallbackCwd, parsed.base) : fallbackCwd
      let compiled: ((input: string) => boolean) | undefined
      negations.push({
        absBase,
        remainder: parsed.remainder,
        isDynamic: parsed.isDynamic,
        getMatcher() {
          if (!compiled)
            compiled = pm(buildAbsolutePattern(absBase, parsed.remainder, parsed.isDynamic), { posix: true })
          return compiled
        },
      })
    }
  }

  const statCache = new Map<string, 'dir' | 'file' | 'missing'>()
  function statPath(path: string): 'dir' | 'file' | 'missing' {
    let kind = statCache.get(path)
    if (kind !== undefined)
      return kind
    try {
      const st = statSync(path)
      kind = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'missing'
    }
    catch {
      kind = 'missing'
    }
    statCache.set(path, kind)
    return kind
  }

  const directFiles: string[] = []
  const groupsByCwd = new Map<string, string[]>()

  for (let i = 0; i < positives.length; i++) {
    const { parsed, absBase } = positives[i]
    const kind = statPath(absBase)
    if (kind === 'missing')
      continue
    if (!parsed.isDynamic) {
      if (kind === 'file')
        directFiles.push(normalize(absBase))
      continue
    }
    if (kind !== 'dir')
      continue
    let group = groupsByCwd.get(absBase)
    if (!group) {
      group = []
      groupsByCwd.set(absBase, group)
    }
    group.push(escapeLeadingBang(parsed.remainder))
  }

  if (groupsByCwd.size === 0 && directFiles.length === 0) {
    return {
      files: [],
      fileDirIndices: trackDirIndices ? [] : undefined,
      dirMatchers: undefined,
    }
  }

  const globTasks: Promise<{ files: string[], postNegations: ParsedNegation[] }>[] = []
  for (const [groupCwd, patterns] of groupsByCwd) {
    let groupExcluded = false
    const localNegations: string[] = []
    const postNegations: ParsedNegation[] = []

    for (let i = 0; i < negations.length; i++) {
      const neg = negations[i]
      if (!neg.isDynamic && (neg.absBase === groupCwd || isSubpath(groupCwd, neg.absBase))) {
        groupExcluded = true
        break
      }
      if (neg.absBase === groupCwd) {
        localNegations.push(`!${escapeLeadingBang(neg.remainder)}`)
      }
      else if (isSubpath(neg.absBase, groupCwd)) {
        const relBase = neg.absBase.slice(groupCwd.endsWith('/') ? groupCwd.length : groupCwd.length + 1)
        const escapedRel = escapePath(relBase)
        localNegations.push(neg.isDynamic ? `!${escapedRel}/${neg.remainder}` : `!${escapedRel}`)
      }
      else if (isSubpath(groupCwd, neg.absBase)) {
        postNegations.push(neg)
      }
    }

    if (groupExcluded)
      continue

    const groupPatterns = localNegations.length > 0 ? [...patterns, ...localNegations] : patterns
    globTasks.push(
      glob(
        groupPatterns,
        {
          absolute: true,
          cwd: groupCwd,
          onlyFiles: true,
          followSymbolicLinks: true,
          expandDirectories: false,
        },
      ).then(files => ({ files, postNegations })),
    )
  }

  const globResults = globTasks.length > 0 ? await Promise.all(globTasks) : []

  const fileFilter = options?.fileFilter
  const seen = new Set<string>()
  const files: string[] = []

  for (let i = 0; i < directFiles.length; i++) {
    const file = directFiles[i]
    if (seen.has(file))
      continue
    let excluded = false
    for (let j = 0; j < negations.length; j++) {
      if (isPathExcluded(file, negations[j])) {
        excluded = true
        break
      }
    }
    if (excluded)
      continue
    seen.add(file)
    if (!fileFilter || fileFilter(file))
      files.push(file)
  }

  for (let r = 0; r < globResults.length; r++) {
    const { files: rawFiles, postNegations } = globResults[r]
    for (let i = 0; i < rawFiles.length; i++) {
      const file = normalize(rawFiles[i])
      if (seen.has(file))
        continue
      if (postNegations.length > 0) {
        let excluded = false
        for (let j = 0; j < postNegations.length; j++) {
          if (isPathExcluded(file, postNegations[j])) {
            excluded = true
            break
          }
        }
        if (excluded)
          continue
      }
      seen.add(file)
      if (!fileFilter || fileFilter(file))
        files.push(file)
    }
  }

  if (files.length === 0) {
    return {
      files: [],
      fileDirIndices: trackDirIndices ? [] : undefined,
      dirMatchers: undefined,
    }
  }

  if (dirs.length <= 1) {
    files.sort()
    return {
      files,
      fileDirIndices: trackDirIndices ? files.map(() => 0) : undefined,
      dirMatchers: undefined,
    }
  }

  const dirMatchers = positiveAbsPatterns.map(p => p ? pm(p, { posix: true }) : undefined)
  const buckets: (string[] | undefined)[] = Array.from({ length: dirMatchers.length })

  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    let index = -1
    for (let j = 0; j < dirMatchers.length; j++) {
      const match = dirMatchers[j]
      if (match && match(file)) {
        index = j
        break
      }
    }
    if (index >= 0) {
      let bucket = buckets[index]
      if (!bucket)
        buckets[index] = bucket = []
      bucket.push(file)
    }
  }

  const sortedFiles: string[] = []
  const fileDirIndices: number[] | undefined = trackDirIndices ? [] : undefined
  for (let j = 0; j < buckets.length; j++) {
    const bucket = buckets[j]
    if (!bucket)
      continue
    bucket.sort()
    for (let k = 0; k < bucket.length; k++) {
      sortedFiles.push(bucket[k])
      if (fileDirIndices)
        fileDirIndices.push(j)
    }
  }

  return {
    files: sortedFiles,
    fileDirIndices,
    dirMatchers,
  }
}

export async function scanFilesFromDir(dir: ScanDir | ScanDir[], options?: ScanDirExportsOptions) {
  const dirs = Array.isArray(dir) ? dir : [dir]
  const { files } = await scanDirFiles(dirs, options, false)
  return files
}

export async function scanDirExports(dirs: (string | ScanDir)[], options?: ScanDirExportsOptions) {
  const normalizedDirs = normalizeScanDirs(dirs, options)

  let hasTrue = false
  let hasFalse = false
  for (let i = 0; i < normalizedDirs.length; i++) {
    const dir = normalizedDirs[i]
    if (!dir.glob.startsWith('!')) {
      if (dir.types)
        hasTrue = true
      else
        hasFalse = true
    }
  }
  const mixedTypes = hasTrue && hasFalse

  const { files, fileDirIndices, dirMatchers } = await scanDirFiles(normalizedDirs, options, mixedTypes)
  if (files.length === 0)
    return []

  let typeMatchers: ((input: string) => boolean)[] | undefined
  if (mixedTypes) {
    typeMatchers = []
    for (let i = 0; i < normalizedDirs.length; i++) {
      const dir = normalizedDirs[i]
      if (!dir.glob.startsWith('!') && dir.types)
        typeMatchers.push(dirMatchers?.[i] ?? pm(dir.glob))
    }
  }

  const results: (Import[] | Promise<Import[]>)[] = Array.from({ length: files.length })
  let hasAsync = false

  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      let includeTypes: boolean
      if (!mixedTypes) {
        includeTypes = hasTrue
      }
      else {
        const dirIdx = fileDirIndices![i]
        const matchedDir = dirIdx >= 0 ? normalizedDirs[dirIdx] : undefined
        if (matchedDir && !matchedDir.glob.startsWith('!') && matchedDir.types)
          includeTypes = true
        else
          includeTypes = typeMatchers!.some(match => match(file))
      }

      const r = scanExportsInternal(file, includeTypes, undefined, options)
      if (r instanceof Promise)
        hasAsync = true
      results[i] = r
    }
  }
  catch (err) {
    if (hasAsync) {
      for (let i = 0; i < results.length; i++) {
        const r = results[i]
        if (r instanceof Promise)
          r.catch(() => {})
      }
    }
    throw err
  }

  const resolved = hasAsync ? await Promise.all(results) : (results as Import[][])
  const imports: Import[] = []
  for (let i = 0; i < resolved.length; i++) {
    const list = resolved[i]
    for (let j = 0; j < list.length; j++)
      imports.push(list[j])
  }

  return dedupeDtsExports(imports)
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

function pushLocalExports(
  exports: FastExport[],
  filepath: string,
  defaultAs: string | undefined,
  imports: Import[],
  additional?: Partial<Import>,
): void {
  for (let i = 0; i < exports.length; i++) {
    const exp = exports[i]
    const names = exp.names
    if (!names)
      continue
    if (exp.type === 'named') {
      for (let j = 0; j < names.length; j++) {
        const name = names[j]
        imports.push({ name, as: name, from: filepath, ...additional })
      }
    }
    else if (exp.type === 'declaration') {
      const isDefaultExport = exp.isDefault === true
      for (let j = 0; j < names.length; j++) {
        const name = names[j]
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
  }
}

async function resolveStarExportsAsync(
  starExports: FastExport[],
  filepath: string,
  includeTypes: boolean,
  seen: Set<string>,
  imports: Import[],
  options?: ScanDirExportsOptions,
  additional?: Partial<Import>,
): Promise<void> {
  for (let i = 0; i < starExports.length; i++) {
    const exp = starExports[i]
    if (!exp.specifier)
      continue
    if (exp.name) {
      imports.push({ name: exp.name, as: exp.name, from: filepath, ...additional })
      if (includeTypes && !additional?.type)
        imports.push({ name: exp.name, as: exp.name, from: filepath, type: true, ...additional })
    }
    else {
      const subfilepath = await resolveSubfileSpecifier(exp.specifier, filepath, options)
      if (!subfilepath) {
        console.warn(`[unimport] failed to resolve "${exp.specifier}" from "${filepath}", skip scanning`)
        continue
      }
      const nested = await scanExports(subfilepath, includeTypes, seen, options)
      for (let j = 0; j < nested.length; j++)
        imports.push(additional ? { ...nested[j], ...additional } : nested[j])
    }
  }
}

function scanExportsInternal(
  filepath: string,
  includeTypes: boolean,
  seen?: Set<string>,
  options?: ScanDirExportsOptions,
): Import[] | Promise<Import[]> {
  if (seen) {
    if (seen.has(filepath)) {
      console.warn(`[unimport] "${filepath}" is already scanned, skipping`)
      return []
    }
    seen.add(filepath)
  }

  const imports: Import[] = []
  const code = readFileSync(filepath, 'utf-8')
  const scanned = scanExportsFast(code, RE_JSX_EXT.test(filepath))

  let defaultAs: string | undefined
  if (scanned.hasDefault) {
    let name = parsePath(filepath).name
    if (name === 'index')
      name = parsePath(filepath.split('/').slice(0, -1).join('/')).name

    // Only camel-case name if it contains separators by which scule would split,
    // see STR_SPLITTERS: https://github.com/unjs/scule/blob/main/src/index.ts
    defaultAs = RE_NAME_SEPARATOR.test(name) ? camelCase(name) : name
    imports.push({ name: 'default', as: defaultAs, from: filepath })
  }

  const isDts = RE_DTS_EXT.test(filepath)
  if (isDts && !includeTypes)
    return imports

  const typeAdditional: Partial<Import> = { type: true }
  const valueAdditional = isDts ? typeAdditional : undefined
  const hasStars = scanned.starExports.length > 0 || (includeTypes && scanned.typeStarExports.length > 0)

  if (!hasStars) {
    pushLocalExports(scanned.valueExports, filepath, defaultAs, imports, valueAdditional)
    if (includeTypes)
      pushLocalExports(scanned.typeExports, filepath, defaultAs, imports, typeAdditional)
    return imports
  }

  const activeSeen = seen ?? new Set<string>([filepath])
  return (async () => {
    pushLocalExports(scanned.valueExports, filepath, defaultAs, imports, valueAdditional)
    await resolveStarExportsAsync(scanned.starExports, filepath, includeTypes, activeSeen, imports, options, valueAdditional)
    if (includeTypes) {
      pushLocalExports(scanned.typeExports, filepath, defaultAs, imports, typeAdditional)
      await resolveStarExportsAsync(scanned.typeStarExports, filepath, includeTypes, activeSeen, imports, options, typeAdditional)
    }
    return imports
  })()
}

export async function scanExports(filepath: string, includeTypes: boolean, seen = new Set<string>(), options?: ScanDirExportsOptions): Promise<Import[]> {
  return scanExportsInternal(filepath, includeTypes, seen, options)
}
