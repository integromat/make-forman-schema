import type { JSONSchema7 } from 'json-schema';
import type { FormanSchemaField } from './types.js';

/** Only native Function input roots carry the authoritative contract. */
export function functionInputSchema(field: FormanSchemaField, appName?: string): JSONSchema7 | undefined {
    return appName === 'make-functions-2' &&
        (field.name === 'data' || field.name === 'mappedData') &&
        isObject(field.functionInputSchema)
        ? field.functionInputSchema
        : undefined;
}

type DecimalParts = {
    coefficient: bigint;
    scale: number;
};

const decimalParts = (value: number): DecimalParts => {
    const [mantissa = '0', exponentText = '0'] = Math.abs(value).toString().toLowerCase().split('e');
    const decimalIndex = mantissa.indexOf('.');
    const fractionDigits = decimalIndex === -1 ? 0 : mantissa.length - decimalIndex - 1;
    let coefficient = BigInt(mantissa.replace('.', ''));
    let scale = fractionDigits - Number(exponentText);
    if (scale < 0) {
        coefficient *= 10n ** BigInt(-scale);
        scale = 0;
    }
    while (scale > 0 && coefficient % 10n === 0n) {
        coefficient /= 10n;
        scale -= 1;
    }
    return { coefficient, scale };
};

