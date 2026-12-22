import { DataTableFilterField } from "@/components/data-table/types";
import type { DataTableFeatures } from "@/lib/table/features";
import { ControlsProvider } from "@/components/controls";
import type {
  ColumnDef,
  ColumnFiltersState,
  ColumnVisibilityState,
  PaginationState,
  ReactTable,
  RowData,
  RowSelectionState,
  SortingState,
  Table,
} from "@tanstack/react-table";
import { createContext, useContext, useMemo } from "react";
import { DataTableStoreSync } from "./data-table-store-sync";

// REMINDER: read about how to move controlled state out of the useTable hook
// https://github.com/TanStack/table/discussions/4005#discussioncomment-7303569

interface DataTableStateContextType {
  columnFilters: ColumnFiltersState;
  sorting: SortingState;
  rowSelection: RowSelectionState;
  columnOrder: string[];
  columnVisibility: ColumnVisibilityState;
  pagination: PaginationState;
  enableColumnOrdering: boolean;
}

/**
 * `TFeatures` is pinned to `DataTableFeatures` rather than left generic.
 *
 * v9 declares it `in out` — invariant — so a component generic over `TFeatures`
 * cannot resolve any feature API (TypeScript cannot evaluate the feature-map
 * lookup behind an unresolved type parameter), and no erased table type is a
 * supertype it could fall back to. Pinning is the only typing that works, and
 * it costs nothing here: `features.ts` ships as part of the block, so a
 * consumer who registers extra features edits that one file and every type
 * below follows through `typeof dataTableFeatures`.
 */
interface DataTableBaseContextType<
  TData extends RowData = RowData,
  TValue = unknown,
> {
  // `ReactTable`, not the core `Table`: `table.state` (v9's replacement for
  // `getState()`), `table.Subscribe` and `table.FlexRender` are added by
  // `useTable` and consumers of this context read them.
  table: ReactTable<DataTableFeatures, TData>;
  filterFields: DataTableFilterField<TData>[];
  columns: ColumnDef<DataTableFeatures, TData, TValue>[];
  isLoading?: boolean;
  totalRows?: number;
  filterRows?: number;
  getFacetedUniqueValues?: (
    table: Table<DataTableFeatures, TData>,
    columnId: string,
  ) => Map<string, number>;
  getFacetedMinMaxValues?: (
    table: Table<DataTableFeatures, TData>,
    columnId: string,
  ) => undefined | [number, number];
}

interface DataTableContextType<
  TData extends RowData = RowData,
  TValue = unknown,
> extends DataTableStateContextType,
    DataTableBaseContextType<TData, TValue> {}

// Erased to `unknown`: React contexts cannot be generic, and `TData` is
// invariant in v9, so no one concrete context type fits every table.
// `useDataTable` restores the caller's types.
const DataTableContext = createContext<unknown>(null);

export function DataTableProvider<TData extends RowData, TValue>({
  children,
  tableId,
  defaultControlsOpen,
  ...props
}: Partial<DataTableStateContextType> &
  DataTableBaseContextType<TData, TValue> & {
    children: React.ReactNode;
    /** Names the table's stored preferences, such as whether the filter panel is open. */
    tableId?: string;
    /** Whether the filter panel starts open. */
    defaultControlsOpen?: boolean;
  }) {
  const value = useMemo(
    // eslint-disable-next-line react-hooks/preserve-manual-memoization
    () => ({
      ...props,
      columnFilters: props.columnFilters ?? [],
      sorting: props.sorting ?? [],
      rowSelection: props.rowSelection ?? {},
      columnOrder: props.columnOrder ?? [],
      columnVisibility: props.columnVisibility ?? {},
      pagination: props.pagination ?? { pageIndex: 0, pageSize: 10 },
      enableColumnOrdering: props.enableColumnOrdering ?? false,
    }),
    [
      props.columnFilters,
      props.sorting,
      props.rowSelection,
      props.columnOrder,
      props.columnVisibility,
      props.pagination,
      props.table,
      props.filterFields,
      props.columns,
      props.enableColumnOrdering,
      props.isLoading,
      props.totalRows,
      props.filterRows,
      props.getFacetedUniqueValues,
      props.getFacetedMinMaxValues,
    ],
  );

  return (
    <DataTableContext.Provider value={value}>
      <ControlsProvider tableId={tableId} defaultOpen={defaultControlsOpen}>
        <DataTableStoreSync />
        {children}
      </ControlsProvider>
    </DataTableContext.Provider>
  );
}

export function useDataTable<TData extends RowData, TValue>() {
  const context = useContext(DataTableContext);

  if (!context) {
    throw new Error("useDataTable must be used within a DataTableProvider");
  }

  // Safe: the one provider above stores a DataTableContextType built from the
  // table's own TData and TValue, and a component reads the table it sits in.
  return context as DataTableContextType<TData, TValue>;
}
