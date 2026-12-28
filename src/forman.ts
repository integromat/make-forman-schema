import { functionInputSchema } from './function-input.js';
import { DATA_TABLE_ID_PATTERN } from './data-table-id';
import { functionReferencePattern, MAX_FUNCTION_REFERENCE_LENGTH } from './function-reference';
import type { JSONSchema7, JSONSchema7Definition, JSONSchema7TypeName } from 'json-schema';
import type {
    FormanSchemaField,
    FormanSchemaValue,
    FormanSchemaExtendedOptions,
    FormanSchemaExtendedNested,
    FormanSchemaNested,
    FormanSchemaOption,
    FormanSchemaPathExtendedOptions,
    FormanJsonSchemaOptions,
} from './types';
import {
    noEmpty,
    isObject,
    isBooleanBranchNested,
    isOptionGroup,
    normalizeFormanFieldType,
    isVisualType,
    IML_UNARY_FILTER_OPERATORS,
    IML_BINARY_FILTER_OPERATORS,
    IML_FILTER_ENTRY_TYPES,
    FORMAN_REFERENCE_TYPES,
} from './utils';
import { udttypeExpand, udttypeExtractInner, udttypeWrapRef } from './composites/udttype';
import { udtspecExpand, udtspecExtractInner, udtspecWrapRef } from './composites/udtspec';

/** Description applied to non-required select-like fields that accept an empty value. */
export const EMPTY_OPTION_DESCRIPTION = 'Optional field, can be left empty.';

/**
 * Context for schema conversion operations
 */
export interface ConversionContext {
    appName?: string;
    domain: string;
    /** Tail of parameters in nested selects, required to resolve RPC payloads */
    tail: string[];
    /** Path of parameters in nested collections */
    path: string[];
    /** Path of the enclosing explicit domain root. */
    domainRootPath?: string[];
    /** Domain roots */
    roots: Record<string, DomainRoot>;
    /**
     * Add conditional fields to the schema
     * @param name The name of the field
     * @param value The value of the field
     * @param nested The nested fields to add
     */
    addConditionalFields: (name: string, value: FormanSchemaValue, nested: JSONSchema7 | string) => void;
    /** Collected definitions for recursive composite types */
    definitions?: Record<string, JSONSchema7>;
    /** Whether to exclude fields with `advanced: true` from the rendered schema. */
    excludeAdvancedFields: boolean;
    /** Drop remote form fragments (bare strings in field lists) instead of emitting `$ref` entries. */
    excludeRemoteFragments: boolean;
    /** Accumulator for paths of skipped fields, keyed by skip reason. Shared (mutated) across recursion. */
    skippedPaths: { advanced?: string[]; unconvertible?: string[]; remoteFragments?: string[] };
    /** Throw on unresolvable field types instead of degrading them to a permissive schema. */
    strictFieldTypes: boolean;
}

/**
 * Domain root configuration
 */
export interface DomainRoot {
    /** Buffer of fields to add before the root has been found */
    buffer?: FormanDomainBuffer[];
    /** Add fields to the root
     * @param nested The nested fields to add
     * @param tail The tail of parameters in nested selects, required to resolve RPC payloads
     */
    addFields: (nested: (FormanSchemaField | string)[], tail?: string[]) => void;
}

/**
 * Buffer of fields to be added to a domain before the root has been identified
 */
export type FormanDomainBuffer = {
    /** Field to add */
    field: FormanSchemaField | string;
    /** Tail of parameters in nested selects, required to resolve RPC payloads */
    tail?: string[];
};

/**
 * Error thrown when schema conversion fails
 */
export class SchemaConversionError extends Error {
    /** Field that caused the error */
    public readonly field?: FormanSchemaField | JSONSchema7;

    /**
     * @param message The error message
     * @param field The field that caused the error
     */
    constructor(message: string, field?: FormanSchemaField | JSONSchema7) {
        super(message);
        this.name = 'SchemaConversionError';
        this.field = field;
    }
}

/**
 * Maps Forman Schema types to JSON Schema types.
 */
const FORMAN_TYPE_MAP: Readonly<Record<string, JSONSchema7['type']>> = {
    account: 'number',
    hook: 'number',
    device: 'number',
    keychain: 'number',
    // A data store integer, or a Data tables UUID (`DATA_TABLE_ID_PATTERN`, which constrains strings only).
    datastore: ['number', 'string'],
    aiagent: 'string',
    udt: 'number',
    array: 'array',
    collection: 'object',
    dynamicCollection: 'object',
    text: 'string',
    editor: 'string',
    number: 'number',
    boolean: 'boolean',
    checkbox: 'boolean',
    date: 'string',
    json: 'object',
    buffer: 'string',
    cert: 'string',
    color: 'string',
    email: 'string',
    filename: 'string',
    file: 'string',
    filestorage: 'array',
    filter: 'array',
    folder: 'string',
    hidden: undefined,
    integer: 'number',
    uinteger: 'number',
    password: 'string',
    path: 'string',
    pkey: 'string',
    port: 'number',
    list: 'string',
    radio: 'string',
    scenario: 'string',
    function: 'string',
    select: 'string',
    udttype: 'string',
    udtspec: 'array',
    time: 'string',
    timestamp: 'string',
    timezone: 'string',
    url: 'string',
    uuid: 'string',
    any: undefined,
} as const;

/**
 * Case-insensitive index of `FORMAN_TYPE_MAP` keys: lowercased key -> canonical key.
 * Derived from the map itself so it can never drift from it — every future map entry gets
 * case-insensitive resolution for free. App schemas in the wild ship types like `fileName`,
 * `Boolean` and `URL`, which are the canonical types differing only in case.
 */
