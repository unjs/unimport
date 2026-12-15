import type { Import } from '../src/types'
import { describe, expect, it, vi } from 'vitest'
import { createUnimport } from '../src'
import * as regexp from '../src/regexp'
import { addImportToCode } from '../src/utils'

describe('add-import', () => {
  const code = `
import { foo } from 'specifier1'
import { bar } from 'specifier1'
import defaultFoo from 'specifier2'
import{compact}from'specifier3'
import * as importAll from 'specifier4'
import { } from 'specifier5'
`
  const imports: Import[] = [
    { name: 'import1', from: 'specifier1' },
    { name: 'import2', from: 'specifier2' },
    { name: 'import3', from: 'specifier3' },
    { name: 'import4', from: 'specifier4' },
    { name: 'foo', as: 'import5', from: 'specifier5' },
    { name: 'import10', from: 'specifier10' },
    { name: '=', as: 'browser', from: 'webextension-polyfill' },
  ]

  it('no merge', () => {
    expect(addImportToCode(code, imports, false, false).code)
      .toMatchInlineSnapshot(`
        "import { import1 } from 'specifier1';
        import { import2 } from 'specifier2';
        import { import3 } from 'specifier3';
        import { import4 } from 'specifier4';
        import { foo as import5 } from 'specifier5';
        import { import10 } from 'specifier10';
        import browser from 'webextension-polyfill';

        import { foo } from 'specifier1'
        import { bar } from 'specifier1'
        import defaultFoo from 'specifier2'
        import{compact}from'specifier3'
        import * as importAll from 'specifier4'
        import { } from 'specifier5'
        "
      `)
  })

  it('merge existing', () => {
    expect(addImportToCode(code, imports, false, true).code)
      .toMatchInlineSnapshot(`
        "import { import2 } from 'specifier2';
        import { import4 } from 'specifier4';
        import { import10 } from 'specifier10';
        import browser from 'webextension-polyfill';

        import { import1, foo } from 'specifier1'
        import { bar } from 'specifier1'
        import defaultFoo from 'specifier2'
        import{ import3,compact}from'specifier3'
        import * as importAll from 'specifier4'
        import { foo as import5, } from 'specifier5'
        "
      `)
  })
})

describe('add-import with comment', () => {
  const code = `
import { foo } from 'specifier1'
// import { foo2 } from 'specifier1'
import { bar } from 'specifier1'
import defaultFoo from 'specifier2'
import{compact}from'specifier3'
/**
* import { foo3 } from './foo'
*/
import * as importAll from 'specifier4'
import { } from 'specifier5'
`
  const imports: Import[] = [
    { name: 'import1', from: 'specifier1' },
    { name: 'import2', from: 'specifier2' },
    { name: 'import3', from: 'specifier3' },
    { name: 'import4', from: 'specifier4' },
    { name: 'foo', as: 'import5', from: 'specifier5' },
    { name: 'import10', from: 'specifier10' },
  ]

  it('no merge', () => {
    expect(addImportToCode(code, imports, false, false).code)
      .toMatchInlineSnapshot(`
        "import { import1 } from 'specifier1';
        import { import2 } from 'specifier2';
        import { import3 } from 'specifier3';
        import { import4 } from 'specifier4';
        import { foo as import5 } from 'specifier5';
        import { import10 } from 'specifier10';

        import { foo } from 'specifier1'
        // import { foo2 } from 'specifier1'
        import { bar } from 'specifier1'
        import defaultFoo from 'specifier2'
        import{compact}from'specifier3'
        /**
        * import { foo3 } from './foo'
        */
        import * as importAll from 'specifier4'
        import { } from 'specifier5'
        "
      `)
  })

  it('merge existing', () => {
    expect(addImportToCode(code, imports, false, true).code)
      .toMatchInlineSnapshot(`
        "import { import2 } from 'specifier2';
        import { import4 } from 'specifier4';
        import { import10 } from 'specifier10';

        import { import1, foo } from 'specifier1'
        // import { foo2 } from 'specifier1'
        import { bar } from 'specifier1'
        import defaultFoo from 'specifier2'
        import{ import3,compact}from'specifier3'
        /**
        * import { foo3 } from './foo'
        */
        import * as importAll from 'specifier4'
        import { foo as import5, } from 'specifier5'
        "
      `)
  })

  it('merge existing and injection at end', () => {
    expect(addImportToCode(code, imports, false, true, true).code)
      .toMatchInlineSnapshot(`
        "
        import { import1, foo } from 'specifier1'
        // import { foo2 } from 'specifier1'
        import { bar } from 'specifier1'
        import defaultFoo from 'specifier2'
        import{ import3,compact}from'specifier3'
        /**
        * import { foo3 } from './foo'
        */
        import * as importAll from 'specifier4'
        import { foo as import5, } from 'specifier5'

        import { import2 } from 'specifier2';
        import { import4 } from 'specifier4';
        import { import10 } from 'specifier10';
        "
      `)
  })
})

describe('strippedCode reuse', () => {
  it('reuses passed strippedCode in addImportToCode without re-stripping', () => {
    const code = `import { foo } from 'vue'\n// import { bar } from 'vue'\nconst x = ref(1)`
    const stripped = regexp.stripCommentsAndStrings(code)
    const spy = vi.spyOn(regexp, 'stripCommentsAndStrings')

    try {
      const result = addImportToCode(
        code,
        [{ name: 'ref', from: 'vue' }],
        false,
        true,
        false,
        Number.POSITIVE_INFINITY,
        undefined,
        undefined,
        stripped,
      )

      expect(spy).not.toHaveBeenCalled()
      expect(result.code).toBe(`import { ref, foo } from 'vue'\n// import { bar } from 'vue'\nconst x = ref(1)`)
    }
    finally {
      spy.mockRestore()
    }
  })

  it('reuses strippedCode in injectImports on regex path when virtualImports masking is inactive', async () => {
    const spy = vi.spyOn(regexp, 'stripCommentsAndStrings')
    const ctx = createUnimport({
      imports: [{ name: 'ref', from: 'vue' }],
      mergeExisting: true,
      injectAtEnd: true,
    })

    try {
      const code = `import { computed } from 'vue'\nconst fake = "import { foo } from 'vue'"\nconst x = ref(1)`
      const result = await ctx.injectImports(code)

      expect(spy).toHaveBeenCalledTimes(1)
      expect(result.code).toBe(`import { ref, computed } from 'vue'\nconst fake = "import { foo } from 'vue'"\nconst x = ref(1)`)
    }
    finally {
      spy.mockRestore()
    }
  })

  it('does not reuse masked strippedCode when virtualImports is active', async () => {
    const ctx = createUnimport({
      imports: [{ name: 'ref', from: 'vue' }],
      virtualImports: ['#imports'],
      mergeExisting: true,
    })

    const code = `const fake = "import { foo } from 'vue'"\nconst x = ref(1)`
    const result = await ctx.injectImports(code)

    expect(result.code).toBe(`import { ref } from 'vue';\n${code}`)
  })

  it('does not reuse unstripped code from estree parser', async () => {
    const ctx = createUnimport({
      parser: 'oxc',
      imports: [{ name: 'ref', from: 'vue' }],
      mergeExisting: true,
    })

    const code = `// import { foo } from 'vue'\nconst x = ref(1)`
    const result = await ctx.injectImports(code, '/x/test.ts')

    expect(result.code).toBe(`import { ref } from 'vue';\n${code}`)
  })
})
