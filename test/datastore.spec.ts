import { describe, expect, it } from '@jest/globals';
import Ajv from 'ajv';
import type { JSONSchema7 } from 'json-schema';
import { toFormanSchema, toJSONSchema, validateForman } from '../src/index.js';

const MIGRATED_TABLE = 'da7a5707-0000-8000-8000-00000000002a';
const NATIVE_TABLE = '019a3f4e-7b2c-7d10-9e3f-0a1b2c3d4e5f';

/** Reads a non-enumerable `x-` marker off a rendered schema. */
const marker = (schema: JSONSchema7, key: string): unknown => Object.getOwnPropertyDescriptor(schema, key)?.value;

describe('datastore type', () => {
    const schema = toJSONSchema({ name: 'datastore', type: 'datastore', required: true });

    it('takes a data store integer or a Data tables UUID', () => {
        expect(schema.type).toEqual(['number', 'string']);
        expect(marker(schema, 'x-fetch')).toBe('api://data-stores');
    });

    it.each([
        [42, true],
        [MIGRATED_TABLE, true],
        [NATIVE_TABLE, true],
        [NATIVE_TABLE.toUpperCase(), true],
        ['42', false],
        // UUIDv4: not an id Data tables makes.
        ['3b241101-e2bb-4255-8caf-4136c566a962', false],
        ['not-a-table', false],
    ])('the JSON Schema accepts %j: %s', (value, expected) => {
        expect(new Ajv({ strict: false }).validate(schema, value)).toBe(expected);
    });

    it('round-trips as an untyped field, as no reference type comes back as its own kind', () => {
        const wrapper = toJSONSchema({ name: 'w', type: 'collection', spec: [{ name: 'd', type: 'datastore' }] });
        const back = toFormanSchema(wrapper) as { spec: { name: string; type: string }[] };

        expect(back.spec[0]).toMatchObject({ name: 'd', type: 'any' });
    });

    describe('with static options', () => {
        const staticSchema = toJSONSchema({
            name: 'd',
            type: 'datastore',
            options: [
                { value: 1, label: 'a' },
                { value: 2, label: 'b' },
            ],
        });

        it('sets no pattern, so an optional field keeps its empty choice', () => {
            expect(staticSchema.pattern).toBeUndefined();
            expect(new Ajv({ strict: false }).validate(staticSchema, '')).toBe(true);
            expect(new Ajv({ strict: false }).validate(staticSchema, 1)).toBe(true);
            expect(new Ajv({ strict: false }).validate(staticSchema, 3)).toBe(false);
        });

        it('keeps the empty choice inside a collection', () => {
            const wrapper = toJSONSchema({
                name: 'w',
                type: 'collection',
                spec: [{ name: 'd', type: 'datastore', options: [{ value: 1, label: 'a' }] }],
            });

            expect(new Ajv({ strict: false }).validate(wrapper, { d: '' })).toBe(true);
        });
    });

    it('checks each value of a multiple datastore field', () => {
        const multiple = toJSONSchema({ name: 'd', type: 'datastore', multiple: true });
        const ajv = new Ajv({ strict: false });

        expect(multiple.pattern).toBeUndefined();
        expect((multiple.items as JSONSchema7).pattern).toBeDefined();
        expect(ajv.validate(multiple, [42, NATIVE_TABLE])).toBe(true);
        expect(ajv.validate(multiple, ['junk'])).toBe(false);
    });

    const field = (value: unknown) => ({
        name: 'datastore',
        type: 'datastore',
        options: [
            { value: 4, label: 'Data store 4' },
            { value: NATIVE_TABLE, label: 'Native table' },
        ],
        value,
    });

    it.each([4, NATIVE_TABLE])('validates %j', async value => {
        expect(await validateForman({ datastore: value }, [field(value)])).toMatchObject({ valid: true, errors: [] });
    });

    it('still refuses any other string', async () => {
        expect(await validateForman({ datastore: 'not-a-table' }, [field('not-a-table')])).toMatchObject({
            valid: false,
            errors: [{ path: 'datastore', message: "Expected type 'number', got type 'string'." }],
        });
    });
});
