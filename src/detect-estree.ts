import type { BlockStatement, CatchClause, Function, ImportDeclaration, Node, Pattern, Program } from 'estree'
import type MagicString from 'magic-string'
import type { InternalDetectImportResult } from './detect-regex'
import type { ImportMapFilter } from './scan-code'
import type { Import, InjectImportsOptions, UnimportContext } from './types'
import { walk } from 'estree-walker'
import { getImportMapFilter, VIRTUAL_MUTATED } from './scan-code'
import { getMagicString } from './utils'

export type ArgumentsType<T> = T extends (...args: infer U) => any ? U : never

export interface EstreeDetector {
  (
    code: string | MagicString,
    ctx: UnimportContext,
    options?: InjectImportsOptions,
    id?: string,
  ): Promise<InternalDetectImportResult>
  sync: (
    code: string | MagicString,
    ctx: UnimportContext,
    map: Map<string, Import>,
    options?: InjectImportsOptions,
    id?: string,
  ) => InternalDetectImportResult
}

function finalizeEstreeResult(
  code: string | MagicString,
  original: string,
  s: MagicString | undefined,
  virtualMutated: boolean,
  matchedImports: Import[],
): InternalDetectImportResult {
  const result: InternalDetectImportResult = {
    get s() {
      return s ??= getMagicString(code)
    },
    get strippedCode() {
      return s && s.hasChanged() ? s.toString() : original
    },
    matchedImports,
    isCJSContext: false,
    firstOccurrence: 0, // TODO:
  }
  result[VIRTUAL_MUTATED] = virtualMutated
  return result
}

export function createEstreeDetector(parse: (code: string, id?: string) => Program): EstreeDetector {
  function detectCore(
    code: string | MagicString,
    ctx: UnimportContext,
    map: Map<string, Import>,
    hasMatchImportsAddon: boolean,
    options?: InjectImportsOptions,
    id?: string,
  ) {
    let s: MagicString | undefined = typeof code === 'string' ? undefined : code
    const original = s ? s.original : (code as string)

    const matchedImports: Import[] = []
    let identifiers: Set<string> | undefined
    let virtualMutated = false

    const enableAutoImport = options?.autoImport !== false
    const virtualImportNames = options?.transformVirtualImports !== false && ctx.options.virtualImports?.length
      ? ctx.options.virtualImports
      : undefined

    if (enableAutoImport || virtualImportNames) {
      const ast = parse(original, id)

      let virtualRanges: [number, number][] | undefined
      let virtualImports: Import[] | undefined
      let onImportDeclaration: ((node: ImportDeclaration) => void) | undefined

      if (virtualImportNames && original.includes('import')) {
        virtualRanges = []
        virtualImports = []
        onImportDeclaration = (node: ImportDeclaration) => {
          collectVirtualImport(node, map, virtualImportNames, virtualRanges!, virtualImports!)
        }
      }

      if (enableAutoImport) {
        identifiers = walkEstreeFast(
          ast,
          false,
          hasMatchImportsAddon ? undefined : map,
          onImportDeclaration,
        ).unmatched

        for (const name of identifiers) {
          const item = map.get(name)
          if (item && !item.disabled)
            matchedImports.push(item)
        }
      }
      else if (onImportDeclaration) {
        collectImportDeclarations(ast.body, onImportDeclaration)
      }

      if (virtualRanges && virtualRanges.length > 0) {
        s ??= getMagicString(code)
        for (let i = 0; i < virtualRanges.length; i++) {
          const [start, end] = virtualRanges[i]
          s.remove(start, end)
        }
        virtualMutated = true
      }

      return { s, original, virtualMutated, matchedImports, virtualImports, identifiers }
    }

    return { s, original, virtualMutated, matchedImports, virtualImports: undefined, identifiers }
  }

  const detector = async (
    code: string | MagicString,
    ctx: UnimportContext,
    options?: InjectImportsOptions,
    id?: string,
  ): Promise<InternalDetectImportResult> => {
    const map = await ctx.getImportMap()
    const hasMatchImportsAddon = ctx.addons.length > 0 && ctx.addons.some(addon => addon.matchImports)
    const core = detectCore(code, ctx, map, hasMatchImportsAddon, options, id)
    let matchedImports = core.matchedImports

    if (hasMatchImportsAddon && core.identifiers) {
      for (const addon of ctx.addons)
        matchedImports = await addon.matchImports?.call(ctx, core.identifiers, matchedImports) || matchedImports
    }

    if (core.virtualImports?.length)
      matchedImports.push(...core.virtualImports)

    return finalizeEstreeResult(code, core.original, core.s, core.virtualMutated, matchedImports)
  }

  detector.sync = (
    code: string | MagicString,
    ctx: UnimportContext,
    map: Map<string, Import>,
    options?: InjectImportsOptions,
    id?: string,
  ): InternalDetectImportResult => {
    const core = detectCore(code, ctx, map, false, options, id)
    if (core.virtualImports?.length)
      core.matchedImports.push(...core.virtualImports)
    return finalizeEstreeResult(code, core.original, core.s, core.virtualMutated, core.matchedImports)
  }

  return detector
}

