// Administración de empleados (solo dueño): crear, listar, activar/desactivar y restablecer contraseña.
// Se usa service_role únicamente aquí, en el servidor, después de comprobar que quien llama es el dueño activo.
// Despliegue: verify_jwt = false (la función valida el token con auth.getUser y exige ser dueño).
import { createClient } from "npm:@supabase/supabase-js@2";

// AUD-64: CORS restringido a los orígenes de la app (antes: "*"). Solo la
// app desplegada y el desarrollo local pueden llamar a esta función.
const ALLOWED_ORIGINS = new Set([
  'https://modas-sophie-pos.pages.dev',
  'http://localhost:5173',
  'http://localhost:4173',
])
const corsFor = (req: Request) => {
  const origin = req.headers.get('Origin') ?? ''
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.has(origin) ? origin : 'https://modas-sophie-pos.pages.dev',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
}
const json = (body: unknown, status = 200, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } })
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const cors = corsFor(req)
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, message: "Método no permitido" }, 405, cors);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ ok: false, message: "No autorizado" }, 401, cors);
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error: authError } = await admin.auth.getUser(token);
  const me = auth?.user;
  if (authError || !me) return json({ ok: false, message: "No autorizado" }, 401, cors);

  // Las operaciones de datos se hacen como el dueño (RLS y funciones de la base siguen aplicando)
  const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: prof } = await asUser.from("profiles").select("is_owner,is_active").eq("id", me.id).maybeSingle();
  if (!prof?.is_owner || !prof.is_active) return json({ ok: false, message: "Operación no permitida" }, 403, cors);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ ok: false, message: "Solicitud no válida" }, 400, cors); }
  const action = body.action;

  const targetEmployee = async (id: unknown) => {
    if (typeof id !== "string" || !uuidRe.test(id) || id === me.id) return null;
    const { data } = await asUser.from("profiles").select("id,is_owner").eq("id", id).maybeSingle();
    return data && !data.is_owner ? data.id : null;
  };

  if (action === "list") {
    // AUD-77: el listado se pagina (50 por página) en vez de traer hasta
    // 200 usuarios sin avisar. El cliente carga más páginas bajo demanda.
    const rawPage = typeof body.page === "number" ? body.page : 1
    const page = Math.min(Math.max(Math.floor(rawPage) || 1, 1), 1000)
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 50 });
    if (error) return json({ ok: false, message: "No se pudo consultar a los empleados" }, 500, cors);
    return json({ ok: true, users: data.users.map((u) => ({ id: u.id, email: u.email, last_sign_in_at: u.last_sign_in_at })), total: data.total ?? data.users.length }, 200, cors);
  }

  if (action === "create") {
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const fullName = typeof body.full_name === "string" ? body.full_name.trim() : "";
    const pin = typeof body.pin === "string" && body.pin !== "" ? body.pin : null;
    const assignments = Array.isArray(body.assignments) ? body.assignments : [];
    if (!/^[^@\s]+@[^@\s]+$/.test(email) || email.length > 254) return json({ ok: false, message: "Correo no válido" }, 400, cors);
    if (password.length < 10 || password.length > 72) return json({ ok: false, message: "La contraseña debe tener entre 10 y 72 caracteres" }, 400, cors);
    if (fullName.length < 1 || fullName.length > 120) return json({ ok: false, message: "Escribe el nombre del empleado" }, 400, cors);
    if (pin !== null && !/^[0-9]{4,6}$/.test(pin)) return json({ ok: false, message: "El PIN debe tener de 4 a 6 dígitos" }, 400, cors);
    // AUD-45: un empleado sin sucursal no puede trabajar en ningún lado.
    if (assignments.length === 0) return json({ ok: false, message: "Elige al menos una sucursal donde trabaja" }, 400, cors);
    if (assignments.length > 50) return json({ ok: false, message: "Demasiadas asignaciones" }, 400, cors);

    const { data: created, error } = await admin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { full_name: fullName },
    });
    if (error || !created.user) {
      return json({ ok: false, message: /already|registered|exists/i.test(error?.message ?? "") ? "Ese correo ya está registrado" : "No se pudo crear la cuenta" }, 400, cors);
    }
    const newId = created.user.id;
    const rollback = async (message: string) => { await admin.auth.admin.deleteUser(newId); return json({ ok: false, message }, 400, cors); };

    if (assignments.length > 0) {
      const rows = assignments.map((a: Record<string, unknown>) => ({
        user_id: newId, business_id: a.business_id, branch_id: a.branch_id, role: "cashier",
        can_discount: a.can_discount === true, can_collect_payments: a.can_collect_payments === true, created_by: me.id,
      }));
      const { error: aError } = await asUser.from("assignments").insert(rows);
      if (aError) return await rollback("No se pudieron asignar los negocios o sucursales");
    }
    if (pin !== null) {
      const { error: pError } = await asUser.rpc("owner_set_pin", { p_user: newId, p_pin: pin });
      if (pError) return await rollback(pError.message || "No se pudo asignar el PIN");
    }
    return json({ ok: true, user_id: newId }, 200, cors);
  }

  // AUD-45: editar el nombre y el correo de un empleado (solo dueño).
  if (action === "update") {
    const target = await targetEmployee(body.user_id);
    const fullName = typeof body.full_name === "string" ? body.full_name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!target) return json({ ok: false, message: "Operación no permitida" }, 403, cors);
    if (fullName.length < 1 || fullName.length > 120) return json({ ok: false, message: "Escribe el nombre del empleado" }, 400, cors);
    if (!/^[^@\s]+@[^@\s]+$/.test(email) || email.length > 254) return json({ ok: false, message: "Correo no válido" }, 400, cors);
    // email_confirm: true para que el correo nuevo aplique de inmediato;
    // sin él Supabase deja el cambio pendiente de confirmación y el
    // empleado sigue entrando con el correo viejo.
    const { error: uError } = await admin.auth.admin.updateUserById(target, { email, email_confirm: true, user_metadata: { full_name: fullName } });
    if (uError) return json({ ok: false, message: /already|registered|exists/i.test(uError.message ?? "") ? "Ese correo ya está registrado" : "No se pudo actualizar al empleado" }, 400, cors);
    const { error: pError } = await asUser.from("profiles").update({ full_name: fullName }).eq("id", target);
    if (pError) return json({ ok: false, message: "No se pudo actualizar el nombre" }, 400, cors);
    // El cambio de nombre queda auditado por el trigger audit_profiles.
    return json({ ok: true }, 200, cors);
  }

  if (action === "set_active") {
    const target = await targetEmployee(body.user_id);
    if (!target || typeof body.active !== "boolean") return json({ ok: false, message: "Operación no permitida" }, 403, cors);
    const { error } = await asUser.from("profiles").update({ is_active: body.active }).eq("id", target);
    if (error) return json({ ok: false, message: "No se pudo actualizar al empleado" }, 400, cors);
    await admin.auth.admin.updateUserById(target, { ban_duration: body.active ? "none" : "876000h" });
    return json({ ok: true }, 200, cors);
  }

  if (action === "reset_password") {
    const target = await targetEmployee(body.user_id);
    const password = typeof body.password === "string" ? body.password : "";
    if (!target) return json({ ok: false, message: "Operación no permitida" }, 403, cors);
    if (password.length < 10 || password.length > 72) return json({ ok: false, message: "La contraseña debe tener entre 10 y 72 caracteres" }, 400, cors);
    const { error } = await admin.auth.admin.updateUserById(target, { password });
    if (error) return json({ ok: false, message: "No se pudo cambiar la contraseña" }, 400, cors);
    // AUD-66: el restablecimiento de contraseña por el dueño queda auditado.
    await admin.from("audit_log").insert({
      user_id: me.id, business_id: null, branch_id: null,
      action: "reset_password", entity: "profiles", entity_id: target,
      detail: { by: me.id },
    });
    return json({ ok: true }, 200, cors);
  }

  return json({ ok: false, message: "Acción no válida" }, 400, cors);
});
