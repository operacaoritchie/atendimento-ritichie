import { fromBase64, Packetizer, toBase64 } from '@/lib/calls/audio';

/**
 * Ponte entre a operadora (WebSocket no formato da Telnyx, que é quem abre a conexão pela Zernio) e o navegador
 * de quem atende (canal do Supabase Realtime). As duas pontas caem em máquinas diferentes na Vercel, por isso
 * passam pelo canal em vez da memória.
 */
export const EVENT_CUSTOMER_AUDIO = 'customer-audio';
export const EVENT_AGENT_AUDIO = 'agent-audio';
export const EVENT_STATE = 'state';
export const EVENT_HANGUP = 'hangup';

export type CallState = 'connected' | 'reconnecting' | 'ended';

export interface AudioPacket {
  n: number;
  p: string;
}

/** Só o que a ponte usa do WebSocket (`ws`). */
export interface CarrierSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface CallChannel {
  send(event: string, payload: Record<string, unknown>): void;
}

export interface BridgeOptions {
  /** Sem áudio de quem atende por este tempo, desliga: aba fechada não deixa a ligação cobrando. */
  agentTimeoutMs?: number;
  /** A Vercel encerra a conexão em 300 s; antes disso fechamos nós, e a operadora reconecta no mesmo endereço. */
  renewAfterMs?: number;
}

export class CallBridge {
  private readonly packets = new Packetizer();
  private seq = 0;
  private closed = false;
  private agentTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly renewTimer: ReturnType<typeof setTimeout>;
  private readonly agentTimeoutMs: number;

  constructor(
    private readonly carrier: CarrierSocket,
    private readonly channel: CallChannel,
    options: BridgeOptions = {},
  ) {
    this.agentTimeoutMs = options.agentTimeoutMs ?? 20_000;
    this.renewTimer = setTimeout(() => this.finish('reconnecting'), options.renewAfterMs ?? 285_000);
    this.armAgentTimer();
  }

  /** Mensagem da operadora. */
  fromCarrier(raw: string): void {
    if (this.closed) return;
    let msg: { event?: string; media?: { track?: string; payload?: string } };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    if (msg.event === 'start') this.channel.send(EVENT_STATE, { state: 'connected' satisfies CallState });
    else if (msg.event === 'stop') this.finish('ended');
    else if (msg.event === 'media' && msg.media?.payload && msg.media.track !== 'outbound') {
      for (const packet of this.packets.push(fromBase64(msg.media.payload))) {
        this.channel.send(EVENT_CUSTOMER_AUDIO, { n: this.seq, p: toBase64(packet) });
        this.seq += 1;
      }
    }
  }

  /** Áudio de quem atende: vai para o cliente. */
  fromAgent(packet: Partial<AudioPacket>): void {
    if (this.closed || typeof packet.p !== 'string') return;
    this.armAgentTimer();
    this.carrier.send(JSON.stringify({ event: 'media', media: { payload: packet.p } }));
  }

  hangup(): void {
    this.finish('ended');
  }

  /** A operadora fechou a conexão. */
  carrierClosed(): void {
    this.finish('ended', false);
  }

  private armAgentTimer(): void {
    clearTimeout(this.agentTimer);
    this.agentTimer = setTimeout(() => this.finish('ended'), this.agentTimeoutMs);
  }

  private finish(state: 'ended' | 'reconnecting', closeCarrier = true): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.agentTimer);
    clearTimeout(this.renewTimer);
    this.channel.send(EVENT_STATE, { state });
    // 1000 encerra a ligação; 1012 ("reiniciando") faz a operadora tentar de novo.
    if (closeCarrier) this.carrier.close(state === 'ended' ? 1000 : 1012);
  }
}
