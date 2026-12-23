import type { RealtimeChannel } from '@supabase/supabase-js';
import { CALL_SAMPLE_RATE, decodeUlaw, Downsampler, encodeUlaw, fromBase64, Packetizer, toBase64 } from '@/lib/calls/audio';
import {
  EVENT_AGENT_AUDIO,
  EVENT_CUSTOMER_AUDIO,
  EVENT_HANGUP,
  EVENT_STATE,
  type AudioPacket,
  type CallState,
} from '@/lib/calls/bridge';
import { createClient } from '@/lib/supabase/client';

/** Folga antes de tocar: absorve a variação da internet sem picotar a voz. */
const JITTER_SECONDS = 0.15;
/** Atraso máximo acumulado: passou disso, descarta para a conversa não ficar com eco de tempo. */
const MAX_LAG_SECONDS = 0.8;

const CAPTURE_WORKLET = `
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) this.port.postMessage(channel.slice());
    return true;
  }
}
registerProcessor('call-capture', Capture);
`;

async function askMicrophone(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError') {
      throw new Error('O navegador bloqueou o microfone. Libere o microfone para o CRM e tente de novo.');
    }
    if (name === 'NotFoundError') throw new Error('Nenhum microfone encontrado neste aparelho.');
    throw new Error('Não foi possível usar o microfone. Veja se outro programa está usando.');
  }
}

export interface BrowserCallHandlers {
  onState?: (state: CallState) => void;
  /** Cada pacote de voz do cliente que chegou (volume médio de 0 a 1). */
  onCustomerAudio?: (level: number) => void;
}

/** Ponta do atendente: microfone para o cliente e voz do cliente para a caixa de som. */
export class BrowserCall {
  private channel: RealtimeChannel | null = null;
  private stream: MediaStream | null = null;
  private playAt = 0;
  private seq = 0;
  private muted = false;

  private constructor(
    private readonly context: AudioContext,
    private readonly handlers: BrowserCallHandlers,
  ) {}

  /**
   * Chamar dentro de um clique (o navegador só libera som e microfone assim). `source` troca o microfone por
   * outra origem de som, usada no teste automático. O canal pode chegar depois (`Promise`): som e microfone são
   * pedidos antes de qualquer espera, senão o iPhone entende que não houve clique.
   */
  static async start(
    topic: string | Promise<string>,
    handlers: BrowserCallHandlers = {},
    source?: (context: AudioContext) => AudioNode,
  ): Promise<BrowserCall> {
    const context = new AudioContext();
    const call = new BrowserCall(context, handlers);
    try {
      await context.resume();
      let input: AudioNode;
      if (source) {
        input = source(context);
      } else {
        call.stream = await askMicrophone();
        input = context.createMediaStreamSource(call.stream);
      }
      await call.join(await topic);
      await call.capture(input);
      return call;
    } catch (err) {
      await call.stop(false);
      throw err;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  /** `hangup` avisa o servidor para desligar com o cliente. */
  async stop(hangup = true): Promise<void> {
    const channel = this.channel;
    this.channel = null;
    if (channel) {
      if (hangup) await channel.send({ type: 'broadcast', event: EVENT_HANGUP, payload: {} });
      await createClient().removeChannel(channel);
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.context.state !== 'closed') await this.context.close();
  }

  private join(topic: string): Promise<void> {
    const channel = createClient().channel(topic, { config: { broadcast: { self: false, ack: false } } });
    this.channel = channel;
    channel
      .on('broadcast', { event: EVENT_CUSTOMER_AUDIO }, ({ payload }) => this.play(payload as AudioPacket))
      .on('broadcast', { event: EVENT_STATE }, ({ payload }) =>
        this.handlers.onState?.((payload as { state: CallState }).state),
      );
    return new Promise((resolve, reject) => {
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') resolve();
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          reject(new Error('Não foi possível abrir o canal de áudio. Confira a internet e tente de novo.'));
        }
      });
    });
  }

  private async capture(input: AudioNode): Promise<void> {
    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'application/javascript' }));
    try {
      await this.context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const node = new AudioWorkletNode(this.context, 'call-capture', { numberOfOutputs: 1 });
    const resample = new Downsampler(this.context.sampleRate);
    const packets = new Packetizer();
    node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      const samples = resample.push(event.data);
      // Mudo manda silêncio em vez de parar: sem pacotes o servidor entende que a aba fechou e desliga.
      for (const packet of packets.push(encodeUlaw(this.muted ? new Float32Array(samples.length) : samples))) {
        void this.channel?.send({
          type: 'broadcast',
          event: EVENT_AGENT_AUDIO,
          payload: { n: this.seq, p: toBase64(packet) } satisfies AudioPacket,
        });
        this.seq += 1;
      }
    };
    input.connect(node);
    // O nó só processa ligado à saída; ele não escreve nada, então não há retorno da própria voz.
    node.connect(this.context.destination);
  }

  private play(packet: AudioPacket): void {
    if (typeof packet?.p !== 'string' || this.context.state === 'closed') return;
    const samples = decodeUlaw(fromBase64(packet.p));
    if (!samples.length) return;
    let sum = 0;
    for (const s of samples) sum += Math.abs(s);
    this.handlers.onCustomerAudio?.(sum / samples.length);

    const now = this.context.currentTime;
    if (this.playAt < now) this.playAt = now + JITTER_SECONDS;
    else if (this.playAt - now > MAX_LAG_SECONDS) return;
    const buffer = this.context.createBuffer(1, samples.length, CALL_SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const node = this.context.createBufferSource();
    node.buffer = buffer;
    node.connect(this.context.destination);
    node.start(this.playAt);
    this.playAt += buffer.duration;
  }
}