const FORMAN_TYPE_LOOKUP: ReadonlyMap<string, string> = new Map(
    Object.keys(FORMAN_TYPE_MAP).map(key => [key.toLowerCase(), key]),
);

/**
 * Aliases for field types that are unambiguous, information-preserving synonyms of a canonical
 * Forman type. Only exact-meaning synonyms belong here — anything whose intent requires a guess
 * must fall through to tolerant degradation instead, where it is reported rather than mis-typed.
 * A degraded field is honest; a wrongly-aliased field is a lie the consumer will act on.
 */
const FORMAN_TYPE_ALIASES: Readonly<Record<string, string>> = {
    // Forman's plain-string primitive is `text`; there is no `string` type.
    string: 'text',
    bool: 'boolean',
    // Forman's `date` already carries time (see `time` on FormanSchemaField, default true).
    datetime: 'date',
    // JSON Schema has no float; `number` is the only target.
    float: 'number',
    // `upload` is the validator's existing name for the same array-shaped type.
    upload: 'filestorage',
} as const;

/**
 * Resolves a raw Forman field type to a canonical `FORMAN_TYPE_MAP` key, handling `type:kind`
 * prefixes, casing and known aliases.
 * @param rawType The raw field type from the Forman schema
 * @returns The canonical type key, or `undefined` when the type is missing or unresolvable
 */
export function resolveFormanFieldType(rawType: string | undefined): string | undefined {
    if (!rawType) return undefined;

    const base = rawType.includes(':') ? rawType.split(':')[0]! : rawType;
    const lower = base.toLowerCase();

    return FORMAN_TYPE_LOOKUP.get(lower) ?? FORMAN_TYPE_ALIASES[lower];
}

/**
 * Whether a field holds an array of option values: a select-like field with `multiple: true`. File and folder
 * are path pickers with no multiple form. A multiple value is an array, so the single-value readings of a select
 * do not apply to it: no `''` "no selection" choice (the empty array is), no placeholder `nested`, and no
 * per-option `nested` (a `const` cannot match an array; the validator ignores it too). The converter and
 * `fieldEdges` both branch on this predicate, so they cannot disagree about which edges a multiple select has.
 * @param field The Forman field
 * @returns `true` for a multiple select-like field
 */
export function isMultipleSelect(field: FormanSchemaField): boolean {
    if (field.multiple !== true) return false;
    const type = resolveFormanFieldType(field.type);
    return type !== 'file' && type !== 'folder' && type !== 'function';
}

/**
 * Rebuilds a `type:kind` string with the canonical base type, preserving the kind suffix.
 * Canonicalization must happen BEFORE `normalizeFormanFieldType`, whose `API_ENDPOINTS` lookup is
 * keyed by lowercase type — otherwise `Device:ios` would silently skip its `api://` store expansion.
 * @param rawType The original raw type (possibly `Type:kind`)
 * @param canonicalType The resolved canonical base type
 * @returns The canonicalized type string, with any `:kind` suffix intact
 */
function canonicalTypeWithKind(rawType: string, canonicalType: string): string {
    const separatorIndex = rawType.indexOf(':');
    return separatorIndex === -1 ? canonicalType : `${canonicalType}${rawType.slice(separatorIndex)}`;
}

/**
 * Appends a query string to a path.
 * @param path The path to append the query string to
 * @param domain The domain to use in the query string (ignored, but kept for future use)
 * @param tail The tail to use in the query string
 * @returns The path with the query string appended
 */
