import { ASSET_BUDGETS } from "@xenxo/assets";
import { checkDistrict, ChunkId, describeDistrictProblem, DistrictSubmission, isWeaponId, paintsFromBadges, PARCEL_BUDGETS, PLACES, WEAPON_DEFAULT } from "@xenxo/protocol";
import { communityContent, communitySystem, isCommunityChunk, submissionFiles, type ModelInfo } from "./community";
import { SEED_ASSETS } from "./seed-assets";
import { assetMeta, assetKey, forgetAssets, handleGet, handleUpload, restoreAsset } from "./assets";
import { isAvatarPreset } from "./avatar-presets-check";
import { randomId, resolveAgent, signToken, verifyToken, type Principal } from "./auth";
import { CALL_TTL_MS, REMOTE_METHODS, sha256B64, signRemote, TICKET_TTL_MS } from "./remote";
import { currentRoutes, forgetRoutes, loadRoutes, nodeAccepts, nodeAlive, nodeUrl, publicJwk, snapshotKey } from "./nodes";
import type { ChunkRoom, ShowcaseItem } from "./chunk-room";
import { ACROSS, BADGES, earnedAcross, earnedIn, type ActivityOf } from "./badges";
import { notify, notifyConfigured } from "./notify";
import { billboardSlots, cabinetSlots, DISTRICTS, districtById, parcelIndex, parcelSpawn } from "./districts";
import { communityGates, SHOWCASE_SLOTS, type CommunityGate } from "./nexo";
import { fetchDevManifest, fetchManifest } from "./games";
import { defaultAvatarFor, MAX_AGENT_KEYS_PER_PROJECT, MAX_SKINS, type ChunkHostRow, type CommunityDistrict, type Directory, type UserRow } from "./directory";
import { allowed, type LimitKind, type RateLimiter } from "./ratelimit";
import { FUNNEL_MAX_CLIPS, statTag, type Flags, type StatEvent, type StatItem } from "./ops";
import { RECOVERY_FRESH_MS } from "./recovery";

export { ChunkRoom } from "./chunk-room";
export { Directory } from "./directory";

export interface Env {
  CHUNK: DurableObjectNamespace<ChunkRoom>;
  DIRECTORY: DurableObjectNamespace<Directory>;
  ASSETS: R2Bucket;
  /** Recursos estáticos: modelos de la plaza generados por la forja (por hash). */
  STATIC?: Fetcher;
  TOKEN_SECRET: string;
  AGENT_KEYS?: string;
  ALLOWED_ORIGINS?: string;
  /** "1" = aplicar los límites por IP también en local (RP_ID=localhost), para probarlos. */
  RATE_LIMIT_LOCAL?: string;
  /** Dominio de las passkeys (p. ej. "xenxo.io"; "localhost" en desarrollo). */
  RP_ID?: string;
  /** "eu" para que los datos se guarden y procesen solo en la UE. Vacío = sin restricción. */
  DO_JURISDICTION?: string;
  /** Id de la cuenta del fundador (sin "usr_"): es el jugador número 0. */
  FOUNDER_USER_ID?: string;
  /** Cuenta de GitHub cuyos repos públicos muestra el panel. */
  GITHUB_OWNER?: string;
  /** Entrar con Google (opcional): cliente OAuth web. El secreto va en un secreto, nunca en el código. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /**
   * Nodos (nodes.ts), opcional: una clave privada Ed25519 propia (JWK, un secreto) para firmar los
   * pases y las llamadas a los nodos. Sin ella, el Directory crea y guarda una al dar de alta el primer
   * nodo. Qué nodo lleva cada distrito está en el registro (/mod/nodes), no aquí.
   */
  DISTRICT_SIGNING_KEY?: string;
  /**
   * Avisos de moderación a una automatización propia (n8n; tools/n8n/README.md): el webhook y el
   * secreto con el que se firman (los dos con `wrangler secret`). Sin ellos, no sale ningún aviso.
   */
  N8N_WEBHOOK_URL?: string;
  N8N_WEBHOOK_SECRET?: string;
  /** Limitadores por dirección de red (ratelimit.ts). Opcionales: sin ellos, un respaldo en memoria. */
  RL_AUTH?: RateLimiter;
  RL_GUEST?: RateLimiter;
  RL_REPORT?: RateLimiter;
  RL_OIDC?: RateLimiter;
  RL_UPLOAD?: RateLimiter;
}

function limit(env: Env, kind: LimitKind, req: Request) {
  // En local (RP_ID=localhost) el banco de conformidad lanza cientos de altas desde la misma IP.
  if (env.RP_ID === "localhost" && env.RATE_LIMIT_LOCAL !== "1") return Promise.resolve(true);
  return allowed({ auth: env.RL_AUTH, guest: env.RL_GUEST, report: env.RL_REPORT, oidc: env.RL_OIDC, upload: env.RL_UPLOAD }, kind, req);
}
/** Valores de ejemplo de .dev.vars.example: públicos, así que fuera de local no valen. */
const EXAMPLE_TOKEN_SECRET = "cambia-esto-por-algo-largo-y-aleatorio";
const EXAMPLE_KEY_HASHES = [
  "43ededc683aa722f872465f15374bdad75c553f7ae9cb0adbc6139d9ba3c51b1", // dev-agent-key-change-me
  "29b401073038b82dd8106b36b0e4105cb0fcf084a083efccb6f525c8973bd2d2", // dev-admin-key-change-me
];
function withoutExampleKeys(keys: string | undefined): string | undefined {
  return keys
    ?.split(",")
    .filter((e) => !EXAMPLE_KEY_HASHES.some((h) => e.toLowerCase().includes(h)))
    .join(",");
}
const SLOW_DOWN = { error: "rate_limited", message: "demasiadas peticiones seguidas; espera un minuto" };

/* ------------------------------------------------------------------ */
/* El día de corte: el plan gratuito ha llegado a su tope diario        */
/* ------------------------------------------------------------------ */

/**
 * En el plan gratuito, al pasar un límite diario de los Durable Objects sus llamadas fallan hasta
 * las 00:00 UTC. En vez de un «error interno» se dice: 503 `over_capacity`, y /health lo cuenta
 * (`capacity: "full"`) para que la web avise con la hora a la que vuelve (web: net/outage.ts). Se
 * recuerda unos minutos en esta instancia y en la caché del centro de datos; cada fallo lo renueva.
 * Si el corte es el de las peticiones al Worker, este código ni se ejecuta: contesta Cloudflare.
 */
const CAPACITY_KEY = "https://xenxo-cache.local/capacity";
const CAPACITY_MEMO_MS = 5 * 60_000;
let capacityUntil = 0;
/** Solo en local: simula el corte para probar la web y el banco de conformidad (POST /admin/capacity). */
let capacitySim = false;

function nextUtcMidnight(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** ¿Es el error con el que Cloudflare corta los Durable Objects del plan gratuito al pasar su cupo diario? */
function isCapacityError(e: unknown): boolean {
  return /free tier|exceeded allowed|exceeded (its|the|your) daily|daily (request |usage )?limit/i.test(String((e as Error | null)?.message ?? e ?? ""));
}

function noteCapacity(ctx: ExecutionContext) {
  capacityUntil = Date.now() + CAPACITY_MEMO_MS;
  const cache = edgeCache();
  if (cache) ctx.waitUntil(cache.put(CAPACITY_KEY, new Response("1", { headers: { "Cache-Control": `public, max-age=${CAPACITY_MEMO_MS / 1000}` } })).catch(() => {}));
}

async function capacityFull(): Promise<boolean> {
  if (capacitySim || Date.now() < capacityUntil) return true;
  const hit = await edgeCache()?.match(CAPACITY_KEY).catch(() => undefined);
  if (!hit) return false;
  capacityUntil = Date.now() + 60_000;
  return true;
}

function overCapacity(h: Record<string, string>): Response {
  const until = nextUtcMidnight();
  return json(
    { error: "over_capacity", message: "xenxo ha llegado hoy al tope de su plan gratuito; vuelve a abrir a las 00:00 UTC", until },
    503,
    { ...h, "Cache-Control": "no-store", "Retry-After": String(Math.max(60, Math.min(3600, Math.ceil((until - Date.now()) / 1000)))) },
  );
}

/* ------------------------------------------------------------------ */
/* Contadores de visitas (ops.ts): sumas por día, nunca quién           */
/* ------------------------------------------------------------------ */

/** Lo contado se junta unos segundos y va al Directory en una sola llamada (o con la de /boot). */
const STATS_FLUSH_MS = 10_000;
const statQueue = new Map<string, number>();
let statFlushing = false;

function takeStats(): StatItem[] {
  const batch = [...statQueue].map(([k, n]) => {
    const [event, tag] = k.split("|") as [StatItem["event"], string];
    return { event, tag, n };
  });
  statQueue.clear();
  return batch;
}

function countStat(env: Env, ctx: ExecutionContext, event: Exclude<StatEvent, "signup" | "project">, tag: string, n = 1) {
  const k = `${event}|${tag}`;
  statQueue.set(k, (statQueue.get(k) ?? 0) + n);
  if (statFlushing) return;
  statFlushing = true;
  ctx.waitUntil(
    new Promise<void>((done) => setTimeout(done, env.RP_ID === "localhost" ? 300 : STATS_FLUSH_MS))
      .then(() => {
        statFlushing = false;
        const batch = takeStats();
        return batch.length ? directory(env).statsAdd(batch) : undefined;
      })
      .catch(() => {
        statFlushing = false;
      }),
  );
}

/** Para no contar dos veces la misma sesión: se recuerda un rato en esta instancia (no se guarda en ningún sitio). */
const counted = new Map<string, number>();
function firstTime(key: string, ttlMs: number): boolean {
  const now = Date.now();
  const t = counted.get(key);
  if (t !== undefined && now - t < ttlMs) return false;
  if (counted.size > 5000) for (const [k, v] of counted) if (now - v > 30 * 60_000) counted.delete(k);
  counted.set(key, now);
  return true;
}

function placeTag(chunkId: string): string {
  if (chunkId === PLACES.nexo) return "nexo";
  if (chunkId === PLACES.plaza) return "plaza";
  return DISTRICTS.find((d) => d.chunk === chunkId)?.id ?? "comunidad";
}

/** Una persona (no un agente) entra en un lugar: cuenta su entrada al mundo y el lugar, una vez por sesión. */
function countEntry(env: Env, ctx: ExecutionContext, p: Principal, chunkId: string, src: string | null) {
  if (p.kind === "agent") return;
  if (firstTime(`e:${p.sub}`, 30 * 60_000)) countStat(env, ctx, "enter", statTag(src));
  if (firstTime(`p:${p.sub}:${chunkId}`, 10 * 60_000)) countStat(env, ctx, "place", placeTag(chunkId));
}

/**
 * Amigos (friends.ts): quien tiene amigos y no les oculta dónde está ha entrado en un lugar. Va con
 * el pase o el WebSocket que ya se piden (sin petición nueva de la web), y solo con `fr` en la
 * sesión: sin amigos, ni se pregunta al Directory.
 */
function notePresence(env: Env, ctx: ExecutionContext, p: Principal, chunkId: string) {
  if (p.kind !== "user" || !p.fr) return;
  const uid = p.sub.replace(/^usr_/, "");
  ctx.waitUntil(
    directory(env)
      .seen(uid, chunkId)
      .catch((e) => {
        if (isCapacityError(e)) throw e;
      }),
  );
}

/**
 * Lo del embudo que trae una petición que ya se hace (la web lo guarda hasta entonces: net/funnel.ts):
 * `race=1`, la primera carrera terminada en ese navegador, y `clips=<n>`, los clips compartidos.
 */
function funnelOf(url: URL): { race: boolean; clips: number } | null {
  const race = url.searchParams.get("race") === "1";
  const clips = Math.max(0, Math.min(FUNNEL_MAX_CLIPS, Math.floor(Number(url.searchParams.get("clips")) || 0)));
  return race || clips ? { race, clips } : null;
}

function countFunnelOf(env: Env, ctx: ExecutionContext, f: { race: boolean; clips: number }, tag: string) {
  if (f.race) countStat(env, ctx, "race", tag);
  if (f.clips) countStat(env, ctx, "clip", tag, f.clips);
}

/** El embudo, al entrar en un lugar (WebSocket o pase): como mucho una vez por sesión cada rato, para que nadie lo infle. */
function countFunnel(env: Env, ctx: ExecutionContext, p: Principal, url: URL) {
  if (p.kind === "agent") return;
  const f = funnelOf(url);
  if (f && firstTime(`f:${p.sub}`, 10 * 60_000)) countFunnelOf(env, ctx, f, statTag(url.searchParams.get("src")));
}

/* ------------------------------------------------------------------ */
/* Entrar con Google (OpenID Connect, flujo de código + PKCE)           */
/* ------------------------------------------------------------------ */

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";

function googleEnabled(env: Env) {
  return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

/** Origen de la web al que volver: solo uno de los permitidos (nada de redirecciones abiertas). */
function webOrigin(env: Env, wanted: string | null): string {
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (wanted && allowed.includes(wanted)) return wanted;
  return allowed.find((o) => o.startsWith("https://")) ?? allowed[0] ?? "https://xenxo.io";
}

function back(origin: string, params: Record<string, string>) {
  const u = new URL("/", origin);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { Location: u.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

function googleUrl(env: Env, req: Request, start: { state: string; nonce: string; code_challenge: string }) {
  const u = new URL(GOOGLE_AUTH);
  u.searchParams.set("client_id", env.GOOGLE_CLIENT_ID!);
  u.searchParams.set("redirect_uri", new URL("/auth/google/callback", req.url).toString());
  u.searchParams.set("response_type", "code");
  // Solo "openid": Google nos da un identificador de la cuenta y nada más (ni email ni nombre).
  u.searchParams.set("scope", "openid");
  u.searchParams.set("state", start.state);
  u.searchParams.set("nonce", start.nonce);
  u.searchParams.set("code_challenge", start.code_challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("prompt", "select_account");
  return u.toString();
}

/**
 * Cambia el código de Google por su id_token y devuelve el identificador de la cuenta.
 * El token llega directamente de Google por TLS, así que (OpenID Connect §3.1.3.7) basta con
 * comprobar emisor, audiencia, caducidad y nonce.
 */
async function googleSubject(env: Env, req: Request, code: string, verifier: string, nonce: string): Promise<string | null> {
  const r = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: new URL("/auth/google/callback", req.url).toString(),
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!r.ok) return null;
  const { id_token } = (await r.json()) as { id_token?: string };
  const part = id_token?.split(".")[1];
  if (!part) return null;
  const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))) as {
    iss?: string;
    aud?: string;
    exp?: number;
    nonce?: string;
    sub?: string;
  };
  const issOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
  if (!issOk || claims.aud !== env.GOOGLE_CLIENT_ID || !claims.exp || claims.exp * 1000 < Date.now() || claims.nonce !== nonce || !claims.sub) return null;
  return claims.sub;
}

/**
 * Repos públicos de GitHub a través del servidor, cacheados una hora.
 * Así el navegador del visitante no habla con GitHub (ni le cede su IP) y no topamos con su límite.
 */
async function githubRepos(env: Env, ctx: ExecutionContext): Promise<Response> {
  const owner = env.GITHUB_OWNER || "xenxo-dev";
  const cacheKey = new Request(`https://cache.xenxo/github/${owner}`);
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const r = await fetch(`https://api.github.com/users/${encodeURIComponent(owner)}/repos?sort=updated&per_page=30`, {
    headers: { "User-Agent": "xenxo-world", Accept: "application/vnd.github+json" },
  });
  const list = r.ok ? ((await r.json()) as Record<string, unknown>[]) : [];
  const repos = list
    .filter((x) => !x.fork && !x.private)
    .slice(0, 12)
    .map((x) => ({
      name: x.name,
      description: x.description,
      html_url: x.html_url,
      stargazers_count: x.stargazers_count,
      language: x.language,
    }));
  const res = json({ owner, repos }, 200, { "Cache-Control": `public, max-age=${r.ok ? 3600 : 120}` });
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}

const GUEST_TTL_MS = 60 * 60 * 1000;
const AGENT_TTL_MS = 15 * 60 * 1000;
const USER_TTL_MS = 12 * 60 * 60 * 1000;
/** Lugares fijos del mundo (para denuncias de chat, exportación y baja de una cuenta). */
const CHAT_CHUNKS = [PLACES.nexo, PLACES.plaza, ...DISTRICTS.map((d) => d.chunk)];
const FIXED_CHUNKS = new Set(CHAT_CHUNKS);

/** Los chunks de la comunidad que existen, recordados un minuto en esta instancia. */
let communityCache: { ids: Set<string>; at: number } | null = null;
async function communityChunks(env: Env): Promise<Set<string>> {
  if (!communityCache || Date.now() - communityCache.at > 60_000) {
    communityCache = { ids: new Set(await directory(env).communityChunkIds()), at: Date.now() };
  }
  return communityCache.ids;
}

/**
 * ¿Existe este lugar? Solo se despierta (y se crea) el objeto de un chunk que es del mundo: el
 * nexo, la plaza, los distritos y los de la comunidad. Un id inventado no crea nada.
 */
async function knownChunk(env: Env, id: string): Promise<boolean> {
  if (FIXED_CHUNKS.has(id)) return true;
  if (!isCommunityChunk(id)) return false;
  if ((await communityChunks(env)).has(id)) return true;
  // Uno recién creado: se vuelve a mirar, como mucho cada 5 s (un id inventado no cuesta más).
  if (communityCache && Date.now() - communityCache.at > 5_000) communityCache = null;
  return (await communityChunks(env)).has(id);
}

/** Todos los lugares con chat (los fijos y los de la comunidad): exportar, borrar y moderar. */
async function allChatChunks(env: Env): Promise<string[]> {
  return [...CHAT_CHUNKS, ...(await communityChunks(env))];
}

/** Chunk del distrito donde vive el portal de un proyecto (null si es antiguo, sin parcela). */
function districtChunk(districtId: string | null | undefined): string | null {
  return districtById(districtId)?.chunk ?? null;
}

/** Deja el escaparate del nexo con los proyectos más nuevos (tras publicar, borrar u ocultar). */
async function syncShowcase(env: Env, dir: ReturnType<typeof directory>) {
  const rows = await dir.showcase(SHOWCASE_SLOTS.length);
  const items: ShowcaseItem[] = [];
  for (const r of rows) {
    const d = districtById(r.district);
    const i = parcelIndex(r.parcel);
    if (!d || i < 0) continue;
    const meta = await assetMeta(env.ASSETS, r.mesh_hash);
    const at = parcelSpawn(i);
    items.push({
      projectId: r.id,
      title: r.title,
      category: r.category,
      cover: r.cover_hash,
      mesh: meta && meta.triangles <= ASSET_BUDGETS.monument.maxTriangles ? { hash: r.mesh_hash, bounds: meta.bounds } : null,
      chunk: d.chunk,
      spawn: at.p,
      yaw: at.yaw,
    });
  }
  await chunk(env, PLACES.nexo).syncShowcase(items);
  // Y las máquinas-portal de las plazas de los distritos que las tienen (Arcade): sus juegos.
  for (const d of DISTRICTS) {
    const slots = cabinetSlots(d.id);
    if (!slots.length) continue;
    const games = await dir.showcase(slots.length, d.id);
    await chunk(env, d.chunk)
      .syncCabinets(games.map((g) => ({ projectId: g.id, title: g.title, category: g.category, cover: g.cover_hash })))
      .catch((e: Error) => console.warn("máquinas-portal:", d.id, e.message));
  }
  // Los anuncios de fachada (Distrito Cero): las portadas de los proyectos más nuevos de todos los distritos.
  for (const d of DISTRICTS) {
    const slots = billboardSlots(d.id);
    if (!slots.length) continue;
    const newest = rows.length >= slots.length ? rows : await dir.showcase(slots.length);
    await chunk(env, d.chunk)
      .syncBillboards(newest.slice(0, slots.length).map((g) => ({ projectId: g.id, title: g.title, category: g.category, cover: g.cover_hash })))
      .catch((e: Error) => console.warn("anuncios:", d.id, e.message));
  }
}

function inJurisdiction<T extends Rpc.DurableObjectBranded | undefined>(env: Env, ns: DurableObjectNamespace<T>): DurableObjectNamespace<T> {
  return env.DO_JURISDICTION === "eu" || env.DO_JURISDICTION === "fedramp" ? ns.jurisdiction(env.DO_JURISDICTION) : ns;
}

/** Vista RPC con los tipos de retorno originales (sin los envoltorios de serialización de RPC). */
type Api<T> = { [K in keyof T]: T[K] extends (...a: infer A) => infer R ? (...a: A) => Promise<Awaited<R>> : never };

/**
 * El objeto de un chunk. Antes de cada RPC le dice qué chunk es (bind): un objeto nuevo al que se
 * llega por RPC, sin pasar por fetch, no tiene otra forma de saberlo. fetch lo lleva en X-Chunk-Id.
 */
function chunk(env: Env, id: string) {
  if (isRemote(env, id)) return remoteChunk(env, id);
  return localChunk(env, id);
}

/** El objeto del chunk en Cloudflare, viva donde viva ahora (para moverlo de servidor). */
function localChunk(env: Env, id: string) {
  const ns = inJurisdiction(env, env.CHUNK);
  const stub = ns.get(ns.idFromName(id)) as unknown as Api<ChunkRoom> & { fetch(r: Request): Promise<Response> };
  // Los métodos del stub se llaman siempre sobre el stub (con otro `this` fallan) y no tienen
  // .apply/.call de verdad: cualquier propiedad de un stub es otra llamada RPC.
  const any = stub as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  return new Proxy(stub, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      if (prop === "fetch") return (r: Request) => stub.fetch(r);
      return async (...args: unknown[]) => {
        await stub.bind(id);
        return any[prop]!(...args);
      };
    },
  });
}

