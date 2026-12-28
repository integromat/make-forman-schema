# make-forman-schema

TypeScript library for converting and validating **Forman Schema** (Make's internal form field DSL) to/from JSON Schema 7, with async validation supporting remote option resolution.

**Tech:** TypeScript, Jest+ts-jest, tsup (dual ESM+CJS output). No runtime dependencies — devDependencies only.

## Project map

- `src/index.ts` — public API: re-exports `toJSONSchema`, `toFormanSchema`, `validateForman`, `validateFormanWithDomains`, `fieldEdges`, `activeFieldEdges`, and all types
- `src/types.ts` — all type definitions
- `src/forman.ts` — `toJSONSchema` conversion
- `src/json.ts` — `toFormanSchema` conversion
- `src/validator.ts` — validation engine
- `src/function-input.ts` — app-scoped Function input contracts, JSON admission, and mapping-aware checks
- `src/edges.ts` — `fieldEdges` / `activeFieldEdges`, the normalized reading of how a field reveals children
- `src/utils.ts` — shared helpers
- `src/composites/` — composite field type handlers (`udtspec.ts`, `udttype.ts`) used by forman, json, and validator
- `test/` — tests (`*.spec.ts`, `directives/*.spec.ts`, `composites/*.spec.ts`); fixtures in `test/mocks/`

<important if="you need to run commands to build, test, or lint">

| Command                 | What it does                                   |
| ----------------------- | ---------------------------------------------- |
| `npm run lint`          | runs `tsc` (TypeScript check, not eslint)      |
| `npm test`              | jest with `--runInBand --coverage --forceExit` |
| `npm run build`         | tsup → `dist/` (ESM + CJS + `.d.ts`/`.d.cts`)  |
| `npm run build:version` | syncs `package.json` version into `jsr.json`   |

</important>

## Domain Concepts

**Forman Schema** is Make's proprietary form field format. A schema is an array of `FormanSchemaField` objects. Each field has a `type` (one of ~40 types), optional `spec` (sub-fields for `collection`/`array`), `options` (select options or `rpc://` URL), `nested` (fields revealed by the value of a select or boolean), and `validate`.

**Field edges** (`fieldEdges` / `activeFieldEdges` in `src/edges.ts`) are the normalized view of how a field reveals children, following the validator's reading: per-option `nested` (plain array, `store`, or inside an option group) matched on the key named by `options.value`, `options.placeholder.nested` (gated on `''`, non-required `select` only), the field's own `nested` or — only when absent — `options.nested`, the boolean `{ true, false }` form, and the `{ store, domain }` wrapper around any of them. A multiple select (`isMultipleSelect`) holds an array no gate can match, so it has only the field-level edge. Boolean-ness goes through `resolveFormanFieldType`, so aliases and casing resolve the same way as in the converter. `fieldEdges` is structural (every reachable edge); `activeFieldEdges` applies the validator's selection rules — a matching gated edge replaces the unconditional ones, an out-of-options value falls back to them, an empty value reveals only the placeholder edge, a boolean holding an IML value reveals its single-branch `nested` and nothing of the two-branch form. The converter and validator still read `options`/`nested` through their own helpers (`extractNestedAndDomain`, `extractNestedFromField`), and they disagree when a field declares both `options.nested` and `nested` (converter reads the former, validator the latter). `test/field-edges.spec.ts` pins `activeFieldEdges` to the validator's `resolvedSchemas` per selection rule and over the google-sheets mock; a new selection rule in the validator needs a row in that table.

**Domains** are named scopes (e.g. `default`, `additional`) used in multi-domain validation. Fields in one domain can reveal nested fields in another domain via `field.nested.domain`. The `x-domain-root` property on a `collection` field registers it as the anchor for cross-domain routing.

<important if="you are modifying toJSONSchema conversion or the forman.ts file">

**Public signatures:**

- `toJSONSchema(field, options?)` returns a bare `JSONSchema7` (backward-compatible). Delegates to `toJSONSchemaAdvanced` and returns `.schema`.
- `toJSONSchemaAdvanced(field, options?)` returns `{ schema: JSONSchema7, skippedPaths?: { advanced?: string[]; unconvertible?: string[]; remoteFragments?: string[] } }`. `skippedPaths` is omitted entirely when nothing was skipped.

**Forman types → JSON Schema types** mapping is in `src/forman.ts` at `FORMAN_TYPE_MAP`. Notable: `collection→object`, `array→array`, `filter→array`, `checkbox→boolean`, `hidden/any→undefined`.

**There are TWO `FORMAN_TYPE_MAP` constants and they are NOT the same object** — `src/forman.ts` (converter) and `src/validator.ts` (validator). They have drifted: the validator's has `upload`, the converter's has `dynamicCollection`/`editor`, and several values differ (`json`, `list`/`radio`/`select`) because the validator uses `undefined` to mean "skip the type check", which is load-bearing for polymorphic selects. Adding a type means updating BOTH. `device` was missing from the converter map for exactly this reason while being present in the validator map, the type union, `API_ENDPOINTS`, and the converter's own dispatch switch — so its `case` was dead code and every `device:*` field hard-failed conversion. `datastore` differs on purpose: the converter maps it to `['number', 'string']` (a string must match `DATA_TABLE_ID_PATTERN`, set only for remote options), while the validator keeps `number` and lets a Data tables UUID through in its type check (`isDataTableId`); don't "align" the validator's entry.

**Type resolution** goes through `resolveFormanFieldType(rawType)` (`src/forman.ts`, exported): splits any `:kind` suffix, then exact → case-insensitive (index derived from `FORMAN_TYPE_MAP` keys, so it can't drift) → `FORMAN_TYPE_ALIASES`. Canonicalization MUST happen before `normalizeFormanFieldType`, whose `API_ENDPOINTS` lookup is keyed by lowercase type — otherwise `Device:ios` silently loses its `api://` store. Alias only information-preserving synonyms; anything needing a guess about intent degrades instead.

**Select-like typing:** fields with static options (`enum` / `oneOf` of `const`s) get `type` derived from their option values (`typeFromOptionValues` in `handleSelectOrPathType`), overriding `FORMAN_TYPE_MAP`: one value type stays scalar, mixed types become a list (the optional `''` empty choice counts as `string`), `null` maps to `'null'`. Otherwise numeric/boolean options contradict the mapped `type` and no value validates. Remote options keep the mapped type. `toFormanSchema` recovers any non-`string`/`object`/`array` schema with an option list as `select` (`selectFromOptions`, shared by every select path), carrying a non-`''` `default` and `x-search` (as `rpc`); `minimum`/`maximum` are dropped, since a select has no range check.

**Multiple selects:** `isMultipleSelect(field)` (`src/forman.ts`, exported) — `multiple: true` on a select-like field, not `file`/`folder` — is the single predicate both the converter (`singleValue` in `handleSelectOrPathType`) and `fieldEdges` branch on. Such a field becomes `type: 'array'` via `wrapMultipleSelect`: the derived type and `enum`/`oneOf` move into `items`, while `title`/`description`, `x-fetch`/`x-fetch-options` and field-level `x-nested` stay on the array (consumers look for `x-fetch` on the property). No `''` empty choice or `default: ''` (the empty array is "no selection"), no per-option `if`/`then` (a `const` can't match an array; the validator ignores per-option `nested` on a multiple select too), `validate.minItems`/`maxItems` map to `minItems`/`maxItems` (`applyItemBounds`, shared with `handleArrayType`; `json.ts` has the reverse). An enumerable `x-multiple: true` marker distinguishes it from an `array` of `select` items (same shape); `toFormanSchema` recovers it as `select` + `multiple: true`, with `x-search` as `rpc` (field-level `x-nested` is not recovered, as for any select). The validator still accepts `''`/`null` for an optional multiple select, so the schema is stricter there; `test/select-multiple.spec.ts` pins that difference.

**Unresolvable types degrade, they do not throw** (default). `degradeUnconvertibleField` returns the permissive `any` shape and records the path on `context.skippedPaths.unconvertible`; `{ strictFieldTypes: true }` restores throwing. The old behaviour threw at the top of _every_ recursive call, so one bad leaf field aborted the entire schema — in production this made Maia conclude the user's module was broken and replace it. Note the validator has always been tolerant of unknown types (`if (expectedType && ...)` skips the check), so this aligns the two paths rather than loosening one. The validator reads a field with **no** type as `text`, the way the editor renders it, and both paths skip `null` entries in a field list (`test/loose-specs.spec.ts`).

Entry: `toJSONSchemaInternal(field, context)`. Dispatches by type to `handleCollectionType`, `handleArrayType`, `handleSelectOrPathType`, `handleFilterType`, `handlePrimitiveType`. `ConversionContext` carries `domain`, `path`, `tail`, `roots`, `addConditionalFields` callback (for select-with-nested → `allOf[if/then]` generation on parent collection), `excludeAdvancedFields` (default `false`), `strictFieldTypes` (default `false`), `excludeRemoteFragments` (default `false`), and `skippedPaths` (mutable accumulator, keyed by skip reason — `advanced`, `unconvertible` and `remoteFragments` — shared across recursion via context spread). `SchemaConversionError` is also defined here.

**Remote fragment exclusion:** `excludeRemoteFragments` is applied by `withoutRemoteFragments(list, path, context)` at the three places a field _list_ is read — `handleCollectionType.addField` (a bare string in `spec`), `extractNestedAndDomain` (the field-level `nested` / `options.nested`, once, before the per-option fallback and `processNestedDirective` reuse it), and an option's own `nested` in `handleSelectOrPathType`. Paths come from `fieldPath` (the `collectionPath` rule: the field's name, or the enclosing path for a nameless field), so a fragment is reported at the field or collection declaring it — a cross-domain `nested` at its origin field, not the receiving root. A list left empty emits no `x-nested` marker or `then` branch. A whole-list remote (`nested: "rpc://…"`, string not array) is untouched: it becomes `x-nested: { $ref }` / `then: { $ref }`, a marker on the field rather than a fragment in a list.

**Editor/multiline markers:** `handlePrimitiveType` stamps `x-editor: true` and `x-language` for `type: 'editor'` (the converter's `FORMAN_TYPE_MAP` has `editor: 'string'`; the validator's does not, so it skips the type check on editor values) and `x-multiline: true` for `multiline: true` on string-typed results only, since `toFormanSchema` reads both back in its string branch.

**Secret fields:** `handlePrimitiveType` stamps an enumerable `x-sensitive: true` marker on a `string` result whose resolved type is `password` or `pkey`, beside everything else the field carries (`x-multiline`, `x-search`, `x-advanced`, `x-nested`, length limits, …); a typeless result (a degraded field, or a `password:kind` type, which the map leaves untyped) gets none. The library emits no `format` keyword of its own (a `json` field's echoed `schema` may carry one): plain Ajv throws on an unknown format and strict tool-schema modes accept only a fixed list. `toFormanSchema`'s string branch reads the marker back as `password`, after `x-path` and the option list (an `enum`/`oneOf` still makes a `select`) and ahead of `x-editor`, so a secret never comes back as an editor; a bare `format: "password"` stays `text`. `pkey` carries the same marker, so it round-trips to `password`. `test/sensitive-marker.spec.ts` pins every path.

**Advanced field tracking:** filter point is `handleCollectionType.addField`. Fields with `advanced: true` are **included by default** and stamped with `x-advanced: true` (enumerable, configurable, writable). When `excludeAdvancedFields: true` is passed, they're omitted from the schema and their paths accumulate in `context.skippedPaths.advanced`. Path segments are built via the `collectionPath` helper, which is `[...context.path, field.name]` when `field.name` is set, else `context.path` (this handles synthetic anonymous collection wrappers — array items, nested-by-option, RPC params, composite expansions — cleanly so `[]` array paths don't get a literal `"undefined"` segment). Composite types (`udtspec`, `udttype`) memoize via `context.definitions[type]`; advanced fields inside a composite are recorded once per `toJSONSchemaAdvanced` call, not per usage.
</important>

<important if="you are modifying toFormanSchema conversion or the json.ts file">

`toFormanSchema` switches on `field.type` (`object→collection`, `array→array|filter`, `string→text|select|file`, etc.). Checks non-enumerable properties to recover Forman-specific info (e.g. `x-filter` to distinguish `filter` from plain `array`).

**checkbox** has no round-trip fidelity: `checkbox → boolean` (toJSONSchema) but `boolean → boolean` (toFormanSchema), not back to `checkbox`.
</important>

<important if="you are modifying remote option resolution, rpc://, or api:// handling">

**rpc:// vs api://** — `rpc://` paths are passed verbatim to user-supplied `resolveRemote(path, data)`. `api://` paths (used for reference types like `account`, `hook`, etc.) are substituted from `API_ENDPOINTS` in `src/utils.ts` and are NOT passed to `resolveRemote`.

**tail** — as validation/conversion descends into nested select fields, the selected values accumulate in a `tail: { name, value }[]` array. This is appended as a query string (`?name={{value}}&...`) on `rpc://` URLs passed to `resolveRemote`, providing context for dependent remote calls.
</important>

<important if="you are modifying x-* round-trip markers or round-trip conversion">

**`x-*` round-trip markers** — Forman-specific metadata that JSON Schema doesn't have a native slot for is attached via `Object.defineProperty` on JSON Schema output objects: `x-filter`, `x-path`, `x-fetch`, `x-nested`, `x-multiple`, `x-search`, `x-advanced`, `x-composite`, `x-filestorage`, `x-json`, `x-editor`, `x-language`, `x-multiline`, `x-sensitive`. Most are declared `enumerable: true` (so they DO appear in `JSON.stringify` output and are part of the serialized schema); `x-filestorage` is the exception at `enumerable: false`. `defineProperty` is used (rather than plain assignment) to keep these out of the structural TypeScript shape of `JSONSchema7` and to keep them isolated from spec-compliant property handling. `toFormanSchema` reads them back via `Object.getOwnPropertyDescriptor`. For `x-advanced`, recovery happens in the top-level `toFormanSchema` wrapper (after delegating to `toFormanSchemaInternal`) so all branches — including composite short-circuits — inherit it uniformly.

**`json` type** — a `json` field carrying an explicit `schema` (a `JSONSchema7`) echoes that schema verbatim (`handleJsonType` in `forman.ts`), letting complex schema parts be authored directly in JSON Schema and mixed with primitive Forman fields. The schema is shallow-cloned (caller input never mutated); `label`/`help` fill `title`/`description` only when the echoed schema omits them. An enumerable `x-json: true` marker (stripped from the recovered `schema`) lets `toFormanSchemaInternal` short-circuit back to `{ type: 'json', schema }`, and survives JSON serialization. A `json` field **without** a `schema` returns the pre-built `result` as-is — `{ type: 'object' }` (the `FORMAN_TYPE_MAP` entry) plus any `title`/`description` — so it round-trips to `dynamicCollection` (empty object → dynamic collection).
</important>

<important if="you are modifying validation logic or the validator.ts file">

`validateFormanWithDomainsInternal` is the core; it builds a `roots` map per domain then calls `validateFormanValue` recursively. Handlers: `handleCollectionType`, `handleArrayType`, `handleSelectType`, `handleFilterType`, `handlePathType`, `handlePrimitiveType`, `handleNestedFields`, `handleBooleanNestedFields`. `resolveRemote` is wrapped into a closure that merges `context.tail` into the `data` argument.

`validateForman` always wraps to a single `default` domain. Result type: `{ valid, errors[], warnings[], states?, schemas?, resolvedSchemas?, normalizedValues, appliedDefaults }` (`FormanNormalizedValidationResult`; `normalizedValues`/`appliedDefaults` are always present on entry-point results — without fills they echo the input values / an empty list). `warnings` do not affect `valid`. `states` populated only when `options.states === true` AND no errors. `schemas` populated only when `options.schemas === true` AND no errors — returns resolved field definitions per domain. `resolvedSchemas` is the same data as `schemas` but present on the failure path too, so a rejection can name remote-resolved fields the caller never saw.

**Function input contracts:** only `make-functions-2` input roots (`data`/`mappedData`) use `functionInputSchema`. Conversion follows the declared `expect` domain root; validation honors its domain alias. Function defaults fill only omitted values, preserving explicit null and empty strings. Mapped contract checks distinguish definite matches from unresolved values so unrelated mappings cannot bypass `oneOf`. Shared IML parsing is unchanged.

**Default filling** (`options.fillDefaults: 'requiredOnly' | 'always'`, off by default; contract in the `FormanValidationOptions` JSDoc): the substitution happens just before the mandatory check in `validateFormanValue` — an `undefined` or `''` value with a non-`null`/`''` default fills (BlueprintValidator's `useDefaults` predicate and modes; explicit `null` stays a provided value). `'requiredOnly'` fills required fields only; `'always'` fills omitted optional fields too. The filled value flows through the rest of the walk and defaults under an armed nested branch fill recursively, `rpc://`-resolved specs included. Nothing fills under `suppressRequired` (inactive branches). Fills are recorded per domain root (`DomainRoot.appliedDefaults`, raw path segments); the result exposes `appliedDefaults` (dot-joined paths, matching error paths) and `normalizedValues`, built with `setValueAtPath` (`src/utils.ts`, copy-on-write along the path; inputs never mutated). Both are present on success and failure, since a filled default can arm requirements the caller still has to repair.

Per-domain inputs accept `restoreExtras` (extra values injected into restore states, keyed by dot-notation path) and `allowDynamicValues` (when true, IML expressions and unresolved RPC select options produce warnings instead of errors; default false). `allowDynamicValues` can also be set globally via `FormanValidationOptions`.

**Boolean nested** is conditioned on the toggle value, matching how imt-forman renders it (`docs/inputs/boolean.md`). Single-branch `nested` (spec array or `rpc://` string) applies when the value is `true`, or `false` if `reversedNested: true`; the two-branch object form `{ true?, false? }` applies whichever branch matches. An inactive single-branch is still walked, under `context.suppressRequired`, which disables only the `"Field is mandatory."` check — provided values stay type-checked, `validate` rules still apply, and the fields stay registered for strict mode, so stale values of hidden fields do not become `Unknown field`. `suppressRequired` is transitive: it propagates to the whole subtree, so a toggle that is on inside an inactive parent keeps its own nested fields unenforced. That is intended — nothing under a hidden branch is renderable, so nothing there can be filled in. An inactive two-branch branch is not validated, since both branches may reuse a name for different types; it is walked under `context.registerOnly`, which registers its names for strict mode and does nothing else. Neither inactive walk contributes to `schemas`/`resolvedSchemas`: consumers persist that list as the module's resolved form, and a `required` field leaked from a hidden branch would be demanded by validators that never see the toggle. Every other type keeps unconditional `handleNestedFields`.

**Strict mode** (`options.strict`): checks `values` keys against `seen` set. Unknown keys produce `"Unknown field '${key}'"` errors.

**Filter validation** synthesizes an inline `collection` spec with fields `a` (operand), `o` (operator), `b` (optional), then delegates to `handleArrayType`. `field.logic === 'and'|'or'` → flat array; otherwise → array-of-arrays.

**Path/file/folder validation** (`handlePathType`) resolves options level-by-level via `resolveRemote` per path segment.

**JSON validation** (`handleJsonType`) — a `json` field with a `schema` is validated by the optional `validateJson(schema, value)` callback (`FormanValidationOptions`/`ValidationContext`, awaitable), which returns a `FormanExternalValidationResult` fragment (`{ valid, errors?, warnings? }` — a generic external-validator verdict, reusable for future callback-based validation). Its messages are stamped with the current domain/path and spliced into the result; the `valid: false` flag is honored even with no messages (a generic error is synthesized) so failures can't be swallowed. Runs after the required/empty checks; IML expression detection runs before the json dispatch, so IML values exit validation before `validateJson` is invoked (they cannot be schema-validated). Without a callback, the value passes (schema unenforced).
</important>

<important if="you are writing or modifying tests">

- Always import `describe`, `expect`, `it` explicitly from `@jest/globals`
- Source imports use `.js` extension on `.ts` files: `import { ... } from '../src/index.js'`
- `resolveRemote` is inlined per-test as a callback (no shared test utilities)
- Fixtures loaded with `readFileSync('./test/mocks/forman.json')`
- Shared schema defined at `describe` scope, used across multiple `it` blocks
  </important>

<important if="you are modifying TypeScript config or adding new files">

- `module: "Preserve"` — TypeScript preserves import/export style as-written
- `noEmit: true` — tsc is lint-only; tsup handles actual compilation
- `noUncheckedIndexedAccess: true` — array/record access may return `T | undefined`
- `isolatedModules: true` — use `import type` for type-only imports
  </important>

## Keeping AGENTS.md current

When your changes alter anything described in this file — project map, domain concepts, architectural patterns, validation flow, or test patterns — notify the user that AGENTS.md should be updated and suggest the specific edit.
