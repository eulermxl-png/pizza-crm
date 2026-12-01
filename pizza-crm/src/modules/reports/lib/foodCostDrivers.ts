/**
 * ¿Por qué cambió el food cost?
 * Descompone la variación del food cost (costo de venta / ingreso real) entre dos
 * periodos en puntos porcentuales por causa. La suma de todas las causas es exacta.
 *
 * Por insumo (consumo de inventario, rubro Costo de venta), con
 *   q = cantidad consumida, p = costo promedio por unidad, R = ingreso real:
 *   precio = (p1 − p0) · q1 / R1          → “subió/bajó lo que nos cuesta”
 *   uso    = p0 · (q1 / R1 − q0 / R0)     → “se usó más/menos por cada peso que entra”
 *                                            (porciones, mezcla de productos, descuentos,
 *                                             ventas sin registrar, más canal de plataforma…)
 * Además: merma de inventario e insumos capturados como gasto, como renglones propios.
 */
import type { IncomeStatement, PeriodFigures } from "./incomeStatement";

export type DriverKind = "precio" | "uso" | "nuevo" | "merma" | "manual";

export type FoodCostDriver = {
  kind: DriverKind;
  /** Insumo o renglón. */
  label: string;
  /** Puntos de food cost (0.012 = +1.2 pts). Positivo = sube el food cost. */
  pts: number;
  /** Costo en el periodo actual y anterior (MXN). */
  costoActual: number;
  costoAnterior: number;
  unidad?: string;
  /** Costo promedio por unidad base. */
  precioActual?: number;
  precioAnterior?: number;
  /** Cantidad por cada $1,000 de ingreso real. */
  usoActual?: number;
  usoAnterior?: number;
  /** Posible error de captura (precio que cambió demasiado o que antes estaba en $0). */
  revisar?: string;
};

export type FoodCostBreakdown = {
  actual: number | null;
  anterior: number | null;
  /** actual − anterior (fracción: 0.02 = +2 pts). Null si falta algún periodo. */
  delta: number | null;
  drivers: FoodCostDriver[];
  contexto: {
    ingresoRealActual: number;
    ingresoRealAnterior: number;
    costoVentaActual: number;
    costoVentaAnterior: number;
    ticketActual: number;
    ticketAnterior: number;
    /** Proporción del ingreso real que viene de plataformas. */
    plataformasActual: number;
    plataformasAnterior: number;
    mayoreoActual: number;
    mayoreoAnterior: number;
  };
};

const PRICE_JUMP = 1.5; // ×1.5 o más (o ÷1.5) → revisar captura

function share(f: PeriodFigures, part: number) {
  return f.ingresoReal > 0 ? part / f.ingresoReal : 0;
}

