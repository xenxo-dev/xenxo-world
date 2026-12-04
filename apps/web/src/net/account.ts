/**
 * Cuenta de la persona: alta y acceso con passkey (sin email ni contraseña),
 * subida de avatar y proyectos, exportación y borrado de datos (RGPD).
 */
import { useSyncExternalStore } from "react";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { checkBudget, COVER_BUDGET, inspectGlb, type AssetKind, type BudgetProblem, type GlbReport } from "@xenxo/assets";
import type { ProjectCategory } from "@xenxo/protocol";
import { REALTIME_URL, assetUrl, loadPref, savePref } from "../config";
import { campaign, withCampaign } from "./campaign";
import { guestToken, reconnect } from "./session";

export const TERMS_VERSION = "2026-11";

export interface User {
  id: string;
  display_name: string;
  avatar_hash: string | null;
  avatar_format: "glb" | "vrm" | null;
  created_at: number;
  /** Número de jugador (por orden de alta; el 0 es el fundador). */
  player_no?: number | null;
  /** Sus armas (§9 octies ter): ids separados por comas, sin la pipa (la tiene todo el mundo). */
  weapons?: string;
  /** Amigos (net/friends.ts): cuántos tiene, cuántas peticiones le esperan y si oculta dónde está (1). */
  friends_n?: number;
  friends_in?: number;
  presence_hidden?: number;
  /** Sus insignias (ids separados por comas): de ellas salen los colores del coche (world/vehicle/paint-pref.ts). */
  badge_ids?: string | null;
  /** Si está en el grupo de la música (music.ts del servidor): dónde está la app, para el reproductor. */
  music_url?: string;
}

export interface Project {
  id: string;
  title: string;
  summary: string;
  url: string | null;
  mesh_hash: string | null;
  cover_hash: string | null;
  category: ProjectCategory;
  district: string | null;
  parcel: string | null;
  author: string;
  created_at: number;
  in_world: boolean;
  /** xenxo.io/j/<slug>, si tiene ficha de juego. */
  slug?: string | null;
  /** Revisión humana: solo lo aprobado sale en el catálogo y en el escaparate. */
  review?: "pending" | "approved" | "rejected";
  /** La ficha del juego (xenxo.json) que guardó xenxo. */
  game?: GameInfo | null;
  /** Solo en tus proyectos: el motivo de un rechazo u ocultación. */
  review_note?: string | null;
  /** Solo en tus proyectos: "published" u "hidden". */
  status?: string;
}

export interface GameInfo {
  name: Record<string, string>;
  description: Record<string, string>;
  category: ProjectCategory;
  devices: ("pc" | "mobile" | "vr")[];
  multiplayer: boolean;
  /** Qué se ve de quien juega (las fichas antiguas no lo traen: ver `avatarMode`). */
  avatar?: "character" | "badge" | "none";
  ageRating: "all" | "+14";
  monetization: { hasAds: boolean; hasPurchases: boolean };
  author: string;
  contact: string;
  privacy: string;
  embed: boolean;
  host: string;
  url: string;
  /** El juego de «Entrar con xenxo» del proyecto (xenxo.clientId de su ficha). */
  clientId: string | null;
}

/** El modo de personaje de un juego (las fichas guardadas antes del campo: placa si usa «Entrar con xenxo»). */
export function avatarMode(g: GameInfo): "character" | "badge" | "none" {
  return g.avatar ?? (g.clientId ? "badge" : "none");
}

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public detail?: unknown,
  ) {
    super(message);
  }
}

interface Stored {
  token: string;
  user: User;
  exp: number;
}

let session: Stored | null = (() => {
  const s = loadPref<Stored | null>("account", null);
  return s && s.exp > Date.now() + 60_000 ? s : null;
})();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version++;
  for (const fn of listeners) fn();
}

function store(s: Stored | null) {
  session = s;
  savePref("account", s);
  emit();
}

export function accountToken(): string | null {
  return session && session.exp > Date.now() ? session.token : null;
}

export function currentUser(): User | null {
  return session?.user ?? null;
}

export function useAccount(): User | null {
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => version,
  );
  return currentUser();
}

