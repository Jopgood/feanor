"use client";

import { useCallback, useRef, useState } from "react";
import { preferences, preferenceSlot, usePreferences } from "@/lib/preferences";

/**
 * A preference for the data-table blocks, by the key from `lib/constants/local-storage.ts`. It keeps
 * the blocks' `useLocalStorage` signature, but the value is in the preferences store
 * (`src/lib/preferences.ts`), which read it synchronously, so the first render already has it.
 * A key the store doesn't know throws in development; outside it, the value is kept in memory.
 */
export function useLocalStorage<T>(
  key: string,
  initialValue: T,
): [T, React.Dispatch<React.SetStateAction<T>>] {
  const slot = preferenceSlot(key);
  if (!slot && import.meta.env.DEV) {
    throw new Error(`useLocalStorage: "${key}" isn't a preference. Add it to src/lib/preferences.ts.`);
  }
  const table = slot?.table;
  const field = slot?.field;
  const stored = usePreferences((s) => (table && field ? s.tables[table]?.[field] : undefined));
  const [memory, setMemory] = useState<T>(initialValue);
  const initialRef = useRef(initialValue);
  initialRef.current = initialValue;

  // The store checked the stored value against this key's field schema, which is the `T` its block passes.
  const value = table && field ? (stored === undefined ? initialValue : (stored as T)) : memory;

  const setValue: React.Dispatch<React.SetStateAction<T>> = useCallback(
    (next) => {
      if (!table || !field) return setMemory(next);
      const prev = preferences.getState().tables[table]?.[field];
      // As above: the stored value has this key's type.
      const current = prev === undefined ? initialRef.current : (prev as T);
      preferences.getState().setTableField(table, field, next instanceof Function ? next(current) : next);
    },
    [table, field],
  );

  return [value, setValue];
}