export interface Scope {
  node?: BlockStatement | Function | CatchClause
  parent?: Scope
  declarations: Set<string>
  references: Set<string>
}

interface InternalScope {
  node?: Scope['node']
  parent?: InternalScope
  declarations: Set<string> | null
  references: Set<string> | null
  index: number
}

interface WalkState {
  scopeCurrent: InternalScope
  scopes: InternalScope[] | null
  refNames: string[]
  refScopes: InternalScope[]
  filterMap: Map<string, Import> | undefined
  filter: ImportMapFilter | undefined
  onImportDeclaration: ((node: ImportDeclaration) => void) | undefined
}

function collectImportDeclarations(
  stmts: any[],
  onImportDeclaration: (node: ImportDeclaration) => void,
) {
  for (let i = 0; i < stmts.length; i++) {
    let stmt = stmts[i]
    if (!stmt)
      continue
    if (stmt.type === 'ImportDeclaration') {
      onImportDeclaration(stmt)
      continue
    }
    if (stmt.type === 'ExportNamedDeclaration')
      stmt = stmt.declaration
    while (stmt?.type === 'TSModuleDeclaration')
      stmt = stmt.body
    if (stmt?.type === 'TSModuleBlock')
      collectImportDeclarations(stmt.body, onImportDeclaration)
  }
}

function collectVirtualImport(
  node: ImportDeclaration,
  importMap: Map<string, Import>,
  virtualImports: string[],
  ranges: [number, number][],
  imports: Import[],
) {
  if (!virtualImports.includes(node.source.value as string))
    return
  // @ts-expect-error missing types
  ranges.push([node.start, node.end])
  for (let i = 0; i < node.specifiers.length; i++) {
    const specifier = node.specifiers[i]
    if (specifier.type === 'ImportSpecifier' && specifier.imported.type === 'Identifier') {
      const original = importMap.get(specifier.imported.name)
      if (!original)
        throw new Error(`[unimport] failed to find "${specifier.imported.name}" imported from "${node.source.value}"`)
      imports.push({
        from: original.from,
        name: original.name,
        as: specifier.local.name,
      })
    }
  }
}

function declarePattern(node: Pattern, state: WalkState) {
  switch (node.type) {
    case 'Identifier':
      stateDeclare(state, node.name)
      return
    case 'ObjectPattern':
      for (let i = 0; i < node.properties.length; i++) {
        const property = node.properties[i]
        declarePattern(property.type === 'Property' ? property.value : property.argument, state)
      }
      return
    case 'ArrayPattern':
      for (let i = 0; i < node.elements.length; i++) {
        const element = node.elements[i]
        if (element)
          declarePattern(element, state)
      }
      return
    case 'AssignmentPattern':
      declarePattern(node.left, state)
      return
    case 'RestElement':
      declarePattern(node.argument, state)
  }
}

