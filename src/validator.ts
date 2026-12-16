import {
    functionInputSchema,
    hasFunctionInputMapping,
    hasUnsupportedFunctionInput,
    matchesFunctionInput,
    functionInputIssues,
    resolveFunctionInput,
} from './function-input.js';
import { isDataTableId } from './data-table-id';
import { isFunctionReference } from './function-reference';
import type { JSONSchema7 } from 'json-schema';
import type {
    FormanSchemaField,
    FormanValidationResult,
    FormanNormalizedValidationResult,
    FormanExternalValidationResult,
    FormanSchemaExtendedNested,
    FormanSchemaExtendedOptions,
    FormanSchemaOption,
    FormanSchemaOptionGroup,
    FormanValidationOptions,
    FormanSchemaNested,
    FormanSchemaBooleanNested,
    FormanSchemaFieldState,
    FormanSchemaPathExtendedOptions,
    FormanSchemaDirectoryOption,
    FormanSchemaSelectOptionsStore,
    FormanSchemaValue,
} from './types';
import {
    containsIMLExpression,
    isObject,
    isBooleanBranchNested,
    buildRestoreStructure,
    isPrimitiveIMLExpression,
    normalizeFormanFieldType,
    isVisualType,
    isReferenceType,
    isEditableType,
    IML_FILTER_OPERATORS,
    findValueInSelectOptions,
    pathToString,
    setValueAtPath,
    stringToPath,
} from './utils';
import { udttypeExpand } from './composites/udttype';
import { udtspecExpand } from './composites/udtspec';

/** Whether the field explicitly allows custom (typed-in) values */
function fieldAllowsCustomValue(field: FormanSchemaField): boolean {
    return field.mappable === true || field.editable === true;
}

/**
 * Whether a value missing from an RPC-resolved option list should warn instead of fail.
 *
 * Reference types are included because the caller cannot be relied on to hold every placeholder a
 * store URL interpolates: `GetScenarios?teamId={{teamId}}&scenarioId={{scenarioId}}` resolves
 * against whatever context the caller has, so a validator lacking `scenarioId` asks a narrower
 * question than the picker that offered the value and legitimately fails to see it (MAIA-1311).
 * Rejecting there is unrecoverable for the user; a warning still surfaces as a setup error.
 */
function unresolvedOptionIsTolerable(field: FormanSchemaField, root: DomainRoot, allowFieldFallback = true): boolean {
    return (
        root.allowDynamicValues ||
        (allowFieldFallback && (fieldAllowsCustomValue(field) || isReferenceType(field.type)))
    );
}

/**
 * Context for schema validation operations
 */
export interface ValidationContext {
    appName?: string;
    /** Current domain */
    domain: string;
    /** Domain roots */
    roots: Record<string, DomainRoot>;
    /** Tail of parameters in nested selects, required to resolve RPC payloads */
    tail: {
        /** Name of the parameter */
        name: string;
        /** Value of the parameter */
        value: unknown;
    }[];
    /** Path of parameters in nested collections (string for field name, number for array index) */
    path: (string | number)[];
    /** Unknown fields are not allowed when strict is true */
    strict: boolean;
    /** Fill declared defaults for omitted fields (see FormanValidationOptions.fillDefaults) */
    fillDefaults?: 'requiredOnly' | 'always';
    suppressRequired?: boolean;
    registerOnly?: boolean;
    /** Maps domain names used in nested.domain to actual domain keys */
    domainAliases: Record<string, string>;
    /** Validate nested fields */
    validateNestedFields(fields: FormanSchemaField[], context: ValidationContext): Promise<void>;
    /** Remote resource resolver
     * @param path The remote resource path
     * @param context The validation context
     * @param localData Optional local data to merge with data of the context in which the resolver is called
     */
    resolveRemote(path: string, context: ValidationContext, localData?: Record<string, unknown>): Promise<unknown>;
    /** Validator for `json` typed fields, receiving the field's JSON Schema and value */
    validateJson?(
        schema: JSONSchema7,
        value: unknown,
    ): FormanExternalValidationResult | Promise<FormanExternalValidationResult>;
}

/**
 * Domain root configuration
 */
export interface DomainRoot {
    /** Validate fields in the root of the domain
     * @param fields The fields to validate
     * @param tail The tail of parameters in nested selects, required to resolve RPC payloads
     * @returns The validation result
     */
    validateFields: (fields: FormanSchemaField[], context: ValidationContext) => Promise<FormanValidationResult>;
    /** Fields seen by the validator (for strict mode) */
    seenFields: Set<string>;
    /** States of fields used to restore UI components */
    fieldStates: Array<{
        /** Path of the field (string for field name, number for array index) */
        path: (string | number)[];
        /** State of the field */
        state: Omit<FormanSchemaFieldState, 'items'>;
    }>;
    /** Resolved schema fields collected during validation */
    schemaFields: FormanSchemaField[];
    /** Defaults filled during validation (`options.fillDefaults`), with raw path segments */
    appliedDefaults: Array<{ path: Array<string | number>; value: unknown }>;
    /** Whether the domain allows dynamic values (IML expressions, unresolved RPC select options) */
    allowDynamicValues: boolean;
}

/**
 * Checks if a field is a select-like type with placeholder.nested
 */
function hasPlaceholderNested(field: FormanSchemaField): boolean {
    if (!isObject<FormanSchemaExtendedOptions>(field.options)) return false;
    const placeholder = field.options.placeholder;
    return isObject<{ nested?: FormanSchemaNested }>(placeholder) && placeholder.nested != null;
}

/**
 * Extracts the nested definition from `field.nested` or `field.options.nested`.
 */
function extractNestedFromField(
    field: FormanSchemaField,
): FormanSchemaNested | FormanSchemaExtendedNested | FormanSchemaBooleanNested | undefined {
    if (field.nested) return field.nested;
    if (isObject<FormanSchemaExtendedOptions>(field.options) && field.options.nested) return field.options.nested;
    return undefined;
}

const SCHEMA_STRIP_KEYS = [
    'nested',
    'options',
    'help',
    'rpc',
    'sort',
    'disabled',
    'multiline',
    'tags',
    'extension',
    'codepage',
    'logic',
    'schema',
] as const;