/** Huella del state de Google para la cookie que lo ata al navegador. */
async function stateHash(state: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`xg:${state}`)));
  return btoa(String.fromCharCode(...d)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Página de xenxo donde la persona da (o no) permiso a un juego. En local, la web de desarrollo. */
function consentOrigin(env: Env): string {
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (env.RP_ID === "localhost") return allowed[0] ?? "http://localhost:5173";
  return webOrigin(env, null);
}

/**
 * Rutas del proveedor OpenID Connect. Las que usan los juegos (descubrimiento, claves, token,
 * userinfo) están abiertas a cualquier origen y sin cookies; las de la pantalla de permiso, solo
 * a la web de xenxo y con la sesión de la persona.
 */
async function oidcRoutes(req: Request, env: Env, url: URL, h: Record<string, string>, open: Record<string, string>): Promise<Response | null> {
  const path = url.pathname;
  const issuer = url.origin;
  const dir = directory(env);
  const noStore = { "Cache-Control": "no-store", Pragma: "no-cache", "Referrer-Policy": "no-referrer" };

  if (path === "/.well-known/openid-configuration" && req.method === "GET") {
    return json(
      {
        issuer,
        authorization_endpoint: `${issuer}/oidc/authorize`,
        token_endpoint: `${issuer}/oidc/token`,
        userinfo_endpoint: `${issuer}/oidc/userinfo`,
        jwks_uri: `${issuer}/.well-known/jwks.json`,
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code"],
        subject_types_supported: ["pairwise"],
        id_token_signing_alg_values_supported: ["EdDSA"],
        scopes_supported: ["openid", "profile", "player", "avatar"],
        claims_supported: ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "name", "player_no", "avatar", "picture"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        prompt_values_supported: ["consent"],
        authorization_response_iss_parameter_supported: true,
      },
      200,
      { ...open, "Cache-Control": "public, max-age=300" },
    );
  }
  if (path === "/.well-known/jwks.json" && req.method === "GET") {
    return json(await dir.jwks(), 200, { ...open, "Cache-Control": "public, max-age=600" });
  }

  if (path === "/oidc/authorize" && req.method === "GET") {
    const q = Object.fromEntries([...url.searchParams.keys()].map((k) => [k, url.searchParams.get(k)]));
    const r = await dir.authorizeRequest(q);
    const web = consentOrigin(env);
    if (r.ok) return back(web, { autorizar: r.request });
    // Sin juego o sin dirección de vuelta válidos no se redirige a ningún sitio de fuera.
    if (!r.redirect) return back(web, { autorizar_error: r.error });
    return new Response(null, { status: 302, headers: { Location: r.redirect, ...noStore } });
  }

  // Juego abierto dentro de xenxo: la web de xenxo pide el permiso por él (respuesta por postMessage).
  if (path === "/oidc/embedded" && req.method === "POST") {
    if (!h["Access-Control-Allow-Origin"]) return json({ error: "forbidden" }, 403, noStore);
    const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
    const q: Record<string, string | null> = {};
    for (const k of ["response_type", "client_id", "redirect_uri", "scope", "state", "nonce", "code_challenge", "code_challenge_method", "prompt", "max_age"]) {
      const v = body[k];
      q[k] = typeof v === "string" ? v.slice(0, 600) : null;
    }
    // Solo el juego de «Entrar con xenxo» que declara el proyecto abierto (no otro del mismo dominio).
    if (!(await dir.embeddedClientOk(body.project_id, q.client_id))) {
      return json({ error: "invalid_client", message: "ese juego no es el de este proyecto (xenxo.clientId en su xenxo.json)" }, 400, { ...h, ...noStore });
    }
    const r = await dir.authorizeRequest(q, true);
    return r.ok ? json({ request: r.request }, 200, { ...h, ...noStore }) : json({ error: r.error, message: r.message }, 400, { ...h, ...noStore });
  }

  if (path === "/oidc/token" && req.method === "POST") {
    let body: Record<string, unknown> = {};
    const type = req.headers.get("Content-Type") ?? "";
    const text = await req.text();
    if (text.length > 8192) return json({ error: "invalid_request" }, 400, { ...open, ...noStore });
    if (type.includes("application/json")) {
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return json({ error: "invalid_request" }, 400, { ...open, ...noStore });
      }
    } else body = Object.fromEntries(new URLSearchParams(text));
    const r = await dir.exchangeCode(body, issuer);
    return r.ok ? json(r.data, 200, { ...open, ...noStore }) : json({ error: r.error, error_description: r.message }, r.status, { ...open, ...noStore });
  }

  if (path === "/oidc/userinfo" && (req.method === "GET" || req.method === "POST")) {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const claims = token ? await dir.userinfo(token, issuer) : null;
    if (!claims) return json({ error: "invalid_token" }, 401, { ...open, ...noStore, "WWW-Authenticate": 'Bearer error="invalid_token"' });
    return json(claims, 200, { ...open, ...noStore });
  }

  // Pantalla de permiso (solo la web de xenxo): qué pide el juego y la respuesta de la persona.
  const reqm = path.match(/^\/oidc\/request\/(ar_[A-Za-z0-9_-]{10,40})$/);
  if (reqm) {
    const p = await bearer(req, env);
    const uid = p ? userIdOf(p) : null;
    if (req.method === "GET") {
      const r = await dir.requestInfo(reqm[1], uid);
      return r.ok ? json(r.data, 200, { ...h, ...noStore }) : failure(r, { ...h, ...noStore });
    }
    if (req.method === "POST") {
      const { approve } = await readJson(req);
      // auth_time: cuándo entró la persona en xenxo (lo dice su sesión), no cuándo pulsó «Permitir».
      const authTime = p && p.kind === "user" ? p.exp - USER_TTL_MS : Date.now();
      const r = await dir.decide(reqm[1], uid, approve === true, authTime, issuer);
      return r.ok ? json(r.data, 200, { ...h, ...noStore }) : failure(r, { ...h, ...noStore });
    }
  }
  return null;
}

/** Vacía la parcela de un proyecto: su portal, lo que construyeron sus agentes y los agentes conectados. */
async function clearParcel(env: Env, district: string | null | undefined, projectId: string, agents: string[]) {
  const c = districtChunk(district);
  if (!c) return;
  const room = chunk(env, c);
  await room.removeStand(projectId);
  await room.purgeOwner(`prj_${projectId}`);
  if (agents.length) await room.kick(agents);
}

/** El nodo que atiende ahora este chunk (null = Cloudflare). Lee las rutas ya cargadas (loadRoutes). */
function nodeFor(_env: Env, id: string): { id: string; name: string; url: string } | null {
  const r = currentRoutes();
  const nid = r.chunks[id];
  const n = nid ? r.nodes[nid] : undefined;
  return nid && n ? { id: nid, ...n } : null;
}

/** ¿Vive este chunk en un nodo? */
function isRemote(env: Env, id: string): boolean {
  return !!nodeFor(env, id);
}

/** Carga las rutas de los nodos: antes de cualquier chunk(env, id). */
async function routes(env: Env, force = false) {
  await loadRoutes(() => directory(env).nodeRoutes(), force);
}

/**
 * La clave con la que se firma lo que va a los nodos: DISTRICT_SIGNING_KEY si está (secreto), si no la
 * que guarda el Directory (se crea al dar de alta el primer nodo). En memoria 10 minutos.
 */
let nodeKeyMem: { at: number; jwk: string | null } | null = null;
async function signingKey(env: Env): Promise<string | null> {
  if (env.DISTRICT_SIGNING_KEY) return env.DISTRICT_SIGNING_KEY;
  if (nodeKeyMem && Date.now() - nodeKeyMem.at < (nodeKeyMem.jwk ? 600_000 : 60_000)) return nodeKeyMem.jwk;
  const k = await directory(env).nodeSigningKey(false);
  nodeKeyMem = { at: Date.now(), jwk: k?.privateJwk ?? null };
  return nodeKeyMem.jwk;
}

/**
 * Un chunk de un nodo, con la misma forma que el de aquí: cada método es una llamada HTTPS firmada
 * (solo los de REMOTE_METHODS, con `aud` = el nodo) y fetch lleva el estado público.
 */
