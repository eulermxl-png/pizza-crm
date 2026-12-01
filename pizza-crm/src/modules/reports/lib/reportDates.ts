import { businessDayBounds } from "@/lib/businessDay";
import { toLocalYmd } from "@/modules/expenses/lib/dateRange";

/**
 * Inclusive bounds for `orders.created_at` (timestamptz) by día operativo:
 * each day runs 5:00 am → 4:59 am next day (see `@/lib/businessDay`).
 */
export function ordersCreatedAtBounds(fromYmd: string, toYmd: string) {
  return businessDayBounds(fromYmd, toYmd);
}

/** Every calendar day YYYY-MM-DD between a and b inclusive. */
export function eachLocalDayInclusive(fromYmd: string, toYmd: string): string[] {
  const a = fromYmd <= toYmd ? fromYmd : toYmd;
  const b = fromYmd <= toYmd ? toYmd : fromYmd;
  const out: string[] = [];
  const cur = new Date(`${a}T12:00:00`);
  const end = new Date(`${b}T12:00:00`);
  while (cur <= end) {
    out.push(toLocalYmd(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

/** Monday = 0 … Sunday = 6 */
export function dayIndexMonSun(d: Date): number {
  const day = d.getDay();
  return day === 0 ? 6 : day - 1;
}

export const WEEKDAY_LABELS_MON_FIRST = [
  "Lun",
  "Mar",
  "Mié",
  "Jue",
  "Vie",
  "Sáb",
  "Dom",
] as const;

/** Heatmap row labels 06–23 */
export const HEATMAP_HOURS = Array.from(
  { length: 18 },
  (_, i) => 6 + i,
) as number[];
