/**
 * Áudio da ligação no navegador: G.711 u-law a 8 kHz, que é o formato fixo da Zernio nos destinos wss://.
 * Um byte por amostra: 20 ms = 160 bytes.
 */
export const CALL_SAMPLE_RATE = 8000;
/** Pacote entre navegador e servidor: 100 ms. Menor atrasa menos, mas gasta mais mensagens do Realtime. */
export const PACKET_BYTES = 800;

const BIAS = 0x84;
const CLIP = 32635;

function encodeSample(pcm: number): number {
  const sign = pcm < 0 ? 0x80 : 0;
  const magnitude = Math.min(Math.abs(pcm), CLIP) + BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (magnitude & mask) === 0 && exponent > 0; mask >>= 1) exponent -= 1;
  const mantissa = (magnitude >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

function decodeSample(byte: number): number {
  const u = ~byte & 0xff;
  const magnitude = ((((u & 0x0f) << 3) + BIAS) << ((u >> 4) & 7)) - BIAS;
  return u & 0x80 ? -magnitude : magnitude;
}

/** Áudio do navegador (-1 a 1) para u-law. */
export function encodeUlaw(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    out[i] = encodeSample(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767));
  }
  return out;
}

export function decodeUlaw(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[i] = decodeSample(bytes[i]) / 32768;
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

export function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

/** Reduz a taxa do microfone (44,1 ou 48 kHz) para 8 kHz pela média de cada trecho, guardando a sobra entre blocos. */
export class Downsampler {
  private readonly ratio: number;
  private rest: Float32Array = new Float32Array(0);
  private offset = 0;

  constructor(inputRate: number, outputRate = CALL_SAMPLE_RATE) {
    this.ratio = inputRate / outputRate;
  }

  push(block: Float32Array): Float32Array {
    const input = new Float32Array(this.rest.length + block.length);
    input.set(this.rest);
    input.set(block, this.rest.length);
    const out: number[] = [];
    let start = this.offset;
    while (start + this.ratio <= input.length) {
      const from = Math.floor(start);
      const to = Math.max(from + 1, Math.floor(start + this.ratio));
      let sum = 0;
      for (let i = from; i < to; i += 1) sum += input[i];
      out.push(sum / (to - from));
      start += this.ratio;
    }
    const keep = Math.floor(start);
    this.rest = input.slice(keep);
    this.offset = start - keep;
    return Float32Array.from(out);
  }
}

/** Junta pedaços de bytes em pacotes de tamanho fixo. */
export class Packetizer {
  private buffer: number[] = [];

  constructor(private readonly size = PACKET_BYTES) {}

  push(bytes: Uint8Array): Uint8Array[] {
    for (let i = 0; i < bytes.length; i += 1) this.buffer.push(bytes[i]);
    const packets: Uint8Array[] = [];
    while (this.buffer.length >= this.size) packets.push(Uint8Array.from(this.buffer.splice(0, this.size)));
    return packets;
  }
}