/**
 * Keeps only essential properties from a schema field for the schemas output.
 * Uses a blocklist approach: removes known non-essential keys and preserves everything else.
 */
function clampFieldForSchema(field: FormanSchemaField): FormanSchemaField {
    const clamped = { ...field } as FormanSchemaField & Record<string, unknown>;
    for (const key of SCHEMA_STRIP_KEYS) {
        delete clamped[key];
    }
    if (field.spec != null) {
        clamped.spec = Array.isArray(field.spec)
            ? field.spec.map(clampFieldForSchema)
            : clampFieldForSchema(field.spec);
    }
    // Generate validate.enum for select fields with inline array options (only if not already set)
    if (field.type === 'select' && !field.validate?.enum) {
        const rawOptions = isObject<FormanSchemaExtendedOptions>(field.options) ? field.options.store : field.options;
        if (Array.isArray(rawOptions)) {
            const values: FormanSchemaValue[] = [];
            for (const item of rawOptions) {
                if ('options' in item) {
                    // Grouped option
                    for (const opt of item.options) {
                        values.push(opt.value);
                    }
                } else if ('value' in (item as object)) {
                    values.push(item.value);
                }
            }
            if (values.length > 0) {
                clamped.validate = { ...clamped.validate, enum: values.map(String) };
            }
        }
    }
    return clamped;
}

/**
 * Maps Forman Schema types to JS values.
 */
const FORMAN_TYPE_MAP: Readonly<Record<string, string | undefined>> = {
    account: 'number',
    hook: 'number',
    device: 'number',
    keychain: 'number',
    datastore: 'number',
    aiagent: 'string',
    udt: 'number',
    array: 'array',
    collection: 'object',
    text: 'string',
    number: 'number',
    boolean: 'boolean',
    checkbox: 'boolean',
    date: 'string',
    json: undefined,
    buffer: 'string',
    cert: 'string',
    color: 'string',
    email: 'string',
    filename: 'string',
    file: 'string',
    filter: 'array',
    folder: 'string',
    hidden: undefined,
    integer: 'number',
    uinteger: 'number',
    password: 'string',
    path: 'string',
    pkey: 'string',
    port: 'number',
    list: undefined,
    radio: undefined,
    select: undefined,
    function: 'string',
    udttype: 'string',
    udtspec: 'array',
    time: 'string',
    timestamp: 'string',
    timezone: 'string',
    upload: 'array',
    filestorage: 'array',
    scenario: 'string',
    url: 'string',
    uuid: 'string',
    any: undefined,
} as const;

/**
 * Validates a Forman domains against schemas
 * @param domains The domains to validate
 * @param options The validation options
 * @returns The validation result
 */
export async function validateFormanWithDomainsInternal(
    domains: Record<
        string,
        {
            values: Record<string, unknown>;
            schema?: FormanSchemaField[];
            restoreExtras?: Record<string, Record<string, unknown>>;
            allowDynamicValues?: boolean;
        }
    >,
    options?: FormanValidationOptions,
): Promise<FormanNormalizedValidationResult> {
    const errors: FormanValidationResult['errors'] = [];
    const warnings: FormanValidationResult['warnings'] = [];

    const roots = Object.keys(domains).reduce(
        (acc, domain) => {
            acc[domain] = {
                seenFields: new Set(),
                fieldStates: [],
                schemaFields: [],
                appliedDefaults: [],
                allowDynamicValues: domains[domain]!.allowDynamicValues ?? options?.allowDynamicValues ?? false,
                validateFields: (fields: FormanSchemaField[], context: ValidationContext) => {
                    return validateFormanValue(
                        domains[domain]!.values,
                        {
                            name: domain,
                            type: 'collection',
                            spec: fields,
                        },
                        {
                            ...context,
                            path: [],
                            domain,
                        },
                    );
                },
            };

            return acc;
        },
        {} as Record<string, DomainRoot>,
    );

    for (const domain of Object.keys(domains)) {
        if (!domains[domain]) continue;

        const result = await validateFormanValue(
            domains[domain].values,
            {
                name: domain,
                type: 'collection',
                spec: domains[domain].schema || [],
            },
            {
                roots,
                domain,
                path: [],
                tail: [],
                strict: options?.strict === true,
                fillDefaults: options?.fillDefaults,
                domainAliases: options?.domainAliases ?? {},
                validateNestedFields: () => {
                    throw new Error('Cannot validate nested fields without parent field.');
                },
                resolveRemote: async (path, context, localData) => {
                    if (!options?.resolveRemote) {
                        throw new Error('Remote resource not supported when resolver is not provided.');
                    }
                    const data = context.tail.reduce(
                        (acc, curr) => {
                            acc[curr.name] = curr.value;
                            return acc;
                        },
                        {} as Record<string, unknown>,
                    );
                    return await options.resolveRemote(path, {
                        ...data,
                        ...localData,
                    });
                },
                validateJson: options?.validateJson,
                appName: options?.appName,
            },
        );
        errors.push(...result.errors);
        warnings.push(...result.warnings);

        // Append the additional restore data, if provided.
        // Extras only apply when states are enabled, because they contribute field-level state (labels, modes, etc.).
        const restoreExtras = options?.states && domains[domain]?.restoreExtras;
        if (restoreExtras) {
            // To reduce compute, prepare all field states of the domain into a searchable map first
            const fieldStateMap = new Map<string, DomainRoot['fieldStates'][number]['state']>(
                roots[domain]!.fieldStates.map(({ path, state }) => {
                    return [pathToString(path), state];
                }),
            );
            // For each field from the extra map...
            for (const [fieldPath, extra] of Object.entries(restoreExtras)) {
                const state = fieldStateMap.get(fieldPath);
                if (state) {
                    // If the state has existed, add the extra value.
                    state.extra = extra;
                } else {
                    // Else we need to create a new state just with the extra value.
                    roots[domain]!.fieldStates.push({
                        path: stringToPath(fieldPath),
                        state: { extra },
                    });
                }
            }
        }
    }

    // Deferred root-level strict check: runs after all domains have been processed,
    // so cross-domain nested fields have already registered in seenFields.
    if (options?.strict) {
        for (const domain of Object.keys(domains)) {
            if (!domains[domain]) continue;
            const root = roots[domain]!;
            for (const key of Object.keys(domains[domain].values)) {
                if (!root.seenFields.has(key)) {
                    root.seenFields.add(key);
                    errors.push({ domain, path: '', message: `Unknown field '${key}'.` });
                }
            }
        }
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
        states:
            errors.length === 0 && options?.states
                ? buildRestoreStructure(
                      Object.keys(domains)
                          .map(domain => roots[domain]!.fieldStates.map(state => ({ domain, ...state })))
                          .flat(),
                  )
                : undefined,
        schemas:
            errors.length === 0 && options?.schemas
                ? Object.fromEntries(Object.keys(domains).map(domain => [domain, roots[domain]!.schemaFields]))
                : undefined,
        // Same spec as `schemas`, but also on the failure path. Remote-resolved fields are
        // built before the verdict, so a rejection can name the fields it rejected instead of
        // leaving the caller to guess at a sub-form it never saw. `schemas` stays success-only:
        // callers read its presence as a success signal.
        resolvedSchemas: options?.schemas
            ? Object.fromEntries(Object.keys(domains).map(domain => [domain, roots[domain]!.schemaFields]))
            : undefined,
        normalizedValues: Object.fromEntries(
            Object.keys(domains).map(domain => [
                domain,
                (roots[domain]?.appliedDefaults ?? []).reduce(
                    (values, { path, value }) => setValueAtPath(values, path, value),
                    domains[domain]?.values ?? {},
                ),
            ]),
        ),
        appliedDefaults: Object.keys(domains).flatMap(
            domain =>
                roots[domain]?.appliedDefaults.map(({ path, value }) => ({
                    domain,
                    path: path.join('.'),
                    value,
                })) ?? [],
        ),
    };
}

