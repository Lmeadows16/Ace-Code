begin;

-- A catalog replacement must commit together: readers never see a half-saved
-- price list, and an insert error rolls back its preceding deletes.
create or replace function public.save_admin_changes(changes jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if changes ? 'settings' then
    insert into public.settings (key, value)
    select key, value
    from jsonb_populate_recordset(null::public.settings, changes->'settings')
    on conflict (key) do update set value = excluded.value;
  end if;

  if changes ? 'glass_items' then
    lock table public.glass_items in share row exclusive mode;
    delete from public.glass_items;
    insert into public.glass_items (sku, w, h, price, labor)
    select sku, w, h, price, labor
    from jsonb_populate_recordset(null::public.glass_items, changes->'glass_items');
  end if;

  if changes ? 'screen_presets' then
    lock table public.screen_presets in share row exclusive mode;
    delete from public.screen_presets;
    insert into public.screen_presets (w, h, labor_default, prices)
    select w, h, labor_default, prices
    from jsonb_populate_recordset(null::public.screen_presets, changes->'screen_presets');
  end if;

  if changes ? 'blade_services' then
    insert into public.blade_services (id, name, price, sort_order)
    select id, name, price, sort_order
    from jsonb_populate_recordset(null::public.blade_services, changes->'blade_services')
    on conflict (id) do update
      set name = excluded.name, price = excluded.price, sort_order = excluded.sort_order;
  end if;
  if changes ? 'deleted_blade_ids' then
    delete from public.blade_services
    where id in (select jsonb_array_elements_text(changes->'deleted_blade_ids'));
  end if;

  if changes ? 'employees' then
    lock table public.employees in share row exclusive mode;
    delete from public.employees;
    insert into public.employees (employee_id, name)
    select employee_id, name
    from jsonb_populate_recordset(null::public.employees, changes->'employees');
  end if;
end;
$$;

revoke all on function public.save_admin_changes(jsonb) from public, anon, authenticated;
grant execute on function public.save_admin_changes(jsonb) to service_role;

commit;
