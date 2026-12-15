import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createUnimport } from '../src'

describe('export default class', () => {
  let dir: string
  let file: string

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'unimport-default-class-'))
    file = join(dir, 'MyClass.ts')
    await writeFile(file, 'export default class MyClass {\n  hello() { return 1 }\n  value = 42\n}\n', 'utf-8')
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('injects a default import instead of a named one', async () => {
    const unimport = createUnimport({})
    await unimport.scanImportsFromFile(file)
    const result = await unimport.injectImports('new MyClass()')

    expect(result.code).toContain('import MyClass from')
    expect(result.code).not.toMatch(/import\s*\{\s*MyClass\s*\}/)
  })

  it('re-exports the class under its own name in the type declarations', async () => {
    const unimport = createUnimport({})
    await unimport.scanImportsFromFile(file)
    const dts = await unimport.generateTypeDeclarations({
      resolvePath: () => './MyClass',
    })

    // The module only has a `default` export, so a named re-export would point
    // at a binding that does not exist.
    expect(dts).toContain(`export type { default as MyClass } from './MyClass'`)
    expect(dts).not.toMatch(/export type \{ MyClass \}/)
  })

  // The string assertions above pass as long as the re-export is spelled
  // correctly, but they do not prove a consumer actually sees the class's
  // members. Compile a real consumer so the declarations are type-checked the
  // way users consume them.
  it('emits declarations a strict consumer can type-check', async () => {
    const unimport = createUnimport({})
    await unimport.scanImportsFromFile(file)

    const dtsFile = join(dir, 'auto-imports.d.ts')
    const consumerFile = join(dir, 'consumer.ts')

    await writeFile(
      dtsFile,
      await unimport.generateTypeDeclarations({ resolvePath: () => './MyClass' }),
      'utf-8',
    )
    await writeFile(
      consumerFile,
      [
        'const instance: MyClass = new MyClass()',
        'instance.value.toFixed()',
        '// @ts-expect-error \'value\' is a number',
        'instance.value.toUpperCase()',
        '',
      ].join('\n'),
      'utf-8',
    )

    const program = ts.createProgram({
      rootNames: [consumerFile, dtsFile],
      options: {
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ESNext,
      },
    })

    const messages = ts.getPreEmitDiagnostics(program).map((diagnostic) => {
      const text = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')
      const file = diagnostic.file?.fileName
      return file ? `${file}: ${text}` : text
    })

    // A `MyClass` that lost its members widens `value` to `any`, which makes
    // the `@ts-expect-error` above unused (TS2578) instead of suppressing a
    // real error.
    expect(messages).toEqual([])
  })

  it('uses the filename-derived alias when the class name differs from the file name', async () => {
    const kebabFile = join(dir, 'my-class.ts')
    await writeFile(kebabFile, 'export default class DifferentName {\n  value = 42\n}\n', 'utf-8')

    const unimport = createUnimport({})
    await unimport.scanImportsFromFile(kebabFile)

    const result = await unimport.injectImports('new myClass()')
    expect(result.code).toContain('import myClass from')
    expect(result.code).not.toContain('DifferentName')

    const dts = await unimport.generateTypeDeclarations({
      resolvePath: () => './my-class',
    })
    expect(dts).toContain(`export type { default as myClass } from './my-class'`)
    expect(dts).not.toContain('DifferentName')
  })

  it('handles arbitrary whitespace between export and default', async () => {
    const wsFile = join(dir, 'WhitespaceClass.ts')
    await writeFile(wsFile, 'export  default\nclass WhitespaceClass {\n  value = 1\n}\n', 'utf-8')

    const unimport = createUnimport({})
    await unimport.scanImportsFromFile(wsFile)

    const result = await unimport.injectImports('new WhitespaceClass()')
    expect(result.code).toContain('import WhitespaceClass from')
    expect(result.code).not.toMatch(/import\s*\{\s*WhitespaceClass\s*\}/)

    const dts = await unimport.generateTypeDeclarations({
      resolvePath: () => './WhitespaceClass',
    })
    expect(dts).toContain(`export type { default as WhitespaceClass } from './WhitespaceClass'`)
  })
})