function remoteChunk(env: Env, id: string, node: { id: string; url: string } | null = nodeFor(env, id)) {
  if (!node) throw new Error("ese chunk no vive en ningún nodo");
  const host = node.url.replace(/\/+$/, "");
  const call = async (method: string, args: unknown[]) => {
    if (!REMOTE_METHODS.has(method)) throw new Error(`método remoto no permitido: ${method}`);
    const body = JSON.stringify(args);
    const key = await signingKey(env);
    if (!key) throw new Error("no hay clave para firmar a los nodos");
    const token = await signRemote(key, { typ: "rpc", aud: node.id, chunk: id, method, body: await sha256B64(body), exp: Date.now() + CALL_TTL_MS });
    const r = await fetch(`${host}/rpc/${encodeURIComponent(id)}/${method}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Xenxo-Call": token }, body });
    if (!r.ok) throw new Error(`nodo ${node.id}: ${method} → ${r.status}`);
    return (await r.json()) as unknown;
  };
  return new Proxy({} as Api<ChunkRoom> & { fetch(r: Request): Promise<Response> }, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      if (prop === "fetch") return (r: Request) => fetch(`${host}/chunk/${encodeURIComponent(id)}${new URL(r.url).pathname}`);
      return (...args: unknown[]) => call(prop, args);
    },
  });
}

/** URL del WebSocket de un chunk para quien ya tiene su token de sesión (pase si vive fuera). */
/**
 * ¿Está cerrado este chunk para esta persona? Un distrito «próximamente» solo admite a moderación
 * (y a la clave de administración). Solo cuesta una llamada al Directory al intentar entrar en uno.
 */
async function closedFor(env: Env, chunkId: string, p: Principal): Promise<boolean> {
  // Un distrito de la comunidad: abierto si está aprobado; si no, solo su autor y moderación.
  if (isCommunityChunk(chunkId)) return !p.scopes.includes("admin") && !(await directory(env).districtAccess(chunkId, userIdOf(p)));
  if (!DISTRICTS.some((d) => d.chunk === chunkId && d.soon)) return false;
  if (p.scopes.includes("admin")) return false;
  const uid = userIdOf(p);
  return !(uid && (await directory(env).isModerator(uid)));
}
const SOON = { error: "soon", message: "este distrito abrirá pronto" };
/** El nodo que lleva este distrito no responde (nodes.ts). */
const UNAVAILABLE = { error: "district_unavailable", message: "este distrito no está disponible ahora; vuelve a intentarlo en un rato" };

/**
 * ¿Sigue viva la sesión de esta persona? Una sesión recién firmada (menos de 10 minutos: la web la
 * renueva al abrirse) se da por buena sin preguntar; una más vieja se comprueba con la cuenta (que
 * exista y que no se hayan cerrado sus sesiones). Invitados y agentes: su token ya es corto.
 */
async function sessionAlive(env: Env, p: Principal): Promise<boolean> {
  if (p.kind !== "user") return true;
  if (p.exp - USER_TTL_MS > Date.now() - 10 * 60_000) return true;
  const uid = userIdOf(p);
  return !!uid && (await directory(env).sessionOk(uid, p.sv ?? 0));
}

/**
 * Vuelve a poner en el nexo las puertas de los distritos de la comunidad aprobados (fase 3). Se
 * llama al aprobar, ocultar, cambiar o borrar uno: pocas veces, así que se mira R2 sin caché.
 */
async function syncCommunityGates(env: Env, dir: ReturnType<typeof directory>) {
  const gates: CommunityGate[] = [];
  for (const d of await dir.communityDistricts()) {
    const m = await assetMeta(env.ASSETS, d.manifest.emblem);
    gates.push({
      chunk_id: d.chunk_id,
      name: { es: d.manifest.name.es, en: d.manifest.name.en },
      color: d.manifest.color,
      cover: d.manifest.cover,
      emblem: m ? { lods: [{ hash: d.manifest.emblem, tris: m.triangles }], bounds: m.bounds } : undefined,
    });
  }
  await chunk(env, PLACES.nexo).setCommunityGates(communityGates(gates));
}

/** Medidas de los modelos del sistema (los de la forja se pueden usar en un distrito sin subirlos). */
const SYSTEM_MODELS = new Map<string, ModelInfo>(
  Object.values(SEED_ASSETS).flatMap((a) => a.lods.map((l) => [l.hash, { triangles: l.tris, bytes: l.bytes, bounds: l.bounds }] as const)),
);

/**
 * Lee y comprueba una ficha de distrito como el kit: esquema, presupuestos y posiciones, con las
 * medidas que guardó el servidor al subir cada modelo (nunca las que diga el cliente).
 */
async function checkSubmission(env: Env, req: Request): Promise<{ ok: true; sub: DistrictSubmission; models: Record<string, ModelInfo> } | { ok: false; status: number; body: Record<string, unknown> }> {
  const text = await req.text();
  if (text.length > 512 * 1024) return { ok: false, status: 413, body: { error: "too_large", message: "la ficha pasa de 512 KB" } };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, body: { error: "bad_manifest", message: "la ficha no es JSON" } };
  }
  const parsed = DistrictSubmission.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, status: 400, body: { error: "bad_manifest", message: "la ficha no cumple el esquema (xenxo.district/0)", detail: parsed.error.issues.slice(0, 20) } };
  }
  const sub = parsed.data;
  const models: Record<string, ModelInfo> = {};
  for (const f of submissionFiles(sub)) {
    if (f.kind !== "model" || models[f.hash]) continue;
    const sys = SYSTEM_MODELS.get(f.hash);
    if (sys) { models[f.hash] = sys; continue; }
    const head = await env.ASSETS.head(assetKey(f.hash));
    const m = head?.customMetadata;
    if (m) models[f.hash] = { triangles: Number(m.tris ?? 0), bytes: Number(m.bytes ?? head!.size), bounds: m.bounds ? JSON.parse(m.bounds) : null };
  }
  const problems = checkDistrict(sub, models);
  if (problems.length) {
    return {
      ok: false,
      status: 422,
      body: {
        error: "district_problems",
        message: `la ficha tiene ${problems.length} problema(s)`,
        // En `detail`, como los demás errores: cada problema con su código, dónde está y su explicación.
        detail: problems.map((p) => ({ ...p, es: describeDistrictProblem(p, "es"), en: describeDistrictProblem(p, "en") })),
      },
    };
  }
  return { ok: true, sub, models };
}

async function socketFor(env: Env, req: Request, chunkId: string, p: Principal, token: string): Promise<string> {
  const node = nodeFor(env, chunkId);
  if (node) {
    const key = await signingKey(env);
    if (!key) throw new Error("no hay clave para firmar a los nodos");
    const ticket = await signRemote(key, { typ: "ticket", aud: node.id, chunk: chunkId, principal: p, exp: Date.now() + TICKET_TTL_MS });
    const u = new URL(`${node.url.replace(/\/+$/, "")}/chunk/${encodeURIComponent(chunkId)}/ws`);
    u.protocol = u.protocol === "http:" ? "ws:" : "wss:";
    u.searchParams.set("ticket", ticket);
    return u.toString();
  }
  const u = new URL(`/chunk/${encodeURIComponent(chunkId)}/ws`, req.url);
  u.protocol = u.protocol === "http:" ? "ws:" : "wss:";
  u.searchParams.set("token", token);
  return u.toString();
}

/* --- Nodos: traslados, relevo y comprobaciones (nodes.ts) ------------------------------------ */

type ChunkDumpOf = Awaited<ReturnType<ChunkRoom["dumpState"]>>;

/**
 * Lleva un distrito a Cloudflare o a un nodo: copia lo de la gente de donde está ahora y después
 * cambia la ruta. Al ir a un nodo, guarda ya su primera copia en R2 (por si el nodo cae pronto).
 */
async function moveChunk(env: Env, id: string, to: unknown, moderator: string): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string; message: string }> {
  const dir = directory(env);
  const host = await dir.chunkHost(id);
  const fromNode = host && host.state === "node" ? await dir.nodeOf(host.node_id) : null;
  const source = fromNode ? remoteChunk(env, id, fromNode) : localChunk(env, id);
  if (to === "cloudflare") {
    if (!host) return { ok: true, data: { chunk: id, to: "cloudflare", unchanged: true } };
    const dump = fromNode ? ((await source.dumpState()) as ChunkDumpOf) : null;
    const r = dump ? await localChunk(env, id).loadState(dump) : null;
    if (dump) await teachFlags(env, localChunk(env, id));
    await dir.setChunkHost(moderator, id, null, "node");
    await forgetRoutes();
    return { ok: true, data: { chunk: id, to: "cloudflare", ...(r ?? {}) } };
  }
  if (typeof to !== "string") return { ok: false, status: 400, error: "bad_request", message: "to: cloudflare o el id de un nodo" };
  const node = await dir.nodeOf(to);
  if (!node || node.disabled) return { ok: false, status: 404, error: "not_found", message: "ese nodo no existe o está apagado" };
  if (fromNode?.id === node.id) return { ok: true, data: { chunk: id, to: node.id, unchanged: true } };
  const alive = await nodeAlive(node.id, node.url, true);
  if (!alive.ok) return { ok: false, status: 502, error: "node_unreachable", message: "el nodo no responde o no es quien dice ser (GET /node)" };
  if (!nodeAccepts(alive.chunks, id)) return { ok: false, status: 409, error: "node_refuses", message: "ese nodo no acepta este distrito (su HOSTED_CHUNKS)" };
  const target = remoteChunk(env, id, node);
  const dump = (await source.dumpState()) as ChunkDumpOf;
  const r = await target.loadState(dump);
  await teachFlags(env, target);
  await env.ASSETS.put(snapshotKey(id), JSON.stringify(dump), { httpMetadata: { contentType: "application/json" } });
  await dir.setChunkHost(moderator, id, node.id, "node");
  await dir.snapshotSaved(id, (await target.stateRev()) as string);
  await forgetRoutes();
  return { ok: true, data: { chunk: id, to: node.id, ...(r as object) } };
}

/** Un distrito vuelve a Cloudflare con la última copia que hay en R2 (su nodo cayó o se apagó). */
async function fallbackChunk(env: Env, host: ChunkHostRow, moderator: string | null, reason: string): Promise<void> {
  const obj = await env.ASSETS.get(snapshotKey(host.chunk_id));
  if (obj) await localChunk(env, host.chunk_id).loadState(JSON.parse(await obj.text()) as ChunkDumpOf);
  await teachFlags(env, localChunk(env, host.chunk_id));
  await directory(env).setChunkHost(moderator, host.chunk_id, host.node_id, "fallback", obj ? reason : `${reason} (sin copia)`);
}

/**
 * Una ronda (cron cada 2 minutos, o /mod/nodes/check): salud de cada nodo, copia en R2 de los
 * distritos que cambiaron y relevo a Cloudflare de los nodos que llevan NODE_FAILS_TO_FALLBACK fallos seguidos.
 */
async function runNodeChecks(env: Env): Promise<{ checked: number; down: string[]; snapshots: string[]; fallback: string[] }> {
  const out = { checked: 0, down: [] as string[], snapshots: [] as string[], fallback: [] as string[] };
  // Sin nodos (lo normal), sale sin despertar al Directory: las rutas vacías se guardan 5 minutos.
  await routes(env);
  if (!Object.keys(currentRoutes().nodes).length) return out;
  const dir = directory(env);
  const { nodes, hosts } = await dir.listNodes();
  const active = nodes.filter((n) => !n.disabled);
  if (!active.length) return out;
  const results = await Promise.all(active.map(async (n) => ({ id: n.id, ok: (await nodeAlive(n.id, n.url, true)).ok })));
  out.checked = results.length;
  const healthy = new Set(results.filter((r) => r.ok).map((r) => r.id));
  out.down = await dir.nodeHealth(results);
  for (const hst of hosts) {
    if (hst.state !== "node" || !healthy.has(hst.node_id)) continue;
    const node = active.find((n) => n.id === hst.node_id)!;
    try {
      const room = remoteChunk(env, hst.chunk_id, node);
      const rev = (await room.stateRev()) as string;
      if (rev === hst.snapshot_rev) continue;
      const dump = await room.dumpState();
      await env.ASSETS.put(snapshotKey(hst.chunk_id), JSON.stringify(dump), { httpMetadata: { contentType: "application/json" } });
      await dir.snapshotSaved(hst.chunk_id, rev);
      out.snapshots.push(hst.chunk_id);
    } catch (e) {
      console.warn("copia del distrito", hst.chunk_id, (e as Error).message);
    }
  }
  for (const id of out.down) {
    for (const hst of hosts) {
      if (hst.node_id !== id || hst.state !== "node") continue;
      await fallbackChunk(env, hst, null, "el nodo no responde");
      out.fallback.push(hst.chunk_id);
    }
    await notify(env, { event: "node.down", id, chunks: out.fallback.length });
  }
  if (out.fallback.length) await forgetRoutes();
  return out;
}

function directory(env: Env) {
  const ns = inJurisdiction(env, env.DIRECTORY);
  return ns.get(ns.idFromName("directory")) as unknown as Api<Directory>;
}

/**
 * Los distritos como los ve la web: los del sistema y, detrás, los de la comunidad aprobados (sin
 * parcelas, de momento, y sin el contacto de su autor). `remote`: vive en un nodo (hay que pedir
 * pase para entrar) y quién lo aloja.
 */
function districtsView(env: Env, fixed: Awaited<ReturnType<Directory["districts"]>>, approved: CommunityDistrict[]) {
  const community = approved.map((d) => ({
    id: d.slug,
    chunk_id: d.chunk_id,
    category: "community",
    color: d.manifest.color,
    name: d.manifest.name,
    desc: d.manifest.description,
    theme: d.manifest.theme,
    cover: d.manifest.cover,
    emblem: d.manifest.emblem,
    author: d.author,
    parcels: [],
    community: true,
  }));
  return [...fixed, ...community].map((d) => {
    const node = nodeFor(env, d.chunk_id);
    return node ? { ...d, remote: true, host: node.name } : d;
  });
}

/* --- Lo que el panel pide al abrirse: una petición (GET /boot) en vez de seis ------------------ */

/** La respuesta entera, en la caché del centro de datos: una ráfaga de visitas no despierta nada. */
const BOOT_KEY = "https://xenxo-cache.local/boot";
const BOOT_TTL_S = 20;
/** Lo del Directory (distritos, proyectos, jams e interruptores): cambia poco, y lo que lo cambia lo borra de aquí. */
const BOOT_DIR_KEY = "https://xenxo-cache.local/boot-dir";
const BOOT_DIR_TTL_S = 90;
/** Los marcadores de los distritos para el panel: cinco minutos (dentro del mundo van en vivo, por el WebSocket). */
const SCORES_KEY = "https://xenxo-cache.local/scores";
const SCORES_TTL_S = 300;
/** Lo que cambia lo que enseña /boot: al terminar bien, se saca de la caché de este centro de datos. */
const BOOT_CHANGERS = /^\/(?:projects|mod|admin|me\/district)(?:\/|$)/;

async function purgeBoot() {
  const cache = edgeCache();
  await Promise.all([cache?.delete(BOOT_KEY), cache?.delete(BOOT_DIR_KEY)]).catch(() => undefined);
}

/** El estado público de un lugar (cuánta gente hay y lo último que ha cambiado), 15 s en la caché. */
async function chunkState(env: Env, ctx: ExecutionContext, chunkId: string): Promise<{ status: number; body: string } | null> {
  const cache = edgeCache();
  const key = new Request(`https://xenxo-cache.local/state/${chunkId}`);
  const hit = await cache?.match(key);
  if (hit) return { status: 200, body: await hit.text() };
  let r: Response;
  try {
    r = await chunk(env, chunkId).fetch(new Request("https://do/state", { headers: { "X-Chunk-Id": chunkId } }));
  } catch (e) {
    if (isCapacityError(e)) throw e;
    return null;
  }
  if (r.status >= 500) return null;
  const body = await r.text();
  if (r.ok && cache) ctx.waitUntil(cache.put(key, new Response(body, { headers: { "Cache-Control": "public, max-age=15" } })));
  return { status: r.status, body };
}

/** Los marcadores del sistema de cada distrito abierto (JSON), en la caché cinco minutos. */
async function scoresText(env: Env, ctx: ExecutionContext): Promise<string> {
  const cache = edgeCache();
  const key = new Request(SCORES_KEY);
  const hit = await cache?.match(key);
  if (hit) return hit.text();
  const districts = [];
  for (const d of DISTRICTS.filter((x) => !x.soon)) {
    let boards: unknown[] = [];
    try {
      const r = await chunk(env, d.chunk).fetch(new Request("https://do/boards", { headers: { "X-Chunk-Id": d.chunk } }));
      if (r.ok) boards = (await r.json()) as unknown[];
    } catch (e) {
      if (isCapacityError(e)) throw e;
    }
    if (Array.isArray(boards) && boards.length) districts.push({ id: d.id, name: d.name, color: d.color, boards });
  }
  const body = JSON.stringify({ districts, at: Date.now() });
  if (cache) ctx.waitUntil(cache.put(key, new Response(body, { headers: { "Cache-Control": `public, max-age=${SCORES_TTL_S}` } })));
  return body;
}

type BootDir = Awaited<ReturnType<Directory["bootData"]>>;

async function bootDir(env: Env, ctx: ExecutionContext): Promise<BootDir> {
  const cache = edgeCache();
  const key = new Request(BOOT_DIR_KEY);
  const hit = await cache?.match(key);
  if (hit) return (await hit.json()) as BootDir;
  // De paso se lleva lo que hubiera contado (visitas y entradas): no gasta otra llamada.
  const data = await directory(env).bootData(takeStats());
  if (cache) ctx.waitUntil(cache.put(key, new Response(JSON.stringify(data), { headers: { "Cache-Control": `public, max-age=${BOOT_DIR_TTL_S}` } })));
  return data;
}

type LiveState = { online: number; agents_online: number; entities: number; recent_events: { ts: number }[] };

async function bootResponse(env: Env, ctx: ExecutionContext): Promise<Response> {
  const cache = edgeCache();
  const key = new Request(BOOT_KEY);
  const hit = await cache?.match(key);
  if (hit) return hit;
  const d = await bootDir(env, ctx);
  const [scores, ...states] = await Promise.all([scoresText(env, ctx), chunkState(env, ctx, PLACES.nexo), chunkState(env, ctx, PLACES.plaza)]);
  // El nexo y la plaza juntos: cuánta gente hay en el mundo y qué ha cambiado.
  const live = states.flatMap((x) => (x && x.status === 200 ? [JSON.parse(x.body) as LiveState] : []));
  const body = JSON.stringify({
    districts: districtsView(env, d.districts, d.community),
    projects: d.projects,
    jams: d.jams,
    meetups: d.meetups,
    flags: d.flags,
    scores: JSON.parse(scores) as unknown,
    live: live.length
      ? {
          online: live.reduce((n, x) => n + x.online, 0),
          agents_online: live.reduce((n, x) => n + x.agents_online, 0),
          entities: live.reduce((n, x) => n + x.entities, 0),
          recent_events: live.flatMap((x) => x.recent_events).sort((a, b) => b.ts - a.ts).slice(0, 10),
        }
      : null,
    at: Date.now(),
  });
  const res = new Response(body, { headers: { "Content-Type": "application/json", ...SECURITY_HEADERS, "Cache-Control": `public, max-age=${BOOT_TTL_S}` } });
  if (cache) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

/* --- Interruptores de emergencia (ops.ts) ------------------------------------------------------- */

/** Dice a los lugares lo que moderación tiene cerrado (el chat y la zona de pruebas). Devuelve los que no contestaron. */
async function pushFlags(env: Env, flags: Flags, only?: string[]): Promise<string[]> {
  // El nexo no tiene ni chat ni zona de pruebas.
  const places = only ?? (await allChatChunks(env)).filter((c) => c !== PLACES.nexo);
  const failed: string[] = [];
  for (const c of places) {
    await chunk(env, c)
      .setFlags({ chat: flags.chat, sandbox: flags.sandbox })
      .catch((e: Error) => {
        failed.push(c);
        console.warn("interruptores:", c, e.message);
      });
  }
  return failed;
}

/** Un lugar recién traído o montado (traslado, relevo, distrito nuevo) aprende lo que hay cerrado ahora. */
async function teachFlags(env: Env, room: { setFlags(f: { chat: boolean; sandbox: boolean }): Promise<unknown> }) {
  try {
    const f = await directory(env).flags();
    await room.setFlags({ chat: f.chat, sandbox: f.sandbox });
  } catch (e) {
    console.warn("interruptores:", (e as Error).message);
  }
}

/** Cuerpos de la restauración (tools/backup/restore.mjs): páginas de filas, el volcado de un lugar y un archivo. */
const RESTORE_PAGE_BYTES = 2 * 1024 * 1024;
const RESTORE_CHUNK_BYTES = 16 * 1024 * 1024;
const RESTORE_ASSET_BYTES = 32 * 1024 * 1024;

function cors(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get("Origin") ?? "";
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim());
  return allowed.includes(origin)
    ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      }
    : {};
}

/** Cabeceras de seguridad de todas las respuestas de la API: solo HTTPS y sin adivinar tipos. */
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
};

