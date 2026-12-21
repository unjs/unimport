import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { createUnimport, resolvePreset, scanDirExports } from 'unimport'

function createSyntheticImports(count = 500, directiveCount = 30) {
  const imports = []
  const bareSources = ['vue', 'vue-router', 'pinia', '@vueuse/core', 'h3', 'ofetch', '#app', '#imports']
  const prefixes = ['use', 'define', 'create', 'resolve', 'parse', 'format', 'watch', 'computed', 'navigate', 'fetch', 'provide', 'inject', 'on', 'is', 'to', 'with', 'get', 'set', 'has', 'clear']
  const nouns = ['Route', 'Router', 'Fetch', 'State', 'Cookie', 'Error', 'Head', 'App', 'Config', 'Nuxt', 'Runtime', 'Async', 'Data', 'Store', 'Ref', 'Reactive', 'Effect', 'Scope', 'Meta', 'Payload', 'Component', 'Directive', 'Plugin', 'Middleware', 'Layout']

  for (let i = 0; i < count; i++) {
    const isType = i % 5 === 4
    const isBare = i < 160
    const from = isBare
      ? bareSources[i % bareSources.length]
      : `/project/src/${i % 2 === 0 ? 'composables' : 'utils'}/module-${String((i * 17) % 40).padStart(2, '0')}.${i % 3 === 0 ? 'mjs' : 'ts'}`

    if (i % 50 === 0 && !isType) {
      imports.push({
        name: '*',
        as: `Ns${nouns[(i * 3) % nouns.length]}${i}`,
        from,
      })
      continue
    }

    const baseName = `${isType ? 'Type' : ''}${prefixes[(i * 7) % prefixes.length]}${nouns[(i * 13) % nouns.length]}${i}`

    const entry = {
      name: baseName,
      as: i % 17 === 0 ? `aliased${nouns[(i * 5) % nouns.length]}${i}` : baseName,
      from,
    }

    if (isType)
      entry.type = true

    imports.push(entry)
  }

  for (let i = 0; i < directiveCount; i++) {
    const isDefault = i % 2 === 0
    imports.push({
      name: isDefault ? 'default' : `vCustomDir${String(i).padStart(2, '0')}`,
      as: isDefault ? `CustomDir${String(i).padStart(2, '0')}` : `vCustomDir${String(i).padStart(2, '0')}`,
      from: `/project/src/directives/${isDefault ? `v-custom-dir-${String(i).padStart(2, '0')}` : `custom-dir-${String(i).padStart(2, '0')}`}.ts`,
      meta: { vueDirective: true },
    })
  }

  return imports
}

function createCodeCorpus(imports, fileCount = 100) {
  const valueNames = imports.filter(i => !i.type && !i.meta?.vueDirective).map(i => i.as)
  const files = []
  for (let i = 0; i < fileCount; i++) {
    if (i % 5 === 0) {
      // Zero-hit file
      files.push({
        id: `/project/src/plain/file-${i}.ts`,
        code: [
          `export const value${i} = ${i}`,
          `export function compute${i}(a: number, b: number) {`,
          `  // comment mentioning nothing auto-imported`,
          `  const label = 'plain-string-${i}'`,
          `  return { label, total: a + b + value${i} }`,
          `}`,
        ].join('\n'),
      })
    }
    else {
      const fnA = valueNames[(i * 3) % valueNames.length]
      const fnB = valueNames[(i * 7 + 1) % valueNames.length]
      const fnC = valueNames[(i * 11 + 2) % valueNames.length]
      files.push({
        id: `/project/src/components/Comp${i}.ts`,
        code: [
          `import { existing${i} } from 'vue'`,
          `import { helper } from './local-${i % 10}'`,
          ``,
          `// Auto-imported composables in component ${i}`,
          `export function setupComp${i}(input: string) {`,
          `  const a = ${fnA}(input)`,
          `  const b = ${fnB}(a, existing${i})`,
          `  const c = ${fnC}(b, helper)`,
          `  const msg = \`result: \${String(c)} // ${fnA}\``,
          `  return { a, b, c, msg }`,
          `}`,
        ].join('\n'),
      })
    }
  }
  return files
}

function createVueTemplateCorpus(imports, fileCount = 100) {
  const valueNames = imports.filter(i => !i.type && !i.meta?.vueDirective).map(i => i.as)
  const files = []
  for (let i = 0; i < fileCount; i++) {
    const fnA = valueNames[(i * 3) % valueNames.length]
    const fnB = valueNames[(i * 7 + 1) % valueNames.length]
    const fnC = valueNames[(i * 11 + 2) % valueNames.length]
    files.push({
      id: `/project/src/components/Template${i}.vue`,
      code: [
        `import { toDisplayString as _toDisplayString, createElementVNode as _createElementVNode, openBlock as _openBlock, createElementBlock as _createElementBlock } from "vue"`,
        `export function render(_ctx, _cache) {`,
        `  return (_openBlock(), _createElementBlock("div", null, [`,
        `    _createElementVNode("span", null, _toDisplayString(_ctx.${fnA}()), 1),`,
        `    _createElementVNode("span", null, _toDisplayString(_ctx.${fnB} + _ctx.localProp), 1),`,
        `    _createElementVNode("span", null, _toDisplayString(_ctx.${fnC} && _ctx.${fnA}), 1),`,
        `  ]))`,
        `}`,
      ].join('\n'),
    })
  }
  return files
}

