import { describe, expect, it } from '@jest/globals';
import Ajv2020 from 'ajv/dist/2020.js';
import type { JSONSchema7 } from 'json-schema';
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
    it.each(['mapper', 'inputs'])('uses the declared expect root for conversion: %s', name => {
        const converted = toJSONSchema(
            { type: 'collection', spec: [{ name, type: 'collection', 'x-domain-root': 'expect', spec: [field] }] },
            options,
        );
        const validate = new Ajv2020({ strict: false }).compile(converted);
        expect(validate({ [name]: { data: { name: '', amount: 1 } } })).toBe(true);
        expect(validate({ [name]: { data: { name: '', amount: 0 } } })).toBe(false);
    });
    it('does not infer an expect domain from the name mapper', () => {
        const wrapper = {
            type: 'collection',
            spec: [{ name: 'mapper', type: 'collection', spec: [field] }],
        } as FormanSchemaField;
        expect(toJSONSchema(wrapper, options)).toEqual(toJSONSchema(wrapper));
    });
    it('validates RPC input contracts in an aliased domain', async () => {
        for (const amount of [0, 1]) {
            const result = await validateFormanWithDomains(
                {
                    default: {
                        values: { functionId: 'FN2_1' },
                        schema: [
                            {
                                name: 'functionId',
                                type: 'function',
                                options: { nested: { domain: 'expect', store: 'rpc://FunctionInputFieldsRPC' } },
                            },
                        ],
                    },
                    inputs: { values: { data: { name: '', amount } }, schema: [] },
                },
                {
                    ...options,
                    domainAliases: { expect: 'inputs' },
                    resolveRemote: async path => (path.startsWith('api://') ? [{ value: 'FN2_1' }] : [field]),
                },
            );
            expect(result.valid).toBe(amount === 1);
            if (!result.valid)
                expect(result.errors.some(error => error.domain === 'inputs' && error.path === 'data')).toBe(true);
        }
    });
    it.each(['object', 'number', 'boolean', 'array'])('rejects definite text for a %s contract', async type => {
        const input = { name: 'data', type: 'any', functionInputSchema: { type } } as FormanSchemaField;
        expect(
            (await validateForman({ data: 'hello {{1.input}}' }, [input], { ...options, allowDynamicValues: true }))
                .valid,
        ).toBe(false);
        expect(
            (await validateForman({ data: '{{1.input}}' }, [input], { ...options, allowDynamicValues: true })).valid,
        ).toBe(true);
    });
    it('checks nested interpolation equally in structured input and JSON text', async () => {
        for (const amount of ['hello {{1.input}}', '{{1.input}}']) {
            const object = { name: '', amount };
            for (const data of [object, JSON.stringify(object)]) {
                expect((await validateForman({ data }, [field], { ...options, allowDynamicValues: true })).valid).toBe(
                    amount === '{{1.input}}',
                );
            }
        }
        expect(
            (
                await validateForman(
                    { data: 'foo {{1.input}}' },
                    [{ name: 'data', type: 'any', functionInputSchema: { type: 'object' } }],
                    { ...options, allowDynamicValues: true },
                )
            ).valid,
        ).toBe(false);
    });
    it('distinguishes nested interpolation from whole-value mappings, including quoted delimiters', async () => {
        for (const amount of ['hello {{1.input}}', '{{1.input}}{{2.input}}', '{{1.input}}0']) {
            expect(
                (
                    await validateForman({ data: { name: '', amount } }, [field], {
                        ...options,
                        allowDynamicValues: true,
                    })
                ).valid,
            ).toBe(false);
        }
        for (const amount of ['{{1.input}}', '{{if(1.ok; "}}"; "{{")}}']) {
            expect(
                (
                    await validateForman({ data: { name: '', amount } }, [field], {
                        ...options,
                        allowDynamicValues: true,
                    })
                ).valid,
            ).toBe(true);
        }
        expect(
            (
                await validateForman({ data: { name: 'hello {{1.name}}', amount: 1 } }, [field], {
                    ...options,
                    allowDynamicValues: true,
                })
            ).valid,
        ).toBe(true);
    });
    it.each([
        [{ type: 'object' }, '{"amount": {{1.amount}}}'],
        [{ type: 'number' }, '{{1.amount}}0'],
        [{ type: 'number' }, '1{{1.digit}}'],
    ])('preserves root JSON-text templates: %j', async (schema, data) => {
        expect(
            (
                await validateForman(
                    { data },
                    [{ name: 'data', type: 'any', functionInputSchema: schema } as FormanSchemaField],
                    { ...options, allowDynamicValues: true },
                )
            ).valid,
        ).toBe(true);
    });
    it('rejects definitely overlapping oneOf branches despite an unrelated mapping', async () => {
        for (const combinator of ['oneOf', 'allOf', 'anyOf']) {
            const overlap: JSONSchema7 = { oneOf: [{ type: 'object' }, { type: 'object', required: ['amount'] }] };
            const schema = combinator === 'oneOf' ? overlap : { [combinator]: [overlap] };
            const result = await validateForman(
                { data: { amount: 1, note: '{{1.note}}' } },
                [{ name: 'data', type: 'any', functionInputSchema: schema }],
                { ...options, allowDynamicValues: true },
            );
            expect(result.valid).toBe(false);
        }
    });
    it('checks oneOf exclusivity through references and mapped constants', async () => {
        const schemas: JSONSchema7[] = [
            { $defs: { object: { type: 'object' } }, oneOf: [{ $ref: '#/$defs/object' }, { type: 'object' }] },
            { oneOf: [{ type: 'object' }, { type: 'object' }, { const: { amount: 1, note: 'x' } }] },
        ];
        for (const schema of schemas) {
            expect(
                (
                    await validateForman(
                        { data: { amount: 1, note: '{{1.note}}' } },
                        [{ name: 'data', type: 'any', functionInputSchema: schema }],
                        { ...options, allowDynamicValues: true },
                    )
                ).valid,
            ).toBe(false);
        }
        const schema = { oneOf: [{ const: { value: 'a' } }, { const: { value: 'b' } }] };
        expect(
            (
                await validateForman(
                    { data: { value: '{{1.value}}' } },
                    [{ name: 'data', type: 'any', functionInputSchema: schema }],
                    { ...options, allowDynamicValues: true },
                )
            ).valid,
        ).toBe(true);
    });
    it.each([false, true])(
        'returns a validation failure for oversized arrays without throwing (mapped: %s)',
        async mapped => {
            const data = Array(250_000).fill(mapped ? '{{1.value}}' : 1);
            const result = await validateForman(
                { data },
                [{ name: 'data', type: 'any', functionInputSchema: { type: 'array' } }],
                { ...options, allowDynamicValues: true },
            );
            expect(result.valid).toBe(false);
            expect(result.errors).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'data' })]));
        },
    );
    it.each(['requiredOnly', 'always'] as const)('fills omitted Function defaults with %s', async fillDefaults => {
        const input = {
            name: 'data',
            type: 'number',
            required: true,
            default: 1,
            functionInputSchema: { type: 'number', minimum: 1 },
        } as FormanSchemaField;
        const result = await validateForman({}, [input], { ...options, fillDefaults });
        expect(result.valid).toBe(true);
        expect(result.normalizedValues.default).toEqual({ data: 1 });
        expect(result.appliedDefaults).toEqual([{ domain: 'default', path: 'data', value: 1 }]);
        expect((await validateForman({}, [{ ...input, default: 0 }], { ...options, fillDefaults })).valid).toBe(false);
    });
    it('honors default modes and preserves explicit empty or null Function inputs', async () => {
        const input = {
            name: 'data',
            type: 'any',
            default: 'fallback',
            functionInputSchema: { type: ['string', 'null'] },
        } as FormanSchemaField;
        for (const data of ['', null]) {
            const result = await validateForman({ data }, [input], { ...options, fillDefaults: 'always' });
            expect(result.valid).toBe(true);
            expect(result.normalizedValues.default).toEqual({ data });
            expect(result.appliedDefaults).toEqual([]);
        }
        for (const fillDefaults of [undefined, 'requiredOnly'] as const) {
            expect((await validateForman({}, [input], { ...options, fillDefaults })).appliedDefaults).toEqual([]);
        }
        expect(
            (await validateForman({}, [input], { ...options, fillDefaults: 'always' })).normalizedValues.default,
        ).toEqual({ data: 'fallback' });
    });
    it.each([null, '', 0, false])('allows a contract-valid Function default: %j', async value => {
        const result = await validateForman(
            {},
            [
                {
                    name: 'data',
                    type: 'any',
                    required: true,
                    default: value,
                    functionInputSchema: { const: value },
                } as FormanSchemaField,
            ],
            { ...options, fillDefaults: 'requiredOnly' },
        );
        expect(result.valid).toBe(true);
        expect(result.normalizedValues.default).toEqual({ data: value });
    });
});