function appendQueryString(path: string, domain: string, tail: string[]): string {
    if (path.startsWith('api://')) return path;

    // Whatever is in the query string, takes the priority (same as in Forman). We append tail parameters which are not overridden in query.
    const existingParams = new Set(new URL(path).searchParams.keys());
    const queryString = tail
        .filter(part => !existingParams.has(part))
        .map(part => `${encodeURIComponent(part)}={{${part}}}`)
        .join('&');

    if (!queryString) return path;

    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}${queryString}`;
}

/**
 * Creates a default conversion context
 * @param options Conversion options
 * @returns A new conversion context
 */
export function createDefaultContext(options?: FormanJsonSchemaOptions): ConversionContext {
    return {
        domain: 'default',
        appName: options?.appName,
        tail: [],
        path: [],
        roots: {},
        definitions: {},
        excludeAdvancedFields: options?.excludeAdvancedFields ?? false,
        excludeRemoteFragments: options?.excludeRemoteFragments ?? false,
        strictFieldTypes: options?.strictFieldTypes ?? false,
        skippedPaths: {},
        addConditionalFields: () => {
            throw new SchemaConversionError('Cannot serialize nested fields without parent field.');
        },
    };
}

const compositeHandlers: Record<
    string,
    {
        expand: (field: FormanSchemaField) => FormanSchemaField;
        extractInner: (schema: JSONSchema7) => JSONSchema7;
        wrapRef: (ref: string, field: FormanSchemaField) => JSONSchema7;
    }
> = {
    udtspec: { expand: udtspecExpand, extractInner: udtspecExtractInner, wrapRef: udtspecWrapRef },
    udttype: { expand: udttypeExpand, extractInner: udttypeExtractInner, wrapRef: udttypeWrapRef },
};

/**
 * Converts a Forman Schema field to its JSON Schema equivalent.
 *
 * A field whose type cannot be resolved is degraded to a permissive typeless schema and recorded on
 * `context.skippedPaths.unconvertible`, so a single unrecognized field can no longer abort the whole
 * conversion. Pass `strictFieldTypes` to throw instead.
 * @param field The Forman Schema field to convert
 * @param context The context for the conversion
 * @returns The equivalent JSON Schema field
 */
export function toJSONSchemaInternal(field: FormanSchemaField, context: ConversionContext): JSONSchema7 {
    const inputSchema = functionInputSchema(field, context.appName);
    if (
        inputSchema &&
        (context.path.length === 0 ||
            (context.domain === 'expect' && context.path.length === context.domainRootPath?.length))
    ) {
        // Put local definitions at the document root so references stay valid inside a module schema.
        const schema = structuredClone(inputSchema);
        const definitions = (schema as JSONSchema7 & { $defs?: Record<string, JSONSchema7> }).$defs;
        if (definitions) {
            context.definitions ??= {};
            const prefix = `functionInput${Object.keys(context.definitions).length}_`;
            const rewrite = (value: unknown): void => {
                if (!value || typeof value !== 'object') return;
                if (Array.isArray(value)) {
                    value.forEach(rewrite);
                    return;
                }
                const object = value as Record<string, unknown>;
                if (typeof object.$ref === 'string' && object.$ref.startsWith('#/$defs/')) {
                    object.$ref = `#/definitions/${prefix}${object.$ref.slice('#/$defs/'.length)}`;
                }
                for (const key of ['properties', '$defs']) {
                    const children = object[key];
                    if (children && typeof children === 'object') Object.values(children).forEach(rewrite);
                }
                for (const key of ['items', 'additionalProperties', 'allOf', 'anyOf', 'oneOf']) rewrite(object[key]);
            };
            rewrite(schema);
            for (const [name, definition] of Object.entries(definitions))
                context.definitions[prefix + name] = definition;
            delete (schema as JSONSchema7 & { $defs?: unknown }).$defs;
        }
        // The enclosing document uses draft 7. Functions use the compatible subset of 2020-12.
        delete schema.$schema;
        return {
            ...schema,
            ...(field.label && !schema.title ? { title: field.label } : {}),
            ...(field.help && !schema.description ? { description: field.help } : {}),
        };
    }

    // Resolve the field type through casing and aliases; undefined means missing or unrecognized.
    const canonicalType = resolveFormanFieldType(field.type);

    if (!canonicalType) {
        if (context.strictFieldTypes) {
            throw new SchemaConversionError(
                field.type ? `Unknown field type: ${field.type}` : 'Field type is required',
                field,
            );
        }

        return degradeUnconvertibleField(field, context);
    }

    // Normalize field type (handle prefixed types). Canonicalize first — `normalizeFormanFieldType`
    // matches `API_ENDPOINTS` by lowercase type, so a miscased `Device:ios` must be rewritten before
    // it gets there or it silently loses its `api://` store.
    const normalizedField = normalizeFormanFieldType(
        canonicalType === field.type ? field : { ...field, type: canonicalTypeWithKind(field.type, canonicalType) },
    );

    const handler = compositeHandlers[normalizedField.type];
    if (handler) {
        const type = normalizedField.type;
        const ref = `#/definitions/${type}`;

        // Composite types are expanded once and memoized in context.definitions. Subsequent
        // usages of the same composite hit the cache below and skip recursion — each usage emits
        // only a $ref wrapper pointing at the shared definition.
        //
        // KNOWN LIMITATION (skippedPaths): the addField filter only runs during the FIRST expansion,
        // so advanced fields living inside a composite template (e.g. udtspec's `label`) are recorded
        // in skippedPaths with the path of the FIRST usage only. If the schema uses the same composite
        // multiple times (e.g. `spec1` and `spec2`, both `udtspec`), the recorded path is
        // `wrapper.spec1[].label` — `wrapper.spec2[].label` is a real, equally valid path for the same
        // advanced field but is NOT in skippedPaths. Consumers iterating skippedPaths to render
        // per-path UI affordances will under-report composite usages.
        //
        // Not fixed here because the cache is load-bearing for the $ref shape (definitions are shared
        // by design). A future fix would store *relative* advanced paths during expansion and emit
        // per-usage paths at each wrapRef call site below — out of scope for the current change.
        if (!context.definitions?.[type]) {
            if (context.definitions) {
                context.definitions[type] = {} as JSONSchema7;
            }

            const expandField = { ...normalizedField };
            delete expandField.label;
            delete expandField.help;

            const expanded = handler.expand(expandField);
            const expandedResult = toJSONSchemaInternal(expanded, context);

            const inner = handler.extractInner(expandedResult);
            Object.defineProperty(inner, 'x-composite', {
                configurable: true,
                enumerable: true,
                writable: true,
                value: type,
            });

            if (context.definitions) {
                context.definitions[type] = inner;
            }
        }

        const wrapper = handler.wrapRef(ref, normalizedField);
        Object.defineProperty(wrapper, 'x-composite', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: type,
        });
        return wrapper;
    }

    const result: JSONSchema7 = {
        type: FORMAN_TYPE_MAP[normalizedField.type],
        title: noEmpty(normalizedField.label),
        description: noEmpty(normalizedField.help),
    };

    switch (normalizedField.type) {
        case 'function': {
            return {
                ...handleSelectOrPathType(normalizedField, result, context),
                type: 'string',
                pattern: functionReferencePattern(!normalizedField.required),
                maxLength: MAX_FUNCTION_REFERENCE_LENGTH,
            };
        }
        case 'collection':
        case 'dynamicCollection':
            return handleCollectionType(normalizedField, result, context);
        case 'json':
            return handleJsonType(normalizedField, result);
        case 'array':
        case 'filestorage':
            return handleArrayType(normalizedField, result, context);
        case 'list':
        case 'radio':
        case 'select':
        case 'account':
        case 'hook':
        case 'device':
        case 'keychain':
        case 'datastore':
        case 'aiagent':
        case 'scenario':
        case 'file':
        case 'folder':
            return handleSelectOrPathType(normalizedField, result, context);
        case 'filter':
            return handleFilterType(normalizedField, result, context);
        default:
            return handlePrimitiveType(normalizedField, result, context);
    }
}