function matchesFilterMap(name: string, filterMap: Map<string, Import>, filter: ImportMapFilter): boolean {
  const len = name.length
  if (len < filter.minLen || len > filter.maxLen)
    return false
  if (len < 32 && ((filter.lenMask >>> len) & 1) === 0)
    return false
  const c0 = name.charCodeAt(0)
  if (len === 1) {
    if (c0 < 128) {
      if (!filter.singleChar[c0])
        return false
    }
    else if (!filter.hasNonAscii) {
      return false
    }
  }
  else {
    const c1 = name.charCodeAt(1)
    if (c0 < 128 && c1 < 128) {
      const idx = (c0 << 7) | c1
      if ((filter.firstTwo[idx >>> 5] & (1 << (idx & 31))) === 0)
        return false
    }
    else if (!filter.hasNonAscii) {
      return false
    }
  }
  return filterMap.has(name)
}

function stateDeclare(state: WalkState, name: string) {
  if (state.filterMap !== undefined && !matchesFilterMap(name, state.filterMap, state.filter!))
    return
  const scope = state.scopeCurrent
  if (scope.declarations === null)
    scope.declarations = new Set()
  scope.declarations.add(name)
}

function stateRefer(state: WalkState, name: string) {
  if (state.filterMap !== undefined && !matchesFilterMap(name, state.filterMap, state.filter!))
    return
  if (state.scopes !== null) {
    const scope = state.scopeCurrent
    if (scope.references === null)
      scope.references = new Set()
    scope.references.add(name)
  }
  else {
    state.refNames.push(name)
    state.refScopes.push(state.scopeCurrent)
  }
}

function statePushScope(state: WalkState, node: Scope['node']) {
  const scopes = state.scopes
  const next: InternalScope = {
    node,
    parent: state.scopeCurrent,
    declarations: null,
    references: null,
    index: scopes !== null ? scopes.length : 0,
  }
  state.scopeCurrent = next
  if (scopes !== null)
    scopes.push(next)
}

function statePopScope(state: WalkState) {
  state.scopeCurrent = state.scopeCurrent.parent!
}

function visitList(state: WalkState, list: any[]) {
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (item)
      visitNode(state, item)
  }
}

function visitExpr(state: WalkState, node: any) {
  if (!node)
    return
  const type = node.type
  if (type === 'Identifier')
    stateRefer(state, node.name)
  else if (type !== 'Literal')
    visitNode(state, node)
}

function visitExprList(state: WalkState, list: any[]) {
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (!item)
      continue
    const type = item.type
    if (type === 'Identifier')
      stateRefer(state, item.name)
    else if (type !== 'Literal')
      visitNode(state, item)
  }
}

