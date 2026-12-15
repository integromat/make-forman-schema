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

function isJson(value: unknown): boolean {
    const pending = [{ value, depth: 1 }];
    let nodes = 0;
    while (pending.length > 0) {
        const current = pending.pop()!;
        if (++nodes > 10_000 || current.depth > 64) {
            return false;
        }
        if (current.value === null || typeof current.value === 'string' || typeof current.value === 'boolean') {
            continue;
        }
        if (typeof current.value === 'number') {
            if (!Number.isFinite(current.value)) {
                return false;
            }
            continue;
        }
        if (
            !Array.isArray(current.value) &&
            (!isObject(current.value) || ![Object.prototype, null].includes(Object.getPrototypeOf(current.value)))
        ) {
            return false;
        }
        if (
            ['__proto__', 'constructor', 'prototype', '__super__'].some(key =>
                Object.hasOwn(current.value as object, key),
            )
        )
            return false;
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

/** Interpret the Function service's supported JSON Schema keywords without CSP-blocked code generation. */
function matchesSchema(
    root: Record<string, unknown>,
    schema: Record<string, unknown>,
    value: unknown,
    depth = 0,
    isMapped?: (value: unknown) => boolean,
): Match {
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
        return false;
    }
    const results: Match[] = [];
    const matches = (child: unknown, candidate: unknown = value): Match =>
        isObject(child) && matchesSchema(root, child, candidate, depth + 1, isMapped);
    if (schema.$ref !== undefined) {
        if (typeof schema.$ref !== 'string' || !schema.$ref.startsWith('#/$defs/')) {
            return false;
        }
        const name = schema.$ref.slice('#/$defs/'.length);
        if (/[/~%]/.test(name) || !isObject(root.$defs) || !Object.hasOwn(root.$defs, name)) {
            return false;
        }
        results.push(matches(root.$defs[name]));
    }
    if (
        schema.type !== undefined &&
        !(Array.isArray(schema.type)
            ? schema.type.some(type => typeMatches(type, value))
            : typeMatches(schema.type, value))
    ) {
        return false;
    }
    if (Object.hasOwn(schema, 'const')) results.push(equalJson(schema.const, value, isMapped));
    if (Array.isArray(schema.enum))
        results.push(someMatch(schema.enum.map(candidate => equalJson(candidate, value, isMapped))));
    if (Array.isArray(schema.allOf)) results.push(everyMatch(schema.allOf.map(child => matches(child))));
    if (Array.isArray(schema.anyOf)) results.push(someMatch(schema.anyOf.map(child => matches(child))));
    if (Array.isArray(schema.oneOf)) {
        const branches = schema.oneOf.map(child => matches(child));
        const definiteMatches = branches.filter(result => result === true).length;
        const unresolved = branches.includes(undefined);
        if (definiteMatches > 1 || (definiteMatches === 0 && !unresolved)) return false;
        results.push(unresolved ? undefined : true);
    }
    if (typeof value === 'number') {
        if (typeof schema.minimum === 'number' && value < schema.minimum) {
            return false;
        }
        if (typeof schema.maximum === 'number' && value > schema.maximum) {
            return false;
        }
        if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
            return false;
        }
        if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
            return false;
        }
        if (typeof schema.multipleOf === 'number' && !isExactMultipleOf(value, schema.multipleOf)) {
            return false;
        }
    }
    if (interpolated && (typeof schema.minLength === 'number' || typeof schema.maxLength === 'number')) {
        results.push(undefined);
    } else if (typeof value === 'string') {
        const length = [...value].length;
        if (typeof schema.minLength === 'number' && length < schema.minLength) {
            return false;
        }
        if (typeof schema.maxLength === 'number' && length > schema.maxLength) {
            return false;
        }
    }
    if (Array.isArray(value)) {
        if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
            return false;
        }
        if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
            return false;
        }
        if (schema.items !== undefined) results.push(everyMatch(value.map(item => matches(schema.items, item))));
    }
    if (isObject(value)) {
        const keys = Object.keys(value);
        if (typeof schema.minProperties === 'number' && keys.length < schema.minProperties) {
            return false;
        }
        if (typeof schema.maxProperties === 'number' && keys.length > schema.maxProperties) {
            return false;
        }
        if (
            Array.isArray(schema.required) &&
            schema.required.some(name => typeof name !== 'string' || !Object.hasOwn(value, name))
        ) {
            return false;
        }
        for (const key of keys) {
            if (isObject(schema.properties) && Object.hasOwn(schema.properties, key)) {
                results.push(matches(schema.properties[key], value[key]));
            } else if (schema.additionalProperties === false) {
                return false;
            } else if (isObject(schema.additionalProperties)) {
                results.push(matches(schema.additionalProperties, value[key]));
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
