-- 0068 · Día operativo de 5:00 am a 4:59 am (America/Tijuana)
-- Lo que pasa entre 00:00 y 04:59 cuenta para la noche anterior: corte, reportes,
-- vistas de Looker y flujo de efectivo. Además se guarda la hora real del cobro.
-- Idempotente: se puede correr de nuevo sin efectos.

-- 1) Fecha operativa de un instante
create or replace function public.business_date(p_ts timestamptz)
returns date
language sql
immutable
as $$
  select ((p_ts at time zone 'America/Tijuana') - interval '5 hours')::date
$$;

grant execute on function public.business_date(timestamptz) to authenticated;

-- 2) Hora real del cobro (auditoría: cuándo entró el dinero)
alter table public.orders add column if not exists paid_at timestamptz;

create or replace function public.orders_set_paid_at()
returns trigger
language plpgsql
as $$
begin
  if new.payment_method is not null and new.paid_at is null then
    if tg_op = 'INSERT' or old.payment_method is null then
      new.paid_at := now();
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_orders_set_paid_at on public.orders;
create trigger trg_orders_set_paid_at
  before insert or update of payment_method on public.orders
  for each row execute function public.orders_set_paid_at();

-- Pedidos anteriores: no se sabe la hora de cobro, se usa la de captura.
update public.orders
   set paid_at = created_at
 where paid_at is null and payment_method is not null;

-- 3) Vistas de Looker: `fecha` y `dia_semana` pasan a día operativo.
--    `fecha_hora` y `hora` siguen siendo la hora real.
create or replace view public.v_ventas as
 SELECT oi.id AS item_id,
    o.id AS orden_id,
    (o.created_at AT TIME ZONE 'America/Tijuana'::text) AS fecha_hora,
    public.business_date(o.created_at) AS fecha,
    (EXTRACT(hour FROM (o.created_at AT TIME ZONE 'America/Tijuana'::text)))::integer AS hora,
        CASE EXTRACT(dow FROM public.business_date(o.created_at))
            WHEN 0 THEN 'Domingo'::text
            WHEN 1 THEN 'Lunes'::text
            WHEN 2 THEN 'Martes'::text
            WHEN 3 THEN 'Miércoles'::text
            WHEN 4 THEN 'Jueves'::text
            WHEN 5 THEN 'Viernes'::text
            WHEN 6 THEN 'Sábado'::text
            ELSE NULL::text
        END AS dia_semana,
        CASE o.origin
            WHEN 'walk_in'::text THEN 'Mostrador'::text
            WHEN 'phone'::text THEN 'Teléfono'::text
            WHEN 'delivery_app'::text THEN
            CASE o.platform
                WHEN 'uber'::text THEN 'Uber'::text
                WHEN 'didi'::text THEN 'DiDi'::text
                ELSE 'DIDI/Uber'::text
            END
            WHEN 'goat'::text THEN 'Goat'::text
            WHEN 'padel'::text THEN 'Padel'::text
            ELSE o.origin
        END AS origen,
    p.name AS producto,
    p.category AS categoria,
    oi.size AS tamano,
    oi.quantity AS cantidad,
    oi.unit_price AS precio_unitario,
    ((oi.quantity)::numeric * oi.unit_price) AS subtotal,
        CASE
            WHEN (o.origin = 'delivery_app'::text) THEN COALESCE(o.platform, 'sin especificar'::text)
            ELSE NULL::text
        END AS plataforma
   FROM ((orders o
     JOIN order_items oi ON ((oi.order_id = o.id)))
     JOIN products p ON ((p.id = oi.product_id)))
  WHERE ((o.status = 'delivered'::text) AND (oi.is_combo_component = false));

create or replace view public.v_ordenes as
 SELECT o.id AS orden_id,
    (o.created_at AT TIME ZONE 'America/Tijuana'::text) AS fecha_hora,
    public.business_date(o.created_at) AS fecha,
    (EXTRACT(hour FROM (o.created_at AT TIME ZONE 'America/Tijuana'::text)))::integer AS hora,
        CASE EXTRACT(dow FROM public.business_date(o.created_at))
            WHEN 0 THEN 'Domingo'::text
            WHEN 1 THEN 'Lunes'::text
            WHEN 2 THEN 'Martes'::text
            WHEN 3 THEN 'Miércoles'::text
            WHEN 4 THEN 'Jueves'::text
            WHEN 5 THEN 'Viernes'::text
            WHEN 6 THEN 'Sábado'::text
            ELSE NULL::text
        END AS dia_semana,
        CASE o.origin
            WHEN 'walk_in'::text THEN 'Mostrador'::text
            WHEN 'phone'::text THEN 'Teléfono'::text
            WHEN 'delivery_app'::text THEN
            CASE o.platform
                WHEN 'uber'::text THEN 'Uber'::text
                WHEN 'didi'::text THEN 'DiDi'::text
                ELSE 'DIDI/Uber'::text
            END
            WHEN 'goat'::text THEN 'Goat'::text
            WHEN 'padel'::text THEN 'Padel'::text
            ELSE o.origin
        END AS origen,
        CASE o.payment_method
            WHEN 'cash'::text THEN 'Efectivo'::text
            WHEN 'card'::text THEN 'Tarjeta'::text
            WHEN 'mixed'::text THEN 'Mixto'::text
            WHEN 'platform'::text THEN 'Plataforma'::text
            ELSE COALESCE(o.payment_method, 'Sin registrar'::text)
        END AS metodo_pago,
    o.total,
    COALESCE(o.cash_amount, (0)::numeric) AS efectivo,
    COALESCE(o.card_amount, (0)::numeric) AS tarjeta,
    COALESCE(o.tip, (0)::numeric) AS propina,
    COALESCE(o.discount, (0)::numeric) AS descuento,
    t.name AS mesa,
    o.customer_name AS cliente,
        CASE
            WHEN (o.origin = 'delivery_app'::text) THEN COALESCE(o.platform, 'sin especificar'::text)
            ELSE NULL::text
        END AS plataforma,
    o.platform_commission AS comision_plataforma,
    o.platform_withholding AS retencion_plataforma,
    (((o.total - COALESCE(o.tip, (0)::numeric)) - o.platform_commission) - o.platform_withholding) AS ingreso_real
   FROM (orders o
     LEFT JOIN tables t ON ((t.id = o.table_id)))
  WHERE (o.status = 'delivered'::text);