function visitNode(state: WalkState, node: any) {
  if (!node)
    return
  switch (node.type) {
    case 'CallExpression':
    case 'NewExpression':
      visitExpr(state, node.callee)
      visitExprList(state, node.arguments)
      return
    case 'MemberExpression':
      visitExpr(state, node.object)
      if (node.computed)
        visitExpr(state, node.property)
      return
    case 'Literal':
    case 'Identifier':
    case 'ThisExpression':
    case 'Super':
    case 'MetaProperty':
      return
    case 'ObjectExpression':
    case 'ObjectPattern':
      visitList(state, node.properties)
      return
    case 'Property':
      if (node.computed)
        visitExpr(state, node.key)
      visitExpr(state, node.value)
      return
    case 'ArrayExpression':
      visitExprList(state, node.elements)
      return
    case 'BlockStatement':
      statePushScope(state, node)
      visitList(state, node.body)
      statePopScope(state)
      return
    case 'VariableDeclaration':
      visitList(state, node.declarations)
      return
    case 'VariableDeclarator':
      if (node.id.type === 'Identifier') {
        stateDeclare(state, node.id.name)
      }
      else {
        declarePattern(node.id, state)
        visitNode(state, node.id)
      }
      if (node.init)
        visitExpr(state, node.init)
      return
    case 'ExpressionStatement':
    case 'ChainExpression':
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
    case 'TSTypeAssertion':
    case 'TSInstantiationExpression':
    case 'JSXExpressionContainer':
      visitExpr(state, node.expression)
      return
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
    case 'FunctionDeclaration': {
      if (node.type === 'FunctionDeclaration' && node.id)
        stateDeclare(state, node.id.name)
      statePushScope(state, node)
      let allSimpleParams = true
      const params = node.params
      for (let i = 0; i < params.length; i++) {
        const param = params[i]
        if (param.type === 'Identifier') {
          stateDeclare(state, param.name)
        }
        else {
          allSimpleParams = false
          declarePattern(param, state)
          visitNode(state, param)
        }
      }
      if (allSimpleParams && state.scopes === null && node.body.type === 'BlockStatement')
        visitList(state, node.body.body)
      else
        visitExpr(state, node.body)
      statePopScope(state)
      return
    }
    case 'BinaryExpression':
    case 'LogicalExpression':
      visitExpr(state, node.left)
      visitExpr(state, node.right)
      return
    case 'ReturnStatement':
    case 'UnaryExpression':
    case 'UpdateExpression':
    case 'AwaitExpression':
    case 'YieldExpression':
    case 'SpreadElement':
    case 'ThrowStatement':
      if (node.argument)
        visitExpr(state, node.argument)
      return
    case 'Program':
    case 'ClassBody':
    case 'StaticBlock':
    case 'TSModuleBlock':
      visitList(state, node.body)
      return
    case 'ImportDeclaration':
      state.onImportDeclaration?.(node)
      for (let i = 0; i < node.specifiers.length; i++)
        stateDeclare(state, node.specifiers[i].local.name)
      return
    case 'ExportNamedDeclaration':
      if (node.declaration)
        visitNode(state, node.declaration)
      return
    case 'ExportDefaultDeclaration':
      visitExpr(state, node.declaration)
      return
    case 'IfStatement':
      visitExpr(state, node.test)
      visitNode(state, node.consequent)
      if (node.alternate)
        visitNode(state, node.alternate)
      return
    case 'ConditionalExpression':
      visitExpr(state, node.test)
      visitExpr(state, node.consequent)
      visitExpr(state, node.alternate)
      return
    case 'AssignmentExpression':
    case 'AssignmentPattern':
      if (node.left.type !== 'Identifier')
        visitNode(state, node.left)
      visitExpr(state, node.right)
      return
    case 'TemplateLiteral':
      visitExprList(state, node.expressions)
      return
    case 'SequenceExpression':
      visitExprList(state, node.expressions)
      return
    case 'ArrayPattern':
      visitList(state, node.elements)
      return
    case 'RestElement':
      if (node.argument.type !== 'Identifier')
        visitNode(state, node.argument)
      return
    case 'TaggedTemplateExpression':
      visitExpr(state, node.tag)
      visitNode(state, node.quasi)
      return
    case 'ImportExpression':
      visitExpr(state, node.source)
      if (node.options)
        visitExpr(state, node.options)
      return
    case 'WhileStatement':
    case 'DoWhileStatement':
      visitExpr(state, node.test)
      visitNode(state, node.body)
      return
    case 'ForStatement':
      if (node.init)
        visitNode(state, node.init)
      if (node.test)
        visitNode(state, node.test)
      if (node.update)
        visitNode(state, node.update)
      visitNode(state, node.body)
      return
    case 'ForInStatement':
    case 'ForOfStatement':
      visitNode(state, node.left)
      visitExpr(state, node.right)
      visitNode(state, node.body)
      return
    case 'SwitchStatement':
      visitExpr(state, node.discriminant)
      visitList(state, node.cases)
      return
    case 'SwitchCase':
      if (node.test)
        visitExpr(state, node.test)
      visitList(state, node.consequent)
      return
    case 'TryStatement':
      visitNode(state, node.block)
      if (node.handler)
        visitNode(state, node.handler)
      if (node.finalizer)
        visitNode(state, node.finalizer)
      return
    case 'CatchClause':
      statePushScope(state, node)
      if (node.param) {
        if (node.param.type === 'Identifier') {
          stateDeclare(state, node.param.name)
          if (state.scopes === null && node.body.type === 'BlockStatement') {
            visitList(state, node.body.body)
            statePopScope(state)
            return
          }
        }
        else {
          declarePattern(node.param, state)
          visitNode(state, node.param)
        }
      }
      else if (state.scopes === null && node.body.type === 'BlockStatement') {
        visitList(state, node.body.body)
        statePopScope(state)
        return
      }
      visitNode(state, node.body)
      statePopScope(state)
      return
    case 'LabeledStatement':
    case 'TSModuleDeclaration':
      if (node.body)
        visitNode(state, node.body)
      return
    case 'WithStatement':
      visitNode(state, node.object)
      visitNode(state, node.body)
      return
    case 'ClassDeclaration':
    case 'ClassExpression':
      if (node.decorators)
        visitList(state, node.decorators)
      if (node.type === 'ClassDeclaration' && node.id)
        stateDeclare(state, node.id.name)
      if (node.superClass)
        visitExpr(state, node.superClass)
      visitNode(state, node.body)
      return
    case 'MethodDefinition':
      if (node.decorators)
        visitList(state, node.decorators)
      if (node.computed)
        visitExpr(state, node.key)
      visitNode(state, node.value)
      return
    case 'PropertyDefinition':
    case 'AccessorProperty':
      if (node.decorators)
        visitList(state, node.decorators)
      if (node.computed)
        visitExpr(state, node.key)
      if (node.value)
        visitExpr(state, node.value)
      return
    case 'JSXElement':
      visitNode(state, node.openingElement)
      visitList(state, node.children)
      return
    case 'JSXFragment':
      visitList(state, node.children)
      return
    case 'JSXOpeningElement':
      visitList(state, node.attributes)
      return
    case 'JSXAttribute':
      if (node.value)
        visitNode(state, node.value)
      return
    case 'JSXSpreadAttribute':
      visitNode(state, node.argument)
      return
    case 'Decorator':
    case 'TSExportAssignment':
    case 'JSXSpreadChild':
      visitNode(state, node.expression)
      return
    case 'TSParameterProperty':
      if (node.decorators)
        visitList(state, node.decorators)
      visitNode(state, node.parameter)
      return
    case 'TSEnumDeclaration':
      if (node.body)
        visitNode(state, node.body)
      else if (node.members)
        visitList(state, node.members)
      return
    case 'TSEnumBody':
      visitList(state, node.members)
      return
    case 'TSEnumMember':
      if (node.initializer)
        visitNode(state, node.initializer)
      return
    // Leaf and TS type-only nodes: nothing to collect
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'EmptyStatement':
    case 'DebuggerStatement':
    case 'ExportAllDeclaration':
    case 'JSXText':
    case 'JSXEmptyExpression':
    case 'TSInterfaceDeclaration':
    case 'TSTypeAliasDeclaration':
    case 'TSDeclareFunction':
    case 'TSImportEqualsDeclaration':
    case 'TSNamespaceExportDeclaration':
      return
    default: {
      // Fallback for any unknown / future AST node types
      const isExpr = typeof node.type === 'string' && node.type.includes('Expression')
      for (const key in node) {
        const value = node[key]
        if (value && typeof value === 'object') {
          if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) {
              const item = value[i]
              if (item && typeof item.type === 'string') {
                if (isExpr)
                  visitExpr(state, item)
                else
                  visitNode(state, item)
              }
            }
          }
          else if (typeof value.type === 'string') {
            if (isExpr)
              visitExpr(state, value)
            else
              visitNode(state, value)
          }
        }
      }
    }
  }
}

