# Forman Schema

Conversion and validation utilities for Forman Schema.

## v2.6.0 — Function input contracts

Opt-in conversion and validation for generated input fields in the native `make-functions-2` app.

- `functionInputSchema` supplies the contract for `data` and `mappedData`, preserving JSON value types,
  explicit nulls, empty strings, and supported mappings.
- Nested selections retain their labels and mapping modes in restore states, including array items.
- Validation errors identify the failing property and rule, with specific errors for the Function service's
  10,000-node and depth-64 input limits. Reserved property names remain unsupported.

**Upgrading:** pass `appName: 'make-functions-2'` to conversion and validation to enable this behavior.
Other apps and callers that omit `appName` retain existing behavior. Shared IML parsing is unchanged.

## v2.5.0 — `datastore` fields take a Data tables UUID

Once an organization's data stores have moved to Data tables, a `datastore` field can hold a table's UUID: a migrated
table's UUIDv8, or a UUIDv7 for a table made in Data tables. Data store integers work as before.

- `toJSONSchema` types `datastore` as `['number', 'string']`. With remote options it adds a `pattern` that only a
  UUIDv7 or UUIDv8 matches, so no other string passes; with static options the list already limits the values. On a
  multiple field the pattern applies to each item.
- The validator's type check lets such a UUID through for `datastore`. Option matching is unchanged.

**Upgrading:** consumers reading `schema.type === 'number'` on a `datastore` field should accept the type list. A
`datastore` field now comes back from `toFormanSchema` as `any` (it was `number`). Whether a UUID is found in the
options depends on what your `resolveRemote` returns for `api://data-stores`: one that lists only data store integers
reports a UUID as not found.

## v2.4.0 — `function` fields

Forman `function` fields (a Make Function picker) are supported in conversion and validation.

- `toJSONSchema` writes a `function` field as a string holding a `FN2_<id>` reference (`pattern`, `maxLength`
  14, ids 1..2147483647), with options from `api://functions/v2`. It is never multiple, mappable or editable.
- The validator refuses any value that is not a `FN2_<id>` reference, mapped or not. An id the Functions API
  does not return is an error unless `allowDynamicValues` is set; then it is a warning.

## v2.3.0 — `validate.min`/`max` convert by the field's JSON type

`toJSONSchema` now writes `validate.min`/`validate.max` the way the validator reads them: a length for
a string, a bound for a number. Validation is unchanged.

- String fields (`text`, `editor`, `email`, `url`, `password`, `date`, `time`, `color`, `uuid`, …) get
  `minLength`/`maxLength` instead of `minimum`/`maximum`. A numeric keyword on a string schema was
  ignored by a lenient validator and refused by Ajv's `strictTypes`.
- Number fields (`number`, `integer`, `uinteger`, `port`, …) keep `minimum`/`maximum`.
- Boolean (`boolean`, `checkbox`) and typeless (`any`, `hidden`) fields get no limit keyword.
- `toFormanSchema` reads `minLength`/`maxLength` on a string schema back into `validate.min`/`max`.

**Upgrading:** consumers reading `minimum`/`maximum` off a string schema should read
`minLength`/`maxLength`. A `validate.min`/`max` on a boolean or typeless field no longer survives a
round trip through `toFormanSchema`.

## v2.2.0 — selects typed by their option values, multiple selects as arrays