/**
 * Handles collection type conversion
 * @param field The field to convert
 * @param result The prepared JSON Schema field
 * @param context The context for the conversion
 * @returns The converted JSON Schema field
 */
function handleCollectionType(field: FormanSchemaField, result: JSONSchema7, context: ConversionContext): JSONSchema7 {
    Object.assign(result, {
        properties: {} as Record<string, JSONSchema7>,
        required: [],
    });

    // Synthetic anonymous collections (array items, nested-by-option wrappers, RPC param wrappers)
    // have no name; in that case the collection contributes no path segment.
    const collectionPath = fieldPath(field, context);

    function addField(subField: FormanSchemaField | string, tail?: string[]) {
        if (typeof subField === 'string') {
            if (withoutRemoteFragments([subField], collectionPath, context).length === 0) return;

            const value = { $ref: appendQueryString(subField, context.domain, tail || context.tail) };

            result.allOf ||= [];
            result.allOf.push(value);
            return;
        }

        if (!subField || isVisualType(subField.type)) {
            return;
        }

        if (!subField.name) return;

        /*
        Some app configs may have duplicate field names.
        Forman handles that with bidirectional value binding.
        In JSON Schema, we can't have duplicate property names,
        so if the property has already been defined, we skip the redefinition,
        and keep the first defined one only.
         */
        if (result.properties && Object.hasOwn(result.properties, subField.name)) return;

        if (subField.advanced === true && context.excludeAdvancedFields) {
            (context.skippedPaths.advanced ||= []).push([...collectionPath, subField.name].join('.'));
            return;
        }

        if (subField.required) {
            result.required!.push(subField.name);
        }

        const subSchema = toJSONSchemaInternal(subField, {
            ...context,
            domain: (field['x-domain-root'] as string) || context.domain,
            domainRootPath: field['x-domain-root'] ? collectionPath : context.domainRootPath,
            tail: tail || context.tail,
            path: collectionPath,
            addConditionalFields: (name: string, value: FormanSchemaValue, nested: JSONSchema7 | string) => {
                result.allOf ||= [];
                result.allOf.push({
                    if: {
                        properties: {
                            [name]: { const: value },
                        },
                    },
                    then: typeof nested === 'string' ? { $ref: nested } : nested,
                });
            },
        });

        if (subField.advanced) {
            Object.defineProperty(subSchema, 'x-advanced', {
                configurable: true,
                enumerable: true,
                writable: true,
                value: true,
            });
        }

        Object.defineProperty(result.properties, subField.name, {
            enumerable: true,
            value: subSchema,
        });
    }

    if (field['x-domain-root']) {
        const domainRoot = field['x-domain-root'] as string;
        const buffer = context.roots[domainRoot]?.buffer;

        context.roots[domainRoot] = {
            addFields: (nested: (FormanSchemaField | string)[], tail?: string[]) => {
                nested.forEach(subField => addField(subField, tail));
            },
        };

        if (buffer) {
            buffer.forEach(item => addField(item.field, item.tail));
        }
    }

    if (Array.isArray(field.spec)) {
        field.spec.forEach(subField => addField(subField));
    }

    return result;
}

/**
 * Handles array type conversion
 * @param field The field to convert
 * @param result The prepared JSON Schema field
 * @param context The context for the conversion
 * @returns The converted JSON Schema field
 */
function handleArrayType(field: FormanSchemaField, result: JSONSchema7, context: ConversionContext): JSONSchema7 {
    if (field.type === 'filestorage') {
        result.items = { type: 'string' };
        Object.defineProperty(result, 'x-filestorage', {
            configurable: true,
            enumerable: false,
            writable: true,
            value: true,
        });
    } else if (field.spec) {
        result.items = toJSONSchemaInternal(
            Array.isArray(field.spec) ? { type: 'collection', spec: field.spec } : field.spec,
            {
                ...context,
                path: [...context.path, `${field.name!}[]`],
            },
        );
    }

    applyItemBounds(field, result);

    return result;
}

/**
 * Handles filter type conversion
 * @param field The field to convert
 * @param result The prepared JSON Schema field
 * @param context The context for the conversion
 * @returns The converted JSON Schema field
 */
