"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { createClient } from "@/lib/supabase/client";
import { Button, Card } from "@/components/ui";
import { toLocalYmd } from "@/modules/expenses/lib/dateRange";

type Platform = "uber" | "didi";

type Row = {
  platform: Platform;
  commission_pct: number | string;
  withholding_pct: number | string;
  notes: string | null;
  updated_at: string;
};

type Draft = { commission: string; withholding: string; notes: string };

const LABEL: Record<Platform, string> = { uber: "Uber", didi: "DiDi" };
const EXAMPLE = 295;

const inputCls =
  "h-11 w-full rounded-lg border border-line bg-surface2 px-3 text-sm text-rondaCream outline-none focus:border-rondaAccent";

const money = (v: number) => v.toLocaleString("es-MX", { style: "currency", currency: "MXN" });
const toNum = (v: string) => {
  const n = Number(v.replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};

function firstOfMonth(): string {
  const d = new Date();
  return toLocalYmd(new Date(d.getFullYear(), d.getMonth(), 1));
}

export default function PlatformFeesManager() {
  const supabase = useMemo(() => createClient(), []);
  const [rows, setRows] = useState<Row[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<Platform | null>(null);
  const [msg, setMsg] = useState<{ platform: Platform; text: string; error?: boolean } | null>(null);
  const [recalcFrom, setRecalcFrom] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("platform_settings")
      .select("platform, commission_pct, withholding_pct, notes, updated_at")
      .order("platform", { ascending: false });
    if (error) {
      setMsg({ platform: "uber", text: error.message, error: true });
      setLoading(false);
      return;
    }
    const list = (data ?? []) as Row[];
    setRows(list);
    setDrafts(
      Object.fromEntries(
        list.map((r) => [
          r.platform,
          {
            commission: String(Number(r.commission_pct)),
            withholding: String(Number(r.withholding_pct)),
            notes: r.notes ?? "",
          },
        ]),
      ),
    );
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    void load();
  }, [load]);

  function setDraft(p: Platform, patch: Partial<Draft>) {
    setDrafts((d) => ({ ...d, [p]: { ...d[p], ...patch } }));
  }

  async function save(p: Platform) {
    const d = drafts[p];
    const c = toNum(d.commission);
    const w = toNum(d.withholding);
    if (!(c >= 0 && c <= 100) || !(w >= 0 && w <= 100)) {
      setMsg({ platform: p, text: "Los porcentajes deben estar entre 0 y 100.", error: true });
      return;
    }
    setSaving(p);
    setMsg(null);
    const { error } = await supabase
      .from("platform_settings")
      .update({
        commission_pct: c,
        withholding_pct: w,
        notes: d.notes.trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq("platform", p);
    setSaving(null);
    if (error) {
      setMsg({ platform: p, text: error.message, error: true });
      return;
    }
    setMsg({ platform: p, text: "Guardado. Aplica a los pedidos nuevos." });
    void load();
  }

  async function recalc(p: Platform) {
    const from = recalcFrom[p] || firstOfMonth();
    if (
      !window.confirm(
        `¿Recalcular comisión y retención de todos los pedidos de ${LABEL[p]} desde el ${from} con los % guardados?`,
      )
    )
      return;
    setSaving(p);
    setMsg(null);
    const { data, error } = await supabase.rpc("recalc_platform_fees", {
      p_platform: p,
      p_from: from,
    });
    setSaving(null);
    if (error) {
      setMsg({ platform: p, text: error.message, error: true });
      return;
    }
    setMsg({ platform: p, text: `${Number(data) || 0} pedidos recalculados.` });
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-bold text-rondaCream">Comisiones y retenciones de plataformas</h3>
        <p className="mt-1 text-sm text-muted">
          Porcentajes sobre el total de cada pedido de Uber/DiDi. Cada pedido guarda lo que le tocó al
          registrarse, así los reportes muestran el ingreso real sin esperar el reporte de la plataforma. Si
          cambias un %, aplica a los pedidos nuevos; usa “Recalcular” solo si quieres corregir pedidos pasados.
        </p>
      </div>

      {loading ? <p className="text-muted">Cargando…</p> : null}

      <div className="grid gap-6 lg:grid-cols-2">
        {rows.map((r) => {
          const d = drafts[r.platform];
          if (!d) return null;
          const c = toNum(d.commission) || 0;
          const w = toNum(d.withholding) || 0;
          const com = (EXAMPLE * c) / 100;
          const ret = (EXAMPLE * w) / 100;
          const m = msg?.platform === r.platform ? msg : null;
          return (
            <Card key={r.platform} className="space-y-4">
              <div className="flex items-baseline justify-between gap-3">
                <h4 className="text-xl font-bold text-rondaCream">{LABEL[r.platform]}</h4>
                <p className="text-xs text-muted2">
                  Actualizado {new Date(r.updated_at).toLocaleDateString("es-MX", { dateStyle: "medium" })}
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-muted2">Comisión % (con IVA)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    inputMode="decimal"
                    value={d.commission}
                    onChange={(e) => setDraft(r.platform, { commission: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-muted2">Retención ISR/IVA %</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    inputMode="decimal"
                    value={d.withholding}
                    onChange={(e) => setDraft(r.platform, { withholding: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs text-muted2">Notas</label>
                  <input
                    type="text"
                    value={d.notes}
                    onChange={(e) => setDraft(r.platform, { notes: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-line bg-surface2 p-3 text-sm">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted2">
                  Ejemplo: pedido de {money(EXAMPLE)}
                </p>
                <p className="nums text-muted">
                  − {money(com)} comisión · − {money(ret)} retención
                </p>
                <p className="nums mt-1 font-bold text-rondaCream">
                  Ingreso real {money(EXAMPLE - com - ret)} ({(100 - c - w).toFixed(1)}%)
                </p>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <Button disabled={saving === r.platform} onClick={() => void save(r.platform)}>
                  {saving === r.platform ? "Guardando…" : "Guardar"}
                </Button>
                <div className="ml-auto flex items-end gap-2">
                  <div>
                    <label className="mb-1 block text-xs text-muted2">Recalcular desde</label>
                    <input
                      type="date"
                      value={recalcFrom[r.platform] ?? firstOfMonth()}
                      onChange={(e) => setRecalcFrom((x) => ({ ...x, [r.platform]: e.target.value }))}
                      className={`input-date-dark ${inputCls}`}
                    />
                  </div>
                  <Button
                    variant="secondary"
                    disabled={saving === r.platform}
                    onClick={() => void recalc(r.platform)}
                  >
                    Recalcular
                  </Button>
                </div>
              </div>

              {m ? (
                <p className="text-sm" style={{ color: m.error ? "var(--danger)" : "var(--ok)" }}>
                  {m.text}
                </p>
              ) : null}
            </Card>
          );
        })}
      </div>

      <p className="text-xs text-muted2">
        Valores iniciales tomados de los resúmenes de Uber (ago–oct 2026): tasa de servicio 34.8% (30% + IVA) y
        retención 9.05% (IVA 8% + ISR 2.5% sobre la base sin IVA). DiDi: comisión 30%; la retención se supuso
        igual a Uber, confírmala con un estado de cuenta de DiDi. Los pedidos viejos sin plataforma usan las tasas
        de Uber.
      </p>
    </div>
  );
}