`toJSONSchema` output changes shape for select-like fields (`select`, `radio`, `list`, references with
static options); see [Select typing](#select-typing). Validation is unchanged.

- A select's `type` comes from its option values instead of always being `string`. Numeric or boolean
  options used to produce `type: "string"` with numeric/boolean constants, so no value could validate.
  Mixed value types (including the optional `''` empty choice) become a type list, e.g.
  `["string", "number"]`.
- A `multiple: true` select converts to `{ type: "array", items: { type, enum | oneOf } }` with an
  `x-multiple: true` marker, no `''` empty choice and no `default: ''`. `validate.minItems`/`maxItems`
  map to `minItems`/`maxItems`. Previously it was described as a single string, so callers (AI agents
  in particular) sent one value where the endpoint requires an array.
- `fieldEdges` gives a multiple select only its field-level edge, matching the converter and validator.
- `toFormanSchema` recovers any numeric, boolean or untyped schema with an option list as a `select`
  with typed option values (previously `number` / `boolean` / `any`, options lost), and an
  `x-multiple` array as `select` + `multiple: true`.

**Upgrading:** option values recovered by `toFormanSchema` keep their JSON type. Consumers that
stringify them (`String(option.value)`) will now send `"1"` where `1` is expected. Consumers checking
`schema.type === 'string'` on a select should accept a type list and, for multiple selects, `array`.

## v2.1.0 — field edges, editor markers, remote fragment exclusion

Non-breaking minor release: new exports, new markers and a new opt-in conversion option; nothing
existing is renamed or changes behaviour.

- New `fieldEdges(field)` and `activeFieldEdges(field, value)` expose every way a field reveals child
  fields as one normalized list of edges — see [Reading child fields](#reading-child-fields).
- `editor` fields are stamped with `x-editor: true` (plus `x-language`), multiline text with
  `x-multiline: true`; both round-trip through `toFormanSchema`.
- New conversion option `excludeRemoteFragments` drops remote form fragments (bare strings in field
  lists) and reports them on `skippedPaths.remoteFragments` — see
  [Remote form fragments](#remote-form-fragments).
- `FormanSchemaExtendedOptions.store` is optional, matching schemas whose `options` wrapper carries
  only `nested`, and accepts a partially grouped store.

## v2.0.1 (patch): inactive branches stay out of `schemas`

The fields nested under a boolean toggle that is `false` (or absent and filled to `false` by
`fillDefaults`) are no longer reported in `schemas` / `resolvedSchemas`. They were listed flat with
`required: true`, so a consumer persisting that list as the resolved form would later demand a field
the form never showed. Validation outcomes are unchanged. Also in this release: an RPC-backed option
list that cannot see a reference value now warns instead of failing (#66).

## v2.0.0 — validated values on every result

`validateForman` and `validateFormanWithDomains` now always return `normalizedValues` and
`appliedDefaults`. Nothing was removed or renamed and `valid`/`errors`/`warnings` are unaffected,
but a caller that deep-compares the whole result, or forwards it into a fixed-shape response, will
see two new keys — assert on the fields you care about, or drop the keys before forwarding.

Also new: `fillDefaults: 'always'`. See [Filling defaults](#filling-defaults).

## v1.14.0 — advanced field tracking

Non-breaking minor release. New surface for working with `advanced: true` Forman fields:

- `toJSONSchema(field, options?)` still returns a bare `JSONSchema7` — fully backward-compatible.
- Fields marked `advanced: true` are now stamped with `x-advanced: true` on the JSON Schema output, and round-trip through `toFormanSchema` (which restores `advanced: true`).
- New option `excludeAdvancedFields?: boolean` (default `false`). When `true`, advanced sub-fields of a collection are omitted from the schema.
- New function `toJSONSchemaAdvanced(field, options?)` returns `{ schema: JSONSchema7, skippedPaths?: { advanced?: string[] } }`. Use it to learn which advanced fields were dropped (e.g. to render a "show advanced" toggle). `toJSONSchema` delegates to it internally and returns just `.schema`.

## Installation

```bash
npm install @makehq/forman-schema
```

## Usage

### Converting from Forman Schema to JSON Schema

```typescript
import { toJSONSchema } from '@makehq/forman-schema';

const formanField = {
    type: 'collection',
    spec: [
        {
            name: 'name',
            type: 'text',
            required: true,
        },
        {
            name: 'age',
            type: 'number',
        },
    ],
};

const jsonSchema = toJSONSchema(formanField);
```

Advanced fields (`advanced: true`) are included by default and stamped with `x-advanced: true`. To omit them from the rendered schema, pass `{ excludeAdvancedFields: true }`:

```typescript
const jsonSchema = toJSONSchema(formanField, { excludeAdvancedFields: true });
```

If you also need to know **which** advanced fields were dropped (e.g. to render a "show advanced" toggle), use `toJSONSchemaAdvanced`:

```typescript
import { toJSONSchemaAdvanced } from '@makehq/forman-schema';

const { schema, skippedPaths } = toJSONSchemaAdvanced(formanField, { excludeAdvancedFields: true });
// skippedPaths?.advanced is an array of dot-notation paths like ['wrapper.field', 'wrapper.arr[].nested']
```

The filter applies to **sub-fields of a collection** — including nested-by-option fields, array-of-collection items, composite expansions (`udtspec`, `udttype`), and cross-domain buffered fields. It does **not** apply to: the top-level field passed in (always converted), or the item type of an array whose `spec` is a single primitive field. To hide an entire array or any other top-level structure, mark the _parent_ field as `advanced: true`.

### Remote form fragments

A field list may hold a bare string next to its fields — a form fragment fetched live, such as a banner
or a record schema behind `rpc://…`, or a platform form behind `api://…`. By default it converts to an
`allOf: [{ $ref: "rpc://…" }]` entry on the enclosing object. Pass `{ excludeRemoteFragments: true }` to
drop every such string instead; `toJSONSchemaAdvanced` reports each dropped fragment once, as the dot
path of the field or collection declaring the list plus the reference:

```typescript
const { schema, skippedPaths } = toJSONSchemaAdvanced(
    { name: 'wrapper', type: 'collection', spec: ['rpc://banner', { name: 'a', type: 'text' }] },
    { excludeRemoteFragments: true },
);
// schema.allOf   → undefined
// skippedPaths   → { remoteFragments: ['wrapper (rpc://banner)'] }
```

A list left empty by the exclusion emits no `x-nested` marker and no `allOf` branch. A field whose
_whole_ child list is remote (`nested: "rpc://…"`) is unaffected — that stays an `x-nested: { $ref }`
marker on the field, since it is not a fragment inside a list.

### Editor and multiline markers

`type: 'editor'` converts to a string schema stamped with `x-editor: true` and, when the field declares
a `language`, `x-language: '<language>'`. A string-typed field (`text`, `editor`, …) with
`multiline: true` is stamped with `x-multiline: true`. Both are enumerable, so they survive
serialization, and `toFormanSchema` reads them back into `type: 'editor'`/`language` and
`multiline: true`.

### Sensitive marker

A `password` or `pkey` field converts to a string schema stamped with `x-sensitive: true`, so a
consumer can tell a secret from any other text. It is enumerable, like the markers above, and
`toFormanSchema` reads it back as `type: 'password'` (ahead of `x-editor`); a `pkey` field therefore
round-trips to `password`.

### Select typing

A select with static options gets its `type` from the option values: one value type stays scalar,
mixed types become a list (the optional `''` empty choice counts as `string`), `null` maps to `'null'`.
Remote options (`rpc://`, `api://`) have no static list and keep the mapped type.

```typescript
toJSONSchema({
    type: 'collection',
    spec: [
        { name: 'limit', type: 'select', options: [{ label: '10', value: 10 }, { label: '50', value: 50 }] },
        { name: 'fields', type: 'select', multiple: true, options: [{ label: 'ID', value: 'id' }] },
    ],
}).properties;
// limit:  { type: ['string', 'number'], oneOf: [{ title: 'Empty', const: '' }, { title: '10', const: 10 }, …], default: '' }
// fields: { type: 'array', items: { type: 'string', oneOf: [{ title: 'ID', const: 'id' }] }, 'x-multiple': true }
```

A `multiple: true` select (not `file`/`folder`) becomes an array: the option values move into `items`,
while `title`/`description`, `x-fetch` and field-level `x-nested` stay on the array. It gets no `''`
choice and no `''` default (an empty array is "no selection") and no per-option `if`/`then`, since a
`const` cannot match an array.

The validator still accepts `''` / `null` for an optional multiple select, so the JSON Schema is
stricter there.

### Reading child fields

A Forman field can reveal children in several spellings: per-option `nested` (in a plain `options`
array, an `options.store`, or an option group), `options.placeholder.nested`, `options.nested`, the
field's own `nested`, the boolean `{ true, false }` form, and the `{ store, domain }` wrapper around any
of them. `fieldEdges(field)` normalizes all of these into one list of edges, so a consumer walking a
form never reads `options`/`nested` directly:

```typescript
import { fieldEdges, activeFieldEdges } from '@makehq/forman-schema';

fieldEdges({
    name: 'mode',
    type: 'select',
    options: {
        store: [{ value: 'a', nested: [{ name: 'onA', type: 'text' }] }, { value: 'b' }],
        nested: { domain: 'expect', store: [{ name: 'always', type: 'text' }] },
    },
});
// [
//   { gate: { name: 'mode', value: 'a' }, children: [{ name: 'onA', type: 'text' }] },
//   { domain: 'expect', children: [{ name: 'always', type: 'text' }] },
// ]
```

An edge carries `gate` when the children depend on the parent's value, `domain` when they belong to
another domain, and either `children` (a static list, bare `rpc://` strings kept verbatim) or `remote`
(the whole list is fetched live). The list follows the validator's reading of the schema: an option is
matched on the key named by `options.value` (default `value`); the field's own `nested` shadows
`options.nested` when both are declared; `placeholder.nested` counts only on a non-required `select`; a
boolean's `nested` is an edge gated on `true`, or on `false` under `reversedNested`.

`activeFieldEdges(field, value)` returns the edges a given value reveals, with the validator's rules: a
matching gated edge replaces the unconditional ones, a value outside the static options falls back to
them, and an empty value (`undefined`, `null`, `''`) reveals only the placeholder edge. A boolean
holding an IML expression reveals its single-branch `nested` whatever the toggle, and nothing of the
`{ true, false }` form.

### Converting from JSON Schema to Forman Schema

```typescript
import { toFormanSchema } from '@makehq/forman-schema';

const jsonSchemaField = {
    type: 'object',
    properties: {
        name: {
            type: 'string',
        },
        age: {
            type: 'number',
        },
    },
    required: ['name'],
};

const formanSchema = toFormanSchema(jsonSchemaField);
```

### JSON fields (`type: 'json'`)

A `json` field can carry an explicit `schema` (a JSON Schema). This lets you author complex parts of a form directly in JSON Schema and mix them with primitive Forman fields:

```typescript
const formanField = {
    type: 'collection',
    spec: [
        { name: 'title', type: 'text' },
        {
            name: 'input',
            type: 'json',
            schema: {
                type: 'object',
                properties: {
                    name: { type: 'string' },
                    age: { type: 'number' },
                },
            },
        },
    ],
};
```

On conversion, the `schema` is **echoed verbatim** into the JSON Schema output (the field's `label`/`help` fill in `title`/`description` only when the schema omits them). An enumerable `x-json` marker is added so `toFormanSchema` can recover the `json` type; it survives JSON serialization. A `json` field **without** a `schema` renders as a plain object schema (`{ type: 'object' }`), since a JSON value is most naturally an object.

#### External validators

The library cannot validate a JSON value against an arbitrary JSON Schema on its own — it has **no JSON Schema validator built in**. Validation of `json` fields is therefore opt-in: **a `json` value is not validated unless you provide a `validateJson` callback.** Without it, the value passes through untouched.

This is the first of a general **external validator** concept: a callback that performs validation the library can't, and returns a `FormanExternalValidationResult` verdict (`{ valid, errors?, warnings? }`) that is spliced into the overall result. The callback may be async (awaited), and its `errors`/`warnings` are stamped with the field's domain and path automatically. A `valid: false` verdict always fails validation, even when it carries no messages.

```typescript
import { validateForman, type FormanExternalValidationResult } from '@makehq/forman-schema';
import Ajv from 'ajv'; // any JSON Schema validator works

const ajv = new Ajv({ allErrors: true });

const result = await validateForman({ input: { name: 'Alice', age: 30 } }, schema, {
    async validateJson(schema, value): Promise<FormanExternalValidationResult> {
        const validate = ajv.compile(schema);
        if (validate(value)) return { valid: true };
        return {
            valid: false,
            errors: (validate.errors ?? []).map(e => `${e.instancePath} ${e.message}`),
        };
    },
});
```

### Validation

Validate Forman values against a Forman Schema. Two entry points are available:

- `validateForman(values, schema, options?)` — validate without domains.
- `validateFormanWithDomains(domains, options?)` — validate multiple domains at once.

Both return `{ valid: boolean, errors: { path: string, message: string }[] }`, plus
`normalizedValues` (the input values per domain, with any filled defaults applied — see
[Filling defaults](#filling-defaults)) and `appliedDefaults` (what was filled, empty when
nothing was). The two are always present, so the consuming pattern is the same whether or
not default filling is enabled:

```typescript
const { valid, errors, normalizedValues } = await validateForman(values, schema);
if (valid) persist(normalizedValues.default);
```

#### Basic validation

```typescript
import { validateForman } from '@makehq/forman-schema';

const values = { array: [1, 2, 3], text: 'hello' };
const schema = [
    { name: 'array', type: 'array', spec: { type: 'number' } },
    { name: 'text', type: 'text' },
];

const result = await validateForman(values, schema);
// { valid: true, errors: [] }
```

#### Strict mode (unknown fields)

```typescript
const values = { text: 15, unknown: true };
const schema = [
    {
        name: 'text',
        type: 'text',
    },
];

const result = await validateForman(values, schema, { strict: true });
// {
//   valid: false,
//   errors: [
//     { path: 'default.text', message: "Expected type 'string', got type 'number'" },
//     { path: 'default', message: "Unknown field 'unknown'" }
//   ]
// }
```

#### Select with nested fields

```typescript
const values = { sheet: 'sheet 1', row: 1 };
const schema = [
    {
        name: 'sheet',
        type: 'select',
        options: [
            { value: 'sheet 1', nested: [{ name: 'row', type: 'number', required: true }] },
            { value: 'sheet 2' },
        ],
    },
];

const result = await validateForman(values, schema);
```

#### Remote options and nested stores

You can resolve options or nested field stores by providing `resolveRemote(path, data)`.

```typescript
const values = { sheet: 'sheet 1', column: 'A1' };
const schema = [
    {
        name: 'sheet',
        type: 'select',
        options: {
            store: 'rpc://sheets',
            nested: [{ name: 'column', type: 'select', options: 'rpc://columns' }],
        },
    },
];

const result = await validateForman(values, schema, {
    async resolveRemote(path, data) {
        if (path === 'rpc://sheets') return [{ value: 'sheet 1' }, { value: 'sheet 2' }];
        if (path === 'rpc://columns') return [{ value: 'A1' }, { value: 'B1' }];
        throw new Error('Unknown resource');
    },
});
```

#### Filling defaults

With `fillDefaults: 'requiredOnly'`, an omitted required field whose schema declares a usable
default (`null` and `''` cannot satisfy a required check) validates as that default instead of
failing as mandatory. With `fillDefaults: 'always'`, omitted optional fields with usable defaults
are filled too — the same modes as the platform's BlueprintValidator `useDefaults` option. The
filled value participates in the rest of the walk, so a filled boolean conditions its nested branch
exactly as a provided one would, and defaults under an armed branch fill recursively — including
fields injected by `rpc://`-resolved specs. Fills land in `normalizedValues` (the values with fills
applied; the input is never mutated, though subtrees nothing was written into are shared with it)
and are itemized in `appliedDefaults`, on the failure path too, so remaining errors can be repaired
on top of the filled values. Values you provide are never overwritten, **except `''`, which counts as
an omission and fills** — matching blueprint validation and the builder UI. Under `'always'` that
means an optional field you deliberately cleared comes back with its default; pass `'requiredOnly'`
if you need a cleared optional field left alone. An explicit `null` is a provided value: it never
fills and still fails as mandatory. Inactive nested branches are never filled.

```typescript
const schema = [
    {
        name: 'fallbackEnabled',
        type: 'boolean',
        required: true,
        default: false,
        nested: [{ name: 'fallbackConnectionId', type: 'text', required: true }],
    },
];

const result = await validateForman({}, schema, { fillDefaults: 'requiredOnly' });
// {
//   valid: true,
//   errors: [],
//   normalizedValues: { default: { fallbackEnabled: false } },
//   appliedDefaults: [{ domain: 'default', path: 'fallbackEnabled', value: false }]
// }
```

#### Multi-domain validation

Use `validateFormanWithDomains` to validate cross-domain schemas (e.g., `default` and `additional`).

```typescript
import { validateFormanWithDomains } from '@makehq/forman-schema';

const result = await validateFormanWithDomains(
    {
        default: {
            values: { ... },
            schema: defaultSchema
        },
        additional: {
            values: { ... },
            schema: additionalSchema
        },
    },
    {
        async resolveRemote(path, data) {
            // resolve API-backed options/nested fields here
        },
    },
);
```

## Supported Types

### Forman Schema Types

- account → number
- aiagent → string
- array → array
- buffer → string
- cert → string
- collection → object
- color → string
- datastore → number, or a string holding a Data tables UUID (v7 or v8)
- date → string
- email → string
- file → string
- filename → string
- filestorage → array (of UUID strings)
- filter → array
- folder → string
- hidden → string
- hook → number
- integer → number
- json → object (or its `schema` echoed verbatim when provided — see [JSON fields](#json-fields-type-json))
- keychain → number
- number → number
- password → string with `x-sensitive: true`
- path → string
- pkey → string with `x-sensitive: true`
- port → number
- scenario → string
- select → typed by its option values, with enum / oneOf (array when `multiple: true`) — see [Select typing](#select-typing)
- text → string
- time → string
- timestamp → string
- timezone → string
- uinteger → number
- url → string
- uuid → string

### JSON Schema Types

- string → text
- string with `x-sensitive: true` → password (a `pkey` field therefore round-trips to `password`)
- number → number
- boolean → boolean
- object → collection
- array → array
- any non-`string`/`object`/`array` schema with `enum` / `oneOf` of `const`s → select
- array with `x-multiple: true` → select with `multiple: true`

## Field type resolution

Field types resolve through three steps, so schemas authored with loose casing or common synonyms
still convert:

1. **Exact match** against `FORMAN_TYPE_MAP`.
2. **Case-insensitive match** — `fileName`, `Boolean`, `URL`, `Select` resolve to their canonical
   lowercase types. The index is derived from the map itself, so new entries get this for free.
3. **Aliases** — `string→text`, `bool→boolean`, `datetime→date`, `float→number`,
   `upload→filestorage`. Only unambiguous, information-preserving synonyms are aliased.

A `type:kind` suffix (`account:google`, `device:apn`) resolves on its base type and keeps the kind,
which drives the `api://` store expansion.

### Unconvertible fields

A field whose type is **missing or unresolvable** is degraded to a permissive typeless schema (the
same shape `any` produces) instead of aborting the conversion, and its dot-notation path is reported
on `toJSONSchemaAdvanced`'s `skippedPaths.unconvertible`:

```js
const { schema, skippedPaths } = toJSONSchemaAdvanced({
    name: 'wrapper',
    type: 'collection',
    spec: [
        { name: 'good', type: 'text' },
        { name: 'odd', type: 'somethingNew' },
    ],
});
// schema.properties → { good: { type: 'string' }, odd: {} }
// skippedPaths      → { unconvertible: ['wrapper.odd (unknown type: somethingNew)'] }
```

This is deliberate: the throw was fatal at any depth, so a single unrecognized leaf field destroyed
the whole schema and left consumers with nothing. Types requiring a guess about intent (`tags`,
`category`, `object`) are degraded rather than aliased — a degraded field is honest, a wrongly
aliased one is a lie the consumer will act on.

Pass `{ strictFieldTypes: true }` to restore fail-fast throwing.

## Error Handling

### SchemaConversionError

`SchemaConversionError` is thrown when schema conversion fails, and for unresolvable field types
only when `strictFieldTypes: true` is set. It carries a message and the `field` that caused the
error.

## Testing

To test the project:

```bash
npm test
```

## Building

To build the project:

```bash
npm run build        # Builds both ESM and CJS versions
```