function createVueDirectiveCorpus(fileCount = 100, directiveCount = 30) {
  const files = []
  for (let i = 0; i < fileCount; i++) {
    const d1 = String(i % directiveCount).padStart(2, '0')
    const d2 = String((i + 7) % directiveCount).padStart(2, '0')
    const d3 = String((i + 13) % directiveCount).padStart(2, '0')
    files.push({
      id: `/project/src/components/Directive${i}.vue`,
      code: [
        `import { resolveDirective as _resolveDirective, withDirectives as _withDirectives, openBlock as _openBlock, createElementBlock as _createElementBlock } from "vue"`,
        `export function render(_ctx, _cache) {`,
        `  const _directive_a = _resolveDirective("custom-dir${d1}")`,
        `  const _directive_b = _resolveDirective("custom-dir${d2}")`,
        `  const _directive_c = _resolveDirective("custom-dir${d3}")`,
        `  return _withDirectives((_openBlock(), _createElementBlock("div", null, null, 512)), [`,
        `    [_directive_a],`,
        `    [_directive_b],`,
        `    [_directive_c],`,
        `  ])`,
        `}`,
      ].join('\n'),
    })
  }
  return files
}

async function createTempScanDir(fileCount = 80) {
  const root = await mkdtemp(join(tmpdir(), 'unimport-bench-'))
  const dirs = ['composables', 'utils', 'composables/nested']
  for (const dir of dirs)
    await mkdir(join(root, dir), { recursive: true })

  const writes = []
  for (let i = 0; i < fileCount; i++) {
    const subdir = dirs[i % dirs.length]
    const ext = i % 4 === 0 ? 'mjs' : 'ts'
    const filePath = join(root, subdir, `mod-${String(i).padStart(3, '0')}.${ext}`)
    const lines = [
      `export function useScanned${i}(value${ext === 'ts' ? ': string' : ''}) {`,
      `  return value`,
      `}`,
      `export const scannedConst${i} = ${i}`,
    ]
    if (ext === 'ts') {
      lines.push(`export interface ScannedInterface${i} { id: number; name: string }`)
      lines.push(`export type ScannedType${i} = ScannedInterface${i} | null`)
    }
    writes.push(writeFile(filePath, `${lines.join('\n')}\n`, 'utf-8'))
  }
  await Promise.all(writes)
  return root
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid]
}

async function runBench(name, fn, { warmup = 3, samples = 11, inner = 1, unit = 'ops/s', unitCount = 1 } = {}) {
  for (let i = 0; i < warmup; i++)
    await fn()

  const times = []
  for (let i = 0; i < samples; i++) {
    const start = performance.now()
    for (let j = 0; j < inner; j++)
      await fn()
    times.push((performance.now() - start) / inner)
  }

  const med = median(times)
  const throughput = (unitCount * 1000) / med
  return { name, medianMs: med, throughput, unit }
}

function formatTable(results) {
  const lines = [
    '| Workload | Median (ms) | Throughput |',
    '| --- | ---: | ---: |',
  ]
  for (const r of results) {
    const medStr = r.medianMs >= 10 ? r.medianMs.toFixed(2) : r.medianMs.toFixed(3)
    const tpStr = `${Math.round(r.throughput).toLocaleString('en-US')} ${r.unit}`
    lines.push(`| ${r.name} | ${medStr} | ${tpStr} |`)
  }
  return lines.join('\n')
}