const MSG_FIELD_TYPE_REQUIRED = 'Field type is required.';

/** Collect display states from generated Function controls without generic coercion or validation. */
function functionInputStates(
    field: FormanSchemaField,
    value: unknown,
    path: (string | number)[],
): DomainRoot['fieldStates'] {
    if (containsIMLExpression(value)) {
        return isEditableType(field.type) ? [{ path, state: { mode: 'edit' } }] : [];
    }
    if (field.type === 'collection' && isObject<Record<string, unknown>>(value) && Array.isArray(field.spec)) {
        return field.spec.flatMap(child =>
            child.name && Object.hasOwn(value, child.name)
                ? functionInputStates(child, value[child.name], [...path, child.name])
                : [],
        );
    }
    if (field.type === 'array' && Array.isArray(value) && field.spec) {
        const itemField: FormanSchemaField = Array.isArray(field.spec)
            ? { type: 'collection', spec: field.spec }
            : field.spec;
        return value.flatMap((item, index) => functionInputStates(itemField, item, [...path, index]));
    }
    if (['select', 'radio', 'list'].includes(field.type)) {
        const options = isObject<FormanSchemaExtendedOptions>(field.options) ? field.options.store : field.options;
        const item = Array.isArray(options)
            ? findValueInSelectOptions(field, value, options as FormanSchemaSelectOptionsStore)
            : undefined;
        if (item?.label) return [{ path, state: { mode: 'chose', label: item.label } }];
    }
    return [];
}

/**
 * Validates a Forman value against a schema
 * @param value The value to validate
 * @param field The schema to validate against
 * @param context The context for the validation
 * @returns The validation result
 */
