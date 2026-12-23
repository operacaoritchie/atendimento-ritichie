import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toBase64 } from '@/lib/calls/audio';
import { CallBridge } from '@/lib/calls/bridge';
import { createCallSession, topicOfToken } from '@/lib/server/call-session';

const carrier = { send: vi.fn(), close: vi.fn() };
const channel = { send: vi.fn() };
const media = (track = 'inbound') =>
  JSON.stringify({ event: 'media', media: { track, payload: toBase64(new Uint8Array(160).fill(7)) } });

beforeEach(() => {
  vi.useFakeTimers();
  for (const f of [carrier.send, carrier.close, channel.send]) f.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('ponte da ligação', () => {
  it('junta 5 quadros de 20 ms em um pacote para o navegador e ignora o próprio áudio', () => {
    const b = new CallBridge(carrier, channel);
    b.fromCarrier(JSON.stringify({ event: 'start' }));
    expect(channel.send).toHaveBeenCalledWith('state', { state: 'connected' });
    for (let i = 0; i < 5; i += 1) b.fromCarrier(media('outbound'));
    expect(channel.send).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i += 1) b.fromCarrier(media());
    expect(channel.send).toHaveBeenLastCalledWith('customer-audio', { n: 0, p: toBase64(new Uint8Array(800).fill(7)) });
    b.hangup();
  });

  it('voz do atendente vai para a operadora no formato dela', () => {
    const b = new CallBridge(carrier, channel);
    b.fromAgent({ n: 0, p: 'QUJD' });
    expect(JSON.parse(carrier.send.mock.calls[0][0])).toEqual({ event: 'media', media: { payload: 'QUJD' } });
    b.hangup();
  });

  it('aba fechada: sem voz do atendente por 20 s, desliga a ligação', () => {
    const b = new CallBridge(carrier, channel);
    vi.advanceTimersByTime(15_000);
    b.fromAgent({ n: 0, p: 'QUJD' });
    vi.advanceTimersByTime(19_000);
    expect(carrier.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_001);
    expect(carrier.close).toHaveBeenCalledWith(1000);
    expect(channel.send).toHaveBeenCalledWith('state', { state: 'ended' });
  });

  it('perto do limite da Vercel fecha pedindo reconexão, sem encerrar a ligação', () => {
    new CallBridge(carrier, channel, { agentTimeoutMs: 1e9 });
    vi.advanceTimersByTime(285_000);
    expect(carrier.close).toHaveBeenCalledWith(1012);
    expect(channel.send).toHaveBeenCalledWith('state', { state: 'reconnecting' });
  });

  it('cliente desligou: avisa a tela uma vez só', () => {
    const b = new CallBridge(carrier, channel);
    b.fromCarrier(JSON.stringify({ event: 'stop' }));
    b.carrierClosed();
    expect(channel.send).toHaveBeenCalledTimes(1);
  });
});

describe('token do áudio', () => {
  beforeEach(() => {
    process.env.PUSH_WEBHOOK_TOKEN = 'segredo';
  });
  it('vale para o próprio canal, e não quando é alterado, vencido ou sem segredo', () => {
    const now = 1_797_000_000_000;
    const s = createCallSession(now)!;
    expect(topicOfToken(s.token, now)).toBe(s.topic);
    expect(s.token).not.toContain(s.topic.slice(5));
    expect(topicOfToken(`${s.token.slice(0, -1)}${s.token.endsWith('0') ? '1' : '0'}`, now)).toBeNull();
    expect(topicOfToken(s.token, now + 3 * 3600_000)).toBeNull();
    expect(topicOfToken(null)).toBeNull();
    delete process.env.PUSH_WEBHOOK_TOKEN;
    expect(createCallSession(now)).toBeNull();
    expect(topicOfToken(s.token, now)).toBeNull();
  });
});