export function computeFoodCostDrivers(st: IncomeStatement): FoodCostBreakdown {
  const R1 = st.cur.ingresoReal;
  const R0 = st.prev.ingresoReal;
  const actual = R1 > 0 ? st.cur.costoVenta / R1 : null;
  const anterior = R0 > 0 ? st.prev.costoVenta / R0 : null;

  const platNet = (f: PeriodFigures) => f.ventas.Plataformas - f.comisionesPlataforma - f.retencionesPlataforma;
  const contexto = {
    ingresoRealActual: R1,
    ingresoRealAnterior: R0,
    costoVentaActual: st.cur.costoVenta,
    costoVentaAnterior: st.prev.costoVenta,
    ticketActual: st.cur.ticketPromedio,
    ticketAnterior: st.prev.ticketPromedio,
    plataformasActual: share(st.cur, platNet(st.cur)),
    plataformasAnterior: share(st.prev, platNet(st.prev)),
    mayoreoActual: share(st.cur, st.cur.ventas.Mayoreo),
    mayoreoAnterior: share(st.prev, st.prev.ventas.Mayoreo),
  };

  if (actual == null || anterior == null) {
    return { actual, anterior, delta: null, drivers: [], contexto };
  }

  // Consumo por insumo (solo rubro Costo de venta, tipo Consumo).
  type Agg = { q1: number; c1: number; q0: number; c0: number; unidad: string };
  const byItem = new Map<string, Agg>();
  for (const c of st.consumption) {
    if (c.rubro !== "Costo de venta" || c.tipo !== "Consumo") continue;
    const a = byItem.get(c.insumo) ?? { q1: 0, c1: 0, q0: 0, c0: 0, unidad: c.unidad };
    if (c.periodo === "Actual") {
      a.q1 += c.cantidad;
      a.c1 += c.costo;
    } else {
      a.q0 += c.cantidad;
      a.c0 += c.costo;
    }
    byItem.set(c.insumo, a);
  }

  const drivers: FoodCostDriver[] = [];
  for (const [insumo, a] of Array.from(byItem.entries())) {
    const base = { label: insumo, costoActual: a.c1, costoAnterior: a.c0, unidad: a.unidad };
    if (a.q0 <= 0 || a.q1 <= 0) {
      // Insumo que solo aparece en uno de los dos periodos.
      const pts = a.c1 / R1 - a.c0 / R0;
      if (Math.abs(pts) > 1e-9) drivers.push({ ...base, kind: "nuevo", pts });
      continue;
    }
    const p1 = a.c1 / a.q1;
    const p0 = a.c0 / a.q0;
    const u1 = (a.q1 / R1) * 1000;
    const u0 = (a.q0 / R0) * 1000;
    const detail = { precioActual: p1, precioAnterior: p0, usoActual: u1, usoAnterior: u0 };

    let revisar: string | undefined;
    if (p1 < 0 || p0 < 0)
      revisar = "Costo negativo: hay un ajuste o movimiento de inventario mal capturado en este insumo.";
    else if (p0 === 0 && p1 > 0) revisar = "Antes estaba en $0: el cambio es porque ya tiene costo, no porque subiera.";
    else if (p1 === 0 && p0 > 0) revisar = "Ahora está en $0: falta su costo.";
    else if (p0 > 0 && (p1 / p0 >= PRICE_JUMP || p0 / p1 >= PRICE_JUMP))
      revisar = "El costo por unidad cambió mucho: revisa que la compra se haya capturado bien (paquete vs pieza).";

    const precio = ((p1 - p0) * a.q1) / R1;
    const uso = (p0 * (a.q1 / R1 - a.q0 / R0));
    if (Math.abs(precio) > 1e-9) drivers.push({ ...base, ...detail, kind: "precio", pts: precio, revisar });
    if (Math.abs(uso) > 1e-9) drivers.push({ ...base, ...detail, kind: "uso", pts: uso });
  }

  const merma = st.cur.costoMerma / R1 - st.prev.costoMerma / R0;
  if (Math.abs(merma) > 1e-9)
    drivers.push({
      kind: "merma",
      label: "Merma de inventario",
      pts: merma,
      costoActual: st.cur.costoMerma,
      costoAnterior: st.prev.costoMerma,
    });
  const manual = st.cur.costoManual / R1 - st.prev.costoManual / R0;
  if (Math.abs(manual) > 1e-9)
    drivers.push({
      kind: "manual",
      label: "Insumos capturados como gasto",
      pts: manual,
      costoActual: st.cur.costoManual,
      costoAnterior: st.prev.costoManual,
    });

  drivers.sort((x, y) => Math.abs(y.pts) - Math.abs(x.pts));
  return { actual, anterior, delta: actual - anterior, drivers, contexto };
}

/** Frase corta por causa, para la UI y para el agente. */
export function describeDriver(d: FoodCostDriver): string {
  const m = (v: number) =>
    `$${v.toLocaleString("es-MX", { minimumFractionDigits: v < 1 ? 3 : 2, maximumFractionDigits: v < 1 ? 3 : 2 })}`;
  const q = (v: number) => v.toLocaleString("es-MX", { maximumFractionDigits: 1 });
  const u = d.unidad ? `/${d.unidad}` : "";
  switch (d.kind) {
    case "precio":
      return `Costo por unidad ${m(d.precioAnterior ?? 0)}${u} → ${m(d.precioActual ?? 0)}${u}`;
    case "uso":
      return `Uso por cada $1,000 de ingreso: ${q(d.usoAnterior ?? 0)} → ${q(d.usoActual ?? 0)} ${d.unidad ?? ""}`.trim();
    case "nuevo":
      return d.costoAnterior === 0
        ? `No se usó el periodo anterior; ahora ${m(d.costoActual)}`
        : `Se usó el periodo anterior (${m(d.costoAnterior)}); ahora no`;
    case "merma":
    case "manual":
      return `${m(d.costoAnterior)} → ${m(d.costoActual)}`;
  }
}

export const DRIVER_LABEL: Record<DriverKind, string> = {
  precio: "Precio",
  uso: "Uso",
  nuevo: "Nuevo/dejó de usarse",
  merma: "Merma",
  manual: "Gasto directo",
};