async function validateFormanValue(
    value: unknown,
    field: FormanSchemaField,
    context: ValidationContext,
): Promise<FormanValidationResult> {
    // The caller has already registered this field's name for strict mode. Both branches of a
    // two-branch boolean can carry the same name with different types, so the inactive branch's
    // rules must not be applied to a value that belongs to the active one.
    if (context.registerOnly) {
        return {
            valid: true,
            errors: [],
            warnings: [],
        };
    }

    if (isVisualType(field.type)) {
        return {
            valid: true,
            errors: [],
            warnings: [],
        };
    }

    // A field with no type at all is a malformed schema. Report it as a structured error rather
    // than letting `normalizeFormanFieldType` crash on `field.type.split(':')`.
    if (!field.type) {
        return {
            valid: false,
            errors: [
                {
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: MSG_FIELD_TYPE_REQUIRED,
                },
            ],
            warnings: [],
        };
    }

    // Normalize field type (handle prefixed types)
    const normalizedField = normalizeFormanFieldType(field);

    const inputSchema =
        context.path.length === 1 &&
        (context.domain === (context.domainAliases.expect ?? 'expect') || context.domain === 'default')
            ? functionInputSchema(normalizedField, context.appName)
            : undefined;
    // Function contracts distinguish omitted input from provided null/empty strings.
    // Other fields retain Blueprint's existing fillable predicate.
    if (
        context.fillDefaults != null &&
        !context.suppressRequired &&
        (value === undefined || (!inputSchema && value === '')) &&
        (context.fillDefaults === 'always' || normalizedField.required)
    ) {
        const fillable = normalizedField.default;
        if (inputSchema ? fillable !== undefined : fillable != null && fillable !== '') {
            // `default` is typed as a primitive, but schemas are JSON at source: a runtime object or
            // array default is cloned so the result never aliases the schema's own default instance.
            const filled =
                isObject(fillable) || Array.isArray(fillable) ? structuredClone<unknown>(fillable) : fillable;
            value = filled;
            context.roots[context.domain]!.appliedDefaults.push({ path: [...context.path], value: filled });
        }
    }

    if (inputSchema) {
        if (value === undefined) {
            return {
                valid: !normalizedField.required || !!context.suppressRequired,
                errors:
                    normalizedField.required && !context.suppressRequired
                        ? [{ domain: context.domain, path: context.path.join('.'), message: 'Field is mandatory.' }]
                        : [],
                warnings: [],
            };
        }
        const hasMapping = hasFunctionInputMapping(value, containsIMLExpression);
        if (hasMapping && (normalizedField.mappable === false || !context.roots[context.domain]!.allowDynamicValues)) {
            return {
                valid: false,
                errors: [
                    {
                        domain: context.domain,
                        path: context.path.join('.'),
                        message: 'Value contains prohibited IML expression.',
                    },
                ],
                warnings: [],
            };
        }
        const resolvedInput = resolveFunctionInput(inputSchema as Record<string, unknown>, value, hasMapping);
        const unsupportedProperty = hasUnsupportedFunctionInput(inputSchema as Record<string, unknown>, value);
        const valid =
            !unsupportedProperty &&
            matchesFunctionInput(
                inputSchema as Record<string, unknown>,
                resolvedInput,
                hasMapping ? item => typeof item === 'string' && containsIMLExpression(item) : undefined,
            );
        if (valid) {
            for (const state of functionInputStates(normalizedField, resolvedInput, context.path)) {
                context.roots[context.domain]!.fieldStates.push(state);
            }
        }
        const issues = valid
            ? []
            : unsupportedProperty
              ? [
                    {
                        path: [],
                        message:
                            'Functions do not support these property names: __proto__, constructor, prototype, __super__.',
                    },
                ]
              : functionInputIssues(
                    inputSchema as Record<string, unknown>,
                    resolvedInput,
                    hasMapping ? item => typeof item === 'string' && containsIMLExpression(item) : undefined,
                );
        return {
            valid,
            errors: issues.map(issue => ({
                domain: context.domain,
                path: [...context.path, ...issue.path].join('.'),
                message: issue.message,
            })),
            warnings: [],
        };
    }

    if (normalizedField.required && !context.suppressRequired && (value == null || value === '')) {
        return {
            valid: false,
            errors: [
                {
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: 'Field is mandatory.',
                },
            ],
            warnings: [],
        };
    }

    if (value == null || value === '') {
        // When a select field has placeholder.nested, null/'' means "no selection" and we need to validate the nested fields
        if (normalizedField.type === 'select' && hasPlaceholderNested(normalizedField)) {
            return handleSelectType(value, normalizedField, context);
        }
        return {
            valid: true,
            errors: [],
            warnings: [],
        };
    }

    const expectedType = FORMAN_TYPE_MAP[normalizedField.type];
    if (normalizedField.type === 'function') {
        return handleFunctionType(value, normalizedField, context);
    }
    let actualType: string = typeof value;
    if (actualType === 'object' && Array.isArray(value)) actualType = 'array';

    if (
        expectedType &&
        expectedType !== actualType &&
        !isPrimitiveIMLExpression(value) &&
        !(normalizedField.type === 'datastore' && isDataTableId(value))
    ) {
        return {
            valid: false,
            errors: [
                {
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Expected type '${expectedType}', got type '${actualType}'.`,
                },
            ],
            warnings: [],
        };
    }

    if (containsIMLExpression(value)) {
        if (normalizedField.mappable === false || !context.roots[context.domain]!.allowDynamicValues) {
            return {
                valid: false,
                errors: [
                    {
                        domain: context.domain,
                        path: context.path.join('.'),
                        message: 'Value contains prohibited IML expression.',
                    },
                ],
                warnings: [],
            };
        }

        if (isEditableType(normalizedField.type)) {
            context.roots[context.domain]!.fieldStates.push({
                path: [...context.path],
                state: { mode: 'edit' },
            });
        }

        const nested = extractNestedFromField(normalizedField);
        if (nested) {
            return handleNestedFields(nested, value, normalizedField, context);
        }

        return {
            valid: true,
            errors: [],
            warnings: [],
        };
    }

    if (normalizedField.type === 'udttype') {
        return validateFormanValue(value, udttypeExpand({ ...normalizedField }), context);
    }

    if (normalizedField.type === 'udtspec') {
        return validateFormanValue(value, udtspecExpand({ ...normalizedField }), context);
    }

    switch (normalizedField.type) {
        case 'json':
            return handleJsonType(value, normalizedField, context);
        case 'collection':
            return handleCollectionType(value as Record<string, unknown>, normalizedField, context);
        case 'array':
        case 'filestorage':
            return handleArrayType(value as unknown[], normalizedField, context);
        case 'list':
        case 'radio':
        case 'select':
        case 'account':
        case 'hook':
        case 'device':
        case 'keychain':
        case 'datastore':
        case 'aiagent':
        case 'udt':
        case 'scenario':
            return handleSelectType(value, normalizedField, context);
        case 'file':
        case 'folder':
            return handlePathType(value, normalizedField, context);
        case 'filter':
            return handleFilterType(value, normalizedField, context);
        default:
            return handlePrimitiveType(value, normalizedField, context);
    }
}

/**
 * A schema field with no `name` is a defect of the schema, not of the value, so it is skipped rather
 * than failing the whole object (MAIA-1317 — Google Sheets' `addMultipleRows` ships a nameless
 * `{ type: 'hidden' }`). Hidden: silent, it is an ordinary no-op. Any other type: a warning, so the
 * defect stays visible. No type at all: not a nameless field but a malformed one, and it keeps the
 * same error `validateFormanValue` reports for a named typeless field.
 */
function skipNamelessField(
    field: FormanSchemaField,
    context: ValidationContext,
    errors: FormanValidationResult['errors'],
    warnings: FormanValidationResult['warnings'],
): void {
    if (!field.type) {
        errors.push({
            domain: context.domain,
            path: context.path.join('.'),
            message: MSG_FIELD_TYPE_REQUIRED,
        });
        return;
    }
    if (field.type === 'hidden') return;
    warnings.push({
        domain: context.domain,
        path: context.path.join('.'),
        message: `Schema declares a field without a name (type '${field.type}'); it was skipped.`,
    });
}

/**
 * Handles collection type validation
 * @param field The field to convert
 * @param object The object to validate
 * @param schema The schema to validate against
 * @returns The validation result
 */
async function handleCollectionType(
    value: Record<string, unknown>,
    field: FormanSchemaField,
    context: ValidationContext,
): Promise<FormanValidationResult> {
    const errors: FormanValidationResult['errors'] = [];
    const warnings: FormanValidationResult['warnings'] = [];
    const seen = context.path.length === 0 ? context.roots[context.domain]!.seenFields : new Set<string>();
    const path = context.path;

    if (Array.isArray(field.spec)) {
        const spec = field.spec.slice();
        while (spec.length > 0) {
            let subField = spec.shift();
            if (!subField) continue;

            if (typeof subField === 'string') {
                try {
                    const resolved = (await context.resolveRemote(subField, context)) as FormanSchemaField;
                    if (Array.isArray(resolved)) {
                        spec.unshift(...resolved);
                        continue;
                    } else {
                        subField = resolved;
                    }
                } catch (error) {
                    return {
                        valid: false,
                        errors: [
                            ...errors,
                            {
                                domain: context.domain,
                                path: context.path.join('.'),
                                message: `Failed to resolve remote resource ${subField}: ${error}`,
                            },
                        ],
                        warnings,
                    };
                }
            }

            if (isVisualType(subField.type)) {
                continue;
            }
            if (!subField.name) {
                skipNamelessField(subField, context, errors, warnings);
                continue;
            }
            if (context.strict && !seen.has(subField.name)) seen.add(subField.name);
            // A boolean's inactive branch is still walked so stale values keep their type rules, but
            // it contributes nothing to `schemas`: consumers persist that list as the module's
            // resolved form, and a required field leaked from a branch the toggle left inactive
            // would be demanded at runtime by validators that never see the toggle.
            if (path.length === 0 && !context.suppressRequired) {
                context.roots[context.domain]!.schemaFields.push(clampFieldForSchema(subField));
            }
            const result = await validateFormanValue(value[subField.name], subField, {
                ...context,
                path: [...path, subField.name],
                validateNestedFields: async (fields: FormanSchemaField[], context: ValidationContext) => {
                    for (const subField of fields) {
                        if (isVisualType(subField.type)) {
                            continue;
                        }
                        if (!subField.name) {
                            skipNamelessField(subField, context, errors, warnings);
                            continue;
                        }
                        if (context.strict && !seen.has(subField.name)) seen.add(subField.name);
                        if (path.length === 0 && !context.registerOnly && !context.suppressRequired) {
                            context.roots[context.domain]!.schemaFields.push(clampFieldForSchema(subField));
                        }
                        const result = await validateFormanValue(value[subField.name], subField, {
                            ...context,
                            path: [...path, subField.name],
                        });
                        errors.push(...result.errors);
                        warnings.push(...result.warnings);
                    }
                },
            });
            errors.push(...result.errors);
            warnings.push(...result.warnings);
        }
    }

    if (context.strict && context.path.length > 0) {
        for (const key of Object.keys(value)) {
            if (!seen.has(key)) {
                seen.add(key); // To avoid duplicate detection when nested fields are specified by another domain
                errors.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Unknown field '${key}'.`,
                });
            }
        }
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}

