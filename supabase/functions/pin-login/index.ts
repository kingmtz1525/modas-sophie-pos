// Inicio de sesión rápido con PIN (solo cajeros, solo en dispositivos vinculados).
// Requiere: id + secreto del dispositivo (256 bits, creado tras entrar con contraseña) y el PIN.
// El PIN y el secreto se verifican en PostgreSQL (bcrypt / SHA-256, intentos limitados, bloqueo temporal).
// Si todo es correcto se devuelve un token de un solo uso; el cliente lo canjea por una sesión normal de Supabase Auth.
// Despliegue: verify_jwt = false (la función hace su propia autenticación con dispositivo + PIN).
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
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const cors = corsFor(req)
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, code: "method", message: "Método no permitido" }, 405, cors);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ ok: false, code: "invalid", message: "Solicitud no válida" }, 400, cors); }
  const deviceId = typeof body.device_id === "string" && uuidRe.test(body.device_id) ? body.device_id : "";
  const secret = typeof body.device_secret === "string" && /^[0-9a-f]{64}$/.test(body.device_secret) ? body.device_secret : "";
  const pin = typeof body.pin === "string" && /^[0-9]{4,6}$/.test(body.pin) ? body.pin : "";
  if (!deviceId || !secret || !pin) {
    return json({ ok: false, code: "invalid", message: "Este dispositivo no está vinculado. Entra con tu contraseña." }, 401, cors);
  }

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin.rpc("pin_login_check", { p_device: deviceId, p_secret: secret, p_pin: pin });
  if (error || !data) return json({ ok: false, code: "error", message: "Servicio no disponible. Intenta con tu contraseña." }, 500, cors);

  if (data.status === "wrong") {
    return json({ ok: false, code: "wrong", attempts_left: data.attempts_left, message: "PIN incorrecto" }, 401, cors);
  }
  if (data.status === "locked") {
    return json({ ok: false, code: "locked", retry_after: data.retry_after, message: "Demasiados intentos. Espera un momento." }, 429, cors);
  }
  if (data.status === "disabled") {
    return json({ ok: false, code: "disabled", message: "PIN bloqueado. Entra con tu contraseña o pide al dueño que lo restablezca." }, 403, cors);
  }
  if (data.status !== "ok" || !data.user_id) {
    return json({ ok: false, code: "invalid", message: "Este dispositivo no está vinculado. Entra con tu contraseña." }, 401, cors);
  }

  const { data: u, error: userError } = await admin.auth.admin.getUserById(data.user_id);
  const email = u?.user?.email;
  if (userError || !email) return json({ ok: false, code: "error", message: "No se pudo iniciar sesión. Intenta con tu contraseña." }, 500, cors);
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const tokenHash = link?.properties?.hashed_token;
  if (linkError || !tokenHash) return json({ ok: false, code: "error", message: "No se pudo iniciar sesión. Intenta con tu contraseña." }, 500, cors);
  return json({ ok: true, token_hash: tokenHash }, 200, cors);
});
