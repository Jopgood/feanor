// The keys the data-table blocks pass to `useLocalStorage`. They name a table and a field in the
// preferences store (`preferenceSlot` in src/lib/preferences.ts), which is what is stored.

// Column visibility state per table
export const getColumnVisibilityKey = (tableId: string) =>
  `data-table-visibility-${tableId}`;

// Column order state per table
export const getColumnOrderKey = (tableId: string) =>
  `data-table-column-order-${tableId}`;

// Filter command search history per table
export const getCommandHistoryKey = (tableId: string) =>
  `data-table-command-${tableId}`;

// Controls panel open/close state per table
export const getControlsKey = (tableId: string) =>
  `data-table-controls-${tableId}`;