/**
 * Handles array type validation
 * @param field The field to convert
 * @param value The value to validate
 * @param path The path to the value
 * @returns The validation result
 */
async function handleArrayType(
    value: unknown[],
    field: FormanSchemaField,
    context: ValidationContext,
): Promise<FormanValidationResult> {
    const errors: FormanValidationResult['errors'] = [];
    const warnings: FormanValidationResult['warnings'] = [];

    if (field.spec) {
        for (const [index, item] of value.entries()) {
            const result = await validateFormanValue(
                item,
                Array.isArray(field.spec)
                    ? { name: index.toString(), type: 'collection', spec: field.spec }
                    : Object.assign({}, field.spec, { name: index.toString() }),
                { ...context, path: [...context.path, index] },
            );
            errors.push(...result.errors);
            warnings.push(...result.warnings);
        }
    }

    // Add validation if present
    if (field.validate) {
        if (field.validate.minItems !== undefined && value.length < field.validate.minItems) {
            errors.push({
                domain: context.domain,
                path: context.path.join('.'),
                message: `Array has less than ${field.validate.minItems} items.`,
            });
        }
        if (field.validate.maxItems !== undefined && value.length > field.validate.maxItems) {
            errors.push({
                domain: context.domain,
                path: context.path.join('.'),
                message: `Array has more than ${field.validate.maxItems} items.`,
            });
        }
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}

/**
 * Handles filter type validation
 * @param value Value to validate
 * @param field Forman Field Definition
 * @param context The context for the validation
 * @returns Validation result
 */
async function handleFilterType(value: unknown, field: FormanSchemaField, context: ValidationContext) {
    const operandOptions = isObject<FormanSchemaExtendedOptions>(field.options) ? field.options.store : field.options;
    const operandSpec = {
        name: 'a',
        type: 'any',
        required: true,
    } as FormanSchemaField;
    if (Array.isArray(operandOptions)) {
        // Options are defined as array, turn the spec into a select instead.
        operandSpec.type = 'select';
        operandSpec.options = operandOptions;
    }

    const operatorOptions = isObject<FormanSchemaExtendedOptions>(field.options) ? field.options.operators : undefined;
    const operatorSpec: FormanSchemaField = {
        name: 'o',
        type: 'any',
        required: true,
    };
    if (Array.isArray(operatorOptions)) {
        operatorSpec.type = 'select';
        operatorSpec.grouped = true;
        operatorSpec.options = operatorOptions;
    } else {
        operatorSpec.type = 'text';
        operatorSpec.validate = {
            enum: IML_FILTER_OPERATORS,
        };
    }

    // The filter is technically just an array or arrays, or an array. Craft the inline definition and pass to array validator instead.
    const filterEntry: FormanSchemaField = {
        type: 'collection',
        spec: [
            operandSpec,
            operatorSpec,
            {
                name: 'b',
                type: 'any',
            },
        ],
    };

    const inlineSchema: FormanSchemaField = ['and', 'or'].includes(field.logic ?? 'default')
        ? {
              name: field.name,
              type: 'array',
              spec: filterEntry,
          }
        : {
              name: field.name,
              type: 'array',
              spec: {
                  type: 'array',
                  spec: filterEntry,
              },
          };
    return handleArrayType(value as unknown[], inlineSchema, context);
}

/**
 * Handles file and folder path type validation
 * @param value The value to validate
 * @param field The field to convert
 * @param context The context for the conversion
 * @returns The validation result
 */
async function handlePathType(value: unknown, field: FormanSchemaField, context: ValidationContext) {
    const errors: FormanValidationResult['errors'] = [];
    const warnings: FormanValidationResult['warnings'] = [];

    if (typeof value !== 'string') {
        return {
            valid: false,
            errors: [
                ...errors,
                {
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Expected type 'string' for path, got type '${typeof value}'.`,
                },
            ],
            warnings,
        };
    }

    let showRoot = true;
    let ids = false;
    let singleLevel = false;
    let options: string | FormanSchemaPathExtendedOptions | FormanSchemaDirectoryOption[];

    if (isObject<FormanSchemaPathExtendedOptions>(field.options)) {
        if (field.options.showRoot !== undefined) showRoot = field.options.showRoot;
        if (field.options.ids !== undefined) ids = field.options.ids;
        if (field.options.singleLevel !== undefined) singleLevel = field.options.singleLevel;
        options = field.options.store;
    } else {
        options = field.options as string | FormanSchemaDirectoryOption[];
    }

    // If single level AND either (not showing root and value contains slashes) OR (showing root and there's more than the root slash), it's invalid
    if (singleLevel && ((!showRoot && value.includes('/')) || (showRoot && value.lastIndexOf('/') > 0))) {
        return {
            valid: false,
            errors: [
                ...errors,
                {
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Single level path cannot contain slashes.`,
                },
            ],
            warnings,
        };
    }
    let nested = field.nested
        ? field.nested
        : isObject<FormanSchemaPathExtendedOptions>(field.options)
          ? field.options.nested
          : undefined;

    // In order to validate the full path, we need to go level-by-level in the nesting. That's the only way we get also the labels correctly.
    const levels = value.split('/');

    // This way we start with an empty path always
    if (levels[0] !== '') levels.unshift('');

    // Special case: root folder is valid for folder type
    if (showRoot && value === '/' && field.type === 'folder') {
        return {
            valid: true,
            errors: [],
            warnings,
        };
    }

    // Now there have to be at least two levels (root + one entry)
    if (levels.length < 2) {
        return {
            valid: false,
            errors: [
                ...errors,
                {
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Invalid path "${value}" encountered.`,
                },
            ],
            warnings,
        };
    }

    const selectedPath: FormanSchemaDirectoryOption[] = [];
    let levelOptions: FormanSchemaDirectoryOption[] = [];
    let optionsFromRPC = false;

    for (let levelIndex = 0; levelIndex < levels.length - 1; ++levelIndex) {
        const isLastLevel = levelIndex === levels.length - 2;
        const levelSelectedValue = levels[levelIndex + 1];
        const selectedPathValue = selectedPath.map(({ value }) => value).join('/');

        if (!levelSelectedValue) {
            return {
                valid: false,
                errors: [
                    ...errors,
                    {
                        domain: context.domain,
                        path: context.path.join('.'),
                        message: `Invalid selected value of "${value}" encountered.`,
                    },
                ],
                warnings,
            };
        }

        if (typeof options === 'string') {
            try {
                levelOptions = (await context.resolveRemote(options, context, {
                    [field.name!]: (showRoot && !selectedPathValue.startsWith('/') ? '/' : '') + selectedPathValue,
                })) as FormanSchemaDirectoryOption[];
                optionsFromRPC = true;
            } catch (error) {
                return {
                    valid: false,
                    errors: [
                        ...errors,
                        {
                            domain: context.domain,
                            path: context.path.join('.'),
                            message: `Failed to resolve remote resource ${options}: ${error}`,
                        },
                    ],
                    warnings,
                };
            }
        } else if (isLastLevel) {
            levelOptions = options;
        }

        const selectableOptions = levelOptions.flatMap(candidate => {
            // In the last level, filter only files or folders, based on the field type
            if (
                isLastLevel &&
                ((field.type === 'file' && !candidate.file) || (field.type === 'folder' && candidate.file))
            ) {
                return [];
            }

            // In non-last levels, filter out files, as we accept only folders there
            if (!isLastLevel && candidate.file) {
                return [];
            }

            return candidate;
        });

        const selectedOption = selectableOptions.find(candidate => candidate.value === levelSelectedValue);
        if (!selectedOption) {
            if (optionsFromRPC && unresolvedOptionIsTolerable(field, context.roots[context.domain]!)) {
                warnings.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Path '${levelSelectedValue}' not found in options.`,
                });
                break;
            }
            return {
                valid: false,
                errors: [
                    ...errors,
                    {
                        domain: context.domain,
                        path: context.path.join('.'),
                        message: `Path '${levelSelectedValue}' not found in options.`,
                    },
                ],
                warnings,
            };
        }
        selectedPath.push(selectedOption);
    }

    if (ids) {
        /** Add state of the field to the domain root */
        context.roots[context.domain]!.fieldStates.push({
            path: context.path,
            state: {
                mode: 'chose',
                path: selectedPath.map(({ label, value }) => (label ?? value) as string),
            },
        });
    }

    if (nested) {
        const result = await handleNestedFields(nested, value, field, context);
        errors.push(...result.errors);
        warnings.push(...result.warnings);
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}

type UnresolvedOptionPolicy = {
    allowFieldFallback: boolean;
    restoreAsEditable: boolean;
};

async function handleFunctionType(
    value: unknown,
    field: FormanSchemaField,
    context: ValidationContext,
): Promise<FormanValidationResult> {
    // Mapping permissions never relax the reference format.
    if (!isFunctionReference(value)) {
        return {
            valid: false,
            errors: [
                {
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: 'Expected a Function reference FN2_<positive integer> within the API ID range.',
                },
            ],
            warnings: [],
        };
    }
    return handleSelectType(value, field, context, {
        allowFieldFallback: false,
        restoreAsEditable: false,
    });
}

/**
 * Handles select type validation
 * @param field The field to convert
 * @param result The prepared JSON Schema field
 * @param context The context for the conversion
 * @returns The converted JSON Schema field
 */
async function handleSelectType(
    value: unknown,
    field: FormanSchemaField,
    context: ValidationContext,
    unresolvedOptionPolicy: UnresolvedOptionPolicy = { allowFieldFallback: true, restoreAsEditable: true },
): Promise<FormanValidationResult> {
    const { allowFieldFallback, restoreAsEditable } = unresolvedOptionPolicy;
    const errors: FormanValidationResult['errors'] = [];
    const warnings: FormanValidationResult['warnings'] = [];

    let optionsOrGroups = isObject<FormanSchemaExtendedOptions>(field.options) ? field.options.store : field.options;
    let nested = extractNestedFromField(field);
    let optionsFromRPC = false;

    if (typeof optionsOrGroups === 'string') {
        try {
            const resolved = await context.resolveRemote(optionsOrGroups, context);
            if (resolved == null || typeof resolved !== 'object') {
                return {
                    valid: false,
                    errors: [
                        ...errors,
                        {
                            domain: context.domain,
                            path: context.path.join('.'),
                            message: `Remote resource ${optionsOrGroups} returned no data.`,
                        },
                    ],
                    warnings,
                };
            }
            optionsOrGroups = (Array.isArray(resolved) ? resolved : [resolved]) as
                | FormanSchemaOption[]
                | FormanSchemaOptionGroup[];
            optionsFromRPC = true;
        } catch (error) {
            return {
                valid: false,
                errors: [
                    ...errors,
                    {
                        domain: context.domain,
                        path: context.path.join('.'),
                        message: `Failed to resolve remote resource ${optionsOrGroups}: ${error}`,
                    },
                ],
                warnings,
            };
        }
    }

    if (field.multiple) {
        if (!Array.isArray(value)) {
            return {
                valid: false,
                errors: [
                    ...errors,
                    {
                        domain: context.domain,
                        path: context.path.join('.'),
                        message: `Value is not an array.`,
                    },
                ],
                warnings,
            };
        }

        let hasUnresolvedValue = false;
        for (const singleValue of value) {
            const found = findValueInSelectOptions(
                field,
                singleValue,
                optionsOrGroups as FormanSchemaSelectOptionsStore,
            );
            if (!found) {
                (optionsFromRPC &&
                unresolvedOptionIsTolerable(field, context.roots[context.domain]!, allowFieldFallback)
                    ? warnings
                    : errors
                ).push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Value '${singleValue}' not found in options.`,
                });
                hasUnresolvedValue = true;
            }
        }

        if (
            optionsFromRPC &&
            unresolvedOptionIsTolerable(field, context.roots[context.domain]!, allowFieldFallback) &&
            hasUnresolvedValue
        ) {
            context.roots[context.domain]!.fieldStates.push({
                path: context.path,
                state: restoreAsEditable ? { mode: 'edit' } : {},
            });
        }

        // Add validation if present
        if (field.validate) {
            if (field.validate.minItems !== undefined && value.length < field.validate.minItems) {
                errors.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Selected less than ${field.validate.minItems} items.`,
                });
            }
            if (field.validate.maxItems !== undefined && value.length > field.validate.maxItems) {
                errors.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Selected more than ${field.validate.maxItems} items.`,
                });
            }
        }
    } else if ((value == null || value === '') && hasPlaceholderNested(field)) {
        // Null/empty value with placeholder.nested: treat as valid "no selection" and use placeholder's nested
        const placeholder = (field.options as FormanSchemaExtendedOptions).placeholder as {
            label: string;
            nested?: FormanSchemaNested;
        };

        if (placeholder.label) {
            context.roots[context.domain]!.fieldStates.push({
                path: context.path,
                state: {
                    mode: 'chose',
                    label: placeholder.label,
                    ...(placeholder.nested ? { nested: placeholder.nested } : {}),
                },
            });
        }

        if (placeholder.nested) nested = placeholder.nested;
    } else {
        const item = findValueInSelectOptions(field, value, optionsOrGroups as FormanSchemaSelectOptionsStore);

        if (!item) {
            if (
                optionsFromRPC &&
                unresolvedOptionIsTolerable(field, context.roots[context.domain]!, allowFieldFallback)
            ) {
                warnings.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Value '${value}' not found in options.`,
                });
                context.roots[context.domain]!.fieldStates.push({
                    path: context.path,
                    state: restoreAsEditable ? { mode: 'edit' } : {},
                });
            } else {
                return {
                    valid: false,
                    errors: [
                        ...errors,
                        {
                            domain: context.domain,
                            path: context.path.join('.'),
                            message: `Value '${value}' not found in options.`,
                        },
                    ],
                    warnings,
                };
            }
        } else {
            if (item.label) {
                /** Add state of the field to the domain root */
                context.roots[context.domain]!.fieldStates.push({
                    path: context.path,
                    state: {
                        mode: isReferenceType(field.type) ? undefined : 'chose',
                        label: item.label,
                        ...(item.nested ? { nested: item.nested } : {}),
                    },
                });
            }

            if (item.nested) nested = item.nested;
        }
    }

    if (nested) {
        const result = await handleNestedFields(nested, value, field, context);
        errors.push(...result.errors);
        warnings.push(...result.warnings);
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}

