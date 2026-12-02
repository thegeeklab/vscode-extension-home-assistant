import { readFileSync } from "node:fs"
import { join } from "node:path"
import { CompletionItem, CompletionItemKind, Position } from "vscode-languageserver-protocol"
import { TextDocument } from "vscode-languageserver-textdocument"

/**
 * Completion support for Jinja templates embedded in Home Assistant YAML.
 *
 * Templates live inside plain YAML string scalars, so the schema-based
 * completion engine has nothing to offer there. This module detects the
 * enclosing `{{ ... }}` / `{% ... %}` block with a small quote-aware scanner
 * and then narrows the completion context by tokenizing the expression up to
 * the cursor. The result is either a provider key (entities, areas, ...) that
 * is resolved against the live Home Assistant connection, or a static list of
 * Jinja functions/filters.
 */

export type TemplateProviderKey =
  "entities" | "areas" | "devices" | "floors" | "labels" | "domains" | "services"

export interface TemplateContext {
  /** Opening delimiter of the enclosing block. */
  delimiter: "{{" | "{%"
  /** Absolute offset of the opening delimiter. */
  blockStart: number
  /** Absolute offset of the cursor in the document. */
  cursorOffset: number
  /** Name of the innermost function whose arguments contain the cursor. */
  functionName: string | null
  /** Index of the argument the cursor sits in (for the innermost function). */
  argumentIndex: number
  /** Whether the cursor is inside a quoted string literal. */
  inString: boolean
  /** Whether the cursor follows a filter pipe (`|`). */
  afterPipe: boolean
  /** Whether the cursor follows a test keyword (`is`). */
  afterIs: boolean
}

interface FunctionArgumentProvider {
  provider: TemplateProviderKey
  argumentIndex: number
}

interface JinjaEntry {
  name: string
  description: string
}

interface JinjaCatalog {
  functions: JinjaEntry[]
  filters: JinjaEntry[]
  tests: JinjaEntry[]
  argumentProviders: Record<string, FunctionArgumentProvider[]>
}

/**
 * The Jinja function/filter surface is a small, slow-moving, hand-maintained
 * data file (see `jinja.json`). It maps each function name to a completion
 * description and — where a string argument references a Home Assistant
 * registry — to the registry that argument should be completed from. The
 * registry values themselves always come from the live connection.
 */
function loadCatalog(): JinjaCatalog {
  const empty: JinjaCatalog = { functions: [], filters: [], tests: [], argumentProviders: {} }
  try {
    const raw = readFileSync(join(import.meta.dirname, "jinja.json"), "utf-8")
    return JSON.parse(raw) as JinjaCatalog
  } catch (error) {
    console.log(`Unable to load Jinja completion catalog: ${error}`)
    return empty
  }
}

const CATALOG = loadCatalog()

function isWordCharacter(character: string): boolean {
  return /[a-zA-Z0-9_]/.test(character)
}

interface ExpressionContext {
  functionName: string | null
  argumentIndex: number
  inString: boolean
}

/**
 * Tokenizes the text between the block opening delimiter and the cursor and
 * reports the innermost function call, the argument index the cursor sits in,
 * and whether the cursor is inside a string literal.
 */
function analyzeExpression(inner: string): ExpressionContext {
  let quote: "'" | '"' | null = null
  const stack: Array<{ name: string | null; argumentIndex: number }> = []
  let word = ""
  let bracketDepth = 0
  let index = 0

  while (index < inner.length) {
    const character = inner[index]

    if (quote !== null) {
      if (character === "\\") {
        index += 2
        continue
      }
      if (character === quote) {
        quote = null
      }
      index++
      continue
    }

    if (character === "'" || character === '"') {
      quote = character
      word = ""
      index++
      continue
    }

    if (isWordCharacter(character)) {
      word += character
      index++
      continue
    }

    if (character === "(") {
      stack.push({ name: word || null, argumentIndex: 0 })
      word = ""
    } else if (character === "[" || character === "{") {
      bracketDepth++
      word = ""
    } else if (character === "]" || character === "}") {
      if (bracketDepth > 0) {
        bracketDepth--
      }
      word = ""
    } else if (character === ",") {
      if (stack.length > 0 && bracketDepth === 0) {
        stack[stack.length - 1].argumentIndex++
      }
      word = ""
    } else if (character === ")") {
      stack.pop()
      word = ""
    } else {
      word = ""
    }
    index++
  }

  const top = stack.length > 0 ? stack[stack.length - 1] : undefined
  return {
    functionName: top?.name ?? null,
    argumentIndex: top?.argumentIndex ?? 0,
    inString: quote !== null
  }
}