const isExactMultipleOf = (value: number, multipleOf: number): boolean => {
    if (!Number.isFinite(value) || !Number.isFinite(multipleOf) || multipleOf <= 0) {
        return false;
    }
    if (multipleOf === 1) {
        return Number.isInteger(value);
    }
    if (Number.isSafeInteger(value) && Number.isSafeInteger(multipleOf)) {
        return value % multipleOf === 0;
    }
    const valueParts = decimalParts(value);
    const multipleParts = decimalParts(multipleOf);
    const scaleDifference = valueParts.scale - multipleParts.scale;
    const numerator =
        scaleDifference < 0 ? valueParts.coefficient * 10n ** BigInt(-scaleDifference) : valueParts.coefficient;
    const denominator =
        scaleDifference > 0 ? multipleParts.coefficient * 10n ** BigInt(scaleDifference) : multipleParts.coefficient;
    return numerator % denominator === 0n;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

// Undefined means the result depends on an unresolved mapping.
type Match = boolean | undefined;
const everyMatch = (results: Match[]): Match =>
    results.includes(false) ? false : results.includes(undefined) ? undefined : true;
const someMatch = (results: Match[]): Match =>
    results.includes(true) ? true : results.includes(undefined) ? undefined : false;

// Only classify the outer expression here; shared IML parsing remains unchanged.
function isWholeMapping(value: unknown): boolean {
    if (typeof value !== 'string' || !value.startsWith('{{')) return false;
    let quote: string | undefined;
    for (let index = 2; index < value.length - 1; index += 1) {
        const character = value[index];
        if (quote) {
            if (character === '\\') index += 1;
            else if (character === quote) quote = undefined;
        } else if (character === '"' || character === "'") {
            quote = character;
        } else if (character === '}' && value[index + 1] === '}') {
            return index === value.length - 2;
        }
    }
    return false;
}

function equalJson(left: unknown, right: unknown, isMapped?: (value: unknown) => boolean): Match {
    if (isMapped?.(right)) return isWholeMapping(right) || typeof left === 'string' ? undefined : false;
    if (left === right) return true;
    if (Array.isArray(left) && Array.isArray(right)) {
        return (
            left.length === right.length &&
            everyMatch(left.map((value, index) => equalJson(value, right[index], isMapped)))
        );
    }
    if (!isObject(left) || !isObject(right)) return false;
    const keys = Object.keys(left);
    return (
        keys.length === Object.keys(right).length &&
        everyMatch(keys.map(key => Object.hasOwn(right, key) && equalJson(left[key], right[key], isMapped)))
    );
}

export function hasFunctionInputMapping(value: unknown, isMapped: (value: unknown) => boolean): boolean {
    const pending = [value];
    const seen = new Set<object>();
    while (pending.length > 0) {
        const current = pending.pop();
        if (isMapped(current)) return true;
        if (current !== null && typeof current === 'object' && !seen.has(current)) {
            seen.add(current);
            for (const child of Object.values(current)) pending.push(child);
        }
    }
    return false;
}

type FunctionInputIssue = {
    path: (string | number)[];
    keyword: string;
    message: string;
};

type ReportIssue = (issue: FunctionInputIssue) => void;

// Match Core's JSON_VALUE_LIMITS in services/function/lib/common/schema-contract.ts.
const JSON_VALUE_LIMITS = { maximumNodes: 10_000, maximumDepth: 64 } as const;

function isJson(value: unknown, report?: ReportIssue): boolean {
    const fail = (keyword: string, message: string): false => {
        report?.({ path: [], keyword, message });
        return false;
    };
    const pending = [{ value, depth: 1 }];
    let nodes = 0;
    while (pending.length > 0) {
        const current = pending.pop()!;
        if (++nodes > JSON_VALUE_LIMITS.maximumNodes) {
            return fail('nodes', `Function input exceeds the maximum of ${JSON_VALUE_LIMITS.maximumNodes} JSON nodes.`);
        }
        if (current.depth > JSON_VALUE_LIMITS.maximumDepth) {
            return fail('depth', `Function input exceeds the maximum JSON depth of ${JSON_VALUE_LIMITS.maximumDepth}.`);
        }
        if (current.value === null || typeof current.value === 'string' || typeof current.value === 'boolean') {
            continue;
        }
        if (typeof current.value === 'number') {
            if (!Number.isFinite(current.value)) {
                return fail('type', 'Function input must contain only JSON values (numbers must be finite).');
            }
            continue;
        }
        if (
            !Array.isArray(current.value) &&
            (!isObject(current.value) || ![Object.prototype, null].includes(Object.getPrototypeOf(current.value)))
        ) {
            return fail('type', 'Function input must contain only JSON values.');
        }
        if (
            ['__proto__', 'constructor', 'prototype', '__super__'].some(key =>
                Object.hasOwn(current.value as object, key),
            )
        )
            return fail(
                'property',
                'Functions do not support these property names: __proto__, constructor, prototype, __super__.',
            );
        const children = Array.isArray(current.value) ? current.value : Object.values(current.value);
        for (const child of children) {
            pending.push({ value: child, depth: current.depth + 1 });
        }
    }
    return true;
}

const typeMatches = (type: unknown, value: unknown): boolean => {
    switch (type) {
        case 'object':
            return isObject(value);
        case 'array':
            return Array.isArray(value);
        case 'null':
            return value === null;
        case 'integer':
            return typeof value === 'number' && Number.isInteger(value);
        case 'string':
        case 'number':
        case 'boolean':
            return typeof value === type;
        default:
            return false;
    }
};

/**
 * Interpret Core's schemaKeywords allowlist (services/function/lib/common/schema-contract.ts).
 * Authoring rejects other keywords before exposing a contract; this is not a general JSON Schema validator.
 */
function matchesSchema(
    root: Record<string, unknown>,
    schema: Record<string, unknown>,
    value: unknown,
    depth = 0,
    isMapped?: (value: unknown) => boolean,
    report?: ReportIssue,
    path: (string | number)[] = [],
): Match {
    const fail = (keyword: string, message: string, failurePath = path): false => {
        report?.({ path: failurePath, keyword, message });
        return false;
    };
    if (isMapped?.(value) && isWholeMapping(value)) return undefined;
    const interpolated = !!isMapped?.(value);
    // Native admission also accepts JSON text at the input root. A template with a
    // possible JSON prefix must remain deferred until IML has produced its value.
    if (interpolated && depth === 0 && typeof value === 'string') {
        const prefix = value.slice(0, value.indexOf('{{')).trimStart();
        const literalPrefix = ['true', 'false', 'null'].some(
            literal => literal.startsWith(prefix) || literal === prefix.trimEnd(),
        );
        if (!prefix || /^[{["\-0-9]/.test(prefix) || literalPrefix) return undefined;
    }
    if (depth > 128) {
        return fail('depth', 'Function input contract exceeds the supported validation depth.');
    }
    const results: Match[] = [];
    const matches = (child: unknown, candidate: unknown = value, childPath = path, childReport = report): Match =>
        isObject(child) && matchesSchema(root, child, candidate, depth + 1, isMapped, childReport, childPath);
    if (schema.$ref !== undefined) {
        if (typeof schema.$ref !== 'string' || !schema.$ref.startsWith('#/$defs/')) {
            return fail('$ref', 'Function input contract contains an unsupported reference.');
        }
        const name = schema.$ref.slice('#/$defs/'.length);
        if (/[/~%]/.test(name) || !isObject(root.$defs) || !Object.hasOwn(root.$defs, name)) {
            return fail('$ref', 'Function input contract contains an unresolved reference.');
        }
        results.push(matches(root.$defs[name]));
    }
    if (
        schema.type !== undefined &&
        !(Array.isArray(schema.type)
            ? schema.type.some(type => typeMatches(type, value))
            : typeMatches(schema.type, value))
    ) {
        return fail('type', `Must be of type ${Array.isArray(schema.type) ? schema.type.join(' or ') : schema.type}.`);
    }
    if (Object.hasOwn(schema, 'const')) {
        const result = equalJson(schema.const, value, isMapped);
        if (result === false) return fail('const', 'Must equal the value specified by const.');
        results.push(result);
    }
    if (Array.isArray(schema.enum)) {
        const result = someMatch(schema.enum.map(candidate => equalJson(candidate, value, isMapped)));
        if (result === false) return fail('enum', 'Must be one of the values specified by enum.');
        results.push(result);
    }
    if (Array.isArray(schema.allOf)) results.push(everyMatch(schema.allOf.map(child => matches(child))));
    if (Array.isArray(schema.anyOf)) {
        // A failing alternative must not leak an error when another alternative matches.
        const result = someMatch(schema.anyOf.map(child => matches(child, value, path, () => {})));
        if (result === false) return fail('anyOf', 'Must match at least one anyOf alternative.');
        results.push(result);
    }
    if (Array.isArray(schema.oneOf)) {
        const branches = schema.oneOf.map(child => matches(child, value, path, () => {}));
        const definiteMatches = branches.filter(result => result === true).length;
        const unresolved = branches.includes(undefined);
        if (definiteMatches > 1 || (definiteMatches === 0 && !unresolved))
            return fail('oneOf', 'Must match exactly one oneOf alternative.');
        results.push(unresolved ? undefined : true);
    }
    if (typeof value === 'number') {
        if (typeof schema.minimum === 'number' && value < schema.minimum) {
            return fail('minimum', `Must be >= ${schema.minimum}.`);
        }
        if (typeof schema.maximum === 'number' && value > schema.maximum) {
            return fail('maximum', `Must be <= ${schema.maximum}.`);
        }
        if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
            return fail('exclusiveMinimum', `Must be > ${schema.exclusiveMinimum}.`);
        }
        if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
            return fail('exclusiveMaximum', `Must be < ${schema.exclusiveMaximum}.`);
        }
        if (typeof schema.multipleOf === 'number' && !isExactMultipleOf(value, schema.multipleOf)) {
            return fail('multipleOf', `Must be a multiple of ${schema.multipleOf}.`);
        }
    }
    if (interpolated && (typeof schema.minLength === 'number' || typeof schema.maxLength === 'number')) {
        results.push(undefined);
    } else if (typeof value === 'string') {
        const length = [...value].length;
        if (typeof schema.minLength === 'number' && length < schema.minLength) {
            return fail('minLength', `Must contain at least ${schema.minLength} characters.`);
        }
        if (typeof schema.maxLength === 'number' && length > schema.maxLength) {
            return fail('maxLength', `Must contain at most ${schema.maxLength} characters.`);
        }
    }
    if (Array.isArray(value)) {
        if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
            return fail('minItems', `Must contain at least ${schema.minItems} items.`);
        }
        if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
            return fail('maxItems', `Must contain at most ${schema.maxItems} items.`);
        }
        if (schema.items !== undefined)
            results.push(everyMatch(value.map((item, index) => matches(schema.items, item, [...path, index]))));
    }
    if (isObject(value)) {
        const keys = Object.keys(value);
        if (typeof schema.minProperties === 'number' && keys.length < schema.minProperties) {
            return fail('minProperties', `Must contain at least ${schema.minProperties} properties.`);
        }
        if (typeof schema.maxProperties === 'number' && keys.length > schema.maxProperties) {
            return fail('maxProperties', `Must contain at most ${schema.maxProperties} properties.`);
        }
        if (
            Array.isArray(schema.required) &&
            schema.required.some(name => typeof name !== 'string' || !Object.hasOwn(value, name))
        ) {
            const missing = schema.required.find(name => typeof name !== 'string' || !Object.hasOwn(value, name));
            return fail('required', 'Field is mandatory.', typeof missing === 'string' ? [...path, missing] : path);
        }
        for (const key of keys) {
            if (isObject(schema.properties) && Object.hasOwn(schema.properties, key)) {
                results.push(matches(schema.properties[key], value[key], [...path, key]));
            } else if (schema.additionalProperties === false) {
                return fail('additionalProperties', 'Additional properties are not allowed.', [...path, key]);
            } else if (isObject(schema.additionalProperties)) {
                results.push(matches(schema.additionalProperties, value[key], [...path, key]));
            }
        }
    }
    return everyMatch(results);
}

// Reserved property names remain unsupported by Functions; ordinary text is unaffected (AX-66).
export function hasUnsupportedFunctionProperty(value: unknown): boolean {
    const pending = [value];
    const seen = new Set<object>();
    while (pending.length > 0) {
        const current = pending.pop();
        if (current === null || typeof current !== 'object' || seen.has(current)) continue;
        if (['__proto__', 'constructor', 'prototype', '__super__'].some(key => Object.hasOwn(current, key)))
            return true;
        seen.add(current);
        for (const child of Object.values(current)) pending.push(child);
    }
    return false;
}

export function hasUnsupportedFunctionInput(schema: Record<string, unknown>, value: unknown): boolean {
    if (hasUnsupportedFunctionProperty(schema) || hasUnsupportedFunctionProperty(value)) return true;
    if (typeof value !== 'string' || matchesFunctionInput(schema, value)) return false;
    try {
        return hasUnsupportedFunctionProperty(JSON.parse(value));
    } catch {
        return false;
    }
}

export function matchesFunctionInput(
    schema: Record<string, unknown>,
    value: unknown,
    isMapped?: (value: unknown) => boolean,
): boolean {
    try {
        return (
            !hasUnsupportedFunctionProperty(value) &&
            !hasUnsupportedFunctionProperty(schema) &&
            isJson(value) &&
            matchesSchema(schema, schema, value, 0, isMapped) !== false
        );
    } catch {
        return false;
    }
}

/** Diagnose a rejected value without changing JSON admission or mapping behavior. */
export function functionInputIssues(
    schema: Record<string, unknown>,
    value: unknown,
    isMapped?: (value: unknown) => boolean,
): FunctionInputIssue[] {
    let issue: FunctionInputIssue | undefined;
    const report: ReportIssue = failure => {
        issue ??= failure;
    };
    const inspect = (candidate: unknown): void => {
        try {
            if (isJson(candidate, report)) matchesSchema(schema, schema, candidate, 0, isMapped, report);
        } catch {
            report({ path: [], keyword: 'contract', message: 'Value does not match the Function input contract.' });
        }
    };
    inspect(value);
    // Admission may have retained rejected JSON text. Diagnose its contents for object/array inputs,
    // but do not parse a string whose own type was accepted (for example a failing string enum).
    if (typeof value === 'string' && issue?.keyword === 'type' && issue.path.length === 0) {
        try {
            const parsed: unknown = JSON.parse(value);
            issue = undefined;
            value = parsed;
            inspect(value);
        } catch {
            /* Not JSON text; keep the original type error. */
        }
    }
    if (issue?.keyword === 'nodes' || issue?.keyword === 'depth') return [issue];
    const missing = missingFunctionInputs(schema, value).map(path => ({
        path,
        keyword: 'required',
        message: 'Field is mandatory.',
    }));
    if (issue) {
        const issuePath = JSON.stringify(issue.path);
        if (!missing.some(item => JSON.stringify(item.path) === issuePath)) missing.push(issue);
    }
    return missing.length > 0
        ? missing
        : [{ path: [], keyword: 'contract', message: 'Value does not match the Function input contract.' }];
}

/** Preserve missing-field diagnostics used by MAIA's required-input analysis. */
export function missingFunctionInputs(schema: Record<string, unknown>, value: unknown): (string | number)[][] {
    const missing: (string | number)[][] = [];
    const visit = (part: unknown, current: unknown, path: (string | number)[], depth: number): void => {
        if (!isObject(part) || depth > 64) return;
        if (typeof part.$ref === 'string' && part.$ref.startsWith('#/$defs/') && isObject(schema.$defs)) {
            const name = part.$ref.slice('#/$defs/'.length);
            if (Object.hasOwn(schema.$defs, name)) visit(schema.$defs[name], current, path, depth + 1);
        }
        if (Array.isArray(part.allOf)) for (const child of part.allOf) visit(child, current, path, depth + 1);
        if (Array.isArray(current)) {
            for (const [index, item] of current.entries()) visit(part.items, item, [...path, index], depth + 1);
        } else if (isObject(current)) {
            if (Array.isArray(part.required)) {
                for (const name of part.required) {
                    if (typeof name === 'string' && !Object.hasOwn(current, name)) missing.push([...path, name]);
                }
            }
            if (isObject(part.properties)) {
                for (const [name, child] of Object.entries(part.properties)) {
                    if (Object.hasOwn(current, name)) visit(child, current[name], [...path, name], depth + 1);
                }
            }
        }
    };
    visit(schema, value, [], 0);
    return missing;
}

// Match native admission: a valid string always wins over a possible JSON interpretation (AX-66).
export function resolveFunctionInput(
    schema: Record<string, unknown>,
    value: unknown,
    containsMapping = false,
): unknown {
    if (typeof value !== 'string' || matchesFunctionInput(schema, value)) {
        return value;
    }
    try {
        const parsed: unknown = JSON.parse(value);
        // Store JSON structures before IML runs so mapped quotes, objects and numbers keep their types (AX-66).
        return (containsMapping && parsed !== null && typeof parsed === 'object' && isJson(parsed)) ||
            matchesFunctionInput(schema, parsed)
            ? parsed
            : value;
    } catch {
        return value;
    }
}
