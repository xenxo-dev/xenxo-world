/**
 * Contenido editable del panel 2D, en español, inglés y portugués. Cambia esto sin tocar componentes.
 * TODO(pencho): sustituir las soluciones de ejemplo por las reales.
 */
import type { Lang } from "./i18n";

/** El repositorio: el enlace «Código» del panel (AGPL §13), «Informar de un problema» y la pestaña Crear. */
export const SOURCE_URL = "https://github.com/xenxo-dev/xenxo-world";

/**
 * ¿Están ya en npm create-xenxo, @xenxo/sdk, @xenxo/district-kit y @xenxo/mcp? Mientras no lo estén,
 * la pestaña Crear avisa del 404 y enseña el servidor MCP por descarga. Al publicarlos (Actions →
 * «Publicar en npm»), ponlo a true.
 */
export const NPM_PUBLISHED = false;

type Text = Record<Lang, string>;

/**
 * Las redes de xenxo: el apartado «Comunidad» de la portada (panel/Community.tsx). Solo son enlaces
 * que abre quien los pulsa: la web no carga nada de ellas (ni scripts, ni imágenes, ni contadores de
 * seguidores), como pide la regla de no hablar con terceros. Sin `url`, sale como «Próximamente».
 */
export interface Social {
  id: "tiktok" | "instagram" | "youtube" | "discord";
  /** El nombre de la red, tal cual (es su marca: no se traduce). */
  name: string;
  /** La cuenta en esa red; sin ella (Discord), «Únete al servidor». */
  handle?: string;
  url: string | null;
}

export const SOCIALS: Social[] = [
  { id: "tiktok", name: "TikTok", handle: "@xenxo.io", url: "https://www.tiktok.com/@xenxo.io" },
  { id: "instagram", name: "Instagram", handle: "@xenxo.io", url: "https://www.instagram.com/xenxo.io/" },
  { id: "youtube", name: "YouTube", handle: "@xenxoio", url: "https://www.youtube.com/@xenxoio" },
  // La invitación al servidor: no caduca, no tiene tope de usos y entra por #bienvenida. Si se
  // cambia, que la nueva tampoco caduque (las de Discord caducan a los 7 o 30 días si no se dice).
  { id: "discord", name: "Discord", url: "https://discord.gg/GsPVC736Dx" },
];

export interface Solution {
  title: Text;
  summary: Text;
  tag: Text;
  accent: "terracota" | "azulejo" | "huerta" | "ocre";
  href?: string;
}

export const SOLUTIONS: Solution[] = [
  {
    title: { es: "Agentes de IA soberanos", en: "Sovereign AI agents", pt: "Agentes de IA soberanos" },
    summary: {
      es: "Stacks de agentes en Python sin frameworks, sobre modelos propios.",
      en: "Framework-free Python agent stacks running on self-hosted models.",
      pt: "Stacks de agentes em Python sem frameworks, sobre modelos próprios.",
    },
    tag: { es: "IA", en: "AI", pt: "IA" },
    accent: "terracota",
  },
  {
    title: { es: "Automatización de redes", en: "Network automation", pt: "Automação de redes" },
    summary: {
      es: "Aprovisionamiento sin intervención para flotas de firewalls.",
      en: "Zero-touch provisioning for firewall fleets.",
      pt: "Provisionamento sem intervenção para frotas de firewalls.",
    },
    tag: { es: "Infra", en: "Infra", pt: "Infra" },
    accent: "azulejo",
  },
  {
    title: { es: "Servidores MCP", en: "MCP servers", pt: "Servidores MCP" },
    summary: {
      es: "Herramientas para que los LLM operen sistemas reales con seguridad.",
      en: "Tools that let LLMs operate real systems safely.",
      pt: "Ferramentas para que os LLMs operem sistemas reais com segurança.",
    },
    tag: { es: "MCP", en: "MCP", pt: "MCP" },
    accent: "huerta",
  },
  {
    title: { es: "Mundos en la web, en 2D y 3D", en: "Worlds on the web, in 2D and 3D", pt: "Mundos na web, em 2D e 3D" },
    summary: {
      es: "Este mundo: escritorio, móvil y VR desde el navegador.",
      en: "This world: desktop, mobile and VR, straight from the browser.",
      pt: "Este mundo: computador, celular e VR direto do navegador.",
    },
    tag: { es: "WebXR", en: "WebXR", pt: "WebXR" },
    accent: "ocre",
  },
];

export const ACCENTS: Record<Solution["accent"], string> = {
  terracota: "text-orange-200 bg-terracota/20 border-terracota/40",
  azulejo: "text-sky-200 bg-azulejo/25 border-azulejo/50",
  huerta: "text-lime-200 bg-huerta/25 border-huerta/50",
  ocre: "text-amber-200 bg-ocre/20 border-ocre/40",
};