create or replace view public.v_resumen_diario as
 WITH ventas AS (
         SELECT public.business_date(orders.created_at) AS fecha,
            count(*) AS ordenes,
            sum(orders.total) AS ventas,
            sum(COALESCE(orders.tip, (0)::numeric)) AS propinas,
            sum(
                CASE
                    WHEN (orders.payment_method = 'platform'::text) THEN orders.total
                    ELSE (0)::numeric
                END) AS ventas_plataforma,
            sum(orders.platform_commission) AS comisiones_plataforma,
            sum(orders.platform_withholding) AS retenciones_plataforma
           FROM orders
          WHERE (orders.status = 'delivered'::text)
          GROUP BY (public.business_date(orders.created_at))
        ), gastos AS (
         SELECT expenses.date AS fecha,
            sum(expenses.amount) AS gastos
           FROM expenses
          GROUP BY expenses.date
        )
 SELECT COALESCE(v.fecha, g.fecha) AS fecha,
        CASE EXTRACT(dow FROM COALESCE(v.fecha, g.fecha))
            WHEN 0 THEN 'Domingo'::text
            WHEN 1 THEN 'Lunes'::text
            WHEN 2 THEN 'Martes'::text
            WHEN 3 THEN 'Miércoles'::text
            WHEN 4 THEN 'Jueves'::text
            WHEN 5 THEN 'Viernes'::text
            WHEN 6 THEN 'Sábado'::text
            ELSE NULL::text
        END AS dia_semana,
    COALESCE(v.ordenes, (0)::bigint) AS ordenes,
    COALESCE(v.ventas, (0)::numeric) AS ventas,
    COALESCE(v.propinas, (0)::numeric) AS propinas,
    COALESCE(g.gastos, (0)::numeric) AS gastos,
    (COALESCE(v.ventas, (0)::numeric) - COALESCE(g.gastos, (0)::numeric)) AS utilidad,
    COALESCE(v.ventas_plataforma, (0)::numeric) AS ventas_plataforma,
    COALESCE(v.comisiones_plataforma, (0)::numeric) AS comisiones_plataforma,
    COALESCE(v.retenciones_plataforma, (0)::numeric) AS retenciones_plataforma
   FROM (ventas v
     FULL JOIN gastos g ON ((g.fecha = v.fecha)));

-- 4) Flujo de efectivo semanal por día operativo
create or replace function public.cashflow_weekly(p_from date, p_to date)
 returns table(week date, direction text, concept text, amount numeric)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
begin
  if not public.is_owner_or_monitor() then
    raise exception 'No autorizado';
  end if;

  return query
  with o as (
    select date_trunc('week', public.business_date(created_at))::date w,
           coalesce(cash_amount, 0) cash, coalesce(card_amount, 0) card,
           case when payment_method = 'platform' then coalesce(total, 0) else 0 end plat,
           coalesce(platform_commission, 0) pcom,
           coalesce(platform_withholding, 0) pret,
           coalesce(tip, 0) tip
      from public.orders
     where status = 'delivered'
       and public.business_date(created_at) between p_from and p_to
  ),
  e as (
    select date_trunc('week', x.date)::date w,
           case when exists (select 1 from public.inventory_purchases p where p.expense_id = x.id)
                then 'Compras de insumos'
                when x.category in ('Costo de venta', 'Insumos') then 'Insumos (gasto directo)'
                else coalesce(nullif(trim(x.category), ''), 'Otros') end c,
           x.amount a
      from public.expenses x
     where x.date between p_from and p_to
  ),
  wp as (
    select date_trunc('week', paid_at::date)::date w, amount a
      from public.wholesale_payments
     where paid_at::date between p_from and p_to
  )
  select w, 'in'::text, 'Efectivo'::text, sum(cash)::numeric from o group by w having sum(cash) <> 0
  union all select w, 'in'::text, 'Tarjeta (terminal)'::text, sum(card)::numeric from o group by w having sum(card) <> 0
  union all select w, 'in'::text, 'Plataformas'::text, sum(plat)::numeric from o group by w having sum(plat) <> 0
  union all select w, 'in'::text, 'Mayoreo'::text, sum(a)::numeric from wp group by w
  union all select w, 'out'::text, 'Comisiones plataformas'::text, sum(pcom)::numeric from o group by w having sum(pcom) <> 0
  union all select w, 'out'::text, 'Retenciones plataformas (ISR/IVA)'::text, sum(pret)::numeric from o group by w having sum(pret) <> 0
  union all select w, 'out'::text, 'Propinas al equipo'::text, sum(tip)::numeric from o group by w having sum(tip) <> 0
  union all select w, 'out'::text, c::text, sum(a)::numeric from e group by w, c;
end;
$function$;

-- Verificación: 00:30 del 22-nov debe dar 2026-11-21
select public.business_date('2026-11-22 00:30:00-08'::timestamptz) as debe_ser_21_nov,
       (select count(*) from public.orders where payment_method is not null and paid_at is null) as sin_paid_at;
