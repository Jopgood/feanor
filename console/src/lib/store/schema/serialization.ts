import type { FieldBuilder, InferSchemaType, SchemaDefinition } from "./types";

/**
 * Get default values from a schema definition
 */
export function getSchemaDefaults<T extends SchemaDefinition>(
  schema: T,
): InferSchemaType<T> {
  const defaults: Record<string, unknown> = {};

  for (const [key, fieldBuilder] of Object.entries(schema)) {
    defaults[key] = fieldBuilder._config.defaultValue;
  }

  return defaults as InferSchemaType<T>;
}

/**
 * Validate and coerce state, returning defaults for invalid values
 */
export function validateState<T extends SchemaDefinition>(
  schema: T,
  state: unknown,
): InferSchemaType<T> {
  const defaults = getSchemaDefaults(schema);

  if (!state || typeof state !== "object") {
    return defaults;
  }

  const result: Record<string, unknown> = { ...defaults };

  for (const [key, fieldBuilder] of Object.entries(schema)) {
    const value = (state as Record<string, unknown>)[key];
    if (value === undefined) continue;

    // Serialize and re-parse to validate
    const config = (fieldBuilder as FieldBuilder<unknown>)._config;
    const serialized = config.serialize(value);
    const parsed = config.parse(serialized);

    if (parsed !== null) {
      result[key] = parsed;
    }
    // If invalid, default is already in result
  }

  return result as InferSchemaType<T>;
}

/**
 * Check if two states are equal (shallow comparison for primitives, deep for arrays)
 */
export function isStateEqual<T extends Record<string, unknown>>(
  a: T,
  b: T,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);

  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    const valA = a[key];
    const valB = b[key];

    if (valA === valB) continue;

    // Handle arrays
    if (Array.isArray(valA) && Array.isArray(valB)) {
      if (valA.length !== valB.length) return false;
      for (let i = 0; i < valA.length; i++) {
        const itemA = valA[i];
        const itemB = valB[i];
        if (itemA instanceof Date && itemB instanceof Date) {
          if (itemA.getTime() !== itemB.getTime()) return false;
        } else if (itemA !== itemB) {
          return false;
        }
      }
      continue;
    }

    // Handle dates
    if (valA instanceof Date && valB instanceof Date) {
      if (valA.getTime() !== valB.getTime()) return false;
      continue;
    }

    // Handle objects (sort field)
    if (
      valA !== null &&
      valB !== null &&
      typeof valA === "object" &&
      typeof valB === "object"
    ) {
      const objA = valA as Record<string, unknown>;
      const objB = valB as Record<string, unknown>;
      if (!isStateEqual(objA, objB)) return false;
      continue;
    }

    return false;
  }

  return true;
}