function handleFilterType(field: FormanSchemaField, result: JSONSchema7, context: ConversionContext): JSONSchema7 {
    const operandOptions = isObject<FormanSchemaExtendedOptions>(field.options) ? field.options.store : field.options;
    const operandSchema: JSONSchema7 = {
        title: 'Operand A',
        description: 'The first operand of the filter.',
    };
    if (Array.isArray(operandOptions)) {
        // Custom Options are an array, so we can compose static enum
        operandSchema.type = 'string';
        operandSchema.oneOf = operandOptions.flatMap(optionOrGroup => {
            if (isOptionGroup(optionOrGroup)) {
                return optionOrGroup.options.map(option => ({
                    title: `${optionOrGroup.label}: ${option.label || option.value}`,
                    const: option.value,
                }));
            }
            return {
                title: optionOrGroup.label || String(optionOrGroup.value),
                const: optionOrGroup.value,
            };
        });
    } else if (typeof operandOptions === 'string') {
        // Custom Options are string, meaning we go to RPC.
        operandSchema.type = 'string';
        Object.defineProperty(operandSchema, 'x-fetch', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: appendQueryString(operandOptions, context.domain, context.tail),
        });
    } else {
        // Otherwise, fallback to default.
        operandSchema.type = IML_FILTER_ENTRY_TYPES;
    }

    const operatorOptions = isObject<FormanSchemaExtendedOptions>(field.options) ? field.options.operators : undefined;
    const operatorSchema: JSONSchema7 = {
        title: 'Operator',
        description: 'The operator of the filter.',
    };
    if (Array.isArray(operatorOptions)) {
        // Custom Operators are defined as grouped array, use them
        operatorSchema.type = 'string';
        operatorSchema.oneOf = operatorOptions.flatMap(optionOrGroup => {
            if (isOptionGroup(optionOrGroup)) {
                return optionOrGroup.options.map(option => ({
                    title: `${optionOrGroup.label}: ${option.label || option.value}`,
                    const: option.value,
                }));
            }
            return {
                title: optionOrGroup.label || String(optionOrGroup.value),
                const: optionOrGroup.value,
            };
        });
    } else {
        // Fallback to default binary operators
        operatorSchema.enum = IML_BINARY_FILTER_OPERATORS;
    }

    const filterDefinition: JSONSchema7Definition = {
        oneOf: [
            {
                type: 'object',
                properties: {
                    a: operandSchema,
                    o: operatorSchema,
                    b: {
                        title: 'Operand B',
                        description: 'The second operand of the filter.',
                        type: IML_FILTER_ENTRY_TYPES,
                    },
                },
                required: ['a', 'b', 'o'],
            },
        ],
    };
    // Edge-case handling for filters without custom operators, where we need to inject also the hardcoded unary operator definition
    if (!operatorOptions) {
        filterDefinition.oneOf?.push({
            type: 'object',
            properties: {
                a: operandSchema,
                o: {
                    ...operatorSchema,
                    enum: IML_UNARY_FILTER_OPERATORS,
                },
            },
            required: ['a', 'o'],
        });
    }

    const logic = field.logic ?? 'default';

    result.items = ['and', 'or'].includes(logic)
        ? filterDefinition
        : {
              type: 'array',
              items: filterDefinition,
          };
    // Store this to the JSON Schema to allow safe conversion back to the Forman Schema
    Object.defineProperty(result, 'x-filter', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: logic,
    });

    return result;
}

/**
 * Derives a JSON Schema type from the static option values of a select-like schema (`enum`, or a `oneOf` of
 * `const`s), in first-seen order.
 * @param schema The select-like JSON Schema
 * @returns A single type, a list when the values mix types, or `undefined` when there are no static options
 */
function typeFromOptionValues(schema: JSONSchema7): JSONSchema7['type'] {
    const values =
        schema.enum ??
        (schema.oneOf?.every(entry => isObject<JSONSchema7>(entry) && 'const' in entry)
            ? schema.oneOf.map(entry => (entry as JSONSchema7).const)
            : undefined);
    if (!values?.length) return undefined;

    const types = new Set<JSONSchema7TypeName>();
    for (const value of values) {
        // An option without a value has no JSON type; skip it rather than emit `type: 'undefined'`.
        if (value === undefined) continue;
        if (value === null) types.add('null');
        else if (Array.isArray(value)) types.add('array');
        else types.add(typeof value as JSONSchema7TypeName);
    }
    const list = [...types];
    if (!list.length) return undefined;
    return list.length === 1 ? list[0] : list;
}

/**
 * Copies a field's `validate.minItems`/`maxItems` onto an array schema as `minItems`/`maxItems`.
 * @param field The Forman field (an array, or a multiple select)
 * @param schema The array JSON Schema, mutated in place
 */
function applyItemBounds(field: FormanSchemaField, schema: JSONSchema7): void {
    if (field.validate?.minItems !== undefined) schema.minItems = field.validate.minItems;
    if (field.validate?.maxItems !== undefined) schema.maxItems = field.validate.maxItems;
}

/**
 * Turns a single-value select schema into the array schema of a `multiple` select: the value type and option list
 * move into `items`, while `title`, `description` and the `x-fetch` markers stay on the field, where consumers look
 * for them. `validate.minItems`/`maxItems` become `minItems`/`maxItems`. An enumerable `x-multiple` marker tells it
 * apart from an `array` of `select` items, which yields the same shape.
 * @param field The Forman select-like field with `multiple: true`
 * @param select The single-value schema built for the field
 * @returns The array schema
 */
function wrapMultipleSelect(field: FormanSchemaField, select: JSONSchema7): JSONSchema7 {
    const { type, enum: values, oneOf, pattern, title, description, ...rest } = select;
    const items: JSONSchema7 = { type };
    if (values) items.enum = values;
    if (oneOf) items.oneOf = oneOf;
    // A pattern constrains each chosen value, not the array.
    if (pattern) items.pattern = pattern;

    // Spread copies enumerable own properties, so the `x-fetch` / `x-fetch-options` markers carry over.
    const result: JSONSchema7 = { ...rest, type: 'array', title, description, items };
    applyItemBounds(field, result);

    Object.defineProperty(result, 'x-multiple', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: true,
    });
    return result;
}

/**
 * Handles select type conversion
 * @param field The field to convert
 * @param result The prepared JSON Schema field
 * @param context The context for the conversion
 * @returns The converted JSON Schema field
 */
