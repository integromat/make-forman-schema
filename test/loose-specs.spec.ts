import { describe, expect, it } from '@jest/globals';
import { toJSONSchema, validateForman } from '../src/index.js';
import type { FormanSchemaField } from '../src/index.js';

// Published app schemas carry `null` entries in field lists and fields without a `type`. The scenario
// editor renders both (it skips the first and draws the second as a text input), so must we.
describe('Loose app schemas (MAIA-1706)', () => {
    const text = { name: 't', type: 'text' };
    const withNull = [null, text] as unknown as FormanSchemaField[];

    describe('null entries in a field list', () => {
        const cases: [string, FormanSchemaField, Record<string, unknown>][] = [
            ['collection spec', { name: 'c', type: 'collection', spec: withNull }, { c: { t: 'x' } }],
            ['array spec', { name: 'c', type: 'array', spec: withNull }, { c: [{ t: 'x' }] }],
            [
                'select option nested',
                { name: 's', type: 'select', options: [{ value: 'a', label: 'A', nested: withNull }] },
                { s: 'a', t: 'x' },
            ],
            [
                'select field-level nested',
                { name: 's', type: 'select', options: [{ value: 'a', label: 'A' }], nested: withNull },
                { s: 'a', t: 'x' },
            ],
            ['boolean nested', { name: 's', type: 'boolean', nested: withNull }, { s: true, t: 'x' }],
        ];

        it.each(cases)('validates past them: %s', async (_, field, values) => {
            const result = await validateForman(values, [field], { strict: true, schemas: true });

            expect(result).toMatchObject({ valid: true, errors: [], warnings: [] });
        });

        it.each(cases)('converts past them: %s', (_, field) => {
            const schema = toJSONSchema({ type: 'collection', spec: [field] });

            expect(JSON.stringify(schema)).toContain('"t":{"type":"string"');
        });

        it('still validates the siblings', async () => {
            const spec = [null, { ...text, required: true }] as unknown as FormanSchemaField[];

            expect(await validateForman({ c: {} }, [{ name: 'c', type: 'collection', spec }])).toMatchObject({
                valid: false,
                errors: [{ domain: 'default', path: 'c.t', message: 'Field is mandatory.' }],
            });
        });

        it('leaves them out of the returned schemas', async () => {
            const field: FormanSchemaField = { name: 'c', type: 'collection', spec: withNull };

            const result = await validateForman({ c: { t: 'x' } }, [field], { schemas: true });

            expect(result.schemas).toEqual({ default: [{ name: 'c', type: 'collection', spec: [text] }] });
        });
    });

    it.each([null, undefined])('skips a remote field list that resolves to %s', async resolved => {
        const result = await validateForman({ t: 'x' }, ['rpc://fields', text] as never, {
            resolveRemote: async () => resolved,
        });

        expect(result).toMatchObject({ valid: true, errors: [], warnings: [] });
    });

    it('keeps an rpc:// entry of a spec as it is in the returned schemas', async () => {
        const spec = ['rpc://fields', text] as unknown as FormanSchemaField[];
        const field: FormanSchemaField = { name: 'c', type: 'collection', spec };

        const result = await validateForman({ c: { t: 'x' } }, [field], {
            schemas: true,
            resolveRemote: async () => [{ name: 'r', type: 'text' }],
        });

        expect(result.schemas).toEqual({ default: [field] });
    });

    describe('a field without a type', () => {
        const typeless = (extra = {}) => [{ name: 'f', ...extra } as unknown as FormanSchemaField];

        it.each([[{}], [{ f: 'x' }], [{ f: '{{1.name}}' }]])('is validated as text: %j', async values => {
            const result = await validateForman(values, typeless(), { allowDynamicValues: true });

            expect(result).toMatchObject({ valid: true, errors: [], warnings: [] });
        });

        it('keeps its own rules', async () => {
            expect(await validateForman({}, typeless({ required: true }))).toMatchObject({
                valid: false,
                errors: [{ domain: 'default', path: 'f', message: 'Field is mandatory.' }],
            });
            expect(await validateForman({ f: { a: 1 } }, typeless())).toMatchObject({
                valid: false,
                errors: [{ domain: 'default', path: 'f', message: "Expected type 'string', got type 'object'." }],
            });
        });
    });
});
