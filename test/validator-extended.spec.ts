import { describe, expect, it } from '@jest/globals';
import { validateForman, validateFormanWithDomains } from '../src/index.js';

describe('Forman Schema Extended Validation', () => {
    describe('Validation Rules', () => {
        it('should validate string pattern validation', async () => {
            const formanValue = {
                email: 'invalid-email',
                validEmail: 'test@example.com',
            };

            const formanSchema = [
                {
                    name: 'email',
                    type: 'email',
                    validate: {
                        pattern: '^[^@]+@[^@]+\\.[^@]+$',
                    },
                },
                {
                    name: 'validEmail',
                    type: 'email',
                    validate: {
                        pattern: '^[^@]+@[^@]+\\.[^@]+$',
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'email',
                        message: "Value doesn't match the pattern: ^[^@]+@[^@]+\\.[^@]+$",
                    },
                ],
                warnings: [],
            });
        });

        it('should validate string pattern with object format', async () => {
            const formanValue = {
                code: 'abc123',
            };

            const formanSchema = [
                {
                    name: 'code',
                    type: 'text',
                    validate: {
                        pattern: {
                            regexp: '^[A-Z]{3}[0-9]{3}$',
                        },
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'code',
                        message: "Value doesn't match the pattern: ^[A-Z]{3}[0-9]{3}$",
                    },
                ],
                warnings: [],
            });
        });

        it('should validate string length constraints', async () => {
            const formanValue = {
                short: 'ab',
                long: 'this is a very long text that exceeds the maximum length limit',
                valid: 'perfect',
            };

            const formanSchema = [
                {
                    name: 'short',
                    type: 'text',
                    validate: {
                        min: 5,
                    },
                },
                {
                    name: 'long',
                    type: 'text',
                    validate: {
                        max: 20,
                    },
                },
                {
                    name: 'valid',
                    type: 'text',
                    validate: {
                        min: 5,
                        max: 20,
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'short',
                        message: 'Value must be at least 5 characters long.',
                    },
                    {
                        domain: 'default',
                        path: 'long',
                        message: 'Value exceeded maximum length of 20 characters.',
                    },
                ],
                warnings: [],
            });
        });

        it('should validate enum constraints', async () => {
            const formanValue = {
                status: 'invalid',
                validStatus: 'active',
            };

            const formanSchema = [
                {
                    name: 'status',
                    type: 'text',
                    validate: {
                        enum: ['active', 'inactive', 'pending'],
                    },
                },
                {
                    name: 'validStatus',
                    type: 'text',
                    validate: {
                        enum: ['active', 'inactive', 'pending'],
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'status',
                        message: 'Value must be one of the following: active, inactive, pending',
                    },
                ],
                warnings: [],
            });
        });

        it('should validate number constraints', async () => {
            const formanValue = {
                tooSmall: 5,
                tooBig: 150,
                valid: 50,
            };

            const formanSchema = [
                {
                    name: 'tooSmall',
                    type: 'number',
                    validate: {
                        min: 10,
                    },
                },
                {
                    name: 'tooBig',
                    type: 'number',
                    validate: {
                        max: 100,
                    },
                },
                {
                    name: 'valid',
                    type: 'number',
                    validate: {
                        min: 10,
                        max: 100,
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'tooSmall',
                        message: 'Value is too small. Minimum value is 10.',
                    },
                    {
                        domain: 'default',
                        path: 'tooBig',
                        message: 'Value is too big. Maximum value is 100.',
                    },
                ],
                warnings: [],
            });
        });

        it('should validate array items constraints', async () => {
            const formanValue = {
                tooFewItems: ['a'],
                tooManyItems: ['a', 'b', 'c', 'd', 'e', 'f'],
                validArray: ['a', 'b', 'c'],
            };

            const formanSchema = [
                {
                    name: 'tooFewItems',
                    type: 'array',
                    spec: { type: 'text' },
                    validate: {
                        minItems: 2,
                    },
                },
                {
                    name: 'tooManyItems',
                    type: 'array',
                    spec: { type: 'text' },
                    validate: {
                        maxItems: 5,
                    },
                },
                {
                    name: 'validArray',
                    type: 'array',
                    spec: { type: 'text' },
                    validate: {
                        minItems: 2,
                        maxItems: 5,
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'tooFewItems',
                        message: 'Array has less than 2 items.',
                    },
                    {
                        domain: 'default',
                        path: 'tooManyItems',
                        message: 'Array has more than 5 items.',
                    },
                ],
                warnings: [],
            });
        });

        it('should validate select multiple items constraints', async () => {
            const formanValue = {
                tooFewSelected: ['option1'],
                tooManySelected: ['option1', 'option2', 'option3', 'option4'],
                validSelection: ['option1', 'option2'],
            };

            const formanSchema = [
                {
                    name: 'tooFewSelected',
                    type: 'select',
                    multiple: true,
                    options: [{ value: 'option1' }, { value: 'option2' }, { value: 'option3' }, { value: 'option4' }],
                    validate: {
                        minItems: 2,
                    },
                },
                {
                    name: 'tooManySelected',
                    type: 'select',
                    multiple: true,
                    options: [{ value: 'option1' }, { value: 'option2' }, { value: 'option3' }, { value: 'option4' }],
                    validate: {
                        maxItems: 3,
                    },
                },
                {
                    name: 'validSelection',
                    type: 'select',
                    multiple: true,
                    options: [{ value: 'option1' }, { value: 'option2' }, { value: 'option3' }, { value: 'option4' }],
                    validate: {
                        minItems: 2,
                        maxItems: 3,
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'tooFewSelected',
                        message: 'Selected less than 2 items.',
                    },
                    {
                        domain: 'default',
                        path: 'tooManySelected',
                        message: 'Selected more than 3 items.',
                    },
                ],
                warnings: [],
            });
        });
    });

    describe('IML Expression Handling', () => {
        it('should skip validation for fields containing IML expressions', async () => {
            const formanValue = {
                normalField: 'invalid-email',
                imlField: '{{user.email}}',
                mixedField: 'Hello {{user.name}}, welcome!',
                numericField: '{{1.id}}',
                booleanField: '{{2.isEmpty}}',
                conflatedNumericField: '{{object.firstHalf}}{{object.secondHalf}}',
                complexField: '{{user}}',
            };

            const formanSchema = [
                {
                    name: 'normalField',
                    type: 'email',
                    validate: {
                        pattern: '^[^@]+@[^@]+\\.[^@]+$',
                    },
                },
                {
                    name: 'imlField',
                    type: 'email',
                    validate: {
                        pattern: '^[^@]+@[^@]+\\.[^@]+$',
                    },
                },
                {
                    name: 'mixedField',
                    type: 'text',
                    validate: {
                        min: 50,
                    },
                },
                {
                    name: 'numericField',
                    type: 'number',
                },
                {
                    name: 'booleanField',
                    type: 'boolean',
                },
                {
                    name: 'conflatedNumericField',
                    type: 'number',
                },
                {
                    name: 'complexField',
                    type: 'collection',
                    spec: [
                        { name: 'name', type: 'text' },
                        { name: 'email', type: 'email' },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema, { allowDynamicValues: true })).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'normalField',
                        message: "Value doesn't match the pattern: ^[^@]+@[^@]+\\.[^@]+$",
                    },
                    {
                        domain: 'default',
                        message: "Expected type 'number', got type 'string'.",
                        path: 'conflatedNumericField',
                    },
                ],
                warnings: [],
            });
        });

        it('should reject IML expressions when mappable is false', async () => {
            const formanValue = {
                nonMappableField: '{{user.email}}',
                mixedNonMappableField: 'Hello {{user.name}}!',
                normalNonMappableField: 'static-value',
            };

            const formanSchema = [
                {
                    name: 'nonMappableField',
                    type: 'text',
                    mappable: false,
                },
                {
                    name: 'mixedNonMappableField',
                    type: 'text',
                    mappable: false,
                },
                {
                    name: 'normalNonMappableField',
                    type: 'text',
                    mappable: false,
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'nonMappableField',
                        message: 'Value contains prohibited IML expression.',
                    },
                    {
                        domain: 'default',
                        path: 'mixedNonMappableField',
                        message: 'Value contains prohibited IML expression.',
                    },
                ],
                warnings: [],
            });
        });
    });

    describe('Visual Types Handling', () => {
        it('should ignore validation for visual types at root and nested', async () => {
            const formanValue = {
                text: 'ok',
            };

            const formanSchema = [
                { name: 'text', type: 'text' },
                { type: 'banner', label: 'Banner' },
                { name: 'separator', type: 'separator' },
                {
                    name: 'group',
                    type: 'collection',
                    spec: [
                        { type: 'markdown', label: 'Info' },
                        { name: 'inner', type: 'text' },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should not attempt to validate or coerce values for visual types', async () => {
            const formanValue = {
                text: 'ok',
                // Values for visual fields should be ignored entirely
                banner: 123,
                separator: false,
                group: { inner: 'x', visual: 'ignored' },
            };

            const formanSchema = [
                { name: 'text', type: 'text' },
                { name: 'banner', type: 'banner' },
                { name: 'separator', type: 'separator' },
                {
                    name: 'group',
                    type: 'collection',
                    spec: [
                        { name: 'visual', type: 'html' },
                        { name: 'inner', type: 'text' },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });
    });

    describe('Grouped Select Options', () => {
        it('should validate grouped select options', async () => {
            const formanValue = {
                category: 'option1',
                invalidCategory: 'invalid',
            };

            const formanSchema = [
                {
                    name: 'category',
                    type: 'select',
                    grouped: true,
                    options: [
                        {
                            label: 'Group A',
                            options: [
                                { value: 'option1', label: 'Option 1' },
                                { value: 'option2', label: 'Option 2' },
                            ],
                        },
                        {
                            label: 'Group B',
                            options: [
                                { value: 'option3', label: 'Option 3' },
                                { value: 'option4', label: 'Option 4' },
                            ],
                        },
                    ],
                },
                {
                    name: 'invalidCategory',
                    type: 'select',
                    grouped: true,
                    options: [
                        {
                            label: 'Group A',
                            options: [
                                { value: 'option1', label: 'Option 1' },
                                { value: 'option2', label: 'Option 2' },
                            ],
                        },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'invalidCategory',
                        message: "Value 'invalid' not found in options.",
                    },
                ],
                warnings: [],
            });
        });

        it('should validate grouped multiple select options', async () => {
            const formanValue = {
                categories: ['option1', 'option3'],
                invalidCategories: ['option1', 'invalid'],
            };

            const formanSchema = [
                {
                    name: 'categories',
                    type: 'select',
                    multiple: true,
                    grouped: true,
                    options: [
                        {
                            label: 'Group A',
                            options: [
                                { value: 'option1', label: 'Option 1' },
                                { value: 'option2', label: 'Option 2' },
                            ],
                        },
                        {
                            label: 'Group B',
                            options: [
                                { value: 'option3', label: 'Option 3' },
                                { value: 'option4', label: 'Option 4' },
                            ],
                        },
                    ],
                },
                {
                    name: 'invalidCategories',
                    type: 'select',
                    multiple: true,
                    grouped: true,
                    options: [
                        {
                            label: 'Group A',
                            options: [
                                { value: 'option1', label: 'Option 1' },
                                { value: 'option2', label: 'Option 2' },
                            ],
                        },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'invalidCategories',
                        message: "Value 'invalid' not found in options.",
                    },
                ],
                warnings: [],
            });
        });
    });

    describe('Remote Resource Resolution Errors', () => {
        it('should handle remote resource resolution failures for select options', async () => {
            const formanValue = {
                remoteSelect: 'value1',
            };

            const formanSchema = [
                {
                    name: 'remoteSelect',
                    type: 'select',
                    options: 'rpc://failing-endpoint',
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote() {
                        throw new Error('Network error');
                    },
                }),
            ).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'remoteSelect',
                        message: 'Failed to resolve remote resource rpc://failing-endpoint: Error: Network error',
                    },
                ],
                warnings: [],
            });
        });

        it('should handle remote resource resolution failures for nested fields', async () => {
            const formanValue = {
                connection: 'conn1',
            };

            const formanSchema = [
                {
                    name: 'connection',
                    type: 'select',
                    options: [
                        {
                            value: 'conn1',
                            nested: 'rpc://failing-nested-endpoint',
                        },
                    ],
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote() {
                        throw new Error('Nested resource error');
                    },
                }),
            ).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'connection',
                        message:
                            'Failed to resolve remote resource rpc://failing-nested-endpoint: Error: Nested resource error',
                    },
                ],
                warnings: [],
            });
        });

        it('should handle missing remote resolver', async () => {
            const formanValue = {
                remoteSelect: 'value1',
            };

            const formanSchema = [
                {
                    name: 'remoteSelect',
                    type: 'select',
                    options: 'rpc://endpoint',
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'remoteSelect',
                        message:
                            'Failed to resolve remote resource rpc://endpoint: Error: Remote resource not supported when resolver is not provided.',
                    },
                ],
                warnings: [],
            });
        });
    });

    describe('Special Field Types', () => {
        it('should validate account, hook, keychain, datastore, aiagent types', async () => {
            const formanValue = {
                account: 1,
                hook: 2,
                keychain: 3,
                datastore: 4,
                aiagent: 'agent-uuid',
                invalidAccount: 'not-number',
                invalidAiagent: 123,
            };

            const formanSchema = [
                {
                    name: 'account',
                    type: 'account',
                    options: [{ value: 1, label: 'Account 1' }],
                },
                {
                    name: 'hook',
                    type: 'hook',
                    options: [{ value: 2, label: 'Hook 2' }],
                },
                {
                    name: 'keychain',
                    type: 'keychain',
                    options: [{ value: 3, label: 'Keychain 3' }],
                },
                {
                    name: 'datastore',
                    type: 'datastore',
                    options: [{ value: 4, label: 'Datastore 4' }],
                },
                {
                    name: 'aiagent',
                    type: 'aiagent',
                    options: [{ value: 'agent-uuid', label: 'Agent' }],
                },
                {
                    name: 'invalidAccount',
                    type: 'account',
                    options: [{ value: 1, label: 'Account 1' }],
                },
                {
                    name: 'invalidAiagent',
                    type: 'aiagent',
                    options: [{ value: 'agent-uuid', label: 'Agent' }],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'invalidAccount',
                        message: "Expected type 'number', got type 'string'.",
                    },
                    {
                        domain: 'default',
                        path: 'invalidAiagent',
                        message: "Expected type 'string', got type 'number'.",
                    },
                ],
                warnings: [],
            });
        });

        it('should validate file and folder types', async () => {
            const formanValue = {
                file: 'document.pdf',
                folder: 'folder',
                invalidFile: 123,
            };

            const formanSchema = [
                {
                    name: 'file',
                    type: 'file',
                    options: [{ value: 'document.pdf', file: true }],
                },
                {
                    name: 'folder',
                    type: 'folder',
                    options: [{ value: 'folder' }],
                },
                {
                    name: 'invalidFile',
                    type: 'file',
                    options: [{ value: 'document.pdf' }],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'invalidFile',
                        message: "Expected type 'string', got type 'number'.",
                    },
                ],
                warnings: [],
            });
        });
    });

    describe('Array Type Edge Cases', () => {
        it('should validate array with collection spec', async () => {
            const formanValue = {
                arrayOfObjects: [
                    { name: 'item1', value: 10 },
                    { name: 'item2', value: 'invalid' },
                ],
            };

            const formanSchema = [
                {
                    name: 'arrayOfObjects',
                    type: 'array',
                    spec: [
                        { name: 'name', type: 'text', required: true },
                        { name: 'value', type: 'number', required: true },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'arrayOfObjects.1.value',
                        message: "Expected type 'number', got type 'string'.",
                    },
                ],
                warnings: [],
            });
        });

        it('should handle array without spec', async () => {
            const formanValue = {
                simpleArray: [1, 2, 3],
            };

            const formanSchema = [
                {
                    name: 'simpleArray',
                    type: 'array',
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });
    });

    describe('Select Type Edge Cases', () => {
        it('should handle multiple select with non-array value', async () => {
            const formanValue = {
                multipleSelect: 'single-value',
            };

            const formanSchema = [
                {
                    name: 'multipleSelect',
                    type: 'select',
                    multiple: true,
                    options: [{ value: 'single-value' }],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'multipleSelect',
                        message: 'Value is not an array.',
                    },
                ],
                warnings: [],
            });
        });

        it('should validate select with mix of dynamic and static nested forms', async () => {
            const formanValue = {
                edible: 'fruit',
                fruit: 'apple',
            };

            const formanSchema = [
                {
                    name: 'edible',
                    type: 'select',
                    options: {
                        store: 'rpc://edibles',
                        nested: ['rpc://edible-options'],
                    },
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote(path, data) {
                        if (path === 'rpc://edibles') {
                            return [{ value: 'fruit', label: 'Fruit' }];
                        }
                        if (path === 'rpc://edible-options') {
                            return [
                                {
                                    name: 'fruit',
                                    type: 'select',
                                    required: true,
                                    options: [{ value: 'cucumber', label: 'Cucumber' }],
                                },
                            ];
                        }
                        throw new Error(`Unknown resource: ${path}`);
                    },
                }),
            ).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'fruit',
                        message: "Value 'apple' not found in options.",
                    },
                ],
                warnings: [],
            });
        });

        it('should handle partially-grouped select options', async () => {
            const formanValue = {
                select: 'alpha',
                groupedSelect: 'alpha',
                partiallyGroupedSelect: 'alpha',
                wronglyPartiallyGroupedSelect: 'beta',
            };

            const formanSchema = [
                {
                    name: 'select',
                    type: 'select',
                    label: 'Normal Select',
                    options: [
                        { label: 'Alpha', value: 'alpha' },
                        { label: 'Bravo', value: 'bravo' },
                    ],
                },
                {
                    name: 'groupedSelect',
                    type: 'select',
                    label: 'Grouped Select',
                    grouped: true,
                    options: [
                        {
                            label: 'Phonetic',
                            options: [
                                { label: 'Alpha', value: 'alpha' },
                                { label: 'Bravo', value: 'bravo' },
                            ],
                        },
                        {
                            label: 'Greek',
                            options: [
                                { label: 'Alpha', value: 'alpha' },
                                { label: 'Beta', value: 'beta' },
                            ],
                        },
                    ],
                },
                {
                    name: 'partiallyGroupedSelect',
                    type: 'select',
                    label: 'Partially Grouped Select',
                    grouped: true,
                    options: [
                        { label: 'Alpha', value: 'alpha' },
                        { label: 'Bravo', value: 'bravo' },
                        {
                            label: 'Greek',
                            options: [
                                {
                                    label: 'Alpha',
                                    value: 'alpha',
                                },
                                {
                                    label: 'Beta',
                                    value: 'beta',
                                },
                            ],
                        },
                    ],
                },
                {
                    name: 'wronglyPartiallyGroupedSelect',
                    type: 'select',
                    label: 'Wrongly Partially Grouped Select',
                    options: [
                        { label: 'Alpha', value: 'alpha' },
                        { label: 'Bravo', value: 'bravo' },
                        {
                            label: 'Greek',
                            options: [
                                {
                                    label: 'Alpha',
                                    value: 'alpha',
                                },
                                {
                                    label: 'Beta',
                                    value: 'beta',
                                },
                            ],
                        },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        message: "Value 'beta' not found in options.",
                        path: 'wronglyPartiallyGroupedSelect',
                    },
                ],
                warnings: [],
            });
        });
    });

    describe('Collection Type Edge Cases', () => {
        it('should skip a nameless field inside a collection with a warning instead of rejecting the object', async () => {
            const formanValue = {
                collection: { field1: 'value1' },
            };

            const formanSchema = [
                {
                    name: 'collection',
                    type: 'collection',
                    spec: [{ type: 'text' }, { name: 'field1', type: 'text' }], // First field has no name
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [
                    {
                        domain: 'default',
                        path: 'collection',
                        message: "Schema declares a field without a name (type 'text'); it was skipped.",
                    },
                ],
            });
        });

        it('should handle collection without spec', async () => {
            const formanValue = {
                collection: { field1: 'value1' },
            };

            const formanSchema = [
                {
                    name: 'collection',
                    type: 'collection',
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });
    });

    describe('Nested Fields with Primitive Types', () => {
        it('should validate nested fields on primitive types', async () => {
            const formanValue = {
                textField: 'some-value',
                nestedField1: 'field1-value',
                nestedField2: 'field2-value',
            };

            const formanSchema = [
                {
                    name: 'textField',
                    type: 'text',
                    nested: [
                        {
                            name: 'nestedField1',
                            type: 'text',
                            required: true,
                        },
                        {
                            name: 'nestedField2',
                            type: 'text',
                            required: true,
                        },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should handle nested fields validation failure on primitive types', async () => {
            const formanValue = {
                textField: 'some-value',
                nestedField1: 'field1-value',
                // Missing nestedField2
            };

            const formanSchema = [
                {
                    name: 'textField',
                    type: 'text',
                    nested: [
                        {
                            name: 'nestedField1',
                            type: 'text',
                            required: true,
                        },
                        {
                            name: 'nestedField2',
                            type: 'text',
                            required: true,
                        },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'nestedField2',
                        message: 'Field is mandatory.',
                    },
                ],
                warnings: [],
            });
        });
    });

    describe('Prefixed Field Types', () => {
        it('should normalize and validate prefixed account types', async () => {
            const formanValue = {
                googleAccount: 1,
                slackAccount: 2,
            };

            const formanSchema = [
                {
                    name: 'googleAccount',
                    type: 'account:google',
                },
                {
                    name: 'slackAccount',
                    type: 'account:slack',
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote(path, data) {
                        if (path === 'api://connections/google') {
                            return [{ value: 1, label: 'Google Account' }];
                        }
                        if (path === 'api://connections/slack') {
                            return [{ value: 2, label: 'Slack Account' }];
                        }
                        throw new Error(`Unknown resource: ${path}`);
                    },
                }),
            ).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should normalize and validate prefixed hook types', async () => {
            const formanValue = {
                webhookHook: 1,
            };

            const formanSchema = [
                {
                    name: 'webhookHook',
                    type: 'hook:webhook',
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote(path, data) {
                        if (path === 'api://hooks/webhook') {
                            return [{ value: 1, label: 'Webhook Hook' }];
                        }
                        throw new Error(`Unknown resource: ${path}`);
                    },
                }),
            ).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should normalize and validate prefixed keychain types', async () => {
            const formanValue = {
                apiKey: 1,
            };

            const formanSchema = [
                {
                    name: 'apiKey',
                    type: 'keychain:api',
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote(path, data) {
                        if (path === 'api://keys/api') {
                            return [{ value: 1, label: 'API Key' }];
                        }
                        throw new Error(`Unknown resource: ${path}`);
                    },
                }),
            ).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });
    });

    describe('Domain Validation with Domains', () => {
        it('should handle nested field validation errors within domains', async () => {
            const domains = {
                default: {
                    values: {
                        connection: 'conn1',
                    },
                    schema: [
                        {
                            name: 'connection',
                            type: 'select',
                            options: [
                                {
                                    value: 'conn1',
                                    nested: {
                                        domain: 'expect',
                                        store: [
                                            {
                                                name: 'requiredField',
                                                type: 'text',
                                                required: true,
                                            },
                                        ],
                                    },
                                },
                            ],
                        },
                    ],
                },
                expect: {
                    values: {
                        // Missing requiredField
                    },
                    schema: [],
                },
            };

            expect(await validateFormanWithDomains(domains)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'expect',
                        path: 'requiredField',
                        message: 'Field is mandatory.',
                    },
                ],
                warnings: [],
            });
        });

        it('should handle empty domain values', async () => {
            const domains = {
                default: {
                    values: {},
                    schema: [
                        {
                            name: 'field1',
                            type: 'text',
                            required: true,
                        },
                    ],
                },
                expect: {
                    values: {},
                    schema: [],
                },
            };

            expect(await validateFormanWithDomains(domains)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'field1',
                        message: 'Field is mandatory.',
                    },
                ],
                warnings: [],
            });
        });

        it('should handle unspecified domain', async () => {
            const formanValue = {
                sheet: 'sheet 1',
            };

            const formanSchema = [
                {
                    name: 'sheet',
                    type: 'select',
                    options: {
                        store: [{ value: 'sheet 1' }, { value: 'sheet 2' }],
                        nested: {
                            domain: 'expect',
                            store: [
                                {
                                    name: 'column',
                                    type: 'select',
                                    options: [],
                                },
                            ],
                        },
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        message: "Unable to process nested fields: Domain 'expect' not found.",
                        path: 'sheet',
                    },
                ],
                warnings: [],
            });
        });
    });

    describe('Edge Cases and Error Conditions', () => {
        it('should handle null and undefined values correctly', async () => {
            const formanValue = {
                nullField: null,
                undefinedField: undefined,
                emptyString: '',
                requiredNull: null,
            };

            const formanSchema = [
                {
                    name: 'nullField',
                    type: 'text',
                },
                {
                    name: 'undefinedField',
                    type: 'text',
                },
                {
                    name: 'emptyString',
                    type: 'text',
                },
                {
                    name: 'requiredNull',
                    type: 'text',
                    required: true,
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'requiredNull',
                        message: 'Field is mandatory.',
                    },
                ],
                warnings: [],
            });
        });

        it('should handle required field with empty string', async () => {
            const formanValue = {
                emptyRequired: '',
            };

            const formanSchema = [
                {
                    name: 'emptyRequired',
                    type: 'text',
                    required: true,
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'emptyRequired',
                        message: 'Field is mandatory.',
                    },
                ],
                warnings: [],
            });
        });

        it('should skip a nameless field in root level with a warning', async () => {
            const formanValue = {};

            const formanSchema = [
                {
                    type: 'text', // Field without name
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [
                    {
                        domain: 'default',
                        path: '',
                        message: "Schema declares a field without a name (type 'text'); it was skipped.",
                    },
                ],
            });
        });

        // Google Sheets' addMultipleRows ships `{ type: 'hidden' }` with no name in its `expect`;
        // it must neither reject the write nor add noise (MAIA-1317).
        it('should silently skip a nameless hidden field and still validate its named siblings', async () => {
            const formanSchema = [{ type: 'hidden' }, { name: 'rows', type: 'text', required: true }];

            expect(await validateForman({ rows: 'a' }, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
            expect(await validateForman({}, formanSchema)).toMatchObject({
                valid: false,
                errors: [{ domain: 'default', path: 'rows', message: 'Field is mandatory.' }],
                warnings: [],
            });
        });

        it('should skip a field with neither name nor type and warn about it', async () => {
            const formanSchema = [{} as never, { name: 'rows', type: 'text' }];

            expect(await validateForman({ rows: 'a' }, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [
                    {
                        domain: 'default',
                        path: '',
                        message: "Schema declares a field without a name (type 'text'); it was skipped.",
                    },
                ],
            });
        });
    });

    describe('File and Folder Path Validation', () => {
        it('should validate single-level directory with showRoot=true', async () => {
            const formanValue = {
                validFolder: '/folder1',
                invalidFolder: '/folder1/subfolder',
            };

            const formanSchema = [
                {
                    name: 'validFolder',
                    type: 'folder',
                    options: {
                        singleLevel: true,
                        store: [{ value: 'folder1' }, { value: 'folder2' }],
                    },
                },
                {
                    name: 'invalidFolder',
                    type: 'folder',
                    options: {
                        singleLevel: true,
                        store: [{ value: 'folder1' }, { value: 'folder2' }],
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'invalidFolder',
                        message: `Single level path cannot contain slashes.`,
                    },
                ],
                warnings: [],
            });
        });

        it('should validate single-level directory with showRoot=false', async () => {
            const formanValue = {
                validFolder: 'folder1',
                invalidFolder: 'folder1/subfolder',
            };

            const formanSchema = [
                {
                    name: 'validFolder',
                    type: 'folder',
                    options: {
                        singleLevel: true,
                        showRoot: false,
                        store: [{ value: 'folder1' }, { value: 'folder2' }],
                    },
                },
                {
                    name: 'invalidFolder',
                    type: 'folder',
                    options: {
                        singleLevel: true,
                        showRoot: false,
                        store: [{ value: 'folder1' }, { value: 'folder2' }],
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'invalidFolder',
                        message: `Single level path cannot contain slashes.`,
                    },
                ],
                warnings: [],
            });
        });

        it('should validate file vs folder filtering', async () => {
            const formanValue = {
                fileSelectsFolder: '/folder1',
                folderSelectsFile: '/file.txt',
            };

            const formanSchema = [
                {
                    name: 'fileSelectsFolder',
                    type: 'file',
                    options: [{ value: 'folder1' }, { value: 'file.txt', file: true }],
                },
                {
                    name: 'folderSelectsFile',
                    type: 'folder',
                    options: [{ value: 'folder1' }, { value: 'file.txt', file: true }],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'fileSelectsFolder',
                        message: `Path 'folder1' not found in options.`,
                    },
                    {
                        domain: 'default',
                        path: 'folderSelectsFile',
                        message: `Path 'file.txt' not found in options.`,
                    },
                ],
                warnings: [],
            });
        });

        it('should validate multi-level path with static options', async () => {
            const formanValue = {
                validPath: '/parent/child/file.txt',
                invalidPath: '/parent/nonexistent.txt',
            };

            const formanSchema = [
                {
                    name: 'validPath',
                    type: 'file',
                    options: 'rpc://file-tree',
                    editable: true,
                },
                {
                    name: 'invalidPath',
                    type: 'file',
                    options: 'rpc://file-tree',
                    editable: true,
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote(path, data) {
                        const currentPath = Object.values(data)[0];
                        if (currentPath === '/') {
                            return [{ value: 'parent' }];
                        } else if (currentPath === '/parent') {
                            return [{ value: 'child' }];
                        } else if (currentPath === '/parent/child') {
                            return [
                                { value: 'file.txt', file: true },
                                { value: 'other.txt', file: true },
                            ];
                        }
                        return [];
                    },
                }),
            ).toMatchObject({
                valid: true,
                errors: [],
                warnings: [
                    {
                        domain: 'default',
                        path: 'invalidPath',
                        message: `Path 'nonexistent.txt' not found in options.`,
                    },
                ],
            });
        });

        it('should reject non-string values for file and folder types', async () => {
            const formanValue = {
                numericPath: 123,
                objectPath: { path: '/file' },
            };

            const formanSchema = [
                {
                    name: 'numericPath',
                    type: 'file',
                    options: [{ value: 'file.txt', file: true }],
                },
                {
                    name: 'objectPath',
                    type: 'folder',
                    options: [{ value: 'folder' }],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'numericPath',
                        message: `Expected type 'string', got type 'number'.`,
                    },
                    {
                        domain: 'default',
                        path: 'objectPath',
                        message: `Expected type 'string', got type 'object'.`,
                    },
                ],
                warnings: [],
            });
        });

        it('should reject invalid path format', async () => {
            const formanValue = {
                emptyPath: '',
                rootOnlyFilePath: '/',
                doubleSlashPath: '/folder//file.txt',
            };

            const formanSchema = [
                {
                    name: 'emptyPath',
                    type: 'file',
                    options: [{ value: 'file.txt', file: true }],
                },
                {
                    name: 'rootOnlyFilePath',
                    type: 'file',
                    options: [{ value: 'file.txt', file: true }],
                },
                {
                    name: 'doubleSlashPath',
                    type: 'file',
                    options: 'rpc://file-tree',
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote(path, data) {
                        const currentPath = Object.values(data)[0] as string;
                        if (currentPath === '/') {
                            return [{ value: 'folder' }];
                        }
                        return [];
                    },
                }),
            ).toMatchObject({
                valid: false,
                errors: [
                    // emptyPath: '' is valid for non-required file fields (means "no selection")
                    {
                        domain: 'default',
                        path: 'rootOnlyFilePath',
                        message: `Invalid selected value of "/" encountered.`,
                    },
                    {
                        domain: 'default',
                        path: 'doubleSlashPath',
                        message: `Invalid selected value of "/folder//file.txt" encountered.`,
                    },
                ],
                warnings: [],
            });
        });

        it('should accept root folder path', async () => {
            const formanValue = {
                rootFolder: '/',
            };

            const formanSchema = [
                {
                    name: 'rootFolder',
                    type: 'folder',
                    options: [{ value: 'subfolder' }],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should filter out files in intermediate path levels', async () => {
            const formanValue = {
                pathThroughFile: '/parent/file.txt/child',
            };

            const formanSchema = [
                {
                    name: 'pathThroughFile',
                    type: 'folder',
                    options: 'rpc://file-tree',
                    editable: true,
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote(path, data) {
                        const currentPath = Object.values(data)[0];
                        if (currentPath === '/') {
                            return [{ value: 'parent' }, { value: 'root-file.txt', file: true }];
                        } else if (currentPath === '/parent') {
                            return [{ value: 'file.txt', file: true }, { value: 'subfolder' }];
                        }
                        return [];
                    },
                }),
            ).toMatchObject({
                valid: true,
                errors: [],
                warnings: [
                    {
                        domain: 'default',
                        path: 'pathThroughFile',
                        message: `Path 'file.txt' not found in options.`,
                    },
                ],
            });
        });

        it('should handle nested fields on file type', async () => {
            const formanValue = {
                file: '/document.pdf',
                encoding: 'utf-8',
            };

            const formanSchema = [
                {
                    name: 'file',
                    type: 'file',
                    options: [{ value: 'document.pdf', file: true }],
                    nested: [
                        {
                            name: 'encoding',
                            type: 'text',
                            required: true,
                        },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should validate nested fields on folder type', async () => {
            const formanValue = {
                folder: '/uploads',
                // Missing required nested field
            };

            const formanSchema = [
                {
                    name: 'folder',
                    type: 'folder',
                    options: [{ value: 'uploads' }],
                    nested: [
                        {
                            name: 'recursive',
                            type: 'boolean',
                            required: true,
                        },
                    ],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'recursive',
                        message: 'Field is mandatory.',
                    },
                ],
                warnings: [],
            });
        });

        it('should handle remote resource resolution failure for file paths', async () => {
            const formanValue = {
                file: '/document.pdf',
            };

            const formanSchema = [
                {
                    name: 'file',
                    type: 'file',
                    options: 'rpc://failing-file-explorer',
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote() {
                        throw new Error('Connection timeout');
                    },
                }),
            ).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'file',
                        message:
                            'Failed to resolve remote resource rpc://failing-file-explorer: Error: Connection timeout',
                    },
                ],
                warnings: [],
            });
        });

        it('should validate path with showRoot=false', async () => {
            const formanValue = {
                validPath: 'folder/subfolder/file.txt',
            };

            const formanSchema = [
                {
                    name: 'validPath',
                    type: 'file',
                    options: {
                        showRoot: false,
                        store: 'rpc://file-tree-no-root',
                    },
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote(path, data) {
                        const currentPath = Object.values(data)[0] as string;
                        if (currentPath === '') {
                            return [{ value: 'folder' }];
                        } else if (currentPath === 'folder') {
                            return [{ value: 'subfolder' }];
                        } else if (currentPath === 'folder/subfolder') {
                            return [{ value: 'file.txt', file: true }];
                        }
                        return [];
                    },
                }),
            ).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should handle mixed file and folder options in combined mode', async () => {
            const formanValue = {
                selectedFile: '/folder/file.txt',
                selectedFolder: '/folder',
            };

            const formanSchema = [
                {
                    name: 'selectedFile',
                    type: 'file',
                    options: 'rpc://combined-explorer',
                },
                {
                    name: 'selectedFolder',
                    type: 'folder',
                    options: 'rpc://combined-explorer',
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    async resolveRemote(path, data) {
                        const currentPath = Object.values(data)[0] as string;
                        if (currentPath === '/') {
                            return [{ value: 'folder' }, { value: 'root-file.txt', file: true }];
                        } else if (currentPath === '/folder') {
                            return [{ value: 'subfolder' }, { value: 'file.txt', file: true }];
                        }
                        return [];
                    },
                }),
            ).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should properly validate static options for single-level paths', async () => {
            const formanValue = {
                validFile: '/document.pdf',
                validFolder: '/uploads',
                invalidFile: '/nonexistent.pdf',
            };

            const formanSchema = [
                {
                    name: 'validFile',
                    type: 'file',
                    options: [
                        { value: 'document.pdf', file: true },
                        { value: 'image.png', file: true },
                    ],
                },
                {
                    name: 'validFolder',
                    type: 'folder',
                    options: [{ value: 'uploads' }, { value: 'downloads' }],
                },
                {
                    name: 'invalidFile',
                    type: 'file',
                    options: [{ value: 'document.pdf', file: true }],
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: false,
                errors: [
                    {
                        domain: 'default',
                        path: 'invalidFile',
                        message: `Path 'nonexistent.pdf' not found in options.`,
                    },
                ],
                warnings: [],
            });
        });

        it('should validate nested fields from options.nested', async () => {
            const formanValue = {
                folder: '/uploads',
                maxSize: 1024,
            };

            const formanSchema = [
                {
                    name: 'folder',
                    type: 'folder',
                    options: {
                        store: [{ value: 'uploads' }, { value: 'downloads' }],
                        nested: [
                            {
                                name: 'maxSize',
                                type: 'number',
                                required: true,
                            },
                        ],
                    },
                },
            ];

            expect(await validateForman(formanValue, formanSchema)).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });
    });

    describe('State Generation for File and Folder Inputs', () => {
        it('should properly generate the restore path for file and folder in IDs Mode', async () => {
            const formanValue = {
                filePathWithIds: '/001/101/1000.txt',
                folderPathWithIds: '/001/101',
                filePathWithoutIds: '/001/101/1000.txt',
                folderPathWithoutIds: '/001/101',
                selectForControl: 'option1',
            };

            const formanSchema = [
                {
                    name: 'filePathWithIds',
                    type: 'file',
                    options: {
                        ids: true,
                        store: 'rpc://file-explorer-ids',
                    },
                },
                {
                    name: 'folderPathWithIds',
                    type: 'folder',
                    options: {
                        ids: true,
                        store: 'rpc://folder-explorer-ids',
                    },
                },
                {
                    name: 'filePathWithoutIds',
                    type: 'file',
                    options: {
                        store: 'rpc://file-explorer-direct',
                    },
                },
                {
                    name: 'folderPathWithoutIds',
                    type: 'folder',
                    options: 'rpc://folder-explorer-direct',
                },
                {
                    name: 'selectForControl',
                    type: 'select',
                    options: 'rpc://select-options',
                },
            ];

            expect(
                await validateForman(formanValue, formanSchema, {
                    states: true,
                    async resolveRemote(path, data) {
                        const [theOnlyValue] = Object.values(data);
                        switch (path) {
                            case 'rpc://folder-explorer-ids':
                            case 'rpc://file-explorer-ids':
                            case 'rpc://file-explorer-direct':
                            case 'rpc://folder-explorer-direct': {
                                if (theOnlyValue === '/') {
                                    return [
                                        {
                                            label: 'HARDDRIVE',
                                            value: '001',
                                        },
                                        {
                                            label: 'void.bin',
                                            value: 'void.bin',
                                            file: true,
                                        },
                                    ];
                                } else if (theOnlyValue === '/001') {
                                    return [
                                        {
                                            label: 'STORIES',
                                            value: '101',
                                        },
                                        {
                                            label: 'LEGENDS',
                                            value: '102',
                                        },
                                    ];
                                } else if (theOnlyValue === '/001/101') {
                                    return [
                                        {
                                            label: 'COOL_STORY.txt',
                                            value: '1000.txt',
                                            file: true,
                                        },
                                        {
                                            label: 'NOT_THAT_COOL_STORY.txt',
                                            value: '2000.txt',
                                            file: true,
                                        },
                                        {
                                            label: 'NESTED',
                                            value: '3000',
                                        },
                                    ];
                                } else {
                                    return [];
                                }
                            }
                            case 'rpc://select-options': {
                                return [
                                    {
                                        value: 'option1',
                                        label: 'Option 1',
                                    },
                                    {
                                        value: 'option2',
                                        label: 'Option 2',
                                    },
                                ];
                            }
                        }
                        throw new Error(`Unknown resource: ${path}`);
                    },
                }),
            ).toMatchObject({
                errors: [],
                warnings: [],
                states: {
                    default: {
                        filePathWithIds: {
                            mode: 'chose',
                            path: ['HARDDRIVE', 'STORIES', 'COOL_STORY.txt'],
                        },
                        folderPathWithIds: {
                            mode: 'chose',
                            path: ['HARDDRIVE', 'STORIES'],
                        },
                        selectForControl: {
                            label: 'Option 1',
                            mode: 'chose',
                        },
                    },
                },
                valid: true,
            });
        });
    });

    describe('Extended options with custom value key', () => {
        const rpcOptions = [
            {
                label: '<test@mail.com> - MAYO (10.04.2026)',
                date: '2026-04-10T11:40:11.000Z',
                data: {
                    lastDate: '2026-04-10T11:40:11.000Z',
                    lastId: 38,
                    epochType: 'select',
                },
            },
            {
                label: '<test@mail.com> - TEST (10.04.2026)',
                date: '2026-04-10T11:40:00.000Z',
                data: {
                    lastDate: '2026-04-10T11:40:00.000Z',
                    lastId: 37,
                    epochType: 'select',
                },
            },
            {
                label: '<test@mail.com> - HEYO (10.04.2026)',
                date: '2026-04-10T11:39:46.000Z',
                data: {
                    lastDate: '2026-04-10T11:39:46.000Z',
                    lastId: 36,
                    epochType: 'select',
                },
            },
        ];

        const resolveRemote = async () => rpcOptions;

        it('should validate list type with options.value pointing to a custom key', async () => {
            const schema = [
                {
                    name: 'select',
                    label: '',
                    type: 'list',
                    required: true,
                    options: {
                        store: 'rpc://test',
                        value: 'data',
                    },
                },
            ];

            const result = await validateForman(
                { select: { lastDate: '2026-04-10T11:40:11.000Z', lastId: 38, epochType: 'select' } },
                schema,
                { resolveRemote },
            );

            expect(result).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should reject invalid value with custom options.value key', async () => {
            const schema = [
                {
                    name: 'select',
                    label: '',
                    type: 'list',
                    required: true,
                    options: {
                        store: 'rpc://test',
                        value: 'data',
                    },
                },
            ];

            const result = await validateForman({ select: { lastId: 999 } }, schema, { resolveRemote });

            expect(result.valid).toBe(false);
            expect(result.errors[0]!.message).toContain('not found in options');
        });

        it('should validate select type with options.value pointing to a custom key', async () => {
            const schema = [
                {
                    name: 'choice',
                    type: 'select',
                    required: true,
                    options: {
                        store: 'rpc://test',
                        value: 'date',
                    },
                },
            ];

            const result = await validateForman({ choice: '2026-04-10T11:40:11.000Z' }, schema, { resolveRemote });

            expect(result).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should validate multiple select with custom options.value key', async () => {
            const schema = [
                {
                    name: 'choices',
                    type: 'select',
                    required: true,
                    multiple: true,
                    options: {
                        store: 'rpc://test',
                        value: 'date',
                    },
                },
            ];

            const result = await validateForman(
                { choices: ['2026-04-10T11:40:11.000Z', '2026-04-10T11:40:00.000Z'] },
                schema,
                { resolveRemote },
            );

            expect(result).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });

        it('should use default value key when options.value is not specified', async () => {
            const standardOptions = [
                { value: 'a', label: 'Option A' },
                { value: 'b', label: 'Option B' },
            ];

            const schema = [
                {
                    name: 'pick',
                    type: 'select',
                    required: true,
                    options: {
                        store: 'rpc://test',
                    },
                },
            ];

            const result = await validateForman({ pick: 'a' }, schema, {
                resolveRemote: async () => standardOptions,
            });

            expect(result).toMatchObject({
                valid: true,
                errors: [],
                warnings: [],
            });
        });
    });
});
