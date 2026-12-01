"use client";

import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { createClient } from "@/lib/supabase/client";
import { MonthRangeQuickButtons } from "@/components/date/MonthRangeQuickButtons";
import { businessYmd } from "@/lib/businessDay";
import { currentMonthRangeToToday } from "@/modules/expenses/lib/dateRange";

import {
  exportBestSellersExcel,
  exportGreetingReportExcel,
  exportHeatmapExcel,
  exportRevenueExpensesExcel,
  exportTransactionsReportExcel,
} from "./lib/exportReports";
import {
  buildDetailedSalesRows,
  buildOrdersExportRows,
  type DbItemExport,
  type DbOrderExport,
  type ProductExportMeta,
} from "./lib/formatOrdersForExport";
import {
  dayIndexMonSun,
  eachLocalDayInclusive,
  HEATMAP_HOURS,
  ordersCreatedAtBounds,
  WEEKDAY_LABELS_MON_FIRST,
} from "./lib/reportDates";
import IncomeStatementClient from "./IncomeStatementClient";
import WeeklyKpisPanel from "./WeeklyKpisPanel";
import CashflowClient from "@/modules/cashflow/CashflowClient";
import {
  Button,
  Card,
  KpiCard,
  Modal,
  IconCoins,
  IconPackage,
  IconPercent,
} from "@/components/ui";

type ExpenseRowDb = { date: string; amount: number | string };
type ProductMeta = ProductExportMeta;

const CHUNK = 400;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function isYmd(value: string): boolean {
  return YMD_RE.test(value);
}

async function fetchOrderItemsInChunks(
  supabase: ReturnType<typeof createClient>,
  orderIds: string[],
): Promise<DbItemExport[]> {
  const out: DbItemExport[] = [];
  for (let i = 0; i < orderIds.length; i += CHUNK) {
    const slice = orderIds.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from("order_items")
      .select(
        "order_id, product_id, size, quantity, unit_price, customizations, is_combo_component, half_flavors",
      )
      .in("order_id", slice);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as DbItemExport[]));
  }
  return out;
}

function fmtShortYmd(ymd: string): string {
  const [, m, d] = ymd.split("-");
  return `${d}/${m}`;
}

function rangeFileLabel(fromYmd: string, toYmd: string): string {
  return `${fromYmd}_a_${toYmd}`.replace(/[^\d\-_a-z]+/gi, "_");
}

class ReportsErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string | null }
> {
  state: { hasError: boolean; message: string | null } = {
    hasError: false,
    message: null,
  };

  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      message: error?.message ?? "Ocurrió un error al renderizar reportes.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.log("[ReportsDashboardClient] render error", { error, info });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="rounded-lg border border-red-900/60 bg-red-950/40 p-4 text-sm text-red-200">
          No se pudieron mostrar los reportes. Recarga la página e intenta de
          nuevo. {this.state.message ? `Detalle: ${this.state.message}` : ""}
        </div>
      );
    }
    return this.props.children;
  }
}