/**
 * Locates the `{{ ... }}` or `{% ... %}` block that contains the cursor. The
 * scan is quote-aware so `}}`/`%}` inside a string literal do not close the
 * block, and `{# ... #}` comments are skipped.
 */
export function findTemplateContext(
  document: TextDocument,
  position: Position
): TemplateContext | null {
  const text = document.getText()
  const cursorOffset = document.offsetAt(position)

  let quote: "'" | '"' | null = null
  let inBlock = false
  let delimiter: "{{" | "{%" | null = null
  let blockStart = -1
  let inComment = false

  let index = 0
  while (index < cursorOffset) {
    const character = text[index]
    const next = index + 1 < text.length ? text[index + 1] : ""

    if (inComment) {
      if (character === "#" && next === "}") {
        inComment = false
        index += 2
        continue
      }
      index++
      continue
    }

    if (quote !== null) {
      if (character === "\\") {
        index += 2
        continue
      }
      if (character === quote) {
        quote = null
      }
      index++
      continue
    }

    const two = character + next

    if (!inBlock) {
      if (two === "{{") {
        inBlock = true
        delimiter = "{{"
        blockStart = index
        index += 2
        continue
      }
      if (two === "{%") {
        inBlock = true
        delimiter = "{%"
        blockStart = index
        index += 2
        continue
      }
      if (two === "{#") {
        inComment = true
        index += 2
        continue
      }
      index++
      continue
    }

    if (delimiter === "{{" && two === "}}") {
      inBlock = false
      delimiter = null
      index += 2
      continue
    }
    if (delimiter === "{%" && two === "%}") {
      inBlock = false
      delimiter = null
      index += 2
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
    }
    index++
  }

  if (!inBlock || blockStart < 0 || delimiter === null) {
    return null
  }

  const inner = text.slice(blockStart + 2, cursorOffset)
  const expression = analyzeExpression(inner)

  const trimmedInner = inner.trimEnd()
  const afterPipe = /(?:^|[^|])\|(?:\s*[a-zA-Z_]\w*)?$/.test(trimmedInner)
  const afterIs = /(?:^|\s)is(?:\s+not)?(?:\s+[a-zA-Z_]\w*)?$/.test(trimmedInner)

  return {
    delimiter,
    blockStart,
    cursorOffset,
    functionName: expression.functionName,
    argumentIndex: expression.argumentIndex,
    inString: expression.inString,
    afterPipe,
    afterIs
  }
}

export function providerFor(
  functionName: string | null,
  argumentIndex: number
): TemplateProviderKey | null {
  if (!functionName) {
    return null
  }
  const providers = CATALOG.argumentProviders[functionName]
  if (!providers) {
    return null
  }
  return providers.find((entry) => entry.argumentIndex === argumentIndex)?.provider ?? null
}

function staticItem(name: string, detail: string, kind: CompletionItemKind): CompletionItem {
  const item = CompletionItem.create(name)
  item.kind = kind
  item.detail = detail
  item.insertText = name
  item.sortText = `2_${name}`
  return item
}

const FUNCTION_COMPLETIONS: CompletionItem[] = CATALOG.functions.map((entry) =>
  staticItem(entry.name, entry.description, CompletionItemKind.Function)
)

const FILTER_COMPLETIONS: CompletionItem[] = CATALOG.filters.map((entry) =>
  staticItem(entry.name, entry.description, CompletionItemKind.Keyword)
)

const TEST_COMPLETIONS: CompletionItem[] = CATALOG.tests.map((entry) =>
  staticItem(entry.name, entry.description, CompletionItemKind.Keyword)
)

export function createJinjaFunctionCompletions(): CompletionItem[] {
  return FUNCTION_COMPLETIONS
}

export function createJinjaFilterCompletions(): CompletionItem[] {
  return FILTER_COMPLETIONS
}

export function createJinjaTestCompletions(): CompletionItem[] {
  return TEST_COMPLETIONS
}
