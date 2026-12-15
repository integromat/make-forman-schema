import { describe, expect, it } from '@jest/globals';
import Ajv2020 from 'ajv/dist/2020.js';
import { toJSONSchema, validateForman, validateFormanWithDomains } from '../src/index.js';
import type { FormanSchemaField, FormanValidationOptions } from '../src/index.js';

const contract = {
    type: 'object' as const,
    required: ['name', 'amount'],
    properties: {
        name: { type: 'string' as const },
        amount: { type: 'number' as const, minimum: 1 },
        note: { type: ['string', 'null'] as ('string' | 'null')[] },
    },
};
const field: FormanSchemaField = {
    name: 'data',
    type: 'collection',
    required: true,
    functionInputSchema: contract,
    spec: [
        { name: 'name', type: 'text', required: true },
        { name: 'amount', type: 'number', required: true },
    ],
};
const options: FormanValidationOptions = {
    appName: 'make-functions-2',
    validateJson: (schema, value) => {
        const validate = new Ajv2020({ strict: false }).compile(schema);
        return {
            valid: validate(value) as boolean,
            errors: validate.errors?.map(error => error.message ?? 'Invalid input'),
        };
    },
};

describe('scoped Function input contracts', () => {
    it.each(
        ['__proto__', 'constructor', 'prototype', '__super__'].flatMap(key => [
            JSON.stringify({ [key]: 1 }),
            JSON.stringify({ nested: [{ [key]: '{{1.value}}' }] }),
        ]),
    )('rejects unsupported property names in typed and mapped JSON: %s', async text => {
        for (const data of [text, JSON.parse(text)]) {
            const result = await validateForman(
                { data },
                [{ name: 'data', type: 'any', functionInputSchema: { type: 'object' } }],
                { appName: 'make-functions-2', allowDynamicValues: true },
            );
            expect(result.valid).toBe(false);
            expect(result.errors.some(error => error.message.includes('__proto__'))).toBe(true);
        }
    });
    it.each(['__proto__', 'constructor', 'prototype', '__super__'])(
        'preserves %s as ordinary string content',
        async key => {
            const data = { label: key, text: JSON.stringify({ [key]: 1 }) };
            const result = await validateForman(
                { data },
                [{ name: 'data', type: 'any', functionInputSchema: { type: 'object' } }],
                options,
            );
            expect(result.valid).toBe(true);
            expect(result.normalizedValues.default).toEqual({ data });
        },
    );
    it('converts the original contract instead of generic control constraints', () => {
        expect(toJSONSchema(field, options)).toEqual(contract);
        const validate = new Ajv2020({ strict: false }).compile(toJSONSchema(field, options));
        expect(validate({ name: '', amount: 1, note: null })).toBe(true);
        expect(validate({ name: '', amount: 0 })).toBe(false);
    });
    it.each([
        { name: '', amount: 1 },
        { name: '  \n"{}😀', amount: 2, note: null },
    ])('preserves valid input %j', async data => {
        const result = await validateForman({ data }, [field], options);
        expect(result.valid).toBe(true);
        expect(result.normalizedValues.default).toEqual({ data });
    });
    it.each([undefined, null, {}, { name: '', amount: -1 }, { name: false, amount: 1 }])(
        'rejects invalid input %j',
        async data => {
            expect((await validateForman({ data }, [field], options)).valid).toBe(false);
        },
    );
    it('keeps missing required field diagnostics without treating valid empty strings as missing', async () => {
        const result = await validateForman({ data: { name: '' } }, [field], options);
        expect(result.errors).toContainEqual({
            domain: 'default',
            path: 'data.amount',
            message: 'Field is mandatory.',
        });
        expect(result.errors.some(error => error.path === 'data.name')).toBe(false);
    });
    it('enforces the contract without requiring an external JSON validator', async () => {
        expect(
            (await validateForman({ data: { name: '', amount: 0 } }, [field], { appName: 'make-functions-2' })).valid,
        ).toBe(false);
        expect(
            (await validateForman({ data: { name: '', amount: 1 } }, [field], { appName: 'make-functions-2' })).valid,
        ).toBe(true);
    });
    it('keeps ordinary apps and absent host context on the old path', async () => {
        const ordinary = { ...field, functionInputSchema: undefined };
        for (const appName of [undefined, 'http', 'code', 'make-functions-2-extra']) {
            expect(toJSONSchema(field, { appName })).toEqual(toJSONSchema(ordinary));
            expect(await validateForman({ data: { name: '', amount: 0 } }, [field], { ...options, appName })).toEqual(
                await validateForman({ data: { name: '', amount: 0 } }, [ordinary], { ...options, appName }),
            );
        }
    });
    it('does not activate on other Function fields or nested fields named data', () => {
        expect(toJSONSchema({ ...field, name: 'timeout' }, options)).toEqual(
            toJSONSchema({ ...field, name: 'timeout', functionInputSchema: undefined }),
        );
        const wrapper = { type: 'collection', name: 'other', spec: [field] } as FormanSchemaField;
        expect(toJSONSchema(wrapper, options)).toEqual(toJSONSchema(wrapper));
    });
    it('resolves cross-domain inputs, preserves restore schema and permits whole-input mapping', async () => {
        const reference: FormanSchemaField = {
            name: 'functionId',
            type: 'function',
            required: true,
            options: { nested: { domain: 'expect', store: 'rpc://FunctionInputFieldsRPC' } },
        };
        for (const data of [{ name: '', amount: 1 }, '{{1.input}}']) {
            const result = await validateFormanWithDomains(
                {
                    default: { values: { functionId: 'FN2_1' }, schema: [reference] },
                    expect: { values: { data }, schema: [], allowDynamicValues: true },
                },
                {
                    ...options,
                    schemas: true,
                    states: true,
                    resolveRemote: async path => (path.startsWith('api://') ? [{ value: 'FN2_1' }] : [field]),
                },
            );
            expect(result.valid).toBe(true);
            expect(result.schemas?.expect).toEqual(expect.arrayContaining([field]));
        }
    });
    it('checks fixed values beside unresolved mappings', async () => {
        expect(
            (
                await validateForman({ data: { name: '{{1.name}}', amount: 0 } }, [field], {
                    ...options,
                    allowDynamicValues: true,
                })
            ).valid,
        ).toBe(false);
        expect(
            (
                await validateForman({ data: { name: '', amount: '{{1.amount}}' } }, [field], {
                    ...options,
                    allowDynamicValues: true,
                })
            ).valid,
        ).toBe(true);
        expect(
            (await validateForman({ data: { name: '{{1.name}}' } }, [field], { ...options, allowDynamicValues: true }))
                .valid,
        ).toBe(false);
    });
    it('defers unresolved union choices but checks static constraints and mapping permissions', async () => {
        const union = {
            ...field,
            functionInputSchema: {
                oneOf: [
                    { type: 'object', required: ['value'], properties: { value: { type: 'number' } } },
                    { type: 'object', required: ['value'], properties: { value: { type: 'string' } } },
                ],
            },
        } as FormanSchemaField;
        expect(
            (
                await validateForman({ data: { value: '{{1.value}}' } }, [union], {
                    ...options,
                    allowDynamicValues: true,
                })
            ).valid,
        ).toBe(true);
        expect(
            (await validateForman({ data: { value: true } }, [union], { ...options, allowDynamicValues: true })).valid,
        ).toBe(false);
        expect((await validateForman({ data: { value: '{{1.value}}' } }, [union], options)).valid).toBe(false);
        expect(
            (
                await validateForman({ data: { value: '{{1.value}}' } }, [{ ...union, mappable: false }], {
                    ...options,
                    allowDynamicValues: true,
                })
            ).valid,
        ).toBe(false);
    });
    it('keeps local definitions valid inside the converted document', () => {
        const definitionField: FormanSchemaField = {
            name: 'data',
            type: 'any',
            functionInputSchema: {
                $ref: '#/$defs/amount',
                $defs: { amount: { type: 'number', minimum: 1 } },
            } as FormanSchemaField['functionInputSchema'],
        };
        const converted = toJSONSchema({ type: 'collection', spec: [definitionField] }, options);
        const validate = new Ajv2020({ strict: false }).compile(converted);
        expect(validate({ data: 1 })).toBe(true);
        expect(validate({ data: 0 })).toBe(false);
    });
});
