-- 0016: bucket público "tickets" para los PDF de tickets que se envían por SMS.
-- El PDF se genera en el teléfono con jsPDF y se sube con la sesión del usuario
-- autenticado; el link público lo abre el cliente sin iniciar sesión.
-- El PDF no incluye el teléfono del cliente, solo el contenido del ticket.

insert into storage.buckets (id, name, public)
values ('tickets', 'tickets', true)
on conflict (id) do nothing;

drop policy if exists "tickets_public_read" on storage.objects;
create policy "tickets_public_read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'tickets');

drop policy if exists "tickets_auth_upload" on storage.objects;
create policy "tickets_auth_upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'tickets');

drop policy if exists "tickets_auth_update" on storage.objects;
create policy "tickets_auth_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'tickets')
  with check (bucket_id = 'tickets');