function ReportsDashboardClientContent() {
  const supabase = useMemo(() => createClient(), []);
  const today = useMemo(() => businessYmd(), []);
  const monthStart = useMemo(() => currentMonthRangeToToday().from, []);
  const [from, setFrom] = useState(() => currentMonthRangeToToday().from);
  const [to, setTo] = useState(() => currentMonthRangeToToday().to);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [orders, setOrders] = useState<DbOrderExport[]>([]);
  const [items, setItems] = useState<DbItemExport[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRowDb[]>([]);
  const [productMap, setProductMap] = useState<Map<string, ProductMeta>>(
    new Map(),
  );
  const [tableMap, setTableMap] = useState<Map<string, string>>(new Map());
  const [incomeOpen, setIncomeOpen] = useState(false);
  const [cashflowOpen, setCashflowOpen] = useState(false);

  const safeFrom = useMemo(() => (isYmd(from) ? from : monthStart), [from, monthStart]);
  const safeTo = useMemo(() => {
    if (!isYmd(to)) return today;
    return to > today ? today : to;
  }, [to, today]);

  const bounds = useMemo(
    () => ordersCreatedAtBounds(safeFrom, safeTo),
    [safeFrom, safeTo],
  );

  const load = useCallback(async () => {
    setLoadError(null);
    setLoading(true);
    try {
      const { startIso, endIso, fromYmd, toYmd } = bounds;

      const { data: orderRows, error: oErr } = await supabase
        .from("orders")
        .select(
          "id, created_at, customer_name, origin, platform, status, payment_method, discount, discount_reason, total, cash_amount, card_amount, tip, greeting_status, table_id, cancelled_reason",
        )
        .gte("created_at", startIso)
        .lte("created_at", endIso)
        .order("created_at", { ascending: true });

      if (oErr) throw new Error(oErr.message);

      const { data: tblRows, error: tErr } = await supabase
        .from("tables")
        .select("id, name");
      if (tErr) throw new Error(tErr.message);
      const tmap = new Map<string, string>(
        (tblRows ?? []).map((r) => [r.id as string, r.name as string]),
      );

      const ords = (orderRows ?? []) as DbOrderExport[];
      const ids = ords.map((o) => o.id);
      let itemRows: DbItemExport[] = [];
      if (ids.length > 0) {
        itemRows = await fetchOrderItemsInChunks(supabase, ids);
      }

      const { data: expRows, error: eErr } = await supabase
        .from("expenses")
        .select("date, amount")
        .gte("date", fromYmd)
        .lte("date", toYmd);

      if (eErr) throw new Error(eErr.message);

      const idSet = new Set<string>(itemRows.map((i) => i.product_id));
      for (const it of itemRows) {
        const hf = (it as { half_flavors?: unknown }).half_flavors;
        if (Array.isArray(hf) && hf.length === 2) {
          idSet.add(String(hf[0]));
          idSet.add(String(hf[1]));
        }
      }
      const productIds = Array.from(idSet);
      let pmap = new Map<string, ProductMeta>();
      if (productIds.length > 0) {
        const { data: prods, error: pErr } = await supabase
          .from("products")
          .select("id, name, category, is_combo")
          .in("id", productIds);
        if (pErr) throw new Error(pErr.message);
        pmap = new Map(
          (prods ?? []).map((p) => [
            p.id,
            {
              name: p.name,
              category: p.category,
              is_combo: p.is_combo === true,
            },
          ]),
        );
      }

      setOrders(ords);
      setItems(itemRows);
      setExpenses((expRows ?? []) as ExpenseRowDb[]);
      setProductMap(pmap);
      setTableMap(tmap);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Error al cargar datos.");
      setOrders([]);
      setItems([]);
      setExpenses([]);
      setProductMap(new Map());
      setTableMap(new Map());
    } finally {
      setLoading(false);
    }
  }, [supabase, bounds]);

  function onFromChange(raw: string) {
    const next = raw.trim();
    if (!isYmd(next)) {
      setFrom(monthStart);
      return;
    }
    setFrom(next);
  }

  function onToChange(raw: string) {
    const next = raw.trim();
    if (!isYmd(next)) {
      setTo(today);
      return;
    }
    setTo(next > today ? today : next);
  }

  useEffect(() => {
    void load();
  }, [load]);

  const cancelledSummary = useMemo(() => {
    const cancelled = orders.filter((o) => o.status === "cancelled");
    const total = cancelled.reduce((sum, o) => sum + Number(o.total), 0);
    return {
      count: cancelled.length,
      amount: Math.round(total * 100) / 100,
    };
  }, [orders]);

  const revenueOrders = useMemo(
    () => orders.filter((o) => o.status !== "cancelled"),
    [orders],
  );

  const revenueOrderIds = useMemo(
    () => new Set(revenueOrders.map((o) => o.id)),
    [revenueOrders],
  );

  const revenueItems = useMemo(
    () => items.filter((it) => revenueOrderIds.has(it.order_id)),
    [items, revenueOrderIds],
  );

  // Expansión de unidades reales: combos -> componentes ("promo"),
  // media pizza -> 0.5 a cada sabor ("media"), resto normal.
  const unitRows = useMemo(() => {
    type Via = "normal" | "promo" | "media";
    const out: { productId: string; qty: number; revenue: number; via: Via }[] =
      [];
    for (const it of revenueItems) {
      const meta = productMap.get(it.product_id);
      const isComboParent =
        meta?.is_combo === true && it.is_combo_component !== true;
      if (isComboParent) continue; // el combo no cuenta como producto vendido
      const hf = (it as { half_flavors?: unknown }).half_flavors;
      const isMedia = Array.isArray(hf) && hf.length === 2;
      const qty = Number(it.quantity) || 0;
      const rev = qty * Number(it.unit_price);
      if (isMedia) {
        out.push({ productId: String(hf[0]), qty: qty * 0.5, revenue: rev / 2, via: "media" });
        out.push({ productId: String(hf[1]), qty: qty * 0.5, revenue: rev / 2, via: "media" });
      } else {
        out.push({
          productId: it.product_id,
          qty,
          revenue: rev,
          via: it.is_combo_component === true ? "promo" : "normal",
        });
      }
    }
    return out;
  }, [revenueItems, productMap]);

  const bestSellers = useMemo(() => {
    const acc = new Map<
      string,
      { qty: number; revenue: number; normal: number; promo: number; media: number }
    >();
    for (const u of unitRows) {
      const cur =
        acc.get(u.productId) ??
        { qty: 0, revenue: 0, normal: 0, promo: 0, media: 0 };
      cur.qty += u.qty;
      cur.revenue += u.revenue;
      cur[u.via] += u.qty;
      acc.set(u.productId, cur);
    }
    return Array.from(acc.entries())
      .map(([productId, v]) => {
        const p = productMap.get(productId);
        return {
          productId,
          name: p?.name ?? "Producto",
          category: p?.category ?? "—",
          units: Math.round(v.qty * 100) / 100,
          revenue: Math.round(v.revenue * 100) / 100,
          normal: Math.round(v.normal * 100) / 100,
          promo: Math.round(v.promo * 100) / 100,
          media: Math.round(v.media * 100) / 100,
        };
      })
      .sort((a, b) => b.units - a.units);
  }, [unitRows, productMap]);

  // Desglose de pizzas por tipo (para ubicar promos y medias)
  const pizzaBreakdown = useMemo(() => {
    const isPizza = (cat?: string) => /pizza/i.test(cat ?? "");
    let normal = 0;
    let promo = 0;
    let medias = 0;
    for (const it of revenueItems) {
      const meta = productMap.get(it.product_id);
      const isComboParent =
        meta?.is_combo === true && it.is_combo_component !== true;
      if (isComboParent) continue;
      const hf = (it as { half_flavors?: unknown }).half_flavors;
      const isMedia = Array.isArray(hf) && hf.length === 2;
      const qty = Number(it.quantity) || 0;
      if (isMedia) {
        if (isPizza(meta?.category)) medias += qty;
      } else if (it.is_combo_component === true) {
        if (isPizza(meta?.category)) promo += qty;
      } else {
        if (isPizza(meta?.category)) normal += qty;
      }
    }
    return { normal, promo, medias, total: normal + promo + medias };
  }, [revenueItems, productMap]);

  const transactionReport = useMemo(() => {
    const revenueOrds = orders.filter((o) => o.status !== "cancelled");
    const revenueIds = new Set(revenueOrds.map((o) => o.id));
    const revenueItemsFull = items.filter((it) => revenueIds.has(it.order_id));
    return buildOrdersExportRows(
      revenueOrds,
      revenueItemsFull,
      productMap,
      tableMap,
    );
  }, [orders, items, productMap, tableMap]);

  const transactionLineItems = useMemo(() => {
    const revenueOrds = orders.filter((o) => o.status !== "cancelled");
    const revenueIds = new Set(revenueOrds.map((o) => o.id));
    const revenueItemsFull = items.filter((it) => revenueIds.has(it.order_id));
    return buildDetailedSalesRows(
      revenueOrds,
      revenueItemsFull,
      productMap,
      tableMap,
    );
  }, [orders, items, productMap, tableMap]);

  const salesByDay = useMemo(() => {
    const m = new Map<string, number>();
    for (const o of revenueOrders) {
      const key = businessYmd(o.created_at);
      const t = Number(o.total);
      m.set(key, (m.get(key) ?? 0) + t);
    }
    return m;
  }, [revenueOrders]);

  const expensesByDay = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of expenses) {
      const k = e.date.slice(0, 10);
      const a = Number(e.amount);
      m.set(k, (m.get(k) ?? 0) + a);
    }
    return m;
  }, [expenses]);

  const dailyPnL = useMemo(() => {
    const days = eachLocalDayInclusive(bounds.fromYmd, bounds.toYmd);
    return days.map((ymd) => {
      const ventas = Math.round((salesByDay.get(ymd) ?? 0) * 100) / 100;
      const gastos = Math.round((expensesByDay.get(ymd) ?? 0) * 100) / 100;
      const neto = Math.round((ventas - gastos) * 100) / 100;
      return {
        ymd,
        fecha: fmtShortYmd(ymd),
        ventas,
        gastos,
        neto,
      };
    });
  }, [bounds.fromYmd, bounds.toYmd, salesByDay, expensesByDay]);

  const chartData = useMemo(
    () =>
      dailyPnL.map((d) => ({
        fecha: d.fecha,
        ventas: d.ventas,
        gastos: d.gastos,
      })),
    [dailyPnL],
  );

  const totals = useMemo(() => {
    const ventas = revenueOrders.reduce((s, o) => s + Number(o.total), 0);
    const gastos = expenses.reduce((s, e) => s + Number(e.amount), 0);
    return {
      ventas: Math.round(ventas * 100) / 100,
      gastos: Math.round(gastos * 100) / 100,
      neto: Math.round((ventas - gastos) * 100) / 100,
    };
  }, [revenueOrders, expenses]);

  const tipStats = useMemo(() => {
    const paid = revenueOrders.filter((o) => o.payment_method != null);
    let totalTips = 0;
    let ordersWithTip = 0;
    let pctSum = 0;
    for (const o of paid) {
      const tip = Number(o.tip) || 0;
      const total = Number(o.total) || 0;
      const base = total - tip;
      totalTips += tip;
      if (tip > 0) {
        ordersWithTip += 1;
        if (base > 0) pctSum += (tip / base) * 100;
      }
    }
    const count = paid.length;
    const avgPct = ordersWithTip > 0 ? pctSum / ordersWithTip : 0;
    const pctWithTip = count > 0 ? (ordersWithTip / count) * 100 : 0;
    return {
      totalTips: Math.round(totalTips * 100) / 100,
      avgPct: Math.round(avgPct * 10) / 10,
      ordersWithTip,
      count,
      pctWithTip: Math.round(pctWithTip * 10) / 10,
    };
  }, [revenueOrders]);

  const greetingReport = useMemo(() => {
    const delivered = orders.filter((o) => o.status === "delivered");
    const groups = {
      given: delivered.filter((o) => o.greeting_status === "given"),
      not_given: delivered.filter((o) => o.greeting_status === "not_given"),
      unmarked: delivered.filter(
        (o) => o.greeting_status == null || o.greeting_status === "",
      ),
    };

    function summarize(
      label: string,
      list: DbOrderExport[],
    ) {
      const ids = new Set(list.map((o) => o.id));
      const sales = list.reduce((s, o) => s + Number(o.total), 0);
      const tipSum = list.reduce((s, o) => s + (Number(o.tip) || 0), 0);
      const n = list.length;
      const acc = new Map<string, { qty: number; revenue: number }>();
      for (const it of items) {
        if (!ids.has(it.order_id)) continue;
        if (it.is_combo_component === true) continue;
        const cur = acc.get(it.product_id) ?? { qty: 0, revenue: 0 };
        cur.qty += it.quantity;
        cur.revenue += it.quantity * Number(it.unit_price);
        acc.set(it.product_id, cur);
      }
      const topProducts = Array.from(acc.entries())
        .map(([pid, v]) => ({
          name: productMap.get(pid)?.name ?? "Producto",
          units: v.qty,
          revenue: Math.round(v.revenue * 100) / 100,
        }))
        .sort((a, b) => b.units - a.units)
        .slice(0, 5);
      return {
        label,
        orders: n,
        sales: Math.round(sales * 100) / 100,
        avgTicket: n > 0 ? Math.round((sales / n) * 100) / 100 : 0,
        avgTip: n > 0 ? Math.round((tipSum / n) * 100) / 100 : 0,
        topProducts,
      };
    }

    const given = summarize("Con saludo", groups.given);
    const notGiven = summarize("Sin saludo", groups.not_given);
    const unmarked = summarize("Sin marcar", groups.unmarked);
    const total = delivered.length;
    const unmarkedPct =
      total > 0 ? Math.round((unmarked.orders / total) * 1000) / 10 : 0;

    return { given, notGiven, unmarked, unmarkedPct, total };
  }, [orders, items, productMap]);

  const heatmapGrid = useMemo(() => {
    const grid: number[][] = HEATMAP_HOURS.map(() =>
      Array<number>(7).fill(0),
    );
    for (const o of revenueOrders) {
      const d = new Date(o.created_at);
      const h = d.getHours();
      if (h < 6 || h > 23) continue;
      const row = h - 6;
      const col = dayIndexMonSun(d);
      const rowData = grid[row];
      if (rowData) rowData[col] = (rowData[col] ?? 0) + 1;
    }
    return grid;
  }, [revenueOrders]);

  const heatmapMax = useMemo(
    () => Math.max(1, ...heatmapGrid.flat()),
    [heatmapGrid],
  );

  const fileTag = rangeFileLabel(bounds.fromYmd, bounds.toYmd);

  return (
    <div className="space-y-10">
      <WeeklyKpisPanel />

      <section className="rounded-2xl border border-line bg-surface p-5 shadow-card">
        <p className="text-xs font-bold uppercase tracking-wide text-muted2">
          Rango de fechas (todos los reportes)
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-4">
          <MonthRangeQuickButtons
            disabled={loading}
            onSelect={(range) => {
              setFrom(range.from);
              setTo(range.to > today ? today : range.to);
            }}
          />
          <div>
            <label className="mb-1 block text-xs text-muted2">Desde</label>
            <input
              type="date"
              value={safeFrom}
              onChange={(e) => onFromChange(e.target.value)}
              className="input-date-dark h-11 rounded-xl border border-line bg-surface3 px-3 text-rondaCream"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted2">Hasta</label>
            <input
              type="date"
              value={safeTo}
              max={today}
              onChange={(e) => onToChange(e.target.value)}
              className="input-date-dark h-11 rounded-xl border border-line bg-surface3 px-3 text-rondaCream"
            />
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="h-11 rounded-xl border border-line bg-surface2 px-4 text-sm font-semibold text-rondaCream hover:bg-surface3 disabled:opacity-50"
          >
            Actualizar
          </button>
          <Button onClick={() => setIncomeOpen(true)} disabled={loading}>
            Estado de resultados
          </Button>
          <Button variant="secondary" onClick={() => setCashflowOpen(true)}>
            Flujo de efectivo
          </Button>
        </div>
      </section>

      <Modal
        open={incomeOpen}
        onClose={() => setIncomeOpen(false)}
        title="Estado de resultados"
        className="max-h-[92vh] max-w-5xl overflow-y-auto"
      >
        <IncomeStatementClient range={{ from: bounds.fromYmd, to: bounds.toYmd }} />
      </Modal>

      <Modal
        open={cashflowOpen}
        onClose={() => setCashflowOpen(false)}
        title="Flujo de efectivo"
        className="max-h-[92vh] max-w-6xl overflow-y-auto"
      >
        {cashflowOpen ? <CashflowClient /> : null}
      </Modal>

      {loadError ? (
        <div className="rounded-lg border border-red-900/60 bg-red-950/40 p-3 text-sm text-red-200">
          {loadError}
        </div>
      ) : null}

      {loading ? (
        <p className="text-center text-muted2">Cargando reportes…</p>
      ) : null}

      {/* Pizzas por tipo */}
      <Card>
        <div className="mb-4">
          <h3 className="text-lg font-bold text-rondaCream">
            Pizzas vendidas por tipo
          </h3>
          <p className="mt-1 text-sm text-muted">
            Ubica las pizzas normales, en promo/combo y medias (mitad y mitad)
            del período.
          </p>
        </div>
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(170px,1fr))]">
          <KpiCard
            tone="brand"
            icon={<IconPackage size={20} />}
            label="Total pizzas"
            value={String(Math.round(pizzaBreakdown.total * 100) / 100)}
            sub="normales + promo + medias"
          />
          <KpiCard
            tone="teal"
            icon={<IconPackage size={20} />}
            label="Normales"
            value={String(Math.round(pizzaBreakdown.normal * 100) / 100)}
          />
          <KpiCard
            tone="warn"
            icon={<IconPackage size={20} />}
            label="En promo / combo"
            value={String(Math.round(pizzaBreakdown.promo * 100) / 100)}
          />
          <KpiCard
            tone="amber"
            icon={<IconPackage size={20} />}
            label="Medias (½ y ½)"
            value={String(Math.round(pizzaBreakdown.medias * 100) / 100)}
            sub="cada una = 1 pizza física"
          />
        </div>
      </Card>

      {/* 1. Best sellers */}
      <section className="rounded-2xl border border-line bg-surface p-5 shadow-card">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-lg font-bold text-rondaCream">
            Productos más vendidos
          </h3>
          <button
            type="button"
            disabled={bestSellers.length === 0}
            onClick={() =>
              exportBestSellersExcel(
                bestSellers.map((r) => ({
                  name: r.name,
                  category: r.category,
                  units: r.units,
                  revenue: r.revenue,
                })),
                fileTag,
              )
            }
            className="h-10 rounded-xl border border-line bg-surface2 px-4 text-sm font-semibold text-rondaCream hover:bg-surface3 disabled:opacity-40"
          >
            Exportar Excel
          </button>
        </div>
        <p className="mb-4 text-sm text-muted">
          Ranking por unidades vendidas en el período ({bounds.fromYmd} —{" "}
          {bounds.toYmd})
        </p>
        {bestSellers.length === 0 ? (
          <p className="text-sm text-muted">Sin ventas en este rango.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm text-rondaCream">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-muted2">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Producto</th>
                  <th className="px-3 py-2">Categoría</th>
                  <th className="px-3 py-2 text-right">Normal</th>
                  <th className="px-3 py-2 text-right">Promo</th>
                  <th className="px-3 py-2 text-right">Media</th>
                  <th className="px-3 py-2 text-right">Unidades</th>
                  <th className="px-3 py-2 text-right">Ingresos</th>
                </tr>
              </thead>
              <tbody>
                {bestSellers.map((r, i) => (
                  <tr
                    key={r.productId}
                    className="border-b border-line hover:bg-surface2"
                  >
                    <td className="px-3 py-2 text-muted2">{i + 1}</td>
                    <td className="px-3 py-2 font-medium text-rondaCream">
                      {r.name}
                    </td>
                    <td className="px-3 py-2 text-muted">{r.category}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted">
                      {r.normal || "—"}
                    </td>
                    <td
                      className="px-3 py-2 text-right tabular-nums"
                      style={{ color: r.promo ? "var(--warn)" : "var(--muted-2)" }}
                    >
                      {r.promo || "—"}
                    </td>
                    <td
                      className="px-3 py-2 text-right tabular-nums"
                      style={{ color: r.media ? "var(--amber)" : "var(--muted-2)" }}
                    >
                      {r.media || "—"}
                    </td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums text-rondaCream">
                      {r.units}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums text-rondaCream">
                      ${r.revenue.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Transactions */}
      <section className="rounded-2xl border border-line bg-surface p-5 shadow-card">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-lg font-bold text-rondaCream">
            Reporte por transacción
          </h3>
          <button
            type="button"
            disabled={transactionReport.summary.length === 0}
            onClick={() =>
              exportTransactionsReportExcel(
                transactionReport.summary,
                transactionReport.detail,
                fileTag,
              )
            }
            className="h-10 rounded-xl border border-line bg-surface2 px-4 text-sm font-semibold text-rondaCream hover:bg-surface3 disabled:opacity-40"
          >
            Exportar Excel
          </button>
        </div>
        <p className="mb-4 text-sm text-muted">
          Cada fila es una venta con fecha, productos y total. Abajo el detalle
          línea por línea para analizar qué se vendió en cada transacción (
          {bounds.fromYmd} — {bounds.toYmd}). Excluye órdenes canceladas.
        </p>

        {transactionReport.summary.length === 0 ? (
          <p className="text-sm text-muted">Sin transacciones en este rango.</p>
        ) : (
          <div className="space-y-8">
            <div className="overflow-x-auto">
              <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted2">
                Resumen por transacción ({transactionReport.summary.length})
              </p>
              <table className="w-full min-w-[720px] text-left text-sm text-rondaCream">
                <thead className="border-b border-line text-xs uppercase tracking-wide text-muted2">
                  <tr>
                    <th className="px-3 py-2">Fecha y hora</th>
                    <th className="px-3 py-2">Orden</th>
                    <th className="px-3 py-2">Origen</th>
                    <th className="px-3 py-2">Cliente / mesa</th>
                    <th className="px-3 py-2">Productos</th>
                    <th className="px-3 py-2">Pago</th>
                    <th className="px-3 py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {transactionReport.summary.map((row, i) => (
                    <tr
                      key={`${row["Número de orden"]}-${i}`}
                      className="border-b border-line align-top hover:bg-surface2"
                    >
                      <td className="whitespace-nowrap px-3 py-2 text-muted">
                        {row["Fecha y hora"]}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs text-muted">
                        {row["Número de orden"]}
                      </td>
                      <td className="px-3 py-2 text-muted">{row.Origen}</td>
                      <td className="px-3 py-2 text-muted">
                        {String(row["Nombre de la orden"] || row.Mesa || "—")}
                      </td>
                      <td className="max-w-xs px-3 py-2 text-rondaCream">
                        {row.Productos}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted">
                        {row["Método de pago"]}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums text-rondaCream">
                        ${Number(row.Total).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="overflow-x-auto">
              <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted2">
                Detalle por producto ({transactionLineItems.length} líneas)
              </p>
              <table className="w-full min-w-[860px] text-left text-sm text-rondaCream">
                <thead className="border-b border-line text-xs uppercase tracking-wide text-muted2">
                  <tr>
                    <th className="px-3 py-2">Orden</th>
                    <th className="px-3 py-2">Fecha</th>
                    <th className="px-3 py-2">Hora</th>
                    <th className="px-3 py-2">Producto</th>
                    <th className="px-3 py-2">Categoría</th>
                    <th className="px-3 py-2">Tamaño</th>
                    <th className="px-3 py-2 text-right">Cant.</th>
                    <th className="px-3 py-2 text-right">P. unit.</th>
                    <th className="px-3 py-2 text-right">Subtotal</th>
                    <th className="px-3 py-2">Personalizaciones</th>
                  </tr>
                </thead>
                <tbody>
                  {transactionLineItems.map((row, i) => (
                    <tr
                      key={`${row["# Orden"]}-${row.Producto}-${i}`}
                      className="border-b border-line align-top hover:bg-surface2"
                    >
                      <td className="px-3 py-2 font-mono text-xs text-muted">
                        {row["# Orden"]}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted">
                        {row.Fecha}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted">
                        {row.Hora}
                      </td>
                      <td className="px-3 py-2 font-medium text-rondaCream">
                        {row.Producto}
                      </td>
                      <td className="px-3 py-2 text-muted">{row.Categoría}</td>
                      <td className="px-3 py-2 text-muted">{row.Tamaño}</td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {row.Cantidad}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        ${Number(row["Precio unitario"]).toFixed(2)}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-rondaCream">
                        ${Number(row.Subtotal).toFixed(2)}
                      </td>
                      <td className="max-w-[200px] px-3 py-2 text-xs text-muted2">
                        {row.Personalizaciones || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Saludo */}
      <section className="rounded-2xl border border-line bg-surface p-5 shadow-card">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-lg font-bold text-rondaCream">Saludo</h3>
          <button
            type="button"
            onClick={() =>
              exportGreetingReportExcel(
                [
                  greetingReport.given,
                  greetingReport.notGiven,
                  greetingReport.unmarked,
                ],
                fileTag,
              )
            }
            className="h-10 rounded-xl border border-line bg-surface2 px-4 text-sm font-semibold text-rondaCream hover:bg-surface3"
          >
            Exportar Excel
          </button>
        </div>
        <p className="mb-4 text-sm text-muted">
          Comparación de órdenes entregadas con / sin saludo especial (
          {bounds.fromYmd} — {bounds.toYmd}).
        </p>
        {greetingReport.unmarkedPct > 40 ? (
          <div className="mb-4 rounded-lg border border-amber-800/50 bg-amber-950/30 px-4 py-3 text-sm text-amber-100">
            Atención: {greetingReport.unmarkedPct}% de órdenes están sin marcar.
            La comparación Con vs Sin saludo pierde validez.
          </div>
        ) : null}
        <div className="grid gap-4 lg:grid-cols-3">
          {[
            greetingReport.given,
            greetingReport.notGiven,
            greetingReport.unmarked,
          ].map((g) => (
            <div
              key={g.label}
              className="rounded-2xl border border-line bg-surface2 p-4"
            >
              <p className="text-xs font-bold uppercase tracking-wide text-muted2">
                {g.label}
              </p>
              <p className="mt-2 text-2xl font-black tabular-nums text-rondaCream">
                {g.orders}{" "}
                <span className="text-sm font-semibold text-muted2">
                  órdenes
                </span>
              </p>
              <dl className="mt-3 space-y-1 text-sm text-muted">
                <div className="flex justify-between">
                  <dt>Ventas</dt>
                  <dd className="tabular-nums text-rondaCream">
                    ${g.sales.toFixed(2)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Ticket promedio</dt>
                  <dd className="tabular-nums text-rondaCream">
                    ${g.avgTicket.toFixed(2)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Propina promedio</dt>
                  <dd className="tabular-nums text-rondaCream">
                    ${g.avgTip.toFixed(2)}
                  </dd>
                </div>
              </dl>
              <p className="mt-3 text-xs font-semibold uppercase text-muted2">
                Top productos
              </p>
              {g.topProducts.length === 0 ? (
                <p className="mt-1 text-xs text-muted2">Sin datos</p>
              ) : (
                <ul className="mt-1 space-y-1 text-xs text-muted">
                  {g.topProducts.map((p) => (
                    <li key={p.name} className="flex justify-between gap-2">
                      <span className="truncate">{p.name}</span>
                      <span className="shrink-0 tabular-nums text-muted2">
                        {p.units} u
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 3. Revenue vs expenses */}
      <section className="rounded-2xl border border-line bg-surface p-5 shadow-card">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-lg font-bold text-rondaCream">
            Ventas vs gastos
          </h3>
          <button
            type="button"
            onClick={() =>
              exportRevenueExpensesExcel(
                dailyPnL.map((d) => ({
                  fecha: d.ymd,
                  ventas: d.ventas,
                  gastos: d.gastos,
                  neto: d.neto,
                })),
                totals,
                fileTag,
              )
            }
            className="h-10 rounded-xl border border-line bg-surface2 px-4 text-sm font-semibold text-rondaCream hover:bg-surface3"
          >
            Exportar Excel
          </button>
        </div>
        <div className="mb-6 grid gap-4 sm:grid-cols-3">
          <KpiCard
            tone="amber"
            icon={<IconCoins size={20} />}
            label="Total propinas del período"
            value={`$${tipStats.totalTips.toFixed(2)}`}
          />
          <KpiCard
            tone="amber"
            icon={<IconPercent size={20} />}
            label="Propina promedio"
            value={`${tipStats.avgPct.toFixed(1)}%`}
          />
          <KpiCard
            tone="amber"
            icon={<IconCoins size={20} />}
            label="Órdenes con propina"
            value={`${tipStats.ordersWithTip} de ${tipStats.count}`}
            sub={`${tipStats.pctWithTip.toFixed(1)}% de las pagadas`}
          />
        </div>
        <div className="mb-6 grid gap-4 sm:grid-cols-3">
          <KpiCard
            tone="brand"
            icon={<IconCoins size={20} />}
            label="Ventas totales"
            value={`$${totals.ventas.toFixed(2)}`}
          />
          <KpiCard
            tone="teal"
            icon={<IconCoins size={20} />}
            label="Gastos totales"
            value={`$${totals.gastos.toFixed(2)}`}
          />
          <KpiCard
            tone={totals.neto >= 0 ? "ok" : "danger"}
            valueTone={totals.neto >= 0 ? "ok" : "danger"}
            icon={<IconCoins size={20} />}
            label="Utilidad neta"
            value={`$${totals.neto.toFixed(2)}`}
          />
        </div>
        <div className="mb-6 rounded-lg border border-amber-900/40 bg-amber-950/20 px-4 py-3 text-sm text-amber-100">
          {cancelledSummary.count === 0
            ? "0 órdenes canceladas en el período."
            : `${cancelledSummary.count} órdenes canceladas por $${cancelledSummary.amount.toFixed(2)} en el período.`}
        </div>
        <div className="h-[360px] w-full min-h-[280px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={chartData}
              margin={{ top: 8, right: 16, left: 8, bottom: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
              <XAxis dataKey="fecha" tick={{ fill: "#a1a1aa", fontSize: 11 }} />
              <YAxis tick={{ fill: "#a1a1aa", fontSize: 11 }} />
              <Tooltip
                contentStyle={{
                  background: "#18181b",
                  border: "1px solid #3f3f46",
                  borderRadius: "8px",
                }}
                labelStyle={{ color: "#e4e4e7" }}
                formatter={(value: unknown) => {
                  const n = Number(value);
                  const safe = Number.isFinite(n) ? n : 0;
                  return [`$${safe.toFixed(2)}`, ""];
                }}
              />
              <Legend
                wrapperStyle={{ paddingTop: 12 }}
                formatter={(value) =>
                  value === "ventas"
                    ? "Ventas ($)"
                    : value === "gastos"
                      ? "Gastos ($)"
                      : value
                }
              />
              <Bar dataKey="ventas" name="ventas" fill="var(--brand)" radius={[4, 4, 0, 0]} />
              <Bar dataKey="gastos" name="gastos" fill="var(--teal)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* 4. Peak hours */}
      <section className="rounded-2xl border border-line bg-surface p-5 shadow-card">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-lg font-bold text-rondaCream">
            Horas pico (pedidos por hora y día)
          </h3>
          <button
            type="button"
            onClick={() =>
              exportHeatmapExcel(
                heatmapGrid,
                fileTag,
                WEEKDAY_LABELS_MON_FIRST,
                HEATMAP_HOURS,
              )
            }
            className="h-10 rounded-xl border border-line bg-surface2 px-4 text-sm font-semibold text-rondaCream hover:bg-surface3"
          >
            Exportar Excel
          </button>
        </div>
        <p className="mb-4 text-sm text-muted">
          Cada celda cuenta pedidos creados entre 6:00 y 23:59 (hora local). Más
          oscuro = más pedidos. Máximo en período: {heatmapMax} pedidos/celda.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-center text-xs text-rondaCream">
            <thead>
              <tr>
                <th className="border border-line bg-surface2 px-2 py-2 text-muted2">
                  Hora
                </th>
                {WEEKDAY_LABELS_MON_FIRST.map((d) => (
                  <th
                    key={d}
                    className="border border-line bg-surface2 px-2 py-2 font-semibold text-muted"
                  >
                    {d}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {HEATMAP_HOURS.map((h, rowIdx) => (
                <tr key={h}>
                  <td className="border border-line bg-surface2 px-2 py-1.5 font-mono text-muted2">
                    {String(h).padStart(2, "0")}:00
                  </td>
                  {WEEKDAY_LABELS_MON_FIRST.map((_, colIdx) => {
                    const v = heatmapGrid[rowIdx]?.[colIdx] ?? 0;
                    const intensity = v / heatmapMax;
                    const bg = `rgba(224, 122, 68, ${0.08 + intensity * 0.85})`;
                    return (
                      <td
                        key={colIdx}
                        className="border border-line px-1 py-1.5 font-semibold tabular-nums"
                        style={{ backgroundColor: bg }}
                        title={`${v} pedidos`}
                      >
                        {v}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default function ReportsDashboardClient() {
  return (
    <ReportsErrorBoundary>
      <ReportsDashboardClientContent />
    </ReportsErrorBoundary>
  );
}
