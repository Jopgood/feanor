import { constructFilterFn } from "@tanstack/react-table";
import { isSameDay } from "date-fns";
import { isArrayOfDates } from "../is-array";

/**
 * Built with `constructFilterFn`, as TanStack Table v9's own filter functions are: the result fits
 * the `filterFns` slot of `tableFeatures()` whatever the table's features and row type, and these
 * predicates only read the cell value, so they need neither.
 */
export const inDateRange = constructFilterFn({
  filter: (cell: unknown, value: unknown) => {
    const date = new Date(cell as string | number | Date); // a timestamp column's cell
    const [start, end] = value as Date[]; // autoRemove below lets only a Date list through

    if (isNaN(date.getTime())) return false;

    // if no end date, check if it's the same day
    if (!end) return isSameDay(date, start);

    // Inclusive bounds to match server-side filtering
    return date.getTime() >= start.getTime() && date.getTime() <= end.getTime();
  },
  autoRemove: (val: unknown) =>
    !Array.isArray(val) || !val.length || !isArrayOfDates(val),
});

export const arrSome = constructFilterFn({
  filter: (cell: unknown, filterValue: unknown) => {
    if (!Array.isArray(filterValue)) return false;
    return filterValue.some((val) => cell === val);
  },
  autoRemove: (val: unknown) => !Array.isArray(val) || !val?.length,
});
