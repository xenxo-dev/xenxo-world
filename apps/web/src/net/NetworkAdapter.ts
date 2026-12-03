/**
 * Puerto de red. El resto del cliente solo conoce esta interfaz.
 * Hoy la implementa un WebSocket contra un Durable Object; mañana puede ser
 * un servidor dedicado o WebTransport sin tocar nada más.
 */
import { parseServerMessage, type ClientMessage, type ServerMessage } from "@xenxo/protocol";
import { funnel, type FunnelSent } from "./funnel";

export type ConnectionStatus = "idle" | "connecting" | "open" | "closed";

export interface NetworkAdapter {
  /**
   * `url`: dónde conectar si el chunk vive en otro servidor (lo da su pase); si no, aquí con el token.
   * `src`: la etiqueta del enlace por el que se llegó (net/campaign.ts), para el contador de entradas.
   * Conectando aquí, el WebSocket lleva también lo que quede por contar del embudo (funnel.ts); a un
   * distrito se llega con su pase, que ya lo llevó.
   */
  connect(chunkId: string, token: string, url?: string, src?: string | null): void;
  send(m: ClientMessage): void;
  onMessage(fn: (m: ServerMessage) => void): () => void;
  onStatus(fn: (s: ConnectionStatus) => void): () => void;
  close(): void;
}

export class WebSocketAdapter implements NetworkAdapter {
  private ws: WebSocket | null = null;
  /** Lo del embudo que va en este WebSocket: contado al abrirse, pendiente otra vez si no llega a abrirse. */
  private funnelSent: FunnelSent | null = null;
  private msgFns = new Set<(m: ServerMessage) => void>();
  private statusFns = new Set<(s: ConnectionStatus) => void>();

  constructor(private baseUrl: string) {}

  connect(chunkId: string, token: string, remote?: string, src?: string | null) {
    this.close();
    const url = new URL(remote ?? `/chunk/${chunkId}/ws`, this.baseUrl);
    if (!remote) {
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("token", token);
      if (src) url.searchParams.set("src", src);
      this.funnelSent = funnel.attach(url);
    }
    this.emitStatus("connecting");
    const ws = new WebSocket(url);
    const sent = this.funnelSent;
    ws.onopen = () => {
      funnel.settle(sent, true);
      this.emitStatus("open");
    };
    ws.onclose = () => {
      funnel.settle(sent, false);
      this.emitStatus("closed");
    };
    ws.onmessage = (e) => {
      // Compatibilidad hacia delante: lo que no entendemos se ignora.
      const m = typeof e.data === "string" ? parseServerMessage(e.data) : null;
      if (m) for (const fn of this.msgFns) fn(m);
    };
    this.ws = ws;
  }

  send(m: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  onMessage(fn: (m: ServerMessage) => void) {
    this.msgFns.add(fn);
    return () => this.msgFns.delete(fn);
  }

  onStatus(fn: (s: ConnectionStatus) => void) {
    this.statusFns.add(fn);
    return () => this.statusFns.delete(fn);
  }

  close() {
    // Si no llegó a abrirse, lo del embudo vuelve a esperar (si se abrió, ya está contado: no hace nada).
    funnel.settle(this.funnelSent, false);
    this.funnelSent = null;
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
      this.emitStatus("closed");
    }
  }

  private emitStatus(s: ConnectionStatus) {
    for (const fn of this.statusFns) fn(s);
  }
}