async function main() {
  const filters = process.argv.slice(2).map(arg => arg.toLowerCase())
  const shouldRun = name => !filters.length || filters.some(f => name.toLowerCase().includes(f))

  const syntheticImports = createSyntheticImports(500, 30)
  const codeCorpus = createCodeCorpus(syntheticImports, 100)
  const vueTemplateCorpus = createVueTemplateCorpus(syntheticImports, 100)
  const vueDirectiveCorpus = createVueDirectiveCorpus(100, 30)

  const results = []

  // W1: injectImports (regex)
  if (shouldRun('W1a: injectImports (regex, mergeExisting: false)')) {
    const ctx = createUnimport({ imports: syntheticImports })
    await ctx.init()
    results.push(await runBench(
      'W1a: injectImports (regex, mergeExisting: false)',
      async () => {
        for (const file of codeCorpus)
          await ctx.injectImports(file.code, file.id, { mergeExisting: false })
      },
      { warmup: 3, samples: 11, unit: 'files/s', unitCount: codeCorpus.length },
    ))
  }

  if (shouldRun('W1b: injectImports (regex, mergeExisting: true)')) {
    const ctx = createUnimport({ imports: syntheticImports })
    await ctx.init()
    results.push(await runBench(
      'W1b: injectImports (regex, mergeExisting: true)',
      async () => {
        for (const file of codeCorpus)
          await ctx.injectImports(file.code, file.id, { mergeExisting: true })
      },
      { warmup: 3, samples: 11, unit: 'files/s', unitCount: codeCorpus.length },
    ))
  }

  // W2: injectImports (oxc)
  if (shouldRun('W2: injectImports (parser: oxc)')) {
    const ctx = createUnimport({ imports: syntheticImports, parser: 'oxc' })
    await ctx.init()
    results.push(await runBench(
      'W2: injectImports (parser: oxc)',
      async () => {
        for (const file of codeCorpus)
          await ctx.injectImports(file.code, file.id, { parser: 'oxc' })
      },
      { warmup: 3, samples: 11, unit: 'files/s', unitCount: codeCorpus.length },
    ))
  }

  // W3: scanDirExports + ctx.init()
  if (shouldRun('W3: scanDirExports + ctx.init()')) {
    const tempDir = await createTempScanDir(80)
    try {
      const scanDirs = [join(tempDir, 'composables'), join(tempDir, 'utils')]
      results.push(await runBench(
        'W3: scanDirExports + ctx.init()',
        async () => {
          await scanDirExports(scanDirs)
          const ctx = createUnimport({ dirs: scanDirs })
          await ctx.init()
        },
        { warmup: 2, samples: 9, unit: 'runs/s', unitCount: 1 },
      ))
    }
    finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  }

  // W4: generateTypeDeclarations & Vue addons
  if (shouldRun('W4a: generateTypeDeclarations (default)')) {
    const ctx = createUnimport({ imports: syntheticImports })
    await ctx.init()
    results.push(await runBench(
      'W4a: generateTypeDeclarations (default)',
      async () => {
        await ctx.generateTypeDeclarations()
      },
      { warmup: 10, samples: 15, inner: 40, unit: 'ops/s', unitCount: 1 },
    ))
  }

  if (shouldRun('W4b: generateTypeDeclarations (groupBySource)')) {
    const ctx = createUnimport({ imports: syntheticImports })
    await ctx.init()
    results.push(await runBench(
      'W4b: generateTypeDeclarations (groupBySource)',
      async () => {
        await ctx.generateTypeDeclarations({ groupBySource: true })
      },
      { warmup: 10, samples: 15, inner: 40, unit: 'ops/s', unitCount: 1 },
    ))
  }

  if (shouldRun('W4c: generateTypeDeclarations (+ vueTemplate & vueDirectives)')) {
    const ctx = createUnimport({
      imports: syntheticImports,
      addons: {
        vueTemplate: true,
        vueDirectives: true,
      },
    })
    await ctx.init()
    results.push(await runBench(
      'W4c: generateTypeDeclarations (+ vueTemplate & vueDirectives)',
      async () => {
        await ctx.generateTypeDeclarations()
      },
      { warmup: 10, samples: 15, inner: 25, unit: 'ops/s', unitCount: 1 },
    ))
  }

  if (shouldRun('W4d: vueTemplateAddon transform (100 SFCs)')) {
    const ctx = createUnimport({
      imports: syntheticImports,
      addons: { vueTemplate: true },
    })
    await ctx.init()
    results.push(await runBench(
      'W4d: vueTemplateAddon transform (100 SFCs)',
      async () => {
        for (const file of vueTemplateCorpus)
          await ctx.injectImports(file.code, file.id, { autoImport: false })
      },
      { warmup: 5, samples: 15, inner: 3, unit: 'files/s', unitCount: vueTemplateCorpus.length },
    ))
  }

  if (shouldRun('W4e: vueDirectivesAddon transform (100 SFCs)')) {
    const ctx = createUnimport({
      imports: syntheticImports,
      addons: { vueDirectives: true },
    })
    await ctx.init()
    const sample = await ctx.injectImports(vueDirectiveCorpus[0].code, vueDirectiveCorpus[0].id, { autoImport: false })
    if (sample.code.includes('_resolveDirective(') || !sample.code.includes('/project/src/directives/'))
      throw new Error('W4e benchmark sanity check failed: expected directives to be rewritten')
    results.push(await runBench(
      'W4e: vueDirectivesAddon transform (100 SFCs)',
      async () => {
        for (const file of vueDirectiveCorpus)
          await ctx.injectImports(file.code, file.id, { autoImport: false })
      },
      { warmup: 5, samples: 15, inner: 3, unit: 'files/s', unitCount: vueDirectiveCorpus.length },
    ))
  }

  // W5: package preset export extraction (uncached)
  for (const pkg of ['h3', 'vue']) {
    const name = `W5: resolvePreset({ package: '${pkg}', cache: false })`
    if (shouldRun(name)) {
      results.push(await runBench(
        name,
        async () => {
          await resolvePreset({ package: pkg, cache: false })
        },
        { warmup: 3, samples: 11, unit: 'runs/s', unitCount: 1 },
      ))
    }
  }

  process.stdout.write(`${formatTable(results)}\n`)
}

main()
