-- 0067 · Monitores: revisar inventario, corregir existencia y registrar merma.
-- Idempotente: se puede correr de nuevo sin efectos.

-- 1) Lectura del kardex (merma, correcciones, consumo del período)
do $$ begin
  if not exists (select 1 from pg_policy where polname = 'inventory_movements_monitor_select'
                 and polrelid = 'public.inventory_movements'::regclass) then
    create policy inventory_movements_monitor_select on public.inventory_movements
      for select using (public.is_owner_or_monitor());
  end if;
end $$;

-- 2) Corrección de existencia: propietario o monitor
create or replace function public.apply_adjustment(
  p_item_id uuid,
  p_new_stock numeric,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_current numeric;
  v_delta numeric;
begin
  if not public.is_owner_or_monitor() then
    raise exception 'No autorizado';
  end if;

  if p_new_stock is null or p_new_stock < 0 then
    raise exception 'La existencia debe ser mayor o igual a cero';
  end if;

  select current_stock into v_current
  from public.inventory_items
  where id = p_item_id
  for update;

  if not found then
    raise exception 'Material no encontrado';
  end if;

  v_current := coalesce(v_current, 0);
  v_delta := p_new_stock - v_current;

  insert into public.inventory_movements
    (item_id, type, qty_base, ref_type, reason, created_by)
  values
    (p_item_id, 'adjustment', v_delta, 'adjustment',
     coalesce(nullif(trim(p_reason), ''), 'Ajuste manual'), auth.uid());

  update public.inventory_items
  set current_stock = p_new_stock
  where id = p_item_id;
end;
$function$;

grant execute on function public.apply_adjustment(uuid, numeric, text) to authenticated;

-- 3) Merma: propietario o monitor (antes dependía del RLS del propietario)
create or replace function public.apply_waste(p_item_id uuid, p_qty numeric, p_unit text, p_reason text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_item public.inventory_items%rowtype;
  v_qty_base numeric;
begin
  if not public.is_owner_or_monitor() then
    raise exception 'No autorizado';
  end if;
  select * into v_item from public.inventory_items where id = p_item_id for update;
  if not found then raise exception 'Material no encontrado'; end if;
  if v_item.base_unit is null then raise exception 'El material no tiene unidad base'; end if;
  if not (p_qty > 0) then raise exception 'La cantidad debe ser mayor que cero'; end if;
  v_qty_base := public.convert_to_base(p_qty, p_unit, v_item.base_unit, v_item.piece_size);
  if v_qty_base is null then raise exception 'Unidad incompatible con el material'; end if;

  insert into public.inventory_movements(item_id, type, qty_base, unit_cost_base, ref_type, reason, created_by, note)
  values (p_item_id, 'waste', -v_qty_base, coalesce(v_item.current_cost, 0), 'manual', p_reason, auth.uid(), 'Merma');

  update public.inventory_items
    set current_stock = coalesce(current_stock, 0) - v_qty_base
    where id = p_item_id;
end $function$;

grant execute on function public.apply_waste(uuid, numeric, text, text) to authenticated;