function handleSelectOrPathType(
    field: FormanSchemaField,
    result: JSONSchema7,
    context: ConversionContext,
): JSONSchema7 {
    const optionsOrGroups = isObject<FormanSchemaExtendedOptions | FormanSchemaPathExtendedOptions>(field.options)
        ? field.options.store
        : field.options;

    // Special flags for Files and Folders, as they need to be handled differently when RPCs are executed
    if (['file', 'folder'].includes(field.type)) {
        const optionsWrapper = isObject<FormanSchemaPathExtendedOptions>(field.options) ? field.options : undefined;
        Object.defineProperty(result, 'x-path', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: {
                type: field.type,
                showRoot: optionsWrapper?.showRoot ?? true,
                singleLevel: optionsWrapper?.singleLevel ?? false,
                ownName: field.name,
            },
        });
    }

    const { nested, domain } = extractNestedAndDomain(field, context);

    // Single-value-only steps (placeholder option, per-option conditions, '' choice + default) run only when this
    // is set; a multiple select gets none of them and is wrapped into an array at the end (see `isMultipleSelect`).
    const singleValue = !isMultipleSelect(field);

    if (typeof optionsOrGroups === 'string') {
        // Remote options leave the value open, so the string a data store may hold is a Data tables UUID only. A static
        // list already limits the values, and a pattern there would refuse its own '' choice.
        if (field.type === 'datastore') {
            result.pattern = DATA_TABLE_ID_PATTERN;
        }

        Object.defineProperty(result, 'x-fetch', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: appendQueryString(optionsOrGroups, context.domain, context.tail),
        });

        // Additional fetching options, if provided
        const xFetchOptions: Record<string, unknown> = {};
        if (isObject<FormanSchemaExtendedOptions>(field.options)) {
            for (const transferKey of ['label', 'value'] as const) {
                const transferValue = field.options[transferKey];
                if (transferValue) xFetchOptions[transferKey] = transferValue;
            }
        }
        // Special treatment for select-like fields which are supposed to be displayed differently, like 'radio' or 'list'
        if (
            ![
                // Reference Types are distinguished by the Loader Tool Name directly
                ...FORMAN_REFERENCE_TYPES,
                // Select is default
                'select',
                // File and Folder are distinguished by the x-path metadata, so we don't need to append it here
                'file',
                'folder',
            ].includes(field.type)
        ) {
            xFetchOptions['type'] = field.type;
        }
        if (Object.keys(xFetchOptions).length) {
            Object.defineProperty(result, 'x-fetch-options', {
                configurable: true,
                enumerable: true,
                writable: true,
                value: xFetchOptions,
            });
        }
    } else {
        let options = optionsOrGroups?.flatMap(optionOrGroup => {
            // Selects can be partially grouped, unwrap the groups, and append the rest.
            if (isOptionGroup(optionOrGroup)) {
                return optionOrGroup.options.map(option => ({
                    ...option,
                    label: `${optionOrGroup.label}: ${option.label || option.value}`,
                }));
            }
            return optionOrGroup as FormanSchemaOption;
        });

        // For non-required selects with placeholder.nested, inject placeholder as an artificial empty-string option.
        if (
            singleValue &&
            field.type === 'select' &&
            !field.required &&
            isObject<FormanSchemaExtendedOptions>(field.options)
        ) {
            const placeholder = field.options.placeholder;
            if (isObject<{ label: string; nested?: FormanSchemaNested }>(placeholder) && placeholder.nested) {
                (options ||= []).push({
                    value: '',
                    label: placeholder.label,
                    nested: placeholder.nested,
                });
            }
        }

        if (
            options?.some(option => {
                if (isOptionGroup(option)) return option.options.some(option => option.label || option.nested);
                return option.label || option.nested;
            })
        ) {
            result.oneOf = (options || []).map(option => {
                const ownNested = isObject<FormanSchemaExtendedNested>(option.nested)
                    ? option.nested.store
                    : option.nested;
                const localNested = Array.isArray(ownNested)
                    ? withoutRemoteFragments(ownNested, fieldPath(field, context), context)
                    : ownNested || nested;

                const localNestedContainsStrings =
                    Array.isArray(localNested) && localNested.some(item => typeof item === 'string');

                const localDomain =
                    (isObject<FormanSchemaExtendedNested>(option.nested) && option.nested.domain
                        ? option.nested.domain
                        : domain) || context.domain;

                if (singleValue && localNested && localNested.length > 0) {
                    context.addConditionalFields(
                        field.name!,
                        option.value,
                        typeof localNested === 'string'
                            ? appendQueryString(localNested, localDomain, [...context.tail, field.name!])
                            : localNestedContainsStrings
                              ? {
                                    type: 'object',
                                    allOf: localNested.map(item =>
                                        typeof item === 'string'
                                            ? {
                                                  $ref: appendQueryString(item, localDomain, [
                                                      ...context.tail,
                                                      field.name!,
                                                  ]),
                                              }
                                            : toJSONSchemaInternal(
                                                  {
                                                      type: 'collection',
                                                      spec: [item],
                                                  },
                                                  {
                                                      ...context,
                                                      domain: localDomain,
                                                      tail: [...context.tail, field.name!],
                                                  },
                                              ),
                                    ),
                                }
                              : toJSONSchemaInternal(
                                    { type: 'collection', spec: localNested as FormanSchemaField[] },
                                    {
                                        ...context,
                                        domain: localDomain,
                                        tail: [...context.tail, field.name!],
                                    },
                                ),
                    );
                }

                return {
                    title: noEmpty(option.label),
                    const: option.value,
                };
            });
        } else {
            result.enum = (options || []).map(option => option.value);
        }
    }

    // For non-required select-like fields, prepend '' as a valid "no selection" option and set default.
    if (singleValue && !field.required) {
        if (result.enum && !result.enum.includes('')) {
            result.enum = ['', ...result.enum];
        } else if (
            result.oneOf &&
            !result.oneOf.some((entry): entry is JSONSchema7 => isObject(entry) && entry.const === '')
        ) {
            result.oneOf = [{ title: 'Empty', const: '' }, ...result.oneOf];
        }
        if (result.default === undefined) {
            result.default = '';
        }
        if (!result.description) {
            result.description = EMPTY_OPTION_DESCRIPTION;
        }
    }

    // The mapped type (`string` for selects, `number` for references) only fits options of that type. With
    // static options, type the field by its option values instead, so the `type` can never contradict a `const`
    // and refuse every value. Runs after the `''` prepend, so an optional select is also a `string`.
    const optionType = typeFromOptionValues(result);
    if (optionType) result.type = optionType;

    if (!singleValue) result = wrapMultipleSelect(field, result);

    result = handleNestedWithDomain(field, nested, domain, result, context);

    if (field.rpc) result = processRpcDirective(field, result, context);
    return result;
}

