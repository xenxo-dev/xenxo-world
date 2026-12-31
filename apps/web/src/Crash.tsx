/**
 * Límite de errores de toda la aplicación: si algo revienta al dibujar, en vez de una página en
 * blanco se dice claro, se ofrece recargar y, si se repite, contarlo (errors.ts: una issue de GitHub
 * ya rellenada, que no se envía sola).
 *
 * Y el del mundo (`NoGpu`): sin gráfica (el navegador no da WebGL, o la ha perdido con el mundo ya
 * montado) el panel sigue sirviendo; al entrar, en vez del mundo en blanco, se dice qué hacer.
 */
import { Component, type ReactNode } from "react";
import { issueUrl, noteError } from "./errors";
import { t } from "./i18n";
import { splashDone } from "./splash";
import { reloadingForUpdate } from "./stale";

export class Crash extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown) {
    noteError(e, "render");
    splashDone();
  }
  render() {
    if (!this.state.failed) return this.props.children;
    // Se está recargando para coger la versión nueva (stale.ts): nada que enseñar.
    if (reloadingForUpdate()) return null;
    return (
      <div role="alert" className="grid h-dvh w-full place-items-center bg-noche p-6 text-cal">
        <Card title={t("crash.title")} text={t("crash.text")} />
      </div>
    );
  }
}

function Card({ title, text }: { title: string; text: string }) {
  return (
    <div className="max-w-sm rounded-2xl border border-cal/10 bg-noche-2/90 p-6 text-center">
      <p className="display neon-sign text-2xl font-bold" translate="no">
        xenxo<span className="dot">.io</span>
      </p>
      <h1 className="display mt-5 text-lg font-semibold">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-soft">{text}</p>
      <button onClick={() => location.reload()} className="neon-tube display mt-5 w-full rounded-full px-4 py-3 text-[15px] font-semibold">
        {t("crash.reload")}
      </button>
      <a href={issueUrl()} target="_blank" rel="noreferrer" className="mt-4 block text-sm text-azulejo-claro underline-offset-2 hover:underline">
        {t("report.problem")} ↗
      </a>
      <p className="mt-2 text-xs leading-snug text-muted">{t("report.note")}</p>
    </div>
  );
}

/** Lo que lanza el mundo cuando el navegador pierde la gráfica (World.tsx). Three.js dice «WebGL» si no la hay. */
export const GPU_LOST = "WebGL: el navegador ha perdido la gráfica";

/** El mundo sin gráfica. Los demás fallos siguen hasta `Crash`. */
export class NoGpu extends Component<{ active: boolean; children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidCatch(e: unknown) {
    noteError(e, "gráfica");
    splashDone();
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!/webgl/i.test(String((error as { message?: unknown }).message))) throw error;
    return (
      <div role={this.props.active ? "alert" : undefined} className="absolute inset-0 grid place-items-center bg-noche p-6 text-cal">
        {this.props.active && <Card title={t("crash.gpu.title")} text={t("crash.gpu.text")} />}
      </div>
    );
  }
}
