import { upgradeWebSocket } from '@vercel/functions';
import { NextResponse } from 'next/server';
import { CallBridge, EVENT_AGENT_AUDIO, EVENT_HANGUP, type AudioPacket } from '@/lib/calls/bridge';
import { topicOfToken } from '@/lib/server/call-session';
import { sessionlessDb } from '@/lib/server/server-leads';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Áudio da ligação de WhatsApp: a operadora abre este WebSocket quando o cliente atende (destino wss:// da
 * Zernio). Sem sessão de usuário; vale o token assinado que o CRM criou para esta ligação.
 */
export async function GET(req: Request) {
  const topic = topicOfToken(new URL(req.url).searchParams.get('t'));
  if (!topic) return NextResponse.json({ error: 'Token inválido.' }, { status: 401 });
  const db = sessionlessDb();
  if (!db) return NextResponse.json({ error: 'Supabase não configurado.' }, { status: 503 });
  if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return NextResponse.json({ error: 'Este endereço só aceita WebSocket.' }, { status: 426 });
  }

  return upgradeWebSocket((ws) => {
    const channel = db.channel(topic, { config: { broadcast: { self: false, ack: false } } });
    // A operadora fala antes de o canal estar pronto; guarda o começo para não perder o "alô".
    let ready = false;
    const early: string[] = [];
    const bridge = new CallBridge(ws, {
      send: (event, payload) => void channel.send({ type: 'broadcast', event, payload }),
    });
    ws.on('message', (data) => {
      const raw = data.toString();
      if (ready) bridge.fromCarrier(raw);
      else if (early.length < 250) early.push(raw);
    });
    ws.on('close', () => {
      bridge.carrierClosed();
      setTimeout(() => void db.removeChannel(channel), 500);
    });
    ws.on('error', (err) => console.error('call-media: erro no WebSocket', err.message));
    channel
      .on('broadcast', { event: EVENT_AGENT_AUDIO }, ({ payload }) => bridge.fromAgent(payload as AudioPacket))
      .on('broadcast', { event: EVENT_HANGUP }, () => bridge.hangup())
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          ready = true;
          for (const raw of early.splice(0)) bridge.fromCarrier(raw);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.error('call-media: canal do Realtime falhou', status);
          bridge.hangup();
        }
      });
  });
}
