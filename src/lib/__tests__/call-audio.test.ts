import { describe, expect, it } from 'vitest';
import { decodeUlaw, Downsampler, encodeUlaw, fromBase64, Packetizer, toBase64 } from '@/lib/calls/audio';

describe('áudio da ligação', () => {
  it('u-law: valores conhecidos do G.711', () => {
    expect([...encodeUlaw(Float32Array.from([0, 1, -1]))]).toEqual([0xff, 0x80, 0x00]);
    expect(Math.round(decodeUlaw(Uint8Array.from([0x80]))[0] * 32768)).toBe(32124);
    expect(Math.abs(decodeUlaw(Uint8Array.from([0xff]))[0])).toBe(0);
  });

  it('ida e volta mantém o som (erro pequeno)', () => {
    const tone = Float32Array.from({ length: 800 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 8000));
    const back = decodeUlaw(fromBase64(toBase64(encodeUlaw(tone))));
    const worst = Math.max(...tone.map((s, i) => Math.abs(s - back[i])));
    expect(worst).toBeLessThan(0.02);
  });

  it.each([48000, 44100])('microfone a %i Hz vira 8 kHz sem perder nem criar tempo', (rate) => {
    const down = new Downsampler(rate);
    let total = 0;
    for (let i = 0; i < Math.floor(rate / 128); i += 1) total += down.push(new Float32Array(128).fill(0.25)).length;
    expect(Math.abs(total - 8000)).toBeLessThan(30);
  });

  it('pacotes têm tamanho fixo e a sobra fica para o próximo', () => {
    const p = new Packetizer(4);
    expect(p.push(Uint8Array.from([1, 2, 3]))).toEqual([]);
    expect(p.push(Uint8Array.from([4, 5, 6, 7, 8, 9])).map((x) => [...x])).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]]);
  });
});