/**
 * Handles `json` type conversion by echoing the field's `schema` verbatim.
 *
 * `result` already carries `title`/`description` derived from the field's `label`/`help`. The
 * echoed schema is spread over it so the JSON Schema wins on any conflict, while `label`/`help`
 * propagate whenever the schema omits `title`/`description`. The placeholder `type` (`object`, from
 * the type map) is dropped first — a JSON Schema may legitimately be typeless (`oneOf`, `$ref`,
 * `enum`), and a stray `type: 'object'` would corrupt it. The caller's `schema` is never mutated
 * (its props are copied onto `result`). An enumerable `x-json` marker is attached so
 * `toFormanSchema` can recover the `json` type; being enumerable it survives JSON serialization,
 * consistent with the other `x-*` markers.
 * A `json` field without a `schema` carries no echo target, so the pre-built `result` is returned
 * as-is — `{ type: 'object' }` (from the type map) plus any `title`/`description` from `label`/`help`.
 * @param field The field to convert (`type: 'json'`)
 * @param result The prepared JSON Schema field (seeded with type/title/description)
 * @returns The echoed JSON Schema
 */
function handleJsonType(field: FormanSchemaField, result: JSONSchema7): JSONSchema7 {
    if (!isObject<JSONSchema7>(field.schema)) {
        return result;
    }

    // Originally inferred type from Forman could cause troubles when the schema is more complex (e.g. oneOf, $ref, enum).
    delete result.type;
    Object.assign(result, field.schema);

    Object.defineProperty(result, 'x-json', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: true,
    });

    return result;
}

/**
 * Degrades a field whose type could not be resolved into a permissive, typeless JSON Schema — the
 * same shape `any` and `hidden` already produce, so it round-trips through `toFormanSchema` as
 * `any` with no new case. The field's path is recorded on `context.skippedPaths.unconvertible` so
 * callers can report what was degraded instead of the conversion failing outright.
 * @param field The field whose type could not be resolved
 * @param context The context for the conversion
 * @returns A permissive JSON Schema preserving the field's label and help
 */
function degradeUnconvertibleField(field: FormanSchemaField, context: ConversionContext): JSONSchema7 {
    const path = fieldPath(field, context).join('.');
    const reason = field.type ? `unknown type: ${field.type}` : 'missing type';

    (context.skippedPaths.unconvertible ||= []).push(`${path} (${reason})`);

    return {
        type: FORMAN_TYPE_MAP['any'],
        title: noEmpty(field.label),
        description: noEmpty(field.help),
    };
}

/**
 * Handles primitive type conversion
 * @param field The field to convert
 * @param result The prepared JSON Schema field
 * @param context The context for the conversion
 * @returns The converted JSON Schema field
 */
function handlePrimitiveType(field: FormanSchemaField, result: JSONSchema7, context: ConversionContext): JSONSchema7 {
    if (field.default !== '' && field.default != null) {
        result.default = field.default;
    }

    // Add validation if present
    if (field.validate) {
        if (field.validate.pattern) {
            result.pattern =
                typeof field.validate.pattern === 'object' ? field.validate.pattern.regexp : field.validate.pattern;
        }
        // Forman's min/max follow the value's type, as the validator reads them: a length for a string,
        // a bound for a number. A boolean or typeless schema gets neither, since a JSON Schema keyword
        // for one type on a schema of another is ignored (and refused by Ajv's strictTypes).
        if (result.type === 'string') {
            if (field.validate.min !== undefined) result.minLength = field.validate.min;
            if (field.validate.max !== undefined) result.maxLength = field.validate.max;
        } else if (result.type === 'number' || result.type === 'integer') {
            if (field.validate.min !== undefined) result.minimum = field.validate.min;
            if (field.validate.max !== undefined) result.maximum = field.validate.max;
        }
        if (field.validate.enum) {
            result.enum = field.validate.enum;
        }
    }

    if (field.rpc) result = processRpcDirective(field, result, context);

    // Secret fields are marked so a consumer can tell them from any other text. `pkey` (a private key) shares
    // the marker; `toFormanSchema` reads it back as `password`.
    if ((field.type === 'password' || field.type === 'pkey') && result.type === 'string') {
        Object.defineProperty(result, 'x-sensitive', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: true,
        });
    }

    if (field.type === 'editor') {
        Object.defineProperty(result, 'x-editor', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: true,
        });
        if (typeof field.language === 'string' && field.language) {
            Object.defineProperty(result, 'x-language', {
                configurable: true,
                enumerable: true,
                writable: true,
                value: field.language,
            });
        }
    }

    if (field.multiline === true && result.type === 'string') {
        Object.defineProperty(result, 'x-multiline', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: true,
        });
    }

    if (field.nested) {
        const { nested, domain } = extractNestedAndDomain(field, context);
        result = handleNestedWithDomain(field, nested, domain, result, context);
    }

    return result;
}

/** The dot path of `field`, or of its enclosing collection when the field is nameless (an array item). */
function fieldPath(field: FormanSchemaField, context: ConversionContext): string[] {
    return field.name ? [...context.path, field.name] : context.path;
}

