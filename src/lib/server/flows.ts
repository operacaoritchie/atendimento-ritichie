import type { SupabaseClient } from '@supabase/supabase-js';
import { plain } from '@/lib/flows/fields';
import { findEntry, nextNode } from '@/lib/flows/match';
import { resumeFrom, runFlow, type FlowDeps, type FlowRunResult, type OutMessage } from '@/lib/flows/run';
import type { FlowEvent, FlowGraph, FlowInbound, FlowNode, FlowPerson } from '@/lib/flows/types';
import { requestPublicUrl } from '@/lib/server/public-url';
import { zernioFetch } from '@/lib/server/zernio';

/**
 * Roda os fluxos no servidor. O banco prende uma pessoa por vez (flow_begin), o motor decide,
 * a Zernio entrega, e o resultado é gravado de uma vez só (flow_commit).
 */

interface SessionRow {
  id: string;
  nodeId: string;
  waiting: 'reply' | 'time';
  vars: Record<string, string>;
  flow: FlowGraph;
}

type Begin =
  | { status: 'idle' | 'duplicate' | 'busy' }
  | { status: 'ok'; person: FlowPerson; first: boolean; flows: FlowGraph[]; session: SessionRow | null };

const STOP = new Set(['sair', 'parar', 'pare', 'stop', 'descadastrar', 'unsubscribe']);
const BACK = new Set(['voltar', 'start']);
const BUSY_TRIES = 25;
const MAX_JUMPS = 5;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function zernioPost(path: string, body: Record<string, unknown>): Promise<void> {
  const res = await zernioFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  let detail = '';
  try {
    const j = JSON.parse(text) as { error?: unknown; message?: unknown };
    detail = typeof j.error === 'string' ? j.error : typeof j.message === 'string' ? j.message : '';
  } catch {
    // Corpo que não é JSON não ajuda ninguém na tela.
  }
  throw new Error(`A Zernio recusou (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`);
}

/** Corpo do envio. No WhatsApp botão de link não existe: vira texto. */
export function sendBody(person: Pick<FlowPerson, 'platform' | 'accountId'>, m: OutMessage): Record<string, unknown> {
  let text = m.text ?? '';
  let buttons = m.buttons;
  let quickReplies = m.quickReplies;
  if (person.platform === 'whatsapp') {
    const links = (buttons ?? []).filter((b) => b.url);
    if (links.length) text = [text, ...links.map((b) => `${b.title}: ${b.url}`)].filter(Boolean).join('\n\n');
    buttons = (buttons ?? []).filter((b) => !b.url);
    if (quickReplies && quickReplies.length > 3) {
      text = [text, quickReplies.map((q, i) => `${i + 1}. ${q.title}`).join('\n')].filter(Boolean).join('\n\n');
      quickReplies = undefined;
    }
  }
  return {
    accountId: person.accountId,
    message: text,
    ...(m.mediaUrl ? { attachmentUrl: m.mediaUrl, attachmentType: m.mediaType ?? 'image' } : {}),
    ...(buttons?.length ? { buttons: buttons.map((b) => ({ ...b, type: b.url ? 'url' : 'postback' })) } : {}),
    ...(quickReplies?.length ? { quickReplies } : {}),
  };
}

function depsFor(db: SupabaseClient, token: string, person: FlowPerson, flow: () => FlowGraph): FlowDeps {
  const comments = (c: { postId: string }) => `/v1/inbox/comments/${encodeURIComponent(c.postId)}`;
  return {
    now: () => Date.now(),
    random: () => Math.random(),
    sleep: wait,
    send: (m) => zernioPost(`/v1/inbox/conversations/${encodeURIComponent(person.conversationId)}/messages`, sendBody(person, m)),
    privateReply: (c, m) => {
      const { accountId, message, buttons, quickReplies } = sendBody(person, m);
      return zernioPost(`${comments(c)}/${encodeURIComponent(c.commentId)}/private-reply`, { accountId, message, buttons, quickReplies });
    },
    commentReply: (c, text) => zernioPost(comments(c), { accountId: person.accountId, message: text, commentId: c.commentId }),
    http: (r) => requestPublicUrl(r),
    async makeLead({ name, phone, node }) {
      const { data, error } = await db.rpc('flow_make_lead', {
        p_token: token,
        p_person: person.id,
        p_data: {
          flowId: flow().id,
          flowName: flow().name,
          stageId: node.stageId,
          ownerId: node.ownerId,
          tagIds: node.tagIds ?? [],
          moveExisting: node.moveExisting ?? false,
          name,
          // Telefone digitado no Brasil: o CRM guarda com +55.
          phone: phone ? (phone.length <= 11 ? `+55${phone}` : `+${phone}`) : '',
        },
      });
      if (error) throw new Error(error.code === '23514' ? error.message : 'O lead não foi gravado.');
      return String(data);
    },
  };
}

interface Outcome {
  events: FlowEvent[];
  last: FlowRunResult | null;
  flow: FlowGraph;
}

/** Roda e, se um bloco mandar, pula para outro fluxo que esteja no ar. */
async function runAll(
  db: SupabaseClient,
  token: string,
  first: { flow: FlowGraph; person: FlowPerson; vars: Record<string, string>; start: FlowNode | null; started: boolean },
  flows: FlowGraph[],
): Promise<Outcome> {
  let { flow, person, vars, start, started } = first;
  const deps = depsFor(db, token, person, () => flow);
  const events: FlowEvent[] = [];
  for (let jump = 0; ; jump++) {
    const r = await runFlow({ flow, person, vars, start, started, deps });
    events.push(...r.events);
    const next = r.goTo && jump < MAX_JUMPS ? flows.find((f) => f.id === r.goTo) : null;
    const entry = next?.nodes.find((n) => n.type === 'trigger');
    if (!next || !entry) return { events, last: r, flow };
    person = { ...person, fields: r.fields, tagIds: r.tagIds };
    vars = r.vars;
    flow = next;
    start = nextNode(next, entry.id);
    started = true;
  }
}

