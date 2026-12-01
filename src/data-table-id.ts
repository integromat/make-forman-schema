/**
 * A `datastore` field holds a data store integer, or the UUID of a Data tables table once an organization's data stores
 * have moved there: a migrated table's UUIDv8 or a table made in Data tables (UUIDv7). The UUID is checked as tightly as
 * the integer is typed, so any other string is still refused.
 */
export const DATA_TABLE_ID_PATTERN =
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[78][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$';

const dataTableIdPattern = new RegExp(DATA_TABLE_ID_PATTERN);

export function isDataTableId(value: unknown): value is string {
    return typeof value === 'string' && dataTableIdPattern.test(value);
}