/** Under `excludeRemoteFragments`, removes the string entries of a field list and records each on `skippedPaths.remoteFragments`. */
function withoutRemoteFragments(
    list: (FormanSchemaField | string)[],
    path: string[],
    context: ConversionContext,
): (FormanSchemaField | string)[] {
    if (!context.excludeRemoteFragments) return list;

    return list.filter(item => {
        if (typeof item !== 'string') return true;
        (context.skippedPaths.remoteFragments ||= []).push(`${path.join('.')} (${item})`);
        return false;
    });
}

/**
 * Processes the RPC directive for a field
 * @param field The field with the RPC directive
 * @param result The prepared JSON Schema field
 * @param context The context for the conversion
 * @returns The converted JSON Schema field with RPC information
 */
function processRpcDirective(field: FormanSchemaField, result: JSONSchema7, context: ConversionContext): JSONSchema7 {
    if (!field.rpc) return result;

    Object.defineProperty(result, 'x-search', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: {
            url: appendQueryString(field.rpc.url, context.domain, context.tail),
            label: field.rpc.label,
            inputSchema:
                typeof field.rpc.parameters === 'string'
                    ? { $ref: field.rpc.parameters } // The context frame for the Panel RPC is not the form itself, so we're not propagating the Query String Tail here
                    : toJSONSchemaInternal({ type: 'collection', spec: field.rpc.parameters }, context),
        },
    });

    return result;
}

/**
 * Extracts nested fields and domain from a field, unwrapping extended nested format and applying
 * `excludeRemoteFragments` to the list
 * @param field The field to extract from
 * @param context The context for the conversion
 * @returns Object containing nested fields and optional domain
 */
function extractNestedAndDomain(
    field: FormanSchemaField,
    context: ConversionContext,
): {
    nested: (FormanSchemaField | string)[] | string | undefined;
    domain: string | undefined;
} {
    const declared = isObject<FormanSchemaExtendedOptions>(field.options)
        ? isObject<FormanSchemaExtendedNested>(field.options.nested)
            ? field.options.nested.store
            : field.options.nested
        : isBooleanBranchNested(field.nested)
          ? undefined
          : isObject<FormanSchemaExtendedNested>(field.nested)
            ? field.nested.store
            : field.nested;

    const domain = isObject<FormanSchemaExtendedOptions>(field.options)
        ? isObject<FormanSchemaExtendedNested>(field.options.nested) && field.options.nested.domain
            ? field.options.nested.domain
            : undefined
        : isObject<FormanSchemaExtendedNested>(field.nested) && field.nested.domain
          ? field.nested.domain
          : undefined;

    const nested = Array.isArray(declared)
        ? withoutRemoteFragments(declared, fieldPath(field, context), context)
        : declared;

    return { nested, domain };
}

/**
 * Handles cross-domain nested fields by buffering them or processing inline
 * @param field The field with nested directive
 * @param nested The nested fields (already extracted)
 * @param domain The target domain (already extracted)
 * @param result The JSON Schema result to potentially modify
 * @param context The conversion context
 * @returns Modified result if inline processing, otherwise original result
 */
function handleNestedWithDomain(
    field: FormanSchemaField,
    nested: (FormanSchemaField | string)[] | string | undefined,
    domain: string | undefined,
    result: JSONSchema7,
    context: ConversionContext,
): JSONSchema7 {
    if (!nested) return result;

    if (domain && domain !== context.domain) {
        // Cross-domain: buffer the nested fields
        const normalizedNested = typeof nested === 'string' ? [nested] : nested;

        let root = context.roots[domain];
        if (!root) {
            const buffer: FormanDomainBuffer[] = [];
            root = context.roots[domain] = {
                buffer,
                addFields: (nested: (FormanSchemaField | string)[], tail?: string[]) => {
                    buffer.push(...nested.map(field => ({ field, tail })));
                },
            };
        }

        root.addFields(normalizedNested, [...context.tail, field.name!]);
        return result;
    }

    // Same domain: process inline
    return processNestedDirective(field, nested, domain, result, context);
}

/**
 * Processes nested directives by adding an x-nested property to the JSON Schema, handling both string and array formats
 * @param field The field with the nested directive
 * @param nested The nested fields (already extracted)
 * @param domain The target domain (already extracted)
 * @param result The JSON Schema result to modify
 * @param context The conversion context
 * @returns The modified JSON Schema with nested information
 */
function processNestedDirective(
    field: FormanSchemaField,
    nested: (FormanSchemaField | string)[] | string | undefined,
    domain: string | undefined,
    result: JSONSchema7,
    context: ConversionContext,
): JSONSchema7 {
    if (!nested || nested.length === 0) return result;

    const nestedContainsStrings = Array.isArray(nested) && nested.some(item => typeof item === 'string');

    Object.defineProperty(result, 'x-nested', {
        configurable: true,
        enumerable: true,
        writable: true,
        value:
            typeof nested === 'string'
                ? { $ref: appendQueryString(nested, context.domain, [...context.tail, field.name!]) }
                : nestedContainsStrings
                  ? {
                        type: 'object',
                        allOf: nested.map(item =>
                            typeof item === 'string'
                                ? { $ref: appendQueryString(item, context.domain, [...context.tail, field.name!]) }
                                : toJSONSchemaInternal(
                                      { type: 'collection', spec: [item] },
                                      {
                                          ...context,
                                          domain: domain || context.domain,
                                          tail: [...context.tail, field.name!],
                                      },
                                  ),
                        ),
                    }
                  : toJSONSchemaInternal(
                        { type: 'collection', spec: nested as FormanSchemaField[] },
                        {
                            ...context,
                            domain: domain || context.domain,
                            tail: [...context.tail, field.name!],
                        },
                    ),
    });

    return result;
}