function isDefinedInScope(
  scope: { parent?: { declarations: Set<string> | null, parent?: any }, declarations: Set<string> | null },
  name: string,
) {
  let parent: typeof scope | undefined = scope
  while (parent) {
    if (parent.declarations !== null && parent.declarations.has(name))
      return true
    parent = parent.parent
  }
  return false
}

const sharedRefNames: string[] = []
const sharedRefScopes: InternalScope[] = []

function walkEstreeFast(
  ast: Node,
  collectScopes: boolean,
  filterMap?: Map<string, Import>,
  onImportDeclaration?: (node: ImportDeclaration) => void,
) {
  const rootScope: InternalScope = {
    node: undefined,
    parent: undefined,
    declarations: null,
    references: null,
    index: 0,
  }
  const refNames = collectScopes ? [] : sharedRefNames
  const refScopes = collectScopes ? [] : sharedRefScopes
  if (!collectScopes) {
    refNames.length = 0
    refScopes.length = 0
  }
  const state: WalkState = {
    scopeCurrent: rootScope,
    scopes: collectScopes ? [rootScope] : null,
    refNames,
    refScopes,
    filterMap,
    filter: filterMap ? getImportMapFilter(filterMap) : undefined,
    onImportDeclaration,
  }

  try {
    visitNode(state, ast)

    const unmatched = new Set<string>()
    const scopes = state.scopes
    if (scopes !== null) {
      const materializedScopes: Scope[] = []
      for (let i = 0; i < scopes.length; i++) {
        const scope = scopes[i]
        if (scope.references !== null) {
          for (const name of scope.references) {
            if (!isDefinedInScope(scope, name))
              unmatched.add(name)
          }
        }
        materializedScopes.push({
          node: scope.node,
          parent: scope.parent ? materializedScopes[scope.parent.index] : undefined,
          declarations: scope.declarations ?? new Set(),
          references: scope.references ?? new Set(),
        })
      }
      return { unmatched, scopes: materializedScopes }
    }

    for (let i = 0; i < refNames.length; i++) {
      const name = refNames[i]
      if (unmatched.has(name))
        continue
      if (!isDefinedInScope(refScopes[i], name))
        unmatched.add(name)
    }

    return { unmatched, scopes: [] as Scope[] }
  }
  finally {
    if (!collectScopes) {
      refNames.length = 0
      refScopes.length = 0
    }
  }
}