function json(data: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...SECURITY_HEADERS, ...headers } });
}

/** Carné público (xenxo.io/p/<n>): un minuto en la caché del borde, también los «no existe». */
const PLAYER_CARD_TTL = 60;

function edgeCache(): Cache | undefined {
  return (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
}

function cardCacheKey(reqUrl: string, no: number): Request {
  return new Request(new URL(`/players/${no}`, reqUrl).toString());
}

/** Al cambiar la visibilidad o borrar la cuenta, el carné deja de servirse desde la caché al momento. */
async function purgeCard(reqUrl: string, no: number | null | undefined) {
  if (no === null || no === undefined) return;
  await edgeCache()?.delete(cardCacheKey(reqUrl, no)).catch(() => false);
}

function withHeaders(res: Response, h: Record<string, string>): Response {
  return new Response(res.body, { status: res.status, headers: { ...Object.fromEntries(res.headers), ...h } });
}

function failure(r: { status: number; error: string; message: string; detail?: unknown }, h: Record<string, string>) {
  return json({ error: r.error, message: r.message, detail: r.detail }, r.status, h);
}

/**
 * El cuerpo de una petición, leído con tope: se corta en cuanto pasa de `max` bytes (no se lee
 * entero en memoria para medirlo después).
 */
export async function readCapped(req: Request, max: number): Promise<string> {
  const declared = Number(req.headers.get("Content-Length") ?? "0");
  if (declared > max) throw new Error("too_large");
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error("too_large");
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.byteLength;
  }
  return new TextDecoder().decode(all);
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await readCapped(req, 64 * 1024);
  try {
    const v = JSON.parse(text || "{}");
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function bearer(req: Request, env: Env): Promise<Principal | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  return token ? verifyToken(token, env.TOKEN_SECRET) : null;
}

/** Una sesión se puede renovar como mucho este tiempo desde que se entró (después, a entrar otra vez). */
const SESSION_MAX_MS = 30 * 86_400_000;

/**
 * Sesión de una persona. `auth` es cuándo entró de verdad (con passkey o Google): las renovaciones
 * lo conservan. `sv` es la versión de sesiones de la cuenta: «cerrar sesión en todos los
 * dispositivos» la sube y las sesiones anteriores dejan de renovarse y de entrar en el mundo.
 */
async function userToken(u: UserRow, env: Env, authAt = Date.now()) {
  const p: Principal = {
    sub: `usr_${u.id}`,
    kind: "user",
    scopes: ["upload"],
    exp: Date.now() + USER_TTL_MS,
    sv: u.session_epoch ?? 0,
    auth: authAt,
    name: u.display_name,
    // Sin personaje propio, el de serie de la cuenta: los demás la ven siempre igual (no según la sesión).
    avatar: u.avatar_hash ? { hash: u.avatar_hash, format: u.avatar_format ?? "glb" } : await defaultAvatarFor(u.id),
    ...(u.player_no != null ? { no: u.player_no } : {}),
  };
  // Su inventario de armas (§9 octies ter): lo lee el distrito con armas sin preguntar a nadie.
  const w = (u.weapons ?? "").split(",").filter((x) => isWeaponId(x) && x !== WEAPON_DEFAULT);
  if (w.length) p.w = w;
  // Con amigos y sin ocultarles dónde está: al entrar en un lugar se apunta cuál (friends.ts).
  if ((u.friends_n ?? 0) > 0 && !u.presence_hidden) p.fr = 1;
  // Los colores del coche que le dan sus insignias (cars.ts del protocolo).
  const cp = paintsFromBadges((u.badge_ids ?? "").split(",").filter(Boolean));
  if (cp.length) p.cp = cp;
  return { token: await signToken(p, env.TOKEN_SECRET), principal: p, user: u };
}

/**
 * Sesión nueva con datos nuevos (nombre, personaje…) a partir de la que hay: conserva cuándo se
 * entró y no vale si la sesión ya no es de la versión actual de la cuenta.
 */
async function reissue(from: Principal, u: UserRow, env: Env) {
  if ((from.sv ?? 0) !== (u.session_epoch ?? 0)) throw new Error("session_expired");
  return userToken(u, env, from.auth ?? Date.now());
}

const userIdOf = (p: Principal) => (p.kind === "user" ? p.sub.replace(/^usr_/, "") : null);

const worker = {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const h = cors(req, env);
    // Lo que usan los juegos de cualquier dominio («Entrar con xenxo»): abierto, sin cookies.
    const publicOidc = path.startsWith("/.well-known/") || path === "/oidc/token" || path === "/oidc/userinfo";
    const open = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Max-Age": "600",
    };

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: publicOidc ? open : h });
    if (!env.TOKEN_SECRET) return json({ error: "TOKEN_SECRET no configurado" }, 500, h);
    // Fuera de local, nunca los valores de ejemplo de .dev.vars.example (son públicos).
    if (env.RP_ID !== "localhost" && env.TOKEN_SECRET === EXAMPLE_TOKEN_SECRET) {
      return json({ error: "TOKEN_SECRET de ejemplo: pon uno largo y aleatorio con wrangler secret" }, 500, h);
    }

    try {
      // Solo en local: simular el día de corte, para ver cómo lo cuenta la web y para el banco de conformidad.
      if (env.RP_ID === "localhost") {
        if (path === "/admin/capacity" && req.method === "POST") {
          const p = await bearer(req, env);
          if (!p?.scopes.includes("admin")) return json({ error: "forbidden" }, 403, h);
          capacitySim = (await readJson(req)).full === true;
          return json({ full: capacitySim }, 200, h);
        }
        if (capacitySim && path !== "/health" && !path.startsWith("/assets/") && !path.startsWith("/s/")) return overCapacity(h);
      }
      // Dónde vive cada distrito (nodos): en memoria 30 s, luego la caché del centro de datos.
      if (path !== "/health" && !path.startsWith("/assets/") && !path.startsWith("/s/")) await routes(env);
      // La clave pública con la que los nodos comprueban lo que firma este Worker (no es secreta).
      if (path === "/nodes/key" && req.method === "GET") {
        // Sale de la clave en memoria (signingKey): un visitante insistente no despierta al Directory.
        const priv = await signingKey(env);
        const k = priv ? publicJwk(priv) : null;
        return k ? new Response(JSON.stringify(k), { headers: { ...h, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } }) : json({ error: "not_found" }, 404, h);
      }
      // `capacity: "full"`: hoy se ha pasado un límite diario del plan gratuito (la web lo avisa).
      if (path === "/health") {
        const full = await capacityFull();
        return json({ ok: true, protocol: 0, ...(full ? { capacity: "full", until: nextUtcMidnight() } : {}) }, 200, { ...h, "Cache-Control": "no-store" });
      }

      if (path === "/github/repos" && req.method === "GET") {
        const r = await githubRepos(env, ctx);
        return new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...h } });
      }

      /* --- «Entrar con xenxo»: proveedor OpenID Connect para juegos --- */
      if (path.startsWith("/.well-known/") || path.startsWith("/oidc/")) {
        const r = await oidcRoutes(req, env, url, h, open);
        if (r) return r;
      }

      /* --- Invitados y agentes --- */
      // Lo que se puede pedir sin cuenta, con límite por dirección de red.
      const anon: LimitKind | null =
        path === "/auth/guest" ? "guest"
        : path.startsWith("/auth/") && req.method !== "GET" ? "auth"
        : path === "/auth/google/start" ? "auth"
        : path === "/reports" ? "report"
        : path === "/oidc/authorize" || path === "/oidc/token" ? "oidc"
        : path === "/assets" && req.method === "POST" ? "upload"
        : null;
      if (anon && !(await limit(env, anon, req))) {
        return path === "/auth/google/start" ? back(webOrigin(env, null), { auth_error: "rate_limited" }) : json(SLOW_DOWN, 429, { ...h, "Retry-After": "60" });
      }

      if (path === "/auth/guest" && req.method === "POST") {
        const p: Principal = { sub: randomId("g_"), kind: "guest", scopes: [], exp: Date.now() + GUEST_TTL_MS };
        return json({ token: await signToken(p, env.TOKEN_SECRET), principal: p }, 200, h);
      }
      if (path === "/auth/agent" && req.method === "POST") {
        const key = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
        // Clave de parcela (la crea su dueño en la web): construye solo ahí.
        if (key.startsWith("xk_")) {
          const g = await directory(env).resolveAgentKey(key);
          if (!g) return json({ error: "unauthorized", message: "clave no válida o revocada (o el proyecto ya no está publicado)" }, 401, h);
          const p: Principal = {
            sub: `agt_${g.key_id}`,
            kind: "agent",
            scopes: ["build", "upload"],
            exp: Date.now() + AGENT_TTL_MS,
            name: g.name,
            zone: g.zone,
          };
          return json({ token: await signToken(p, env.TOKEN_SECRET), principal: p, budgets: PARCEL_BUDGETS }, 200, h);
        }
        // Las claves de ejemplo (públicas en el repo) solo valen en local.
        const agent = await resolveAgent(key, env.RP_ID === "localhost" ? env.AGENT_KEYS : withoutExampleKeys(env.AGENT_KEYS));
        if (!agent) return json({ error: "unauthorized" }, 401, h);
        const p: Principal = { sub: `agt_${agent.id}`, kind: "agent", scopes: agent.scopes, exp: Date.now() + AGENT_TTL_MS };
        return json({ token: await signToken(p, env.TOKEN_SECRET), principal: p }, 200, h);
      }

      /* --- Personas registradas: alta y acceso con passkey --- */
      const dir = directory(env);
      if (path === "/auth/passkey/register/options" && req.method === "POST") {
        const r = await dir.registerOptions(await readJson(req));
        return r.ok ? json(r.data, 200, h) : failure(r, h);
      }
      if (path === "/auth/passkey/register/verify" && req.method === "POST") {
        const r = await dir.registerVerify(await readJson(req));
        return r.ok ? json(await userToken(r.data, env), 200, h) : failure(r, h);
      }
      if (path === "/auth/passkey/login/options" && req.method === "POST") {
        const r = await dir.loginOptions();
        return r.ok ? json(r.data, 200, h) : failure(r, h);
      }
      if (path === "/auth/passkey/login/verify" && req.method === "POST") {
        const r = await dir.loginVerify(await readJson(req));
        return r.ok ? json(await userToken(r.data, env), 200, h) : failure(r, h);
      }

      /* --- Entrar con un código de recuperación (recovery.ts): vale una vez --- */
      if (path === "/auth/recover" && req.method === "POST") {
        const r = await dir.recover((await readJson(req)).code);
        return r.ok ? json({ ...(await userToken(r.data.user, env)), recovery_left: r.data.left }, 200, h) : failure(r, h);
      }

      /* --- Entrar con Google (opcional) --- */
      if (path === "/auth/methods" && req.method === "GET") {
        return json({ passkey: true, google: googleEnabled(env) }, 200, { ...h, "Cache-Control": "public, max-age=60" });
      }
      if (path === "/auth/google/start" && req.method === "GET") {
        const q = url.searchParams;
        const origin = webOrigin(env, q.get("origin"));
        if (!googleEnabled(env)) return back(origin, { auth_error: "google_disabled" });
        const r = await dir.googleStart({
          mode: q.get("mode"),
          display_name: q.get("name"),
          age_confirmed: q.get("age") === "1",
          accept_terms: q.get("terms"),
          origin,
          bind_hash: q.get("b"),
          src: q.get("src"),
        });
        if (!r.ok) return back(origin, { auth_error: r.error });
        // El state queda atado a este navegador: un enlace de vuelta de Google que no empezó aquí no vale.
        const cookie = `xg_state=${await stateHash(r.data.state)}; Path=/auth/google; Max-Age=600; HttpOnly; Secure; SameSite=Lax`;
        return new Response(null, { status: 302, headers: { Location: googleUrl(env, req, r.data), "Cache-Control": "no-store", "Set-Cookie": cookie } });
      }
      if (path === "/auth/google/go" && req.method === "GET") {
        const d = await dir.googleLinkPeek(url.searchParams.get("state"));
        if (!d || !googleEnabled(env)) return back(webOrigin(env, null), { auth_error: "flow_expired" });
        const cookie = `xg_state=${await stateHash(d.state)}; Path=/auth/google; Max-Age=600; HttpOnly; Secure; SameSite=Lax`;
        return new Response(null, { status: 302, headers: { Location: googleUrl(env, req, d), "Cache-Control": "no-store", "Set-Cookie": cookie } });
      }
      if (path === "/auth/google/callback" && req.method === "GET") {
        const q = url.searchParams;
        const bound = (req.headers.get("Cookie") ?? "").match(/(?:^|;\s*)xg_state=([A-Za-z0-9_-]{20,80})/)?.[1];
        if (!bound || bound !== (await stateHash(q.get("state") ?? ""))) return back(webOrigin(env, null), { auth_error: "flow_expired" });
        const flow = await dir.googleFlow(q.get("state"));
        if (!flow) return back(webOrigin(env, null), { auth_error: "flow_expired" });
        const code = q.get("code");
        if (!code || !googleEnabled(env)) return back(flow.origin, { auth_error: q.get("error") === "access_denied" ? "google_cancelled" : "google_failed" });
        const subject = await googleSubject(env, req, code, flow.verifier, flow.nonce);
        if (!subject) return back(flow.origin, { auth_error: "google_failed" });
        const r = await dir.googleComplete(flow, subject);
        if (!r.ok) return back(flow.origin, { auth_error: r.error });
        return back(flow.origin, r.data.link ? { google_link: r.data.code } : { google: r.data.code });
      }
      if (path === "/auth/google/finish" && req.method === "POST") {
        const b = await readJson(req);
        const r = await dir.googleRedeem(b.code, b.bind);
        return r.ok ? json(await userToken(r.data, env), 200, h) : failure(r, h);
      }

      /* --- Assets --- */
      // Medidas de un modelo de la gente (triángulos y caja): las usa el servidor de distritos, que
      // no tiene R2. Inmutables por hash; se guardan en la caché del centro de datos.
      const metaPath = path.match(/^\/assets\/([0-9a-f]{64})\/meta$/);
      if (metaPath && req.method === "GET") {
        const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
        const key = new Request(`https://xenxo-cache.local/meta/${metaPath[1]}`);
        const hit = await cache?.match(key);
        if (hit) return new Response(hit.body, { headers: { ...h, "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" } });
        const head = await env.ASSETS.head(assetKey(`sha256:${metaPath[1]}`));
        if (!head) return json({ error: "not_found" }, 404, h);
        const body = JSON.stringify({ customMetadata: head.customMetadata ?? {} });
        if (cache) ctx.waitUntil(cache.put(key, new Response(body, { headers: { "Cache-Control": "public, max-age=86400" } })));
        return new Response(body, { headers: { ...h, "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" } });
      }
      // /s/<hash>.<ext> lo sirve Cloudflare como estático sin pasar por aquí; si llega, es que no
      // estaba (p. ej. la web es más nueva que este Worker): se atiende como cualquier asset.
      const asset = path.match(/^\/assets\/([0-9a-f]{64})$/) ?? path.match(/^\/s\/([0-9a-f]{64})\.(?:glb|webp)$/);
      if (asset && (req.method === "GET" || req.method === "HEAD")) return handleGet(asset[1]!, env.ASSETS, req, ctx, env.STATIC);
      if (path === "/assets" && req.method === "POST") {
        const p = await bearer(req, env);
        if (!p) return json({ error: "unauthorized", message: "inicia sesión para subir modelos" }, 401, h);
        // Lo que sube el agente de una parcela cuenta para su proyecto (cuota propia, y no lo toca la limpieza).
        if (p.zone && !(await dir.agentKeyAlive(p.sub.replace(/^agt_/, "")))) return json({ error: "unauthorized", message: "tu clave de agente ya no vale" }, 401, h);
        const uploader = p.zone?.owner ?? p.sub;
        const reserved = await dir.canUpload(uploader);
        if (!reserved.ok) return failure(reserved, h);
        let r: Awaited<ReturnType<typeof handleUpload>>;
        try {
          r = await handleUpload(req, p, env.ASSETS);
        } catch (e) {
          await dir.releaseUpload(uploader);
          throw e;
        }
        if (!r.ok) {
          await dir.releaseUpload(uploader);
          return failure(r, h);
        }
        await dir.recordUpload(uploader, r.data.hash, r.data.kind, r.data.bytes);
        return json(r.data, 201, h);
      }

      /* --- El arranque del panel: distritos, proyectos, jams, marcadores y quién hay, en una petición --- */
      if (path === "/boot" && req.method === "GET") {
        // La primera de cada visita se suma al contador del día (con la etiqueta de su enlace, ?v=…, si
        // la traía), y a las vueltas si el navegador ya vino otro día; cualquiera puede traer además lo
        // que quede por contar del embudo (net/funnel.ts de la web).
        const first = url.searchParams.get("first") === "1";
        const f = funnelOf(url);
        if ((first || f) && (await limit(env, "visit", req))) {
          const tag = statTag(url.searchParams.get("src"));
          if (first) countStat(env, ctx, "visit", tag);
          if (first && url.searchParams.get("back") === "1") countStat(env, ctx, "return", tag);
          if (f) countFunnelOf(env, ctx, f, tag);
        }
        return withHeaders(await bootResponse(env, ctx), h);
      }

      /* --- Distritos y parcelas (lectura pública) --- */
      if (path === "/districts" && req.method === "GET") {
        return json({ districts: districtsView(env, await dir.districts(), await dir.communityDistricts()) }, 200, { ...h, "Cache-Control": "public, max-age=10" });
      }

      /* --- Proyectos (lectura pública) --- */
      if (path === "/projects" && req.method === "GET") {
        return json({ projects: await dir.listProjects() }, 200, { ...h, "Cache-Control": "public, max-age=10" });
      }

      /* --- Juegos por su enlace (xenxo.io/j/<slug>): lectura pública --- */
      const gslug = path.match(/^\/games\/([a-z0-9-]{3,40})$/);
      if (gslug && req.method === "GET") {
        const g = await dir.gameBySlug(gslug[1]!);
        return g ? json({ project: g }, 200, { ...h, "Cache-Control": "public, max-age=30" }) : json({ error: "not_found", message: "ese juego no existe" }, 404, h);
      }

      /* --- Jams (lectura pública: convocatorias, juegos y, al acabar, resultados) --- */
      if (path === "/jams" && req.method === "GET") {
        return json({ jams: await dir.listJams() }, 200, { ...h, "Cache-Control": "public, max-age=30" });
      }
      const jamPath = path.match(/^\/jams\/([a-z0-9-]{3,40})(?:\/(mine|entries|votes)(?:\/([a-zA-Z0-9_-]{4,40}))?)?$/);
      if (jamPath && !jamPath[2] && req.method === "GET") {
        const r = await dir.jam(jamPath[1]!);
        return r.ok ? json(r.data, 200, { ...h, "Cache-Control": "public, max-age=15" }) : failure(r, h);
      }

      /* --- Carné de jugador (lectura pública; solo los que su dueño hizo públicos) --- */
      const pcard = path.match(/^\/players\/(0|[1-9]\d{0,8})$/);
      if (pcard && req.method === "GET") {
        const no = Number(pcard[1]);
        const cache = edgeCache();
        const key = cardCacheKey(req.url, no);
        const hit = await cache?.match(key);
        if (hit) return withHeaders(hit, h);
        const card = await dir.playerCard(no);
        const cc = { "Cache-Control": `public, max-age=${PLAYER_CARD_TTL}` };
        const res = card ? json(card, 200, cc) : json({ error: "not_found", message: "ese carné no existe o no es público" }, 404, cc);
        if (cache) ctx.waitUntil(cache.put(key, res.clone()));
        return withHeaders(res, h);
      }

      /* --- Marcadores de los distritos (para el panel): en la caché cinco minutos --- */
      if (path === "/scores" && req.method === "GET") {
        return new Response(await scoresText(env, ctx), { headers: { "Content-Type": "application/json", ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60", ...h } });
      }

      /* --- Denuncias: cualquiera con un token, también invitados --- */
      if (path === "/reports" && req.method === "POST") {
        const p = await bearer(req, env);
        if (!p) return json({ error: "unauthorized" }, 401, h);
        const body = await readJson(req);
        if (typeof body.target_id !== "string" || !/^[A-Za-z0-9_:.#-]{1,80}$/.test(body.target_id)) {
          return json({ error: "bad_message", message: "identificador no válido" }, 400, h);
        }
        let evidence: unknown;
        if (body.target_type === "chat") {
          // El mensaje se busca donde se dijo (la web manda el lugar); sin lugar, en los fijos.
          const where = typeof body.chunk_id === "string" && (await knownChunk(env, body.chunk_id)) ? [body.chunk_id] : CHAT_CHUNKS;
          for (const c of where) evidence ??= await chunk(env, c).chatMessage(body.target_id);
          if (!evidence) return json({ error: "not_found", message: "ese mensaje ya no existe" }, 404, h);
        }
        const r = await dir.report(p.sub, body, evidence);
        if (r.ok) ctx.waitUntil(notify(env, { event: "report.open", id: r.data.id, target_type: String(body.target_type), reason: String(body.reason) }));
        return r.ok ? json(r.data, 201, h) : failure(r, h);
      }

      /* --- A partir de aquí, sesión obligatoria --- */
      const principal = await bearer(req, env);
      const uid = principal ? userIdOf(principal) : null;
      const isAdmin = !!principal?.scopes.includes("admin");

      if (path === "/me" || path.startsWith("/me/")) {
        if (!uid) return json({ error: "unauthorized", message: "inicia sesión con tu passkey" }, 401, h);
        if (path === "/me" && req.method === "GET") {
          const r = await dir.me(uid);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        // Renueva la sesión con los datos de ahora (número, nombre, personaje): al abrir la web.
        if (path === "/me/session" && req.method === "POST") {
          const r = await dir.me(uid);
          if (!r.ok) return failure(r, h);
          const { projects: _p, ...u } = r.data;
          // Solo se renueva una sesión vigente: de la versión actual de la cuenta y de un acceso de
          // hace menos de 30 días (las de antes de existir `auth` empiezan a contar ahora).
          const authAt = principal!.auth ?? Date.now();
          if ((principal!.sv ?? 0) !== (u.session_epoch ?? 0) || Date.now() - authAt > SESSION_MAX_MS) {
            return json({ error: "session_expired", message: "tu sesión ha caducado; vuelve a entrar" }, 401, h);
          }
          return json(await userToken(u, env, authAt), 200, h);
        }
        // Cerrar sesión en todos los dispositivos (también este).
        if (path === "/me/logout-all" && req.method === "POST") {
          const r = await dir.endSessions(uid);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        if (path === "/me" && req.method === "PATCH") {
          if (!(await dir.sessionOk(uid, principal!.sv ?? 0))) throw new Error("session_expired");
          const r = await dir.rename(uid, (await readJson(req)).display_name);
          return r.ok ? json(await reissue(principal!, r.data, env), 200, h) : failure(r, h);
        }
        if (path === "/me/avatar" && req.method === "POST") {
          const { hash, label } = await readJson(req);
          let format: "glb" | "vrm" = "glb";
          if (hash !== null && typeof hash === "string" && isAvatarPreset(hash)) {
            format = "vrm"; // avatar de serie
          } else if (hash !== null) {
            const meta = typeof hash === "string" ? await assetMeta(env.ASSETS, hash) : null;
            if (!meta || meta.kind !== "avatar" || meta.format === "image") return json({ error: "not_found", message: "ese avatar no existe" }, 404, h);
            format = meta.format;
          }
          if (!(await dir.sessionOk(uid, principal!.sv ?? 0))) throw new Error("session_expired");
          const r = await dir.setAvatar(uid, hash, format, label);
          return r.ok ? json(await reissue(principal!, r.data, env), 200, h) : failure(r, h);
        }
        // El retrato del personaje (lo hace la web en el navegador; lo reciben los juegos como «picture»).
        if (path === "/me/portrait" && req.method === "PUT") {
          const b = await readJson(req);
          const r = await dir.setPortrait(uid, b.hash, b.of);
          return r.ok ? json({ portrait: r.data }, 200, h) : failure(r, h);
        }
        /* «Entrar con xenxo»: juegos registrados y juegos a los que se dio permiso */
        if (path === "/me/games" && req.method === "GET") return json({ games: await dir.clientsOf(uid) }, 200, h);
        if (path === "/me/games" && req.method === "POST") {
          const r = await dir.registerClient(uid, await readJson(req));
          return r.ok ? json(r.data, 201, h) : failure(r, h);
        }
        const game = path.match(/^\/me\/games\/(xg_[A-Za-z0-9_]{6,30})$/);
        if (game && req.method === "DELETE") {
          const r = await dir.deleteClient(uid, game[1]!);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        if (path === "/me/connected" && req.method === "GET") return json({ connected: await dir.grantsOf(uid) }, 200, h);
        const conn = path.match(/^\/me\/connected\/(xg_[A-Za-z0-9_]{6,30})$/);
        if (conn && req.method === "DELETE") {
          const r = await dir.revokeGrant(uid, conn[1]!);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        /* Claves de agente: construir en la parcela de un proyecto */
        if (path === "/me/agent-keys" && req.method === "GET") {
          return json({ keys: await dir.agentKeys(uid), max_per_project: MAX_AGENT_KEYS_PER_PROJECT, budgets: PARCEL_BUDGETS }, 200, h);
        }
        if (path === "/me/agent-keys" && req.method === "POST") {
          const body = await readJson(req);
          const r = await dir.createAgentKey(uid, body.project_id, body.label);
          return r.ok ? json(r.data, 201, h) : failure(r, h);
        }
        const akey = path.match(/^\/me\/agent-keys\/([a-zA-Z0-9]{4,20})$/);
        if (akey && req.method === "DELETE") {
          const r = await dir.revokeAgentKey(uid, akey[1]!);
          if (!r.ok) return failure(r, h);
          // Fuera ya: su token deja de valer en cuanto caduca, pero la conexión abierta se corta ahora.
          for (const d of DISTRICTS) await chunk(env, d.chunk).kick([r.data.sub]);
          return json({ revoked: true }, 200, h);
        }
        /* El armario: personajes propios guardados (máximo MAX_SKINS) */
        if (path === "/me/skins" && req.method === "GET") {
          return json({ skins: await dir.skins(uid), max: MAX_SKINS }, 200, h);
        }
        const skin = path.match(/^\/me\/skins\/(?:sha256:)?([0-9a-f]{64})$/);
        if (skin && req.method === "DELETE") {
          const hash = `sha256:${skin[1]}`;
          if (!(await dir.sessionOk(uid, principal!.sv ?? 0))) throw new Error("session_expired");
          const r = await dir.removeSkin(uid, hash);
          if (!r.ok) return failure(r, h);
          if (r.data.orphan) await forgetAssets(env.ASSETS, req.url, [hash]);
          return json({ ...(await reissue(principal!, r.data.user, env)), skins: r.data.skins, max: MAX_SKINS }, 200, h);
        }
        /* Formas de entrar: más passkeys, Google */
        if (path === "/me/logins" && req.method === "GET") {
          return json({ ...(await dir.logins(uid)), google_available: googleEnabled(env) }, 200, h);
        }
        if (path === "/me/logins/google" && req.method === "POST") {
          if (!googleEnabled(env)) return json({ error: "google_disabled", message: "Entrar con Google no está activado" }, 503, h);
          const r = await dir.googleStart({ mode: "link", userId: uid, origin: webOrigin(env, req.headers.get("Origin")), bind_hash: (await readJson(req)).bind_hash });
          // Se pasa por /auth/google/go (navegación normal) para dejar la cookie que ata el state.
          return r.ok ? json({ url: new URL(`/auth/google/go?state=${encodeURIComponent(r.data.state)}`, req.url).toString() }, 200, h) : failure(r, h);
        }
        // Al volver de Google, la web termina el vínculo con su sesión y el secreto de este navegador.
        if (path === "/me/logins/google/finish" && req.method === "POST") {
          const b = await readJson(req);
          const r = await dir.googleLinkFinish(uid, b.code, b.bind);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        if (path === "/me/logins/google" && req.method === "DELETE") {
          const r = await dir.unlinkGoogle(uid);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        // Códigos de recuperación nuevos: solo recién entrado (una sesión robada no se queda la cuenta).
        if (path === "/me/recovery" && req.method === "POST") {
          if (Date.now() - (principal!.auth ?? 0) > RECOVERY_FRESH_MS) return json({ error: "reauth_needed", message: "vuelve a entrar para generar códigos nuevos" }, 403, h);
          const r = await dir.newRecoveryCodes(uid);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        if (path === "/me/passkeys/options" && req.method === "POST") {
          const r = await dir.addPasskeyOptions(uid);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        if (path === "/me/passkeys/verify" && req.method === "POST") {
          const r = await dir.addPasskeyVerify(uid, await readJson(req));
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        if (path === "/me/roles" && req.method === "GET") {
          return json({ moderator: await dir.isModerator(uid), founder: await dir.isFounder(uid) }, 200, h);
        }
        if (path === "/me/card" && req.method === "GET") {
          const r = await dir.card(uid);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        if (path === "/me/card" && req.method === "PUT") {
          const r = await dir.setCardPublic(uid, (await readJson(req)).public);
          if (!r.ok) return failure(r, h);
          await purgeCard(req.url, r.data.player_no);
          return json(r.data, 200, h);
        }
        // Amigos (friends.ts): la lista (con dónde está cada uno), pedir por número, contestar, quitar y
        // ocultar dónde estoy. Lo que cambia quién tiene amigos o si lo oculta trae sesión nueva (`fr`).
        if (path === "/me/friends" && req.method === "GET") {
          const r = await dir.friendsView(uid);
          return r.ok ? json(r.data, 200, { ...h, "Cache-Control": "no-store" }) : failure(r, h);
        }
        if (path === "/me/friends" && req.method === "POST") {
          const body = (await readJson(req)) as { player_no?: unknown } | null;
          const r = await dir.friendRequest(uid, body?.player_no);
          if (!r.ok) return failure(r, h);
          return json({ state: r.data.state, ...(await reissue(principal!, r.data.user, env)) }, 200, h);
        }
        if (path === "/me/friends/presence" && req.method === "PUT") {
          const body = (await readJson(req)) as { hidden?: unknown } | null;
          const r = await dir.friendHidden(uid, body?.hidden);
          return r.ok ? json(await reissue(principal!, r.data.user, env), 200, h) : failure(r, h);
        }
        const fm = path.match(/^\/me\/friends\/(\d{1,9})(?:\/(accept|decline))?$/);
        if (fm && ((fm[2] && req.method === "POST") || (!fm[2] && req.method === "DELETE"))) {
          const no = Number(fm[1]);
          const r = fm[2] ? await dir.friendAnswer(uid, no, fm[2] === "accept") : await dir.friendRemove(uid, no);
          return r.ok ? json(await reissue(principal!, r.data.user, env), 200, h) : failure(r, h);
        }
        // Armas (§9 octies ter): las que tiene, y pasar a la cuenta lo que le ha salido en los cofres
        // (lo guardan los distritos con botín; nunca lo dice el cliente). Con armas nuevas, sesión nueva
        // (las lleva dentro: `w`).
        if (path === "/me/weapons" && req.method === "GET") return json({ weapons: await dir.weaponsOf(uid) }, 200, h);
        if (path === "/me/weapons/check" && req.method === "POST") {
          if (!(await dir.sessionOk(uid, principal!.sv ?? 0))) throw new Error("session_expired");
          if (!(await dir.weaponCheckAllowed(uid))) return json({ weapons: await dir.weaponsOf(uid), new: [], throttled: true }, 200, h);
          const found: string[] = [];
          for (const d of DISTRICTS.filter((x) => x.loot)) {
            const a = await chunk(env, d.chunk).activityOf(`usr_${uid}`).catch(() => null);
            for (const l of a?.loot ?? []) found.push(l.weapon);
          }
          const r = await dir.grantWeapons(uid, found);
          if (!r.ok) return failure(r, h);
          if (!r.data.fresh.length) return json({ weapons: r.data.weapons, new: [] }, 200, h);
          return json({ ...(await reissue(principal!, r.data.user, env)), weapons: r.data.weapons, new: r.data.fresh }, 200, h);
        }
        // Insignias: las que tiene, y comprobar si ha ganado alguna (lo dicen los distritos, no el cliente).
        if (path === "/me/badges" && req.method === "GET") return json({ badges: await dir.badgesOf(uid) }, 200, h);
        if (path === "/me/badges/check" && req.method === "POST") {
          if (!(await dir.badgeCheckAllowed(uid))) return json({ badges: await dir.badgesOf(uid), new: [], throttled: true }, 200, h);
          const earned: string[] = [];
          // Las de cada distrito, y las de cualquiera (primeros pasos) con lo de todos los abiertos.
          const all: ActivityOf[] = [];
          for (const d of DISTRICTS.filter((x) => !x.soon)) {
            const a = await chunk(env, d.chunk).activityOf(`usr_${uid}`).catch((e) => {
              if (isCapacityError(e)) throw e;
              return null;
            });
            if (!a) continue;
            all.push(a as unknown as ActivityOf);
            if (BADGES.some((b) => b.district === d.id)) earned.push(...earnedIn(d.id, a as unknown as ActivityOf));
          }
          if (BADGES.some((b) => b.district === ACROSS)) earned.push(...earnedAcross(all));
          const fresh = await dir.grantBadges(uid, earned);
          if (fresh.length) {
            const me = await dir.card(uid);
            if (me.ok) await purgeCard(req.url, me.data.player_no);
          }
          // Una insignia nueva que da un color de coche: sesión nueva con él (`cp`), sin reconectar.
          const row = paintsFromBadges(fresh.map((b) => b.id)).length ? await dir.user(uid) : null;
          return json({ badges: await dir.badgesOf(uid), new: fresh, ...(row ? await reissue(principal!, row, env) : {}) }, 200, h);
        }
        if (path === "/me/export" && req.method === "GET") {
          const r = await dir.exportData(uid);
          if (!r.ok) return failure(r, h);
          const chat = [];
          const places = await allChatChunks(env);
          for (const c of places) chat.push(...(await chunk(env, c).chatOf(`usr_${uid}`)));
          // Actividades (búsquedas, tiempos y puntos del día), de la plaza y los distritos.
          const activities = [];
          for (const c of places.filter((c) => c !== PLACES.nexo)) {
            const a = await chunk(env, c).activityOf(`usr_${uid}`);
            if (a.collected.length || a.hunts_completed.length || a.best_times.length || a.daily_points.length || a.sandbox_pieces.length || a.loot.length) activities.push(a);
          }
          return json({ ...r.data, chat_messages: chat, activities }, 200, {
            ...h,
            "Content-Disposition": 'attachment; filename="xenxo-mis-datos.json"',
          });
        }
        /* --- Mi distrito de la comunidad (kit de distritos; community.ts) --- */
        if (path === "/me/district" && req.method === "GET") return json({ district: await dir.myDistrict(uid) }, 200, h);
        if (path === "/me/district" && req.method === "PUT") {
          const c = await checkSubmission(env, req);
          if (!c.ok) return json(c.body, c.status, h);
          const r = await dir.saveDistrict(uid, c.sub);
          if (!r.ok) return failure(r, h);
          const d = r.data;
          communityCache = null;
          await chunk(env, d.chunk_id).installDistrict({
            meta: { id: d.id, name: { es: c.sub.name.es, en: c.sub.name.en }, color: c.sub.color, theme: c.sub.theme, system: communitySystem(d.id, c.sub) },
            content: communityContent(d.id, c.sub, c.models, d.portals),
          });
          // Un lugar nuevo no sabe lo que moderación tiene cerrado ahora (interruptores de emergencia).
          await teachFlags(env, chunk(env, d.chunk_id));
          // Si estaba aprobado, vuelve a borrador: su puerta sale del nexo hasta que se apruebe otra vez.
          ctx.waitUntil(syncCommunityGates(env, dir));
          return json({ district: d }, 200, h);
        }
        if (path === "/me/district" && req.method === "DELETE") {
          const r = await dir.deleteDistrict(uid);
          if (!r.ok) return failure(r, h);
          await chunk(env, r.data.chunk_id).installDistrict(null);
          ctx.waitUntil(syncCommunityGates(env, dir));
          return json({ deleted: true }, 200, h);
        }
        if (path === "/me/district/submit" && req.method === "POST") {
          const r = await dir.submitDistrict(uid);
          if (r.ok) ctx.waitUntil(notify(env, { event: "district.pending", id: r.data.id, slug: r.data.slug }));
          return r.ok ? json({ district: r.data }, 200, h) : failure(r, h);
        }
        if (path === "/me" && req.method === "DELETE") {
          const before = await dir.card(uid);
          // Todos los lugares con algo suyo, antes de borrar su distrito (si tenía).
          communityCache = null;
          const places = await allChatChunks(env);
          const r = await dir.deleteAccount(uid);
          if (!r.ok) return failure(r, h);
          for (const p of r.data.projects) await clearParcel(env, p.district, p.id, r.data.agents);
          if (r.data.community) {
            await chunk(env, r.data.community.chunk_id).installDistrict(null);
            ctx.waitUntil(syncCommunityGates(env, dir));
          }
          for (const c of places) await chunk(env, c).purgeOwner(`usr_${uid}`);
          await syncShowcase(env, dir);
          await forgetAssets(env.ASSETS, req.url, r.data.orphanHashes);
          if (before.ok) await purgeCard(req.url, before.data.player_no);
          return json({ deleted: true, assets_removed: r.data.orphanHashes.length }, 200, h);
        }
      }

      /* --- Jams: lo tuyo, apuntar o quitar un juego propio y votar (con cuenta) --- */
      if (jamPath && jamPath[2]) {
        if (!uid) return json({ error: "unauthorized", message: "inicia sesión con tu cuenta" }, 401, h);
        const [, slug, what, pid] = jamPath as unknown as [string, string, string, string | undefined];
        const noStore = { ...h, "Cache-Control": "no-store" };
        if (what === "mine" && !pid && req.method === "GET") {
          const r = await dir.jamMine(uid, slug);
          return r.ok ? json(r.data, 200, noStore) : failure(r, h);
        }
        if (what === "entries" && !pid && req.method === "POST") {
          const r = await dir.enterJam(uid, slug, (await readJson(req)).project_id);
          return r.ok ? json(r.data, 201, h) : failure(r, h);
        }
        if (what === "entries" && pid && req.method === "DELETE") {
          const r = await dir.leaveJam(uid, slug, pid);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        if (what === "votes" && pid && req.method === "PUT") {
          const r = await dir.voteJam(uid, slug, pid, (await readJson(req)).stars);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        return json({ error: "not_found" }, 404, h);
      }

      if (path === "/projects" && req.method === "POST") {
        if (!uid) return json({ error: "unauthorized", message: "inicia sesión para publicar un proyecto" }, 401, h);
        const body = await readJson(req);
        const r = await dir.createProject(uid, body);
        if (!r.ok) return failure(r, h);
        const project = r.data;
        const meta = await assetMeta(env.ASSETS, project.mesh_hash!);
        const placed =
          meta && meta.triangles <= ASSET_BUDGETS.monument.maxTriangles
            ? await chunk(env, districtChunk(project.district)!).placeStand({
                projectId: project.id,
                owner: `usr_${uid}`,
                title: project.title,
                category: project.category,
                cover: project.cover_hash!,
                parcel: parcelIndex(project.parcel),
                mesh: { hash: project.mesh_hash!, bounds: meta.bounds },
              })
            : ({ ok: false, code: "monument_too_big", message: `el monumento debe tener como mucho ${ASSET_BUDGETS.monument.maxTriangles} triángulos` } as const);
        if (!placed.ok) {
          // Sin portal no hay proyecto: se deshace el alta y se explica por qué.
          await dir.deleteProject(project.id);
          const code = placed.code === "budget_exceeded" ? "district_full" : placed.code;
          const status = code === "parcel_taken" || code === "district_full" ? 409 : code === "monument_too_big" ? 422 : 400;
          return json({ error: code, message: placed.message }, status, h);
        }
        // `src`: la etiqueta del enlace por el que llegó (?v=…), solo para el contador de proyectos del día.
        await dir.setInWorld(project.id, true, body.src ?? null);
        ctx.waitUntil(syncShowcase(env, dir));
        ctx.waitUntil(notify(env, { event: "project.pending", id: project.id, title: project.title, district: project.district ?? null }));
        return json({ project: { ...project, in_world: true }, stand: placed }, 201, h);
      }

      const proj = path.match(/^\/projects\/([a-zA-Z0-9_-]{4,40})$/);
      if (proj && req.method === "GET") {
        const p = await dir.project(proj[1]!);
        // Solo lo publicado (revisado o no: su portal está en su parcela). Lo oculto, para nadie.
        const visible = p && (await dir.projectPlace(proj[1]!)) && (await dir.projectStatus(proj[1]!)) === "published";
        return visible ? json({ project: p }, 200, { ...h, "Cache-Control": "public, max-age=10" }) : json({ error: "not_found" }, 404, h);
      }
      if (proj && req.method === "DELETE") {
        if (!principal) return json({ error: "unauthorized" }, 401, h);
        const owner = await dir.projectOwner(proj[1]!);
        if (!owner) return json({ error: "not_found" }, 404, h);
        if (owner !== uid && !isAdmin) return json({ error: "forbidden", message: "solo su autor puede borrarlo" }, 403, h);
        const place = await dir.projectPlace(proj[1]!);
        const gone = await dir.deleteProject(proj[1]!);
        await clearParcel(env, place?.district, proj[1]!, gone.agents);
        await forgetAssets(env.ASSETS, req.url, gone.orphanHashes);
        ctx.waitUntil(syncShowcase(env, dir));
        return json({ deleted: true }, 200, h);
      }

      /* --- Moderación (agentes con scope admin) --- */
      /* --- Ficha de juego de un proyecto (xenxo.json): la lee el servidor --- */
      const pgame = path.match(/^\/projects\/([a-zA-Z0-9_-]{4,40})\/game$/);
      if (pgame && (req.method === "POST" || req.method === "DELETE")) {
        if (!uid) return json({ error: "unauthorized", message: "inicia sesión" }, 401, h);
        const id = pgame[1]!;
        if (req.method === "DELETE") {
          const r = await dir.clearGame(uid, id);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
        const mine = await dir.me(uid);
        const p = mine.ok ? mine.data.projects.find((x) => x.id === id && x.status === "published") : undefined;
        if (!p) return json({ error: "not_found", message: "ese proyecto no es tuyo o no existe" }, 404, h);
        if (!p.url) return json({ error: "bad_url", message: "el proyecto necesita el enlace del juego" }, 400, h);
        const quota = await dir.takeManifestRead(uid);
        if (!quota.ok) return failure(quota, h);
        // En local (RP_ID=localhost) se puede leer la ficha de un servidor de pruebas en localhost.
        const localGame = env.RP_ID === "localhost" && /^http:\/\/(localhost|127\.0\.0\.1):/.test(p.url) ? new URL("xenxo.json", p.url).toString() : null;
        const devUrl = env.RP_ID === "localhost" ? (typeof body.manifest_url === "string" ? body.manifest_url : localGame) : null;
        const read = devUrl ? await fetchDevManifest(devUrl) : await fetchManifest(p.url);
        if (!read.ok) return json({ error: read.error, message: read.message, detail: read.detail }, 400, h);
        const r = await dir.setGame(uid, id, read.manifest, body.slug);
        if (r.ok && r.data.review === "pending") ctx.waitUntil(notify(env, { event: "game.pending", id, title: r.data.title }));
        return r.ok ? json({ project: r.data, manifest_url: read.at }, 200, h) : failure(r, h);
      }

      /* --- Moderación (personas moderadoras; el fundador siempre) --- */
      // Resumen para una automatización (n8n): cuánto hay por revisar y desde cuándo, sin datos de
      // nadie. Lo ve moderación y una clave con solo el permiso `mod_summary` (AGENT_KEYS), que no modera.
      if (path === "/mod/summary" && req.method === "GET") {
        const allowed = isAdmin || !!principal?.scopes.includes("mod_summary") || (!!uid && (await dir.isModerator(uid)));
        if (!allowed) return json({ error: principal ? "forbidden" : "unauthorized", message: "solo moderación" }, principal ? 403 : 401, h);
        return json({ ...(await dir.moderationSummary()), webhook: notifyConfigured(env) }, 200, { ...h, "Cache-Control": "no-store" });
      }
      if (path.startsWith("/mod/")) {
        const modId = isAdmin ? `admin:${principal!.sub}` : uid && (await dir.isModerator(uid)) ? `usr_${uid}` : null;
        if (!modId) return json({ error: "forbidden", message: "solo moderación" }, 403, h);
        // Distritos de la comunidad: la cola y la decisión (aprobar, rechazar u ocultar, con motivo).
        if (path === "/mod/districts" && req.method === "GET") return json({ districts: await dir.modDistricts() }, 200, h);
        // Vaciar la zona de pruebas de un distrito (lo construido allí sin revisión previa).
        const sbx = path.match(/^\/mod\/sandbox\/([a-z0-9_-]{2,24})\/clear$/);
        if (sbx && req.method === "POST") {
          const d = districtById(sbx[1]!);
          if (!d) return json({ error: "not_found" }, 404, h);
          const r = await chunk(env, d.chunk).clearSandbox();
          await dir.logModeration(modId, "sandbox_clear", d.id, `${r.removed} piezas`);
          return json(r, 200, h);
        }
        // Vuelve a colocar el escaparate y las máquinas-portal (tras un despliegue que las añade).
        if (path === "/mod/showcase/sync" && req.method === "POST") {
          await syncShowcase(env, dir);
          // También las puertas del segundo aro del nexo (por si cambió su disposición).
          await syncCommunityGates(env, dir);
          return json({ synced: true }, 200, h);
        }
        const dr = path.match(/^\/mod\/districts\/([A-Za-z0-9_-]{4,24})\/review$/);
        if (dr && req.method === "POST") {
          const body = await readJson(req);
          const r = await dir.reviewDistrict(modId, dr[1]!, body.decision, body.note);
          if (!r.ok) return failure(r, h);
          await syncCommunityGates(env, dir);
          return json({ district: r.data }, 200, h);
        }
        // Nodos (nodes.ts): verlos, darlos de alta, apagarlos y llevar distritos de un sitio a otro.
        // Solo el fundador o la clave de administración: un nodo ve el chat y las poses de sus distritos.
        if (path === "/mod/nodes" || path.startsWith("/mod/nodes/") || /^\/mod\/chunks\/[^/]+\/move$/.test(path)) {
          if (!isAdmin && !(await dir.isFounder(uid))) return json({ error: "forbidden", message: "los nodos los gestiona el fundador" }, 403, h);
          const noStore = { ...h, "Cache-Control": "no-store" };
          if (path === "/mod/nodes" && req.method === "GET") {
            const { nodes, hosts } = await dir.listNodes();
            const places = [...DISTRICTS.map((d) => ({ chunk_id: d.chunk, id: d.id, name: d.name })), ...(await dir.communityDistricts()).map((d) => ({ chunk_id: d.chunk_id, id: d.slug, name: d.manifest.name }))];
            return json({ nodes, hosts, districts: places }, 200, noStore);
          }
          if (path === "/mod/nodes" && req.method === "POST") {
            const b = await readJson(req);
            const nurl = nodeUrl(b.url, env.RP_ID === "localhost");
            if (!nurl) return json({ error: "bad_url", message: "la dirección del nodo tiene que ser https://… (sin usuario, consulta ni #)" }, 400, h);
            if (b.id === "check" || b.id === "key") return json({ error: "bad_node_id", message: "ese id está reservado" }, 400, h);
            const r = await dir.addNode(modId, b.id, b.name, nurl);
            if (!r.ok) return failure(r, h);
            // El primer nodo crea la clave de firma (si no hay DISTRICT_SIGNING_KEY): su pública, en /nodes/key.
            if (!env.DISTRICT_SIGNING_KEY) await dir.nodeSigningKey(true);
            nodeKeyMem = null;
            await forgetRoutes();
            const alive = await nodeAlive(r.data.id, r.data.url, true);
            return json({ node: r.data, alive: alive.ok, chunks: alive.chunks }, 201, noStore);
          }
          if (path === "/mod/nodes/check" && req.method === "POST") return json(await runNodeChecks(env), 200, noStore);
          // Clave nueva para firmar a los nodos (cada nodo tiene que poner la pública nueva de /nodes/key).
          if (path === "/mod/nodes/key/rotate" && req.method === "POST") {
            if (env.DISTRICT_SIGNING_KEY) return json({ error: "env_key", message: "la clave la fija DISTRICT_SIGNING_KEY: cámbiala ahí" }, 409, h);
            const r = await dir.rotateNodeKey(modId);
            nodeKeyMem = null;
            return json(r, 200, noStore);
          }
          const nd = path.match(/^\/mod\/nodes\/([a-z0-9-]{3,32})(?:\/(disable|enable))?$/);
          if (nd && nd[2] && req.method === "POST") {
            const b = await readJson(req);
            const r = await dir.setNodeDisabled(modId, nd[1]!, nd[2] === "disable", b.note);
            if (!r.ok) return failure(r, h);
            // Apagar un nodo saca al momento sus distritos a Cloudflare, con su última copia.
            const moved: string[] = [];
            if (nd[2] === "disable") {
              for (const hst of (await dir.listNodes()).hosts) {
                if (hst.node_id === nd[1] && hst.state === "node") {
                  await fallbackChunk(env, hst, modId, "nodo apagado por moderación");
                  moved.push(hst.chunk_id);
                }
              }
            }
            await forgetRoutes();
            return json({ ...r.data, fallback: moved }, 200, noStore);
          }
          if (nd && !nd[2] && req.method === "DELETE") {
            const r = await dir.removeNode(modId, nd[1]!);
            await forgetRoutes();
            return r.ok ? json(r.data, 200, noStore) : failure(r, h);
          }
          // Llevar un distrito: { to: "cloudflare" | <id de nodo> }. Se copia lo de la gente (portales,
          // lo construido, actividades y chat) de donde está ahora a donde va, y después cambia la ruta.
          const mv = path.match(/^\/mod\/chunks\/([^/]+)\/move$/);
          if (mv && req.method === "POST") {
            const id = mv[1]!;
            if (!ChunkId.safeParse(id).success || !(await knownChunk(env, id)) || id === PLACES.nexo || id === PLACES.plaza) {
              return json({ error: "bad_request", message: "solo los distritos pueden ir a un nodo" }, 400, h);
            }
            const to = (await readJson(req)).to;
            const r = await moveChunk(env, id, to === "local" ? "cloudflare" : to, modId);
            return r.ok ? json(r.data, 200, noStore) : json({ error: r.error, message: r.message }, r.status, h);
          }
          return json({ error: "not_found" }, 404, h);
        }
        // Interruptores de emergencia (ops.ts): cerrar o abrir las altas, el chat y la zona de pruebas.
        if (path === "/mod/flags" && req.method === "GET") return json(await dir.flagsInfo(), 200, { ...h, "Cache-Control": "no-store" });
        if (path === "/mod/flags" && req.method === "PUT") {
          const r = await dir.setFlags(modId, await readJson(req));
          if (!r.ok) return failure(r, h);
          // El chat y la zona de pruebas los corta cada lugar: se les dice ahora (también a los de los nodos).
          const failed = r.data.changed.some((n) => n !== "signups") ? await pushFlags(env, r.data.flags) : [];
          return json({ ...(await dir.flagsInfo()), changed: r.data.changed, ...(failed.length ? { failed } : {}) }, 200, { ...h, "Cache-Control": "no-store" });
        }
        // Cuánta gente viene (ops.ts): sumas por día, por etiqueta de enlace y por lugar. Nunca quién.
        if (path === "/mod/stats" && req.method === "GET") return json(await dir.statsOf(url.searchParams.get("days")), 200, { ...h, "Cache-Control": "no-store" });
        if (path === "/mod/queue" && req.method === "GET") return json(await dir.moderationQueue(), 200, { ...h, "Cache-Control": "no-store" });
        if (path === "/mod/log" && req.method === "GET") return json({ log: await dir.moderationLog() }, 200, { ...h, "Cache-Control": "no-store" });
        // La música para un grupo cerrado (music.ts): la lleva el fundador (o la clave de administración).
        if (path === "/mod/music" || path.startsWith("/mod/music/")) {
          if (!isAdmin && !(await dir.isFounder(uid))) return json({ error: "forbidden", message: "el grupo de la música lo lleva el fundador" }, 403, h);
          if (path === "/mod/music" && req.method === "GET") return json(await dir.musicAdmin(uid), 200, { ...h, "Cache-Control": "no-store" });
          if (path === "/mod/music/app" && req.method === "PUT") {
            const b = await readJson(req);
            const r = await dir.setMusicApp(modId, uid, isAdmin, b.client_id ?? null);
            return r.ok ? json(r.data, 200, h) : failure(r, h);
          }
          const mm = path.match(/^\/mod\/music\/members\/(\d{1,9})$/);
          if (mm && (req.method === "PUT" || req.method === "DELETE")) {
            const r = await dir.setMusicMember(modId, mm[1], req.method === "PUT");
            return r.ok ? json(r.data, 200, h) : failure(r, h);
          }
        }
        // Quién modera: lo ve moderación; nombrar y retirar, solo el fundador (o la clave de administración).
        if (path === "/mod/moderators" && req.method === "GET") return json({ moderators: await dir.listModerators() }, 200, { ...h, "Cache-Control": "no-store" });
        const modr = path.match(/^\/mod\/moderators\/(\d{1,9})$/);
        if (modr && (req.method === "PUT" || req.method === "DELETE")) {
          if (!isAdmin && !(await dir.isFounder(uid))) return json({ error: "forbidden", message: "solo el fundador nombra moderación" }, 403, h);
          const r = await dir.setModerator(modId, modr[1], req.method === "PUT");
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        const rev = path.match(/^\/mod\/projects\/([a-zA-Z0-9_-]{4,40})\/review$/);
        if (rev && req.method === "POST") {
          const b = await readJson(req);
          const r = await dir.review(modId, rev[1]!, b.decision, b.note);
          if (!r.ok) return failure(r, h);
          ctx.waitUntil(syncShowcase(env, dir));
          return json({ project: r.data }, 200, h);
        }
        const mhide = path.match(/^\/mod\/projects\/([a-zA-Z0-9_-]{4,40})\/hide$/);
        if (mhide && req.method === "POST") {
          const b = await readJson(req);
          const place = await dir.projectPlace(mhide[1]!);
          const r = await dir.moderateHide(modId, mhide[1]!, b.note);
          if (!r.ok) return failure(r, h);
          await clearParcel(env, place?.district, mhide[1]!, await dir.projectAgents(mhide[1]!));
          ctx.waitUntil(syncShowcase(env, dir));
          return json(r.data, 200, h);
        }
        if (path === "/mod/meetups" && req.method === "POST") {
          const r = await dir.createMeetup(modId, await readJson(req));
          return r.ok ? json({ meetup: r.data }, 201, h) : failure(r, h);
        }
        const mmeet = path.match(/^\/mod\/meetups\/(\d{1,9})$/);
        if (mmeet && req.method === "DELETE") {
          const r = await dir.cancelMeetup(modId, Number(mmeet[1]), new URL(req.url).searchParams.get("note"));
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        if (path === "/mod/jams" && req.method === "POST") {
          const r = await dir.createJam(modId, await readJson(req));
          return r.ok ? json({ jam: r.data }, 201, h) : failure(r, h);
        }
        const mjam = path.match(/^\/mod\/jams\/([a-z0-9-]{3,40})$/);
        if (mjam && req.method === "PATCH") {
          const r = await dir.updateJam(modId, mjam[1]!, await readJson(req));
          return r.ok ? json({ jam: r.data }, 200, h) : failure(r, h);
        }
        const mjamOut = path.match(/^\/mod\/jams\/([a-z0-9-]{3,40})\/entries\/([a-zA-Z0-9_-]{4,40})\/remove$/);
        if (mjamOut && req.method === "POST") {
          const r = await dir.modRemoveJamEntry(modId, mjamOut[1]!, mjamOut[2]!, (await readJson(req)).note);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        const mrep = path.match(/^\/mod\/reports\/(\d{1,12})$/);
        if (mrep && req.method === "POST") {
          const b = await readJson(req);
          const r = await dir.moderateReport(modId, Number(mrep[1]), b.status, b.note);
          return r.ok ? json(r.data, 200, h) : failure(r, h);
        }
        return json({ error: "not_found" }, 404, h);
      }

      /* --- Copia propia (tools/backup): leerla pide una clave con el permiso `backup`; restaurar, `restore` --- */
      if (path === "/admin/backup" || path.startsWith("/admin/backup/") || path.startsWith("/admin/restore/")) {
        const scope = path.startsWith("/admin/restore/") ? "restore" : "backup";
        // Cada cosa, su clave: la de administración no sirve para esto (solo en local, para las pruebas).
        if (!principal?.scopes.includes(scope) && !(env.RP_ID === "localhost" && isAdmin)) {
          return json({ error: principal ? "forbidden" : "unauthorized", message: `hace falta una clave con el permiso ${scope}` }, principal ? 403 : 401, h);
        }
        const noStore = { ...h, "Cache-Control": "no-store" };
        const placeOf = async (raw: string) => {
          const id = decodeURIComponent(raw);
          return ChunkId.safeParse(id).success && (await knownChunk(env, id)) ? id : null;
        };
        if (path === "/admin/backup" && req.method === "GET") {
          communityCache = null;
          return json({ version: 1, at: Date.now(), directory: await dir.backupManifest(), chunks: await allChatChunks(env) }, 200, noStore);
        }
        const bt = path.match(/^\/admin\/backup\/directory\/([a-z_]{2,40})$/);
        if (bt && req.method === "GET") {
          const r = await dir.backupRows(bt[1]!, url.searchParams.get("after"), url.searchParams.get("limit"));
          return r.ok ? json(r.data, 200, noStore) : failure(r, h);
        }
        const bc = path.match(/^\/admin\/backup\/chunk\/([^/]+)$/);
        if (bc && req.method === "GET") {
          const id = await placeOf(bc[1]!);
          if (!id) return json({ error: "not_found", message: "ese lugar no existe" }, 404, h);
          return json(await chunk(env, id).dumpState(), 200, noStore);
        }
        const rt = path.match(/^\/admin\/restore\/directory\/([a-z_]{2,40})$/);
        if (rt && req.method === "POST") {
          let rows: unknown;
          try {
            rows = (JSON.parse(await readCapped(req, RESTORE_PAGE_BYTES)) as { rows?: unknown }).rows;
          } catch (e) {
            if ((e as Error).message === "too_large") throw e;
            return json({ error: "bad_message", message: "el cuerpo no es JSON" }, 400, h);
          }
          const r = await dir.restoreRows(rt[1]!, rows, url.searchParams.get("truncate") === "1");
          // Lo que este Worker recordaba (lugares, nodos, su clave) puede haber cambiado.
          communityCache = null;
          nodeKeyMem = null;
          await forgetRoutes();
          return r.ok ? json(r.data, 200, noStore) : failure(r, h);
        }
        const rc = path.match(/^\/admin\/restore\/chunk\/([^/]+)$/);
        if (rc && req.method === "POST") {
          communityCache = null;
          const id = await placeOf(rc[1]!);
          if (!id) return json({ error: "not_found", message: "ese lugar no existe aquí (restaura antes el Directory)" }, 404, h);
          let dump: ChunkDumpOf;
          try {
            dump = JSON.parse(await readCapped(req, RESTORE_CHUNK_BYTES)) as ChunkDumpOf;
          } catch (e) {
            if ((e as Error).message === "too_large") throw e;
            return json({ error: "bad_message", message: "el cuerpo no es JSON" }, 400, h);
          }
          if (!dump || dump.chunk !== id || !Array.isArray(dump.entities) || !Array.isArray(dump.stands) || !Array.isArray(dump.chat)) {
            return json({ error: "bad_message", message: "eso no es la copia de este lugar" }, 400, h);
          }
          return json(await chunk(env, id).loadState(dump), 200, noStore);
        }
        const ra = path.match(/^\/admin\/restore\/asset\/([0-9a-f]{64})$/);
        if (ra && req.method === "PUT") {
          if (Number(req.headers.get("Content-Length") ?? 0) > RESTORE_ASSET_BYTES) throw new Error("too_large");
          const bytes = new Uint8Array(await req.arrayBuffer());
          if (bytes.byteLength > RESTORE_ASSET_BYTES) throw new Error("too_large");
          let kind: unknown;
          try {
            kind = (JSON.parse(decodeURIComponent(req.headers.get("X-Asset-Meta") ?? "%7B%7D")) as { kind?: unknown }).kind;
          } catch {
            /* sin metadatos: restoreAsset dirá que falta para qué era */
          }
          const r = await restoreAsset(env.ASSETS, ra[1]!, bytes, kind);
          return r.ok ? json(r.data, 201, noStore) : failure(r, h);
        }
        // Al terminar de restaurar: lo que el mundo saca de las cuentas (escaparate del nexo, máquinas,
        // anuncios, puertas de la comunidad) y lo que moderación tenía cerrado.
        if (path === "/admin/restore/finish" && req.method === "POST") {
          communityCache = null;
          await syncShowcase(env, dir);
          await syncCommunityGates(env, dir);
          const failed = await pushFlags(env, await dir.flags());
          return json({ synced: true, ...(failed.length ? { failed } : {}) }, 200, noStore);
        }
        return json({ error: "not_found" }, 404, h);
      }

      if (path.startsWith("/admin/")) {
        if (!isAdmin) return json({ error: "forbidden" }, 403, h);
        // Limpieza de archivos huérfanos ya (la diaria va sola). En local (RP_ID=localhost) se puede simular la fecha.
        if (path === "/admin/cleanup" && req.method === "POST") {
          const body: Record<string, unknown> = await readJson(req).catch(() => ({}));
          const local = env.RP_ID === "localhost";
          const now = local && typeof body.now === "number" ? body.now : Date.now();
          const r = await dir.cleanupNow(now);
          await forgetAssets(env.ASSETS, req.url, r.deleteFromR2);
          return json({ marked: r.marked, deleted: r.deleteFromR2.length }, 200, h);
        }
        if (path === "/admin/oidc/rotate" && req.method === "POST") return json(await dir.rotateSigningKey(), 200, h);
        if (path === "/admin/reports" && req.method === "GET") {
          return json({ reports: await dir.listReports(url.searchParams.get("status") ?? "open") }, 200, h);
        }
        // Las decisiones de la clave de administración también quedan en el registro (DSA).
        const adminId = `adm_${principal!.sub.replace(/^agt_/, "")}`;
        const rep = path.match(/^\/admin\/reports\/(\d+)$/);
        if (rep && req.method === "POST") {
          const b = await readJson(req);
          const r = await dir.moderateReport(adminId, Number(rep[1]), b.status, b.note);
          return r.ok ? json({ ok: true }, 200, h) : failure(r, h);
        }
        const hideChat = path.match(/^\/admin\/chat\/([a-zA-Z0-9_-]{4,40})\/hide$/);
        if (hideChat && req.method === "POST") {
          const b: Record<string, unknown> = await readJson(req).catch(() => ({}));
          let hidden = false;
          for (const c of await allChatChunks(env)) hidden = (await chunk(env, c).hideChat(hideChat[1]!)) || hidden;
          if (hidden) await dir.logModeration(adminId, "hide_chat", hideChat[1]!, typeof b.note === "string" ? b.note.slice(0, 500) : null);
          return json({ hidden }, 200, h);
        }
        const hide = path.match(/^\/admin\/projects\/([a-zA-Z0-9_-]{4,40})\/hide$/);
        if (hide && req.method === "POST") {
          const b = await readJson(req);
          if (typeof b.note !== "string" || b.note.trim().length < 3) return json({ error: "note_required", message: "explica el motivo: lo verá su autor" }, 400, h);
          const place = await dir.projectPlace(hide[1]!);
          const r = await dir.moderateHide(adminId, hide[1]!, b.note);
          if (!r.ok) return failure(r, h);
          await clearParcel(env, place?.district, hide[1]!, await dir.projectAgents(hide[1]!));
          ctx.waitUntil(syncShowcase(env, dir));
          return json(r.data, 200, h);
        }
      }

      /* --- Chunks --- */
      // Pase para entrar en un chunk: dónde conectar el WebSocket (aquí, con el mismo token; o en el
      // servidor de distritos, con un pase firmado de 60 s). Lleva el token de sesión en Authorization.
      const tk = path.match(/^\/chunk\/([^/]+)\/ticket$/);
      if (tk && req.method === "POST") {
        const chunkId = tk[1]!;
        if (!ChunkId.safeParse(chunkId).success) return json({ error: "chunk inválido" }, 400, h);
        if (!(await knownChunk(env, chunkId))) return json({ error: "not_found", message: "ese lugar no existe" }, 404, h);
        const raw = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
        const p = await verifyToken(raw, env.TOKEN_SECRET);
        if (!p) return json({ error: "unauthorized" }, 401, h);
        if (p.zone && !(await directory(env).agentKeyAlive(p.sub.replace(/^agt_/, "")))) {
          return json({ error: "unauthorized", message: "tu clave de agente ya no vale" }, 401, h);
        }
        if (!(await sessionAlive(env, p))) return json({ error: "session_expired", message: "tu sesión ha caducado; vuelve a entrar" }, 401, h);
        if (await closedFor(env, chunkId, p)) return json(SOON, 403, h);
        // En un nodo que no responde no se da pase: el visitante ve «no disponible» en vez de esperar.
        const node = nodeFor(env, chunkId);
        if (node && !(await nodeAlive(node.id, node.url)).ok) return json(UNAVAILABLE, 503, { ...h, "Cache-Control": "no-store", "Retry-After": "30" });
        // A un nodo se entra sin pasar más por aquí: la entrada se cuenta con el pase. (Aquí, al abrir el WebSocket.)
        if (node) {
          countEntry(env, ctx, p, chunkId, url.searchParams.get("src"));
          notePresence(env, ctx, p, chunkId);
        }
        // Lo del embudo viaja siempre con el pase de un distrito (la web no lo repite en su WebSocket).
        countFunnel(env, ctx, p, url);
        return json({ url: await socketFor(env, req, chunkId, p, raw), remote: !!node, ...(node ? { host: node.name } : {}) }, 200, { ...h, "Cache-Control": "no-store" });
      }

      const m = path.match(/^\/chunk\/([^/]+)\/(ws|state)$/);
      if (m) {
        const chunkId = m[1]!;
        if (!ChunkId.safeParse(chunkId).success) return json({ error: "chunk inválido" }, 400, h);
        if (!(await knownChunk(env, chunkId))) return json({ error: "not_found", message: "ese lugar no existe" }, 404, h);
        const stub = chunk(env, chunkId);
        const headers = new Headers({ "X-Chunk-Id": chunkId });

        if (m[2] === "state") {
          // Lectura pública y ligera (no abre WebSocket). Se guarda 15 s en la caché del centro de
          // datos: el chunk se despierta como mucho una vez cada 15 s, mire quien mire.
          const st = await chunkState(env, ctx, chunkId);
          if (!st) return json(UNAVAILABLE, 503, { ...h, "Cache-Control": "no-store" });
          return new Response(st.body, { status: st.status, headers: { ...h, "Content-Type": "application/json", "Cache-Control": "public, max-age=15" } });
        }

        if (m[2] === "ws" && isRemote(env, chunkId)) {
          return json({ error: "elsewhere", message: "este distrito vive en otro servidor: pide un pase en /chunk/<id>/ticket" }, 421, h);
        }
        if (req.headers.get("Upgrade") !== "websocket") return json({ error: "se esperaba WebSocket" }, 426, h);
        // El token va en la query porque los navegadores no permiten cabeceras en WebSocket.
        // Es de vida corta y nunca es la clave del agente ni la passkey.
        const p = await verifyToken(url.searchParams.get("token") ?? "", env.TOKEN_SECRET);
        if (!p) return json({ error: "unauthorized" }, 401, h);
        // Un agente de parcela con la clave revocada (o el proyecto retirado) no vuelve a entrar
        // aunque su token aún no haya caducado.
        if (p.zone && !(await directory(env).agentKeyAlive(p.sub.replace(/^agt_/, "")))) {
          return json({ error: "unauthorized", message: "tu clave de agente ya no vale" }, 401, h);
        }
        if (!(await sessionAlive(env, p))) return json({ error: "session_expired", message: "tu sesión ha caducado; vuelve a entrar" }, 401, h);
        if (await closedFor(env, chunkId, p)) return json(SOON, 403, h);
        countEntry(env, ctx, p, chunkId, url.searchParams.get("src"));
        countFunnel(env, ctx, p, url);
        notePresence(env, ctx, p, chunkId);
        headers.set("X-Principal", JSON.stringify(p));
        headers.set("Upgrade", "websocket");
        return stub.fetch(new Request("https://do/ws", { headers }));
      }

      return json({ error: "not_found" }, 404, h);
    } catch (e) {
      if ((e as Error).message === "too_large") return json({ error: "too_large" }, 413, h);
      if ((e as Error).message === "session_expired") return json({ error: "session_expired", message: "tu sesión ha caducado; vuelve a entrar" }, 401, h);
      // El plan gratuito ha cortado los Durable Objects por hoy: se dice, y /health lo recuerda.
      if (isCapacityError(e)) {
        noteCapacity(ctx);
        return overCapacity(h);
      }
      console.error(e);
      return json({ error: "internal", message: "error interno" }, 500, h);
    }
  },
  /** Cron (wrangler.toml → triggers): la ronda de los nodos. Sin nodos no hace nada. */
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runNodeChecks(env).then(() => undefined).catch((e) => console.warn("nodos:", (e as Error).message)));
  },
} satisfies ExportedHandler<Env>;

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const res = await worker.fetch(req, env, ctx);
    // Lo que cambia lo que enseña el panel (publicar, revisar, interruptores…) saca /boot de la caché de aquí.
    if (req.method !== "GET" && req.method !== "OPTIONS" && res.status < 400 && BOOT_CHANGERS.test(new URL(req.url).pathname)) ctx.waitUntil(purgeBoot());
    return res;
  },
  scheduled: worker.scheduled,
} satisfies ExportedHandler<Env>;
