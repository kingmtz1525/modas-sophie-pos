-- MODAS SOPHIE POS | Migración 0007: nombre a mostrar (saludo y reportes)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Cada persona puede elegir el nombre con el que la app la saluda ("Hola, …") y con
-- el que aparece en Reportes → Ventas por cajero. El nombre registrado (full_name)
-- no cambia: si el nombre a mostrar está vacío, se sigue usando el primer nombre
-- registrado. La app sigue funcionando aunque esta migración aún no se haya
-- aplicado: en ese caso el saludo y los reportes usan el nombre registrado.
--
-- Seguridad: nadie puede cambiar el perfil de otra persona. Solo el dueño puede
-- actualizar perfiles directamente; por eso el guardado se hace con esta función,
-- que solo toca la fila de quien la llama. Cada cambio queda registrado en la
-- auditoría por el trigger que ya existe en profiles.

alter table public.profiles add column if not exists display_name text;

create or replace function public.set_my_display_name(p_name text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles
     set display_name = nullif(left(trim(coalesce(p_name, '')), 60), '')
   where id = auth.uid();
end;
$$;
revoke all on function public.set_my_display_name(text) from public, anon;
grant execute on function public.set_my_display_name(text) to authenticated;