async function api<T>(method: string, path: string, body?: unknown, raw?: Blob): Promise<T> {
  const headers: Record<string, string> = {};
  const token = accountToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (raw) headers["Content-Type"] = raw.type || "application/octet-stream";
  const res = await fetch(new URL(path, REALTIME_URL), {
    method,
    headers,
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string; detail?: unknown };
  if (!res.ok) {
    // La sesión se cerró en otro dispositivo («cerrar sesión en todos») o pasó su vida máxima: fuera.
    if (token && data.error === "session_expired" && token === accountToken()) {
      store(null);
      reconnect();
    }
    throw new ApiError(data.error ?? String(res.status), data.message ?? "error", data.detail);
  }
  return data as T;
}

/** Llamada a la API con la sesión (para otros módulos de la web). */
export const authedApi = api;

function adopt(r: { token: string; user: User; principal: { exp: number } }) {
  store({ token: r.token, user: r.user, exp: r.principal.exp });
  reconnect();
}

/**
 * Sesión nueva con algo que solo cuenta al entrar en otro lugar (las armas: las lee el distrito con
 * armas al llegar). Sin reconectar: la carrera, la caída o lo que esté pasando sigue.
 */
export function adoptQuietly(r: { token: string; user: User; principal: { exp: number } }) {
  store({ token: r.token, user: r.user, exp: r.principal.exp });
}

/**
 * Al abrir la web con la sesión guardada: pide una nueva con los datos de ahora (el número de
 * jugador, el nombre o el personaje pueden haber cambiado en otro dispositivo o en el servidor).
 * Solo reconecta si cambió algo que ven los demás.
 */
export async function refreshSession() {
  if (!accountToken()) return;
  const before = session?.user;
  try {
    const r = await api<{ token: string; user: User; principal: { exp: number } }>("POST", "/me/session");
    store({ token: r.token, user: r.user, exp: r.principal.exp });
    const u = r.user;
    if (!before || before.player_no !== u.player_no || before.display_name !== u.display_name || before.avatar_hash !== u.avatar_hash) reconnect();
    schedulePortrait();
  } catch (e) {
    // La cuenta ya no existe o la sesión no vale: se sale.
    if (e instanceof ApiError && (e.code === "unauthorized" || e.code === "not_found" || e.code === "session_expired")) store(null);
  }
}

/* --- Alta y acceso --- */

export function passkeysSupported(): boolean {
  return typeof window !== "undefined" && !!window.PublicKeyCredential;
}

export async function register(displayName: string, ageConfirmed: boolean, acceptTerms: boolean) {
  const { flow_id, options } = await api<{ flow_id: string; options: Parameters<typeof startRegistration>[0]["optionsJSON"] }>(
    "POST",
    "/auth/passkey/register/options",
    { display_name: displayName, age_confirmed: ageConfirmed, accept_terms: acceptTerms ? TERMS_VERSION : null },
  );
  const response = await startRegistration({ optionsJSON: options });
  // `src`: la etiqueta del enlace por el que se llegó (campaign.ts), para el contador de cuentas del día.
  adopt(await api("POST", "/auth/passkey/register/verify", { flow_id, response, ...(campaign() ? { src: campaign() } : {}) }));
  // Recién creada: sus códigos de recuperación, para enseñarlos una vez (Cuenta → RecoveryCodes).
  try {
    showRecovery({ codes: await newRecoveryCodes() });
  } catch {
    /* se pueden generar después desde la cuenta */
  }
}

/* --- Códigos de recuperación (sin email ni contraseña: para cuando se pierde la passkey) --- */

/** Lo que la cuenta tiene que enseñar: códigos recién hechos (una sola vez) o que se acaba de entrar con uno. */
export interface RecoveryNote {
  codes?: string[];
  recovered?: { left: number };
}
let recoveryNote: RecoveryNote | null = null;
const recoveryListeners = new Set<() => void>();
function showRecovery(n: RecoveryNote | null) {
  recoveryNote = n;
  for (const fn of recoveryListeners) fn();
}
export function useRecoveryNote(): [RecoveryNote | null, () => void] {
  const n = useSyncExternalStore(
    (fn) => {
      recoveryListeners.add(fn);
      return () => recoveryListeners.delete(fn);
    },
    () => recoveryNote,
  );
  return [n, () => showRecovery(null)];
}

/** Ocho códigos nuevos (los de antes dejan de valer). Pide haber entrado hace poco: si no, «reauth_needed». */
export async function newRecoveryCodes(): Promise<string[]> {
  return (await api<{ codes: string[] }>("POST", "/me/recovery")).codes;
}
/** Los genera y los deja para enseñarlos. */
export async function regenerateRecovery() {
  showRecovery({ codes: await newRecoveryCodes() });
}

/** Entra con un código de recuperación (vale una vez). */
export async function recoverWith(code: string) {
  const r = await api<{ token: string; user: User; principal: { exp: number }; recovery_left: number }>("POST", "/auth/recover", { code });
  adopt(r);
  showRecovery({ recovered: { left: r.recovery_left } });
}

export async function login() {
  const { flow_id, options } = await api<{ flow_id: string; options: Parameters<typeof startAuthentication>[0]["optionsJSON"] }>(
    "POST",
    "/auth/passkey/login/options",
    {},
  );
  const response = await startAuthentication({ optionsJSON: options });
  adopt(await api("POST", "/auth/passkey/login/verify", { flow_id, response }));
}

/* --- Entrar con Google (opcional) --- */

let methods: Promise<{ google: boolean }> | null = null;
/** ¿Está activado Entrar con Google en este servidor? */
export function authMethods() {
  methods ??= fetch(new URL("/auth/methods", REALTIME_URL))
    .then((r) => (r.ok ? (r.json() as Promise<{ google: boolean }>) : { google: false }))
    .catch(() => ({ google: false }));
  return methods;
}

/**
 * Secreto de este navegador para el viaje a Google: al servidor solo va su huella; al volver, solo
 * quien lo tiene puede canjear el resultado (nadie te mete en su cuenta con un enlace ni vincula su
 * Google a la tuya). Vive en sessionStorage: solo esta pestaña.
 */
const GOOGLE_BIND = "xenxo:gbind";
async function googleBindHash(): Promise<string> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const bind = b64url(raw);
  try {
    sessionStorage.setItem(GOOGLE_BIND, bind);
  } catch {
    /* sin almacenamiento: el canje fallará y se puede reintentar */
  }
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bind))));
}
function googleBind(): string {
  try {
    const v = sessionStorage.getItem(GOOGLE_BIND) ?? "";
    sessionStorage.removeItem(GOOGLE_BIND);
    return v;
  } catch {
    return "";
  }
}
function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Va a Google (la página se va y vuelve con ?google=<código>). Para darse de alta se mandan nombre, edad y condiciones. */
export async function googleStart(mode: "login" | "register", reg?: { name: string; age: boolean; terms: boolean }) {
  const u = new URL("/auth/google/start", REALTIME_URL);
  u.searchParams.set("mode", mode);
  u.searchParams.set("origin", location.origin);
  u.searchParams.set("b", await googleBindHash());
  if (reg) {
    u.searchParams.set("name", reg.name);
    if (reg.age) u.searchParams.set("age", "1");
    if (reg.terms) u.searchParams.set("terms", TERMS_VERSION);
    withCampaign(u);
  }
  location.assign(u.toString());
}

