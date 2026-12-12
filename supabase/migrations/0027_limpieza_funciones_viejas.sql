-- MODAS SOPHIE POS | Migración 0027: limpieza de funciones viejas
--
-- Auditoría de código basura aprobada por César (2026-12-11). Se borran las
-- sobrecargas viejas que ningún cliente llama. Son un riesgo: si algo las
-- llamara, vendería sin comisión o cancelaría mal. Las versiones vivas NO
-- se tocan:
--   * public.create_sale de 11 parámetros (con p_surcharge) — la usa la app.
--   * public.owner_report de 5 parámetros — la usa Reportes.
--   * private.process_return de 7 argumentos — la usan cancelar/devolver.
-- No se borra ni se modifica ningún dato.

-- create_sale vieja (8 parámetros, sin efectivo recibido/cambio ni recargo).
drop function if exists public.create_sale(uuid, uuid, jsonb, jsonb, uuid, numeric, text, uuid);

-- owner_report vieja (3 parámetros, por fechas; la app usa la de 5).
drop function if exists public.owner_report(date, date, uuid);

-- process_return vieja (5 argumentos; las llamadas internas usan la de 7).
drop function if exists private.process_return(uuid, jsonb, text, text, uuid);

-- unlock_my_pin: ningún cliente ni Edge Function la llama.
drop function if exists public.unlock_my_pin();

-- Verificación (correr después y revisar que solo queden las vivas):
-- select n.nspname as esquema, p.proname as funcion,
--        pg_get_function_identity_arguments(p.oid) as argumentos
-- from pg_proc p
-- join pg_namespace n on n.oid = p.pronamespace
-- where p.proname in ('create_sale', 'owner_report', 'process_return', 'unlock_my_pin')
-- order by n.nspname, p.proname, argumentos;
-- Esperado: create_sale con 11 parámetros, owner_report con 5,
-- private.process_return con 7 y ninguna unlock_my_pin.
