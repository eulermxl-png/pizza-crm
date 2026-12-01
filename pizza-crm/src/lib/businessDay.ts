import { toLocalYmd } from "@/modules/expenses/lib/dateRange";

/**
 * Día operativo de Ronda: va de las 5:00 am a las 4:59 am del día siguiente
 * (hora local, America/Tijuana). Lo que pasa entre 00:00 y 04:59 cuenta para
 * la noche anterior: una mesa cobrada a las 00:30 entra en el corte de ese día.
 * Debe coincidir con public.business_date() en la base de datos.
 */
export const BUSINESS_DAY_START_HOUR = 5;

/** Fecha operativa (YYYY-MM-DD) de un instante. */
export function businessYmd(at: Date | string = new Date()): string {
  const d = new Date(at);
  if (d.getHours() < BUSINESS_DAY_START_HOUR) {
    d.setDate(d.getDate() - 1);
  }
  return toLocalYmd(d);
}

/** Día operativo actual como fecha local a mediodía (segura para cálculos de calendario). */
export function businessToday(now: Date = new Date()): Date {
  const [y, m, d] = businessYmd(now).split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}

/** Inicio del día operativo de una fecha YYYY-MM-DD (5:00 am local). */
export function businessDayStart(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d, BUSINESS_DAY_START_HOUR, 0, 0, 0);
}

/** Límites ISO inclusivos para filtrar `created_at` por días operativos. */
export function businessDayBounds(fromYmd: string, toYmd: string) {
  const a = fromYmd <= toYmd ? fromYmd : toYmd;
  const b = fromYmd <= toYmd ? toYmd : fromYmd;
  const start = businessDayStart(a);
  const end = businessDayStart(b);
  end.setDate(end.getDate() + 1);
  end.setMilliseconds(end.getMilliseconds() - 1);
  return {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
    fromYmd: a,
    toYmd: b,
  };
}