/** Vincula Google a la cuenta abierta (pide la URL con la sesión y va a Google). */
export async function googleLink() {
  const { url } = await api<{ url: string }>("POST", "/me/logins/google", { bind_hash: await googleBindHash() });
  location.assign(url);
}

export async function googleUnlink() {
  await api("DELETE", "/me/logins/google");
}

/**
 * Al volver de Google: cambia el código de un solo uso por la sesión y limpia la URL.
 * Devuelve el error (código) si lo hubo, para enseñarlo en Personalizar.
 */
export async function completeGoogleReturn(): Promise<{ error: string | null; linked: boolean; returned: boolean }> {
  const q = new URLSearchParams(location.search);
  const code = q.get("google");
  const error = q.get("auth_error");
  const linkCode = q.get("google_link");
  if (!code && !error && !linkCode) return { error: null, linked: false, returned: false };
  history.replaceState(null, "", location.pathname + location.hash);
  const bind = googleBind();
  if (code) {
    try {
      adopt(await api("POST", "/auth/google/finish", { code, bind }));
    } catch (e) {
      return { error: (e as ApiError).code ?? "google_failed", linked: false, returned: true };
    }
  }
  if (linkCode) {
    try {
      await api("POST", "/me/logins/google/finish", { code: linkCode, bind });
    } catch (e) {
      return { error: (e as ApiError).code ?? "google_failed", linked: false, returned: true };
    }
    return { error: null, linked: true, returned: true };
  }
  return { error, linked: false, returned: true };
}