/**
 * Handles nested fields validation
 * @param nested The nested fields
 * @param value The value to validate
 * @param field The field to validate
 * @param context The context for the validation
 * @returns The validation result
 */
async function handleNestedFields(
    nested: FormanSchemaNested | FormanSchemaExtendedNested | FormanSchemaBooleanNested,
    value: unknown,
    field: FormanSchemaField,
    context: ValidationContext,
): Promise<FormanValidationResult> {
    const errors: FormanValidationResult['errors'] = [];
    const warnings: FormanValidationResult['warnings'] = [];

    let store = isObject<FormanSchemaExtendedNested>(nested) ? nested.store : nested;
    const domain = isObject<FormanSchemaExtendedNested>(nested) && nested.domain ? nested.domain : undefined;
    context = {
        ...context,
        tail: field.name ? [...context.tail, { name: field.name, value }] : context.tail,
    };

    if (typeof store === 'string') {
        store = [store];
    }

    if (Array.isArray(store) && store.some(item => typeof item === 'string')) {
        const resolvedStore: FormanSchemaField[] = [];
        for (const item of store) {
            if (typeof item === 'string') {
                try {
                    const resolved = await context.resolveRemote(item, context);
                    if (Array.isArray(resolved)) {
                        resolvedStore.push(...resolved);
                    } else if (resolved && typeof resolved === 'object') {
                        resolvedStore.push(resolved as FormanSchemaField);
                    }
                } catch (error) {
                    return {
                        valid: false,
                        errors: [
                            ...errors,
                            {
                                domain: context.domain,
                                path: context.path.join('.'),
                                message: `Failed to resolve remote resource ${item}: ${error}`,
                            },
                        ],
                        warnings,
                    };
                }
            } else {
                resolvedStore.push(item);
            }
        }
        store = resolvedStore;
    }

    const resolvedDomain = domain ? (context.domainAliases[domain] ?? domain) : domain;
    if (store && resolvedDomain && resolvedDomain !== context.domain) {
        if (!context.roots[resolvedDomain]) {
            errors.push({
                domain: context.domain,
                path: context.path.join('.'),
                message:
                    resolvedDomain !== domain
                        ? `Unable to process nested fields: Resolved domain '${resolvedDomain}' (from alias '${domain}') not found.`
                        : `Unable to process nested fields: Domain '${domain}' not found.`,
            });
        } else {
            const result = await context.roots[resolvedDomain].validateFields(store as FormanSchemaField[], context);
            errors.push(...result.errors);
            warnings.push(...result.warnings);
        }
    } else if (store) {
        await context.validateNestedFields(store as FormanSchemaField[], context);
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}

/**
 * Handles `json` type validation by delegating to the `validateJson` callback.
 *
 * A `json` value is freeform JSON, so it is never type-constrained. Real shape validation happens
 * only when the field carries a `schema` AND a `validateJson` callback is supplied; otherwise the
 * value passes untouched (there is nothing to enforce it against). The callback receives the
 * field's JSON Schema and the value, and returns a result fragment whose messages are stamped with
 * the current domain/path and spliced into the overall result. The callback's `valid` flag is
 * honored: a `false` verdict with no messages still produces an error so the failure cannot be
 * silently swallowed by the top-level `valid: errors.length === 0` rule.
 * @param value The value to validate
 * @param field The field to validate (`type: 'json'`)
 * @param context The context for the validation
 * @returns The validation result
 */
async function handleJsonType(
    value: unknown,
    field: FormanSchemaField,
    context: ValidationContext,
): Promise<FormanValidationResult> {
    const errors: FormanValidationResult['errors'] = [];
    const warnings: FormanValidationResult['warnings'] = [];

    if (!isObject<JSONSchema7>(field.schema) || !context.validateJson) {
        return { valid: true, errors, warnings };
    }

    const path = context.path.join('.');
    let fragment: FormanExternalValidationResult;
    try {
        fragment = await context.validateJson(field.schema, value);
    } catch (err) {
        const message = err instanceof Error ? err.message : 'JSON schema validation failed unexpectedly.';
        return { valid: false, errors: [{ domain: context.domain, path, message }], warnings };
    }

    for (const message of fragment.errors ?? []) {
        errors.push({ domain: context.domain, path, message });
    }
    for (const message of fragment.warnings ?? []) {
        warnings.push({ domain: context.domain, path, message });
    }
    if (fragment.valid === false && errors.length === 0) {
        errors.push({ domain: context.domain, path, message: 'JSON value failed schema validation.' });
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}

/**
 * Handles primitive type validation
 * @param value The value to validate
 * @param field The field to validate
 * @returns The validation result
 */
async function handlePrimitiveType(
    value: unknown,
    field: FormanSchemaField,
    context: ValidationContext,
): Promise<FormanValidationResult> {
    const errors: FormanValidationResult['errors'] = [];
    const warnings: FormanValidationResult['warnings'] = [];

    // Add validation if present
    if (field.validate) {
        if (typeof value === 'string') {
            if (
                field.validate.pattern &&
                !new RegExp(
                    typeof field.validate.pattern === 'object' ? field.validate.pattern.regexp : field.validate.pattern,
                ).test(value)
            ) {
                errors.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Value doesn't match the pattern: ${typeof field.validate.pattern === 'object' ? field.validate.pattern.regexp : field.validate.pattern}`,
                });
            }
            if (field.validate.min !== undefined && value.length < field.validate.min) {
                errors.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Value must be at least ${field.validate.min} characters long.`,
                });
            }
            if (field.validate.max !== undefined && value.length > field.validate.max) {
                errors.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Value exceeded maximum length of ${field.validate.max} characters.`,
                });
            }
            if (field.validate.enum && !field.validate.enum.includes(value)) {
                errors.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: 'Value must be one of the following: ' + field.validate.enum.join(', '),
                });
            }
        } else if (typeof value === 'number') {
            if (field.validate.min !== undefined && value < field.validate.min) {
                errors.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Value is too small. Minimum value is ${field.validate.min}.`,
                });
            }
            if (field.validate.max !== undefined && value > field.validate.max) {
                errors.push({
                    domain: context.domain,
                    path: context.path.join('.'),
                    message: `Value is too big. Maximum value is ${field.validate.max}.`,
                });
            }
        }
    }

    const nested = extractNestedFromField(field);
    if (nested) {
        const result =
            FORMAN_TYPE_MAP[field.type] === 'boolean'
                ? await handleBooleanNestedFields(nested, value, field, context)
                : await handleNestedFields(nested, value, field, context);
        errors.push(...result.errors);
        warnings.push(...result.warnings);
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}

async function handleBooleanNestedFields(
    nested: FormanSchemaNested | FormanSchemaExtendedNested | FormanSchemaBooleanNested,
    value: unknown,
    field: FormanSchemaField,
    context: ValidationContext,
): Promise<FormanValidationResult> {
    if (isBooleanBranchNested(nested)) {
        const active = value === false ? nested.false : nested.true;
        const inactive = value === false ? nested.true : nested.false;
        const result = active
            ? await handleNestedFields(active, value, field, context)
            : { valid: true, errors: [], warnings: [] };
        // Register the inactive branch's names so a stale value left over from it does not become
        // `Unknown field`, matching what the suppressed single-branch walk already achieves.
        if (context.strict && inactive) {
            await handleNestedFields(inactive, value, field, { ...context, registerOnly: true });
        }
        return result;
    }

    const active = field.reversedNested === true ? value === false : value === true;
    return handleNestedFields(nested, value, field, active ? context : { ...context, suppressRequired: true });
}
