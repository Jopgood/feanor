import { col, withProvenance } from "./col";
import type { ColBuilder, FilterType, JsonValue } from "./types";

/**
 * Tag a preset-built column so `schemaToTypeScript` can re-emit the exact call
 * instead of reverse-engineering it from the descriptor's shape.
 */
function tag<T, F extends FilterType>(
  preset: string,
  args: readonly (JsonValue | undefined)[],
  builder: ColBuilder<T, F>,
): ColBuilder<T, F> {
  // Trailing omitted args are dropped so the re-emitted call matches what the
  // author wrote: `duration("ms")`, not `duration("ms", undefined)`. An omitted
  // arg in the *middle* becomes `null`, which the emitter prints as `undefined`
  // — `undefined` inside a JSON array does not survive `JSON.stringify`.
  const trimmed = [...args];
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === undefined) {
    trimmed.pop();
  }
  return withProvenance(builder, {
    source: "preset",
    preset,
    args: trimmed.map((a) => (a === undefined ? null : a)),
  });
}

/**
 * Pre-configured column builders for the log columns the Activity view uses: the level, the
 * timestamp and a duration. Chain more methods to override any default.
 */
export const presets = {
  /**
   * A log severity level column.
   *
   * Defaults: enum + badge display + checkbox filter + `defaultOpen`.
   * Checkbox options are auto-derived from `values` — no need to map them manually.
   *
   * @param values - The allowed severity levels, e.g. `["error", "warn", "info", "debug"] as const`
   *
   * @example
   * ```ts
   * col.presets.logLevel(LEVELS)
   *   .label("Level")
   *   .description("Log severity: error > warn > info > debug")
   *   .size(27)
   * ```
   */
  logLevel<T extends readonly string[]>(
    values: T,
  ): ColBuilder<T[number], "checkbox"> {
    return tag(
      "logLevel",
      [values as readonly string[]],
      col
        .enum(values)
        .label("Level")
        .filterable("checkbox", {
          options: values.map((v) => ({ label: v, value: v })),
        })
        .defaultOpen(),
    );
  },

  /**
   * A duration / latency / timing column.
   *
   * Defaults: number + formatted number display with unit + slider filter
   * with bounds `{ min: 0, max: 5000 }`.
   *
   * @param unit   - Unit label shown after the value, e.g. `"ms"`, `"s"`, `"µs"`
   * @param slider - Override the slider bounds (default: `{ min: 0, max: 5000 }`)
   *
   * @example
   * ```ts
   * col.presets.duration("ms").label("Latency").sortable().size(110).sheet()
   * col.presets.duration("s", { min: 0, max: 60 }).label("Response time")
   * ```
   */
  duration(
    unit?: string,
    slider?: { min: number; max: number },
  ): ColBuilder<number, "input" | "slider" | "checkbox"> {
    return tag(
      "duration",
      [unit, slider],
      col
        .number()
        .label("Duration")
        .display("number", { unit })
        .filterable("slider", slider ?? { min: 0, max: 5000 }),
    );
  },

  /**
   * A timestamp column.
   *
   * Defaults: Date + relative timestamp display (absolute on hover) +
   * timerange filter + sortable.
   *
   * @example
   * ```ts
   * col.presets.timestamp().label("Date").commandDisabled().size(200).sheet()
   * ```
   */
  timestamp(): ColBuilder<Date, "timerange"> {
    return tag(
      "timestamp",
      [],
      col.timestamp().label("Timestamp").display("timestamp").sortable(),
    );
  },

};