export interface Logins {
  passkeys: { created_at: number; last_used: number | null }[];
  google: { created_at: number; last_used: number | null } | null;
  /** Códigos de recuperación: cuántos quedan (null: ninguno hecho). */
  recovery: { left: number; total: number; created_at: number } | null;
  google_available: boolean;
}
export async function myLogins(): Promise<Logins> {
  return api<Logins>("GET", "/me/logins");
}

/** Añade otra passkey a la cuenta abierta (otro dispositivo, o la primera si entraste con Google). */
export async function addPasskey() {
  const { flow_id, options } = await api<{ flow_id: string; options: Parameters<typeof startRegistration>[0]["optionsJSON"] }>(
    "POST",
    "/me/passkeys/options",
  );
  const response = await startRegistration({ optionsJSON: options });
  await api("POST", "/me/passkeys/verify", { flow_id, response });
}

export function logout() {
  store(null);
  reconnect();
}

/** Cierra la sesión aquí y en todos los dispositivos: los tokens de antes ya no se renuevan. */
export async function logoutEverywhere() {
  await api("POST", "/me/logout-all");
  logout();
}

export async function rename(name: string) {
  adopt(await api("PATCH", "/me", { display_name: name }));
}

/* --- Modelos (avatar y proyectos) --- */

export interface PreparedModel {
  bytes: Uint8Array;
  report: GlbReport;
  notes: string[];
  problems: BudgetProblem[];
}

/** Redimensiona una textura con canvas (en el navegador, sin servicios externos). */
async function resizeImage(data: Uint8Array, mime: string, max: number) {
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) return null;
  const bitmap = await createImageBitmap(new Blob([data as Uint8Array<ArrayBuffer>], { type: mime }));
  const scale = max / Math.max(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const outMime = mime === "image/jpeg" ? "image/jpeg" : "image/png";
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, outMime, 0.9));
  return blob ? { data: new Uint8Array(await blob.arrayBuffer()), mime: outMime } : null;
}

/** Lee, valida y optimiza en el propio navegador antes de subir. */
export async function prepareModel(file: File, kind: AssetKind): Promise<PreparedModel> {
  const input = new Uint8Array(await file.arrayBuffer());
  inspectGlb(input); // lanza GlbError con un motivo legible si el archivo no vale
  const { optimizeGlb } = await import("@xenxo/assets/optimize"); // carga diferida: solo quien sube paga su peso
  const { lods, notes } = await optimizeGlb(input, { kind, resizeImage });
  const best = lods[0]!;
  return { bytes: best.bytes, report: best.report, notes, problems: checkBudget(best.report, kind) };
}

export async function uploadModel(m: PreparedModel, kind: AssetKind) {
  return api<{ hash: string; triangles: number; format: "glb" | "vrm" }>(
    "POST",
    `/assets?kind=${kind}`,
    undefined,
    new Blob([m.bytes as Uint8Array<ArrayBuffer>], { type: "model/gltf-binary" }),
  );
}

/* --- Portadas --- */

export interface PreparedCover {
  blob: Blob;
  /** URL local para la vista previa (revócala al terminar). */
  preview: string;
}

/**
 * Recorta la imagen a 16:9 (por el centro), la deja en 1280×720 como mucho y la pasa a WebP
 * (o JPEG si el navegador no sabe hacer WebP), bajando la calidad hasta que quepa.
 */
export async function prepareCover(file: File): Promise<PreparedCover> {
  if (!/^image\//.test(file.type)) throw new ApiError("bad_image", "not an image");
  const bitmap = await createImageBitmap(file);
  const W = Math.min(1280, bitmap.width), H = Math.round((W * 9) / 16);
  const srcRatio = bitmap.width / bitmap.height;
  const sw = srcRatio > 16 / 9 ? bitmap.height * (16 / 9) : bitmap.width;
  const sh = srcRatio > 16 / 9 ? bitmap.height : bitmap.width / (16 / 9);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - sw) / 2, (bitmap.height - sh) / 2, sw, sh, 0, 0, W, H);
  bitmap.close();
  for (const q of [0.86, 0.76, 0.64, 0.5, 0.38]) {
    let blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", q));
    if (!blob || blob.type !== "image/webp") blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", q));
    if (blob && blob.size <= COVER_BUDGET.maxBytes) return { blob, preview: URL.createObjectURL(blob) };
  }
  throw new ApiError("too_large", "cover too large");
}

