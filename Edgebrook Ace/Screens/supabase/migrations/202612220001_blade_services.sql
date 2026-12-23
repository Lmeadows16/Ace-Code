begin;

-- A null price means the employee must enter a quote at intake.
create table if not exists public.blade_services (
  id text primary key,
  name text not null check (length(trim(name)) > 0),
  price numeric(10, 2) check (price >= 0),
  sort_order integer not null default 0
);

alter table public.blade_services enable row level security;
-- Pricing is accessed through Netlify functions, never directly from the browser.
revoke all on public.blade_services from anon, authenticated;
grant select, insert, update, delete on public.blade_services to service_role;

insert into public.blade_services (id, name, price, sort_order) values
  ('mower-blade', 'Mower Blade', 7.00, 1),
  ('hedge-trimmer', 'Hedge Trimmer', 8.00, 2),
  ('grass-shears', 'Grass Shears', 6.00, 3),
  ('pruning-shears', 'Pruning Shears', 5.00, 4),
  ('lopper', 'Lopper', 5.00, 5),
  ('scissors-under-3', 'Scissors (under 3")', 4.00, 6),
  ('scissors-3-and-over', 'Scissors (3" & over)', 5.00, 7),
  ('knives-under-4', 'Knives (under 4")', 4.00, 8),
  ('knives-4-and-over', 'Knives (4" & over)', 5.00, 9),
  ('chisel-under-1', 'Chisel (under 1")', 4.00, 10),
  ('chisel-1-and-over', 'Chisel (1" & over)', 5.00, 11),
  ('shovel', 'Shovel', 5.00, 12),
  ('axe', 'Axe', null, 13)
on conflict (id) do nothing;

-- Old screen/glass items retain their existing meaning.
alter table public.repair_items
  add column if not exists service_type text not null default 'screen'
    check (service_type in ('screen', 'blade')),
  add column if not exists blade_service_id text,
  add column if not exists tool_name text;

-- Save the ticket and all of its items together, or neither.
-- Record conversion uses the existing column types (including the repair ID).
create or replace function public.create_service_ticket(ticket jsonb, line_items jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  saved public.repairs%rowtype;
begin
  if jsonb_typeof(line_items) is distinct from 'array'
    or jsonb_array_length(line_items) = 0 then
    raise exception 'At least one service item is required';
  end if;

  insert into public.repairs (
    employee_id, employee_name, repair_date, customer_name, phone, notes,
    total_repairs, repair_total, labor_total, tax_total, grand_total
  )
  select
    employee_id, employee_name, repair_date, customer_name, phone, notes,
    total_repairs, repair_total, labor_total, tax_total, grand_total
  from jsonb_populate_record(null::public.repairs, ticket)
  returning * into saved;

  insert into public.repair_items (
    repair_id, service_type, blade_service_id, tool_name,
    width, height, quantity, material, sku, unit_price, unit_labor,
    corner_qty, corner_cost, line_total
  )
  select
    saved.id, service_type, blade_service_id, tool_name,
    width, height, quantity, material, sku, unit_price, unit_labor,
    corner_qty, corner_cost, line_total
  from jsonb_populate_recordset(null::public.repair_items, line_items);

  return jsonb_build_object('id', saved.id);
end;
$$;

revoke all on function public.create_service_ticket(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_service_ticket(jsonb, jsonb) to service_role;

commit;
