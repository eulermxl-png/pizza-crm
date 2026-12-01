"use client";

import { useState } from "react";

import { Button, Card } from "@/components/ui";

import {
  DRIVER_LABEL,
  describeDriver,
  type FoodCostBreakdown,
} from "./lib/foodCostDrivers";

const TOP = 8;
const pts = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v * 100).toFixed(1)} pts`;
const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
const money = (v: number) => `$${v.toLocaleString("es-MX", { maximumFractionDigits: 0 })}`;

/** Lo que se manda al agente: solo cifras ya calculadas. */
function payload(b: FoodCostBreakdown, periodo: string) {
  return {
    periodo,
    foodCostActual: b.actual,
    foodCostAnterior: b.anterior,
    cambioPts: b.delta,
    contexto: b.contexto,
    causas: b.drivers.slice(0, 15).map((d) => ({
      tipo: d.kind,
      concepto: d.label,
      pts: d.pts,
      detalle: describeDriver(d),
      costoActual: d.costoActual,
      costoAnterior: d.costoAnterior,
      revisar: d.revisar ?? null,
    })),
  };
}

export default function FoodCostDriversPanel({
  data,
  periodo,
  onClose,
}: {
  data: FoodCostBreakdown;
  /** Texto del periodo comparado, para el agente. */
  periodo: string;
  onClose: () => void;
}) {
  const [all, setAll] = useState(false);
  const [ai, setAi] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const list = all ? data.drivers : data.drivers.slice(0, TOP);
  const rest = data.drivers.slice(TOP).reduce((s, d) => s + d.pts, 0);
  const max = Math.max(...data.drivers.map((d) => Math.abs(d.pts)), 1e-9);
  const ctx = data.contexto;

  async function explain() {
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await fetch("/api/v1/ai/foodcost-comment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resumen: payload(data, periodo) }),
      });
      const json = (await res.json()) as { comentario?: string; error?: string };
      if (!res.ok || !json.comentario) throw new Error(json.error ?? "No se pudo generar la explicación.");
      setAi(json.comentario);
    } catch (e) {
      setAiError(e instanceof Error ? e.message : "No se pudo generar la explicación.");
    } finally {
      setAiLoading(false);
    }
  }

  return (
    <Card className="mt-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted2">¿Por qué cambió el food cost?</p>
          <p className="mt-1 text-lg font-bold text-rondaCream">
            {pct(data.anterior)} → {pct(data.actual)}{" "}
            {data.delta != null ? (
              <span style={{ color: data.delta > 0 ? "var(--danger)" : "var(--ok)" }}>({pts(data.delta)})</span>
            ) : null}
          </p>
          <p className="text-xs text-muted2">
            Cada renglón dice cuántos puntos subió (+) o bajó (−) el food cost por esa causa. La suma da el cambio total.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" disabled={aiLoading || data.delta == null} onClick={() => void explain()}>
            {aiLoading ? "Analizando…" : ai ? "Volver a explicar" : "Explicar con IA"}
          </Button>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cerrar
          </Button>
        </div>
      </div>

      {data.delta == null ? (
        <p className="text-sm text-muted">No hay ventas en alguno de los dos periodos: no se puede comparar.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted2">
                  <th className="py-2 pr-3 font-semibold">Causa</th>
                  <th className="py-2 pr-3 font-semibold">Detalle</th>
                  <th className="w-40 py-2 text-right font-semibold">Efecto</th>
                </tr>
              </thead>
              <tbody>
                {list.map((d, i) => (
                  <tr key={`${d.kind}|${d.label}|${i}`} className="border-b border-line/60 align-top">
                    <td className="py-2 pr-3">
                      <p className="font-semibold text-rondaCream">{d.label}</p>
                      <p className="text-xs text-muted2">{DRIVER_LABEL[d.kind]}</p>
                    </td>
                    <td className="py-2 pr-3 text-muted">
                      <p>{describeDriver(d)}</p>
                      {d.revisar ? (
                        <p className="mt-0.5 text-xs" style={{ color: "var(--warn)" }}>
                          ⚠ {d.revisar}
                        </p>
                      ) : null}
                    </td>
                    <td className="py-2 text-right">
                      <p
                        className="nums font-bold"
                        style={{ color: d.pts > 0 ? "var(--danger)" : "var(--ok)" }}
                      >
                        {pts(d.pts)}
                      </p>
                      <div className="ml-auto mt-1 h-1.5 w-full rounded bg-surface3">
                        <div
                          className="h-1.5 rounded"
                          style={{
                            width: `${(Math.abs(d.pts) / max) * 100}%`,
                            background: d.pts > 0 ? "var(--danger)" : "var(--ok)",
                            marginLeft: "auto",
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
                {!all && data.drivers.length > TOP ? (
                  <tr className="border-b border-line/60">
                    <td className="py-2 pr-3 text-muted" colSpan={2}>
                      Otros {data.drivers.length - TOP} renglones{" "}
                      <button type="button" className="ml-1 underline" onClick={() => setAll(true)}>
                        ver todos
                      </button>
                    </td>
                    <td className="nums py-2 text-right text-muted">{pts(rest)}</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <div className="grid gap-3 text-xs text-muted sm:grid-cols-3">
            <div className="rounded-xl border border-line bg-surface2 p-3">
              <p className="text-muted2">Ingreso real</p>
              <p className="nums mt-1 text-sm font-bold text-rondaCream">
                {money(ctx.ingresoRealAnterior)} → {money(ctx.ingresoRealActual)}
              </p>
            </div>
            <div className="rounded-xl border border-line bg-surface2 p-3">
              <p className="text-muted2">Ticket promedio</p>
              <p className="nums mt-1 text-sm font-bold text-rondaCream">
                {money(ctx.ticketAnterior)} → {money(ctx.ticketActual)}
              </p>
            </div>
            <div className="rounded-xl border border-line bg-surface2 p-3">
              <p className="text-muted2">Plataformas · Mayoreo (% del ingreso)</p>
              <p className="nums mt-1 text-sm font-bold text-rondaCream">
                {pct(ctx.plataformasAnterior)} → {pct(ctx.plataformasActual)} · {pct(ctx.mayoreoAnterior)} →{" "}
                {pct(ctx.mayoreoActual)}
              </p>
            </div>
          </div>

          <p className="text-xs text-muted2">
            <strong>Precio</strong>: cambió lo que nos cuesta cada unidad del insumo (compras más caras o mal
            capturadas). <strong>Uso</strong>: se usó más o menos insumo por cada peso que entra; puede ser por
            porciones, por vender más de un producto que lleva más de ese insumo, por descuentos, por más pedidos
            de plataforma (dejan menos ingreso) o por ventas que no se registraron.
          </p>
        </>
      )}

      {aiError ? <p className="text-sm" style={{ color: "var(--danger)" }}>{aiError}</p> : null}
      {ai ? (
        <section className="rounded-xl border border-line bg-surface2 p-4">
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted2">
            Explicación (generada por IA a partir de esta tabla)
          </p>
          <div className="space-y-2 text-sm leading-relaxed text-rondaCream">
            {ai.split(/\n+/).filter(Boolean).map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </div>
        </section>
      ) : null}
    </Card>
  );
}