export async function uploadCover(c: PreparedCover) {
  return api<{ hash: string }>("POST", "/assets?kind=cover", undefined, c.blob);
}

/** Viste un personaje: de serie, o propio (si aún no está en el armario, entra con `label`). */
export async function setAvatar(hash: string | null, label?: string) {
  adopt(await api("POST", "/me/avatar", { hash, ...(label ? { label } : {}) }));
  schedulePortrait();
  emitSkins();
}

/* --- «Entrar con xenxo»: permisos a juegos y juegos propios --- */

export interface OidcRequestInfo {
  client: { name: string; owner: string; host: string };
  scopes: string[];
  granted: boolean;
  prompt: string | null;
  /** El juego está abierto dentro de xenxo: la respuesta va por postMessage, no por redirección. */
  embedded?: boolean;
  /** El juego pidió algo que no vale: se enseña y se vuelve con un clic. */
  error?: string;
  message?: string;
}

export function oidcRequest(id: string): Promise<OidcRequestInfo> {
  return api("GET", `/oidc/request/${encodeURIComponent(id)}`);
}

/** La respuesta de la persona; devuelve a dónde ir (el juego, con su código o con access_denied). */
export type OidcResponse = { redirect: string } | { web_message: { origin: string; params: Record<string, string> } };

export function oidcDecide(id: string, approve: boolean): Promise<OidcResponse> {
  return api<OidcResponse>("POST", `/oidc/request/${encodeURIComponent(id)}`, { approve });
}

/** Pide el permiso para el juego que está abierto dentro de xenxo (respuesta por postMessage). */
export async function oidcEmbedded(params: Record<string, string>): Promise<string> {
  return (await api<{ request: string }>("POST", "/oidc/embedded", params)).request;
}

export interface ConnectedGame {
  client_id: string;
  name: string;
  scopes: string[];
  host: string;
  created_at: number;
  last_used: number | null;
}

export async function myConnected(): Promise<ConnectedGame[]> {
  return (await api<{ connected: ConnectedGame[] }>("GET", "/me/connected")).connected;
}

export async function revokeConnected(clientId: string) {
  await api("DELETE", `/me/connected/${clientId}`);
}

export interface MyGame {
  client_id: string;
  name: string;
  redirect_uris: string[];
  project_id: string | null;
  created_at: number;
}

export async function myGames(): Promise<MyGame[]> {
  return (await api<{ games: MyGame[] }>("GET", "/me/games")).games;
}

export async function registerGame(name: string, redirectUris: string[], projectId: string | null): Promise<MyGame> {
  return api("POST", "/me/games", { name, redirect_uris: redirectUris, project_id: projectId });
}

export async function deleteGame(clientId: string) {
  await api("DELETE", `/me/games/${clientId}`);
}

/* --- Claves de agente: construir en la parcela de un proyecto --- */

export interface AgentKey {
  id: string;
  project_id: string;
  project_title: string;
  label: string | null;
  created_at: number;
  last_used: number | null;
}

export async function listAgentKeys(): Promise<{ keys: AgentKey[]; max_per_project: number }> {
  return api("GET", "/me/agent-keys");
}

/** Crea una clave; la clave en claro solo llega aquí, una vez. */
export async function createAgentKey(projectId: string, label: string): Promise<{ key: string; info: AgentKey }> {
  return api("POST", "/me/agent-keys", { project_id: projectId, label });
}

export async function revokeAgentKey(id: string) {
  await api("DELETE", `/me/agent-keys/${id}`);
}

/* --- El armario: personajes propios guardados (máximo 3) --- */

export interface Skin {
  hash: string;
  format: "glb" | "vrm";
  label: string | null;
  created_at: number;
}

let skinsVersion = 0;
const skinListeners = new Set<() => void>();
function emitSkins() {
  skinsVersion++;
  for (const fn of skinListeners) fn();
}
/** Cambia cuando el armario puede haber cambiado (para volver a pedirlo). */
export function useSkinsVersion(): number {
  return useSyncExternalStore(
    (fn) => {
      skinListeners.add(fn);
      return () => skinListeners.delete(fn);
    },
    () => skinsVersion,
  );
}

