/**
 * Worker "amelio-videos": guarda y muestra los videos de los autos en Cloudflare R2.
 *
 * Configuración en Cloudflare (Workers & Pages → amelio-videos → Settings):
 *   - Binding R2:   nombre VIDEOS  → bucket "amelio-videos"
 *   - Variables:    SUPABASE_URL   = https://cxpkloyhmdnpoqfawefk.supabase.co
 *                   SUPABASE_ANON  = (anon key pública de Supabase, la misma que usa el sitio)
 *
 * Rutas:
 *   GET    /v/<clave>   → reproduce el video (soporta adelantar/atrasar)        [público]
 *   POST   /subir       → sube un video (body = archivo)                        [requiere login del admin]
 *   DELETE /v/<clave>   → borra un video                                         [requiere login del admin]
 *   POST   /recortar    → saca el fondo de una foto (devuelve PNG transparente)  [requiere login del admin]
 *   GET    /tmp/<clave> → copia temporal de la foto que lee Cloudflare Images para recortar
 *
 * El recorte usa Cloudflare Images (segment=foreground, modelo BiRefNet). Plan gratis: 5.000 por mes, sin cobro extra.
 */

const ORIGENES = [
  "https://amelioortizautos.com",
  "https://www.amelioortizautos.com",
  "https://ameliortizautosymotos.pages.dev",
];
const MAX_BYTES = 95 * 1024 * 1024; // el plan gratis de Workers acepta hasta 100 MB por subida
const TIPOS = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-m4v": "m4v",
  "video/3gpp": "3gp",
};

function cors(request) {
  const origen = request.headers.get("Origin") || "";
  const permitido =
    ORIGENES.includes(origen) || /^https:\/\/[a-z0-9-]+\.ameliortizautosymotos\.pages\.dev$/.test(origen);
  return {
    "Access-Control-Allow-Origin": permitido ? origen : ORIGENES[0],
    "Access-Control-Allow-Methods": "GET, HEAD, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Nombre-Archivo, Range",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(request, status, datos) {
  return new Response(JSON.stringify(datos), {
    status,
    headers: { "Content-Type": "application/json", ...cors(request) },
  });
}

// Verifica con Supabase que quien sube o borra esté logueado en el admin.
async function usuarioValido(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const res = await fetch(env.SUPABASE_URL + "/auth/v1/user", {
    headers: { Authorization: auth, apikey: env.SUPABASE_ANON },
  });
  return res.ok;
}

async function subir(request, env) {
  if (!(await usuarioValido(request, env))) return json(request, 401, { error: "Tenés que estar logueado en el admin." });
  const tipo = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (!TIPOS[tipo]) return json(request, 415, { error: "Formato no soportado. Usá un video MP4 o MOV." });
  const largo = Number(request.headers.get("Content-Length") || 0);
  if (largo > MAX_BYTES) return json(request, 413, { error: "El video pesa más de 95 MB. Grabalo más corto." });
  const clave = crypto.randomUUID() + "." + TIPOS[tipo];
  await env.VIDEOS.put(clave, request.body, { httpMetadata: { contentType: tipo, cacheControl: "public, max-age=31536000, immutable" } });
  const url = new URL(request.url);
  return json(request, 200, { url: url.origin + "/v/" + clave, clave });
}

async function servir(request, env, clave) {
  const rango = request.headers.get("Range");
  const obj = await env.VIDEOS.get(clave, rango ? { range: request.headers } : {});
  if (!obj) return new Response("No encontrado", { status: 404, headers: cors(request) });
  const headers = new Headers(cors(request));
  obj.writeHttpMetadata(headers);
  headers.set("ETag", obj.httpEtag);
  headers.set("Accept-Ranges", "bytes");
  if (rango && obj.range) {
    const inicio = obj.range.offset || 0;
    const largo = obj.range.length != null ? obj.range.length : obj.size - inicio;
    headers.set("Content-Range", "bytes " + inicio + "-" + (inicio + largo - 1) + "/" + obj.size);
    headers.set("Content-Length", String(largo));
    return new Response(request.method === "HEAD" ? null : obj.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(obj.size));
  return new Response(request.method === "HEAD" ? null : obj.body, { status: 200, headers });
}

const TIPOS_FOTO = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MAX_FOTO = 15 * 1024 * 1024;

// Guarda la foto un momento en R2, se la pasa a Cloudflare Images para sacarle el fondo y la borra.
async function recortarFoto(request, env, ctx) {
  if (!(await usuarioValido(request, env))) return json(request, 401, { error: "Tenés que estar logueado en el admin." });
  const tipo = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (!TIPOS_FOTO[tipo]) return json(request, 415, { error: "Formato de foto no soportado." });
  const datos = await request.arrayBuffer();
  if (!datos.byteLength || datos.byteLength > MAX_FOTO) return json(request, 413, { error: "La foto es muy pesada." });
  const clave = crypto.randomUUID() + "." + TIPOS_FOTO[tipo];
  await env.VIDEOS.put("tmp/" + clave, datos, { httpMetadata: { contentType: tipo } });
  try {
    const origen = new URL(request.url).origin;
    const res = await fetch(origen + "/tmp/" + clave, {
      cf: { image: { segment: "foreground", format: "png", fit: "scale-down", width: 2000, height: 2000 } },
    });
    const tipoRes = res.headers.get("Content-Type") || "";
    if (!res.ok || tipoRes.indexOf("image/png") !== 0) {
      const detalle = res.ok ? "respuesta " + tipoRes : "estado " + res.status;
      return json(request, 502, { error: "No se pudo recortar (" + detalle + ")." });
    }
    const headers = new Headers(cors(request));
    headers.set("Content-Type", "image/png");
    headers.set("Cache-Control", "no-store");
    return new Response(res.body, { status: 200, headers });
  } finally {
    ctx.waitUntil(new Promise((r) => setTimeout(r, 20000)).then(() => env.VIDEOS.delete("tmp/" + clave)));
  }
}

async function servirTemporal(env, clave) {
  const obj = await env.VIDEOS.get("tmp/" + clave);
  if (!obj) return new Response("No encontrado", { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("Cache-Control", "no-store");
  return new Response(obj.body, { headers });
}

async function borrar(request, env, clave) {
  if (!(await usuarioValido(request, env))) return json(request, 401, { error: "Tenés que estar logueado en el admin." });
  await env.VIDEOS.delete(clave);
  return json(request, 200, { ok: true });
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
      if (url.pathname === "/subir" && request.method === "POST") return await subir(request, env);
      if (url.pathname === "/recortar" && request.method === "POST") return await recortarFoto(request, env, ctx);
      const t = url.pathname.match(/^\/tmp\/([a-f0-9-]{36}\.(?:jpg|png|webp))$/);
      if (t && (request.method === "GET" || request.method === "HEAD")) return await servirTemporal(env, t[1]);
      const m = url.pathname.match(/^\/v\/([a-f0-9-]{36}\.[a-z0-9]{2,4})$/);
      if (m) {
        if (request.method === "GET" || request.method === "HEAD") return await servir(request, env, m[1]);
        if (request.method === "DELETE") return await borrar(request, env, m[1]);
      }
      if (url.pathname === "/") return json(request, 200, { ok: true, servicio: "amelio-videos" });
      return json(request, 404, { error: "No encontrado" });
    } catch (e) {
      return json(request, 500, { error: "Error interno: " + (e && e.message) });
    }
  },
};
