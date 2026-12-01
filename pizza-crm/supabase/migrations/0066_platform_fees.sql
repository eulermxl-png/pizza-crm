-- 0066 · Comisiones y retenciones de plataformas (Uber / DiDi)
-- Cada pedido de plataforma guarda su comisión y su retención de impuestos
-- calculadas con el % vigente al registrarse (foto: si luego cambias el %,
-- los pedidos anteriores no se mueven). Ingreso real = total − comisión − retención.

-- 1) Configuración por plataforma (% sobre el total del pedido)
create table if not exists public.platform_settings (
  platform        text primary key check (platform in ('uber', 'didi')),
  commission_pct  numeric(6,3) not null default 0 check (commission_pct between 0 and 100),
  withholding_pct numeric(6,3) not null default 0 check (withholding_pct between 0 and 100),
  notes           text,
  updated_at      timestamptz not null default now()
);

alter table public.platform_settings enable row level security;

do $$ begin
  if not exists (select 1 from pg_policy where polname = 'platform_settings_select'
                 and polrelid = 'public.platform_settings'::regclass) then
    create policy platform_settings_select on public.platform_settings
      for select using (auth.uid() is not null);
  end if;
  if not exists (select 1 from pg_policy where polname = 'platform_settings_owner_all'
                 and polrelid = 'public.platform_settings'::regclass) then
    create policy platform_settings_owner_all on public.platform_settings
      for all using (public.is_owner()) with check (public.is_owner());
  end if;
end $$;

-- Valores medidos en los resúmenes de Uber (ago–oct 2026) y el historial de DiDi:
--   Uber: tasa de servicio 34.8% (30% + IVA) · retención IVA 8% + ISR 2.5% sobre base sin IVA = 9.05%
--   DiDi: comisión 30% · retención igual que Uber por ley (confirmar con estado de cuenta DiDi)
insert into public.platform_settings (platform, commission_pct, withholding_pct, notes) values
  ('uber', 34.8, 9.05, 'Tasa de servicio 30% + IVA. Retención IVA 8% + ISR 2.5% sobre base sin IVA.'),
  ('didi', 30.0, 9.05, 'Comisión 30%. Retención supuesta igual a Uber (confirmar con estado de cuenta).')
on conflict (platform) do nothing;

-- 2) Columnas en orders
alter table public.orders add column if not exists platform_commission  numeric(10,2) not null default 0;
alter table public.orders add column if not exists platform_withholding numeric(10,2) not null default 0;

-- 3) Trigger: calcula al registrar o si cambia total / plataforma / origen
create or replace function public.orders_platform_fees()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  s public.platform_settings%rowtype;
begin
  if new.origin is distinct from 'delivery_app' then
    new.platform_commission := 0;
    new.platform_withholding := 0;
    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.total is not distinct from old.total
     and new.platform is not distinct from old.platform
     and new.origin is not distinct from old.origin then
    return new;  -- conserva la foto
  end if;

  -- Pedidos viejos sin plataforma: se usan las tasas de Uber (la mayoría del volumen)
  select * into s from public.platform_settings where platform = coalesce(new.platform, 'uber');
  new.platform_commission  := round(coalesce(new.total, 0) * coalesce(s.commission_pct, 0)  / 100, 2);
  new.platform_withholding := round(coalesce(new.total, 0) * coalesce(s.withholding_pct, 0) / 100, 2);
  return new;
end;
$$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'orders_platform_fees_trg') then
    create trigger orders_platform_fees_trg
      before insert or update of total, platform, origin on public.orders
      for each row execute function public.orders_platform_fees();
  end if;
end $$;

-- 4) Backfill de todos los pedidos de plataforma existentes
do $$ begin
update public.orders o
   set platform_commission  = round(o.total * s.commission_pct  / 100, 2),
       platform_withholding = round(o.total * s.withholding_pct / 100, 2)
  from public.platform_settings s
 where o.origin = 'delivery_app'
   and s.platform = coalesce(o.platform, 'uber');
end $$;

-- 5) Recalcular desde una fecha (botón en Catálogos → Plataformas)
create or replace function public.recalc_platform_fees(p_platform text, p_from date)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare n integer;
begin
  if not public.is_owner() then raise exception 'No autorizado'; end if;
  update public.orders o
     set platform_commission  = round(o.total * s.commission_pct  / 100, 2),
         platform_withholding = round(o.total * s.withholding_pct / 100, 2)
    from public.platform_settings s
   where o.origin = 'delivery_app'
     and s.platform = p_platform
     and coalesce(o.platform, 'uber') = p_platform
     and (o.created_at at time zone 'America/Tijuana')::date >= p_from;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- 6) Vistas (columnas nuevas al final; permisos de looker_readonly se conservan)