export async function mySkins(): Promise<{ skins: Skin[]; max: number }> {
  return api("GET", "/me/skins");
}

/** Quita un personaje del armario (si lo llevabas, vuelves a uno de serie). */
export async function removeSkin(hash: string) {
  const r = await api<{ token: string; user: User; principal: { exp: number }; skins: Skin[]; max: number }>(
    "DELETE",
    `/me/skins/${hash.replace(/^sha256:/, "")}`,
  );
  const changed = session?.user.avatar_hash !== r.user.avatar_hash;
  store({ token: r.token, user: r.user, exp: r.principal.exp });
  if (changed) reconnect();
  emitSkins();
  return r;
}

/* --- Proyectos --- */

export async function listProjects(): Promise<Project[]> {
  return (await api<{ projects: Project[] }>("GET", "/projects")).projects;
}

export async function createProject(p: {
  title: string;
  summary: string;
  url: string;
  district: string;
  parcel: string;
  cover_hash: string;
  mesh_hash: string;
}) {
  return api<{ project: Project; stand: { ok: boolean; message?: string } }>("POST", "/projects", { ...p, ...(campaign() ? { src: campaign() } : {}) });
}

export async function deleteProject(id: string) {
  await api("DELETE", `/projects/${id}`);
}

export async function myProjects(): Promise<Project[]> {
  return (await api<{ projects: Project[] }>("GET", "/me")).projects;
}

/* --- Denuncias (DSA) --- */

export const REPORT_REASONS = ["illegal", "hate", "harassment", "sexual", "minors", "violence", "spam", "ip", "other"] as const;

export async function report(
  targetType: "project" | "avatar" | "user" | "chat",
  targetId: string,
  reason: (typeof REPORT_REASONS)[number],
  details: string,
  /** Chat: el lugar donde se dijo (el servidor busca el mensaje solo ahí). */
  chunkId?: string,
) {
  const token = accountToken() ?? (await guestToken());
  const res = await fetch(new URL("/reports", REALTIME_URL), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ target_type: targetType, target_id: targetId, reason, details, ...(chunkId ? { chunk_id: chunkId } : {}) }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new ApiError(data.error ?? "unknown", data.message ?? "report failed");
  }
}

/* --- Carné de jugador --- */

export interface CardState {
  public: boolean;
  player_no: number | null;
}

export function myCard(): Promise<CardState> {
  return api<CardState>("GET", "/me/card");
}

export function setCardPublic(on: boolean): Promise<CardState> {
  return api<CardState>("PUT", "/me/card", { public: on });
}

/* --- RGPD --- */

export async function exportData() {
  const data = await api<unknown>("GET", "/me/export");
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "xenxo-mis-datos.json" });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function deleteAccount() {
  await api("DELETE", "/me");
  store(null);
  reconnect();
}

/* --- El retrato del personaje (para los juegos sin 3D: «picture» al entrar con xenxo) --- */

let portraitBusy = false;
let portraitTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Si el retrato falta o es de otro personaje, se hace uno en este navegador (cabeza y hombros,
 * 256 px) y se sube. En segundo plano y una vez por cambio: no estorba al entrar al mundo.
 */
export function schedulePortrait(delay = 4000) {
  if (portraitTimer) clearTimeout(portraitTimer);
  portraitTimer = setTimeout(() => {
    portraitTimer = null;
    void ensurePortrait();
  }, delay);
}

async function ensurePortrait() {
  if (portraitBusy || !accountToken()) return;
  portraitBusy = true;
  try {
    const me = await api<{ avatar_effective: { hash: string }; portrait: { hash: string; current: boolean } | null }>("GET", "/me");
    if (me.portrait?.current) return;
    const of = me.avatar_effective.hash;
    const { renderPortrait } = await import("../world/portrait");
    const blob = await renderPortrait(assetUrl(of));
    const up = await api<{ hash: string }>("POST", "/assets?kind=portrait", undefined, blob);
    await api("PUT", "/me/portrait", { hash: up.hash, of });
  } catch (e) {
    console.warn("[xenxo] no se pudo hacer el retrato", e);
  } finally {
    portraitBusy = false;
  }
}
