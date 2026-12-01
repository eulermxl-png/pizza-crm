import InventoryReportClient from "@/modules/inventory-report/InventoryReportClient";

export const dynamic = "force-dynamic";

export default function MonitorInventoryPage() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-rondaCream">Inventario</h2>
        <p className="mt-1.5 max-w-3xl text-sm text-muted">
          Revisa la existencia, copia la lista de compra y corrige lo que no
          cuadre con el conteo físico. Cada corrección queda registrada.
        </p>
      </div>
      <InventoryReportClient />
    </div>
  );
}