create or replace view public.v_ordenes as
 SELECT o.id AS orden_id,
    (o.created_at AT TIME ZONE 'America/Tijuana'::text) AS fecha_hora,
    ((o.created_at AT TIME ZONE 'America/Tijuana'::text))::date AS fecha,
    (EXTRACT(hour FROM (o.created_at AT TIME ZONE 'America/Tijuana'::text)))::integer AS hora,
        CASE EXTRACT(dow FROM (o.created_at AT TIME ZONE 'America/Tijuana'::text))
            WHEN 0 THEN 'Domingo'::text WHEN 1 THEN 'Lunes'::text WHEN 2 THEN 'Martes'::text
            WHEN 3 THEN 'Miércoles'::text WHEN 4 THEN 'Jueves'::text WHEN 5 THEN 'Viernes'::text
            WHEN 6 THEN 'Sábado'::text ELSE NULL::text
        END AS dia_semana,
        CASE o.origin
            WHEN 'walk_in'::text THEN 'Mostrador'::text
            WHEN 'phone'::text THEN 'Teléfono'::text
            WHEN 'delivery_app'::text THEN
            CASE o.platform WHEN 'uber'::text THEN 'Uber'::text WHEN 'didi'::text THEN 'DiDi'::text ELSE 'DIDI/Uber'::text END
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
        CASE WHEN (o.origin = 'delivery_app'::text) THEN COALESCE(o.platform, 'sin especificar'::text) ELSE NULL::text END AS plataforma,
    o.platform_commission AS comision_plataforma,
    o.platform_withholding AS retencion_plataforma,
    (o.total - COALESCE(o.tip, 0) - o.platform_commission - o.platform_withholding) AS ingreso_real
   FROM (orders o LEFT JOIN tables t ON ((t.id = o.table_id)))
  WHERE (o.status = 'delivered'::text);

create or replace view public.v_resumen_diario as
 WITH ventas AS (
         SELECT ((orders.created_at AT TIME ZONE 'America/Tijuana'::text))::date AS fecha,
            count(*) AS ordenes,
            sum(orders.total) AS ventas,
            sum(COALESCE(orders.tip, (0)::numeric)) AS propinas,
            sum(CASE WHEN (orders.payment_method = 'platform'::text) THEN orders.total ELSE (0)::numeric END) AS ventas_plataforma,
            sum(orders.platform_commission) AS comisiones_plataforma,
            sum(orders.platform_withholding) AS retenciones_plataforma
           FROM orders
          WHERE (orders.status = 'delivered'::text)
          GROUP BY (((orders.created_at AT TIME ZONE 'America/Tijuana'::text))::date)
        ), gastos AS (
         SELECT expenses.date AS fecha, sum(expenses.amount) AS gastos
           FROM expenses GROUP BY expenses.date
        )
 SELECT COALESCE(v.fecha, g.fecha) AS fecha,
        CASE EXTRACT(dow FROM COALESCE(v.fecha, g.fecha))
            WHEN 0 THEN 'Domingo'::text WHEN 1 THEN 'Lunes'::text WHEN 2 THEN 'Martes'::text
            WHEN 3 THEN 'Miércoles'::text WHEN 4 THEN 'Jueves'::text WHEN 5 THEN 'Viernes'::text
            WHEN 6 THEN 'Sábado'::text ELSE NULL::text
        END AS dia_semana,
    COALESCE(v.ordenes, (0)::bigint) AS ordenes,
    COALESCE(v.ventas, (0)::numeric) AS ventas,
    COALESCE(v.propinas, (0)::numeric) AS propinas,
    COALESCE(g.gastos, (0)::numeric) AS gastos,
    (COALESCE(v.ventas, (0)::numeric) - COALESCE(g.gastos, (0)::numeric)) AS utilidad,
    COALESCE(v.ventas_plataforma, (0)::numeric) AS ventas_plataforma,
    COALESCE(v.comisiones_plataforma, (0)::numeric) AS comisiones_plataforma,
    COALESCE(v.retenciones_plataforma, (0)::numeric) AS retenciones_plataforma
   FROM (ventas v FULL JOIN gastos g ON ((g.fecha = v.fecha)));

-- 7) Flujo de efectivo: comisión y retención como salidas (sustituye platform_fee_pct)
create or replace function public.cashflow_weekly(p_from date, p_to date)
 RETURNS TABLE(week date, direction text, concept text, amount numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
begin
  if not public.is_owner_or_monitor() then
    raise exception 'No autorizado';
  end if;

  return query
  with o as (
    select date_trunc('week', (created_at at time zone 'America/Tijuana'))::date w,
           coalesce(cash_amount, 0) cash, coalesce(card_amount, 0) card,
           case when payment_method = 'platform' then coalesce(total, 0) else 0 end plat,
           coalesce(platform_commission, 0) pcom,
           coalesce(platform_withholding, 0) pret,
           coalesce(tip, 0) tip
      from public.orders
     where status = 'delivered'
       and (created_at at time zone 'America/Tijuana')::date between p_from and p_to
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

do $$ begin update public.cashflow_settings set platform_fee_pct = 0; end $$;
