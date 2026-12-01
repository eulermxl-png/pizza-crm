"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { createClient } from "@/lib/supabase/client";
import { MonthRangeQuickButtons } from "@/components/date/MonthRangeQuickButtons";
import { businessYmd } from "@/lib/businessDay";
import { currentMonthRangeToToday } from "@/modules/expenses/lib/dateRange";

import { exportDetailedSalesExcel, exportOrdersExcel } from "./lib/exportReports";
import {
  buildDetailedSalesRows,
  buildOrdersExportRows,
  type DbItemExport,
  type DbOrderExport,
  type ProductExportMeta,
} from "./lib/formatOrdersForExport";
import { ordersCreatedAtBounds } from "./lib/reportDates";

const CHUNK = 400;
const PAGE = 1000;

async function fetchOrdersInRange(
  supabase: ReturnType<typeof createClient>,
  startIso: string,
  endIso: string,
): Promise<DbOrderExport[]> {
  const out: DbOrderExport[] = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("orders")
      .select(
        "id, created_at, customer_name, origin, platform, status, payment_method, discount, discount_reason, total, cash_amount, card_amount, tip, greeting_status, table_id, cancelled_reason",
      )
      .gte("created_at", startIso)
      .lte("created_at", endIso)
      .order("created_at", { ascending: true })
      .range(offset, offset + PAGE - 1);

    if (error) throw new Error(error.message);
    const batch = (data ?? []) as DbOrderExport[];
    out.push(...batch);
    if (batch.length < PAGE) break;
    offset += PAGE;
  }
  return out;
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
        "order_id, product_id, size, quantity, unit_price, customizations, is_combo_component",
      )
      .in("order_id", slice);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as DbItemExport[]));
  }
  return out;
}

export default function OrdersExportClient() {
  const supabase = useMemo(() => createClient(), []);
  const today = useMemo(() => businessYmd(), []);
  const [from, setFrom] = useState(() => currentMonthRangeToToday().from);
  const [to, setTo] = useState(() => currentMonthRangeToToday().to);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [orders, setOrders] = useState<DbOrderExport[]>([]);
  const [items, setItems] = useState<DbItemExport[]>([]);
  const [productMap, setProductMap] = useState<Map<string, ProductExportMeta>>(
    new Map(),
  );
  const [tableMap, setTableMap] = useState<Map<string, string>>(new Map());

  const bounds = useMemo(() => ordersCreatedAtBounds(from, to), [from, to]);

  const load = useCallback(async () => {
    setLoadError(null);
    setLoading(true);
    try {
      const { startIso, endIso } = bounds;

      const { data: tblRows, error: tErr } = await supabase
        .from("tables")
        .select("id, name");
      if (tErr) throw new Error(tErr.message);
      const tmap = new Map<string, string>(
        (tblRows ?? []).map((r) => [r.id as string, r.name as string]),
      );
      setTableMap(tmap);

      const ords = await fetchOrdersInRange(supabase, startIso, endIso);
      const ids = ords.map((o) => o.id);
      let itemRows: DbItemExport[] = [];
      if (ids.length > 0) {
        itemRows = await fetchOrderItemsInChunks(supabase, ids);
      }

      const productIds = Array.from(new Set(itemRows.map((i) => i.product_id)));
      let pmap = new Map<string, ProductExportMeta>();
      if (productIds.length > 0) {
        const { data: prods, error: pErr } = await supabase
          .from("products")
          .select("id, name, category, is_combo")
          .in("id", productIds);
        if (pErr) throw new Error(pErr.message);
        pmap = new Map(
          (prods ?? []).map((p) => [
            p.id as string,
            {
              name: p.name as string,
              category: (p.category as string) ?? "—",
              is_combo: p.is_combo === true,
            },
          ]),
        );
      }

      setOrders(ords);
      setItems(itemRows);
      setProductMap(pmap);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Error al cargar datos.");
      setOrders([]);
      setItems([]);
      setProductMap(new Map());
    } finally {
      setLoading(false);
    }
  }, [supabase, bounds]);

  useEffect(() => {
    void load();
  }, [load]);

  function handleExportExcel() {
    const { summary, detail } = buildOrdersExportRows(
      orders,
      items,
      productMap,
      tableMap,
    );
    exportOrdersExcel(summary, detail, bounds.fromYmd, bounds.toYmd);
  }

  function handleExportDetailedSales() {
    const rows = buildDetailedSalesRows(orders, items, productMap, tableMap);
    exportDetailedSalesExcel(rows, bounds.fromYmd, bounds.toYmd);
  }

  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-line bg-surface p-5 shadow-card">
        <h3 className="text-lg font-bold text-rondaCream">Exportar órdenes</h3>
        <p className="mt-2 text-sm text-muted">
          Descarga un Excel con el resumen por orden y una hoja de detalle por
          ítem. Usa el mismo rango de fechas que en reportes.
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-4">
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
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="input-date-dark h-11 rounded-xl border border-line bg-surface3 px-3 text-rondaCream"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted2">Hasta</label>
            <input
              type="date"
              value={to}
              max={today}
              onChange={(e) => setTo(e.target.value)}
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
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={loading || orders.length === 0}
            className="h-11 rounded-xl bg-brand px-4 text-sm font-semibold text-[#241a12] hover:bg-brandHover disabled:opacity-40"
          >
            Exportar a Excel
          </button>
          <button
            type="button"
            onClick={handleExportDetailedSales}
            disabled={loading || orders.length === 0}
            className="h-11 rounded-xl bg-brand px-4 text-sm font-semibold text-[#241a12] hover:bg-brandHover disabled:opacity-40"
          >
            Exportar ventas detalladas
          </button>
        </div>
        <p className="mt-3 text-xs text-muted2">
          Archivo:{" "}
          <span className="font-mono text-muted">
            ordenes_{bounds.fromYmd}_a_{bounds.toYmd}.xlsx
          </span>
        </p>
      </section>

      {loadError ? (
        <div className="rounded-lg border border-red-900/60 bg-red-950/40 p-3 text-sm text-red-200">
          {loadError}
        </div>
      ) : null}

      {loading ? (
        <p className="text-center text-muted2">Cargando órdenes…</p>
      ) : (
        <p className="text-sm text-muted">
          {orders.length === 0
            ? "No hay órdenes en este rango."
            : `${orders.length} orden${orders.length === 1 ? "" : "es"} listas para exportar (${items.length} líneas).`}
        </p>
      )}
    </div>
  );
}
