// Cambio de contraseña propio (AUD-19): la app ya no llama a
// supabase.auth.updateUser directo, porque desde una sesión abierta con PIN
// cualquiera con el teléfono podría cambiar la contraseña sin saber la
// anterior. Esta función comprueba en el servidor que la sesión se abrió
// con contraseña (claim `amr` del JWT, igual que private.has_password_session())
// y solo entonces la cambia con service_role.
// Despliegue: verify_jwt = false (la función valida el token con auth.getUser).
import { createClient } from "npm:@supabase/supabase-js@2";

// AUD-64: CORS restringido a los orígenes de la app (igual que pin-login y employees).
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

// Lee el claim `amr` del JWT sin verificar la firma (la verificación la hace
// auth.getUser abajo con la clave del proyecto; aquí solo se inspecciona el contenido).
const readAmr = (token: string): string[] => {
  try {
    const part = token.split('.')[1] ?? ''
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { amr?: unknown }
    if (!Array.isArray(payload.amr)) return []
    // Formato real de Supabase: [{ method: 'password', timestamp: ... }].
    // Se acepta también el formato RFC 8176 de cadenas: ['password'].
    return payload.amr.flatMap((x) => {
      if (typeof x === 'string') return [x]
      if (typeof x === 'object' && x !== null && typeof (x as { method?: unknown }).method === 'string') {
        return [(x as { method: string }).method]
      }
      return []
    })
  } catch {
    return []
  }
}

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

  // AUD-19: solo una sesión abierta con contraseña puede cambiar la contraseña.
  // Una sesión de PIN (amr sin 'password') se rechaza en el servidor.
  if (!readAmr(token).includes('password')) {
    return json({ ok: false, message: "Para cambiar la contraseña debes entrar con tu contraseña (no con PIN). Cierra sesión y vuelve a entrar con tu correo y contraseña." }, 403, cors);
  }

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ ok: false, message: "Solicitud no válida" }, 400, cors); }
  const password = typeof body.password === "string" ? body.password : "";
  if (password.length < 10 || password.length > 72) return json({ ok: false, message: "La contraseña debe tener entre 10 y 72 caracteres" }, 400, cors);

  const { error } = await admin.auth.admin.updateUserById(me.id, { password });
  if (error) return json({ ok: false, message: "No se pudo cambiar la contraseña" }, 400, cors);

  // El cambio queda auditado (el error del insert no revierte el cambio).
  const { error: auditError } = await admin.from("audit_log").insert({
    user_id: me.id, business_id: null, branch_id: null,
    action: "change_password", entity: "profiles", entity_id: me.id,
    detail: { by: me.id },
  });
  if (auditError) console.error("change-password: no se pudo auditar el cambio", auditError.message);
  return json({ ok: true }, 200, cors);
});
