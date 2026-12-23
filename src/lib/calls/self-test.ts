import { CALL_SAMPLE_RATE, decodeUlaw, encodeUlaw, fromBase64, toBase64 } from '@/lib/calls/audio';
import { BrowserCall } from '@/lib/calls/browser-call';

export interface SelfTestResult {
  /** Pacotes de 100 ms que chegaram ao atendente e ao "cliente". */
  toAgent: number;
  toCustomer: number;
  /** Do som sair de uma ponta até chegar na outra (sem a folga de reprodução e sem a rede de telefonia). */
  toAgentMs: number | null;
  toCustomerMs: number | null;
}

const SECONDS = 8;
const SILENCE_SECONDS = 3;
const FRAME = 160;
const LOUD = 0.05;

/**
 * Ensaio sem ligar para ninguém: a página faz o papel da operadora (abre o mesmo WebSocket que a Zernio abriria)
 * e também o do atendente. Cada ponta fica em silêncio e depois emite um tom, para medir o atraso.
 */
export async function runSelfTest(session: { topic: string; mediaUrl: string }): Promise<SelfTestResult> {
  const result: SelfTestResult = { toAgent: 0, toCustomer: 0, toAgentMs: null, toCustomerMs: null };
  let customerToneAt = 0;
  let agentToneAt = 0;

  const call = await BrowserCall.start(
    session.topic,
    {
      onCustomerAudio: (level) => {
        result.toAgent += 1;
        if (customerToneAt && result.toAgentMs === null && level > LOUD) {
          result.toAgentMs = Math.round(performance.now() - customerToneAt);
        }
      },
    },
    (context) => {
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.frequency.value = 330;
      gain.gain.value = 0;
      tone.connect(gain);
      tone.start();
      setTimeout(() => {
        gain.gain.value = 0.3;
        agentToneAt = performance.now();
      }, SILENCE_SECONDS * 1000);
      return gain;
    },
  );

  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const socket = new WebSocket(session.mediaUrl);
    ws = socket;
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error('O servidor de áudio não aceitou a conexão.'));
    });
    socket.onmessage = (event) => {
      const msg = JSON.parse(String(event.data)) as { media?: { payload?: string } };
      if (!msg.media?.payload) return;
      result.toCustomer += 1;
      const samples = decodeUlaw(fromBase64(msg.media.payload));
      const level = samples.reduce((sum, s) => sum + Math.abs(s), 0) / Math.max(1, samples.length);
      if (agentToneAt && result.toCustomerMs === null && level > LOUD) {
        result.toCustomerMs = Math.round(performance.now() - agentToneAt);
      }
    };
    socket.send(JSON.stringify({ event: 'start', start: { media_format: { encoding: 'PCMU', sample_rate: CALL_SAMPLE_RATE } } }));

    const startedAt = performance.now();
    let frames = 0;
    timer = setInterval(() => {
      const due = Math.floor((performance.now() - startedAt) / 20);
      for (; frames < due; frames += 1) {
        const loud = frames * 20 >= SILENCE_SECONDS * 1000;
        if (loud && !customerToneAt) customerToneAt = performance.now();
        const samples = Float32Array.from({ length: FRAME }, (_, i) =>
          loud ? 0.3 * Math.sin((2 * Math.PI * 440 * (frames * FRAME + i)) / CALL_SAMPLE_RATE) : 0,
        );
        socket.send(JSON.stringify({ event: 'media', media: { track: 'inbound', payload: toBase64(encodeUlaw(samples)) } }));
      }
    }, 20);
    await new Promise((resolve) => setTimeout(resolve, SECONDS * 1000));
    return result;
  } finally {
    clearInterval(timer);
    ws?.close(1000);
    await call.stop();
  }
}
