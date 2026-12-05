import type { StripLiteralOptions } from 'strip-literal'
import jsTokens from 'js-tokens'
import { stripLiteral } from 'strip-literal'

export const RE_EXCLUDE = [
  // imported/exported from other module
  /\b(import|export)\b([\w$*{},\s]+?)\bfrom\s*["']/g,
  // defined as function
  /\bfunction\s*([\w$]+)\s*\(/g,
  // defined as class
  /\bclass\s+([\w$]+)/g,
  // defined as local variable (including for-of/for-in loop declarations).
  // A TypeScript annotation (`const { a }: Props = ...`) is matched outside the
  // captured group, so a destructuring pattern ends at its own closing bracket
  // instead of stretching to a later `]`/`}` that happens to precede `=`.
  // eslint-disable-next-line regexp/no-super-linear-backtracking
  /\b(?:const|let|var)\s+?(\[.*?\]|\{.*?\}|.+?)\s*?(?::[^=;\n]*)?(?:[=;\n]|\bof\b|\bin\b)/gs,
]

export const RE_IMPORT_AS = /^.*\sas\s+/
export const RE_SEPARATOR = /[,[\]{}\n]|\b(?:import|export)\b/g

/**
 *                                                                             |       |
 *                    destructing   case&ternary    non-call     inheritance   |  id   |
 *                         ↓             ↓             ↓             ↓         |       |
 */
// eslint-disable-next-line regexp/no-super-linear-backtracking
export const RE_MATCH = /(^|\.\.\.|(?:\bcase|\?)\s+|[^\w$/)]|\bextends\s+)([\w$]+)\s*(?=[.()[\]}:;?+\-*&|`<>,\n%/^~]|[!=]=|\b(?:instanceof|in)\b|$|(?<=extends\s+\w+)\s+\{)/g

// eslint-disable-next-line regexp/no-super-linear-backtracking
const RE_REGEX = /\/\S*?(?<!\\)(?<!\[[^\]]*)\/[gimsuy]*/g

export function stripCommentsAndStrings(code: string, options?: StripLiteralOptions, jsx = false) {
  return stripLiteral(jsx ? stripJsxSlashes(code) : code, options)
    .replace(RE_REGEX, 'new RegExp("")')
}

function stripJsxSlashes(code: string) {
  let result = ''
  for (const token of jsTokens(code, { jsx: true }))
    result += token.type === 'JSXPunctuator' && token.value === '/' ? ' ' : token.value
  return result
}

/**
 * @deprecated renamed to `RE_EXCLUDE`
 */
export const excludeRE = RE_EXCLUDE

/**
 * @deprecated renamed to `RE_IMPORT_AS`
 */
export const importAsRE = RE_IMPORT_AS

/**
 * @deprecated renamed to `RE_SEPARATOR`
 */
export const separatorRE = RE_SEPARATOR

/**
 * @deprecated renamed to `RE_MATCH`
 */
export const matchRE = RE_MATCH