async function commit(db: SupabaseClient, token: string, person: FlowPerson, result: Record<string, unknown>) {
  const { error } = await db.rpc('flow_commit', { p_token: token, p_person: person.id, p_result: result });
  if (error) throw new Error(`flow_commit: ${error.message}`);
}

const outcomeRow = (o: Outcome, sessionId: string | null) => ({
  fields: o.last!.fields,
  tagIds: o.last!.tagIds,
  removedTagIds: o.last!.removedTagIds,
  optedOut: o.last!.optedOut,
  handoff: o.last!.handoff,
  events: o.events,
  session: {
    id: sessionId,
    flowId: o.flow.id,
    version: o.flow.version,
    status: o.last!.wait ? 'waiting' : 'done',
    nodeId: o.last!.wait?.nodeId,
    waiting: o.last!.wait?.waiting,
    wakeAt: o.last!.wait?.wakeAt,
    vars: o.last!.vars,
  },
});

/** Uma mensagem ou um comentário que chegou. Devolve o que fez, para o registro. */
export async function handleInbound(db: SupabaseClient, token: string, event: FlowInbound): Promise<string> {
  let begin: Begin = { status: 'busy' };
  for (let i = 0; begin.status === 'busy' && i < BUSY_TRIES; i++) {
    if (i) await wait(1000);
    const { data, error } = await db.rpc('flow_begin', { p_token: token, p_event: event });
    if (error) throw new Error(`flow_begin: ${error.message}`);
    begin = data as Begin;
  }
  if (begin.status !== 'ok') return begin.status;
  const { person, first, flows, session } = begin;

  let result: Record<string, unknown> = {};
  let did = 'ignored';
  try {
    const said = event.kind === 'message' ? plain(event.text) : '';
    if (STOP.has(said)) {
      result = { optedOut: true, session: { status: 'done' } };
      did = 'opted_out';
      if (!person.optedOut) {
        await depsFor(db, token, person, () => flows[0])
          .send({ text: 'Pronto, você não vai mais receber mensagens automáticas. Para voltar a receber, escreva VOLTAR.' })
          .catch((err) => console.error('flows: confirmação de saída', err));
      }
      return did;
    }
    if (person.optedOut && BACK.has(said)) {
      result = { optedOut: false };
      return (did = 'opted_in');
    }
    // A atendente assumiu, ou a pessoa pediu para sair: o robô fica quieto.
    if (person.paused || person.optedOut) return (did = person.paused ? 'paused' : 'opted_out');

    const base: Record<string, string> = {
      mensagem: event.text,
      ...(event.commentId ? { comentario_id: event.commentId, post_id: event.postId ?? '', comentario: event.text } : {}),
    };
    const entry = findEntry(flows, event, first);
    const tapped = entry?.handle !== undefined;
    if (session && event.kind === 'message' && !tapped) {
      const back = resumeFrom(session.flow, session, { text: event.text });
      if (!back) return (did = 'still_waiting');
      const vars = { ...session.vars, ...base };
      result = outcomeRow(await runAll(db, token, { flow: session.flow, person, vars, start: back.start, started: false }, flows), session.id);
      return (did = 'resumed');
    }
    if (!entry) return did;
    const start = nextNode(entry.flow, entry.nodeId, entry.handle);
    // Botão de um fluxo em que a pessoa já está leva as respostas junto.
    const same = tapped && session?.flow.id === entry.flow.id;
    if (tapped && !start) return did;
    result = outcomeRow(
      await runAll(db, token, { flow: entry.flow, person, vars: same ? { ...session!.vars, ...base } : base, start, started: !tapped }, flows),
      same ? session!.id : null,
    );
    return (did = tapped ? 'tapped' : 'started');
  } finally {
    // Sempre solta a pessoa, mesmo se algo falhou no caminho.
    await commit(db, token, person, result);
  }
}

/** Relógio: quem estava esperando a hora chegar ou deixou o prazo passar. */
export async function runDue(db: SupabaseClient, token: string, limit = 20): Promise<number> {
  const { data, error } = await db.rpc('flow_due', { p_token: token, p_limit: limit });
  if (error) throw new Error(`flow_due: ${error.message}`);
  const list = (data ?? []) as { person: FlowPerson; session: SessionRow }[];
  await Promise.all(
    list.map(async ({ person, session }) => {
      let result: Record<string, unknown> = { session: { id: session.id, status: 'done' } };
      try {
        if (person.paused || person.optedOut) return;
        const back = resumeFrom(session.flow, session, null);
        if (!back) return;
        const o = await runAll(db, token, { flow: session.flow, person, vars: session.vars, start: back.start, started: false }, [session.flow]);
        if (back.timedOut) o.events.unshift({ flowId: session.flow.id, nodeId: session.nodeId, kind: 'timeout' });
        result = outcomeRow(o, session.id);
      } catch (err) {
        console.error('flows: relógio', err instanceof Error ? err.message : err);
      } finally {
        await commit(db, token, person, result).catch((err) => console.error('flows:', err));
      }
    }),
  );
  return list.length;
}

/** Alguém da equipe respondeu: o robô para nesta conversa por 24 horas. Falha aqui não atrapalha o envio. */
export async function humanReplied(db: SupabaseClient, accountId: string | null, conversationId: string): Promise<void> {
  if (!accountId) return;
  const { error } = await db.rpc('flow_human_replied', { p_account: accountId, p_conversation: conversationId });
  if (error) console.error('flows: pausa do robô', error.message);
}