export function traveseScopes(ast: Node, additionalWalk?: ArgumentsType<typeof walk>[1]) {
  if (!additionalWalk?.enter && !additionalWalk?.leave)
    return walkEstreeFast(ast, true)

  const scopes: Scope[] = []
  let scopeCurrent: Scope = undefined!
  const scopesStack: Scope[] = []

  const declareState: WalkState = {
    scopeCurrent: undefined!,
    scopes: null,
    refNames: [],
    refScopes: [],
    filterMap: undefined,
    filter: undefined,
    onImportDeclaration: undefined,
  }

  function pushScope(node: Scope['node']) {
    scopeCurrent = {
      node,
      parent: scopeCurrent,
      declarations: new Set(),
      references: new Set(),
    }
    declareState.scopeCurrent = scopeCurrent as unknown as InternalScope
    scopes.push(scopeCurrent)
    scopesStack.push(scopeCurrent)
  }

  function popScope(node: Scope['node']) {
    const scope = scopesStack.pop()
    if (scope?.node !== node)
      throw new Error('Scope mismatch')
    scopeCurrent = scopesStack.at(-1)!
    declareState.scopeCurrent = scopeCurrent as unknown as InternalScope
  }

  pushScope(undefined!)

  walk(ast, {
    enter(node, parent, prop, index) {
      additionalWalk.enter?.call(this, node, parent, prop, index)
      switch (node.type) {
        // ====== Declaration ======
        case 'ImportSpecifier':
        case 'ImportDefaultSpecifier':
        case 'ImportNamespaceSpecifier':
          scopeCurrent.declarations.add(node.local.name)
          return
        case 'ClassDeclaration':
          if (node.id)
            scopeCurrent.declarations.add(node.id.name)
          return
        case 'VariableDeclarator':
          declarePattern(node.id, declareState)
          return

        // ====== Scope ======
        // parameters and catch bindings live in a scope of their own, so that
        // they are visible to the body (block or expression) but not to the
        // code surrounding the function
        case 'FunctionDeclaration':
          if (node.id)
            scopeCurrent.declarations.add(node.id.name)
          pushScope(node)
          for (const param of node.params)
            declarePattern(param, declareState)
          return
        case 'FunctionExpression':
        case 'ArrowFunctionExpression':
          pushScope(node)
          for (const param of node.params)
            declarePattern(param, declareState)
          return
        case 'CatchClause':
          pushScope(node)
          if (node.param)
            declarePattern(node.param, declareState)
          return
        case 'BlockStatement':
          pushScope(node)
          return

        // ====== Reference ======
        case 'Identifier':
          switch (parent?.type) {
            case 'CallExpression':
              if (prop === 'callee' || prop === 'arguments')
                scopeCurrent.references.add(node.name)
              return
            case 'MemberExpression':
              if (parent.object === node || (parent.computed && parent.property === node))
                scopeCurrent.references.add(node.name)
              return
            case 'VariableDeclarator':
              if (parent.init === node)
                scopeCurrent.references.add(node.name)
              return
            case 'SpreadElement':
              if (parent.argument === node)
                scopeCurrent.references.add(node.name)
              return
            case 'ClassDeclaration':
              if (parent.superClass === node)
                scopeCurrent.references.add(node.name)
              return
            case 'Property':
            case 'PropertyDefinition':
              if (parent.value === node || (parent.computed && parent.key === node))
                scopeCurrent.references.add(node.name)
              return
            case 'MethodDefinition':
              if (parent.computed && parent.key === node)
                scopeCurrent.references.add(node.name)
              return
            case 'TemplateLiteral':
              if (prop === 'expressions')
                scopeCurrent.references.add(node.name)
              return
            case 'AssignmentExpression':
            case 'AssignmentPattern': // e.g. function foo(p = bar) { ... }
            case 'ForOfStatement':
            case 'ForInStatement':
              if (parent.right === node)
                scopeCurrent.references.add(node.name)
              return
            case 'ReturnStatement':
            case 'ThrowStatement':
              if (parent.argument === node)
                scopeCurrent.references.add(node.name)
              return
            case 'ExportDefaultDeclaration':
              if (parent.declaration === node)
                scopeCurrent.references.add(node.name)
              return
            case 'IfStatement':
            case 'WhileStatement':
            case 'DoWhileStatement':
              if (parent.test === node)
                scopeCurrent.references.add(node.name)
              return
            case 'SwitchStatement':
              if (parent.discriminant === node)
                scopeCurrent.references.add(node.name)
              return
            case 'SwitchCase':
              if (parent.test === node)
                scopeCurrent.references.add(node.name)
              return
          }
          if (parent?.type.includes('Expression'))
            scopeCurrent.references.add(node.name)
      }
    },
    leave(node, parent, prop, index) {
      additionalWalk.leave?.call(this, node, parent, prop, index)
      switch (node.type) {
        case 'BlockStatement':
        case 'FunctionDeclaration':
        case 'FunctionExpression':
        case 'ArrowFunctionExpression':
        case 'CatchClause':
          popScope(node)
      }
    },
  })

  const unmatched = new Set<string>()
  for (const scope of scopes) {
    for (const name of scope.references) {
      if (!isDefinedInScope(scope, name))
        unmatched.add(name)
    }
  }

  return {
    unmatched,
    scopes,
  }
}
