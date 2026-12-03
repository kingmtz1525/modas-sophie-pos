-- Teléfono del negocio para imprimirlo en el ticket (dato de César
-- 2026-12-03: 771 755 39 67, el mismo para los dos negocios por ahora).
-- Política de cambios: 7 días presentando el ticket físico o el digital
-- (el texto va en el código, no en la base).
alter table public.businesses add column if not exists phone text not null default '';
update public.businesses set phone = '771 755 39 67' where phone = '';
