-- AUD-61: reporte remoto de errores. Cada teléfono guarda los errores de la
-- app en esta tabla (el dueño los ve en Auditoría); sin servicios de pago.
-- El borrado es solo del dueño; los empleados solo pueden insertar sus
-- propios errores (user_id = el usuario autenticado, o nulo).
create table if not exists public.error_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  business_id uuid references public.businesses(id),
  branch_id uuid references public.branches(id),
  user_id uuid references auth.users(id),
  message text not null,
  stack text,
  url text,
  source text
);
alter table public.error_reports enable row level security;
revoke all on table public.error_reports from public, anon;
grant select, insert, delete on table public.error_reports to authenticated;

drop policy if exists error_reports_insert_auth on public.error_reports;
create policy error_reports_insert_auth on public.error_reports
  for insert to authenticated
  with check (user_id is null or user_id = auth.uid());

drop policy if exists error_reports_select_owner on public.error_reports;
create policy error_reports_select_owner on public.error_reports
  for select to authenticated using (( select private.is_owner() as is_owner ));

drop policy if exists error_reports_delete_owner on public.error_reports;
create policy error_reports_delete_owner on public.error_reports
  for delete to authenticated using (( select private.is_owner() as is_owner ));
