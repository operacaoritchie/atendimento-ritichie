import type { SupabaseClient } from '@supabase/supabase-js';
import { plain } from '@/lib/flows/fields';
import { entryStart, findEntry, nextNode, startsByWord } from '@/lib/flows/match';
import { BACK_WORDS, forChannel, LIST_BUTTON, MEDIA_BURST_MS, MEDIA_REPLY, STOP_REPLY, STOP_WORDS } from '@/lib/flows/message';
import { answerDeadline, FlowBusy, isQueued, needsText, optionTitle, replyEvent, resumeFrom, runFlow, type FlowDeps, type FlowRunResult, type OutMessage } from '@/lib/flows/run';
import { type FlowEvent, type FlowGraph, type FlowInbound, type FlowNode, type FlowPerson } from '@/lib/flows/types';
import { teamCallPayload } from '@/lib/push';
import { pushToTeam } from '@/lib/server/push-team';
import { zernioFetch } from '@/lib/server/zernio';
import { buildCtaUrlBody, buildListBody } from '@/lib/whatsapp/interactive';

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

const BUSY_TRIES = 25;
/** Quando o robô pediu para a pessoa escrever, no lugar do áudio ou da foto. */
const MEDIA_AT = 'pediu_texto_em';
const MAX_JUMPS = 5;
const FOLLOW_TIMEOUT_MS = 8_000;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Excesso no canal que a Zernio repassa com outro código: o limite por hora da Meta, por exemplo. */
const TOO_MANY = /rate.?limit|too many|\b613\b/i;

/** Quanto a Zernio pede para esperar. Sem dizer, 5 segundos. */
function retryAfter(res: Response): number {
  const seconds = Number(res.headers.get('retry-after'));
  if (seconds > 0) return seconds * 1000;
  const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000 - Date.now();
  return reset > 0 && reset < 3_600_000 ? reset : 5_000;
}

/** Até quando este servidor não chama a Zernio: ela acabou de dizer que está cheia, e insistir só atrapalha. */
let fullUntil = 0;
const FULL_MAX_MS = 5_000;

/** Chamada à Zernio que respeita a fila. O limite dela é um só para todas as conversas. */
async function callZernio(...args: Parameters<typeof zernioFetch>): Promise<Response> {
  const left = fullUntil - Date.now();
  if (left > 0) throw new FlowBusy(left);
  const res = await zernioFetch(...args);
  if (res.status !== 429) return res;
  const ms = retryAfter(res);
  fullUntil = Date.now() + Math.min(ms, FULL_MAX_MS);
  throw new FlowBusy(ms);
}

/** Fora de um fluxo não há fila: insiste um pouco antes de desistir. */
async function insist(send: () => Promise<void>): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await send();
    } catch (err) {
      if (!(err instanceof FlowBusy) || i >= 3) throw err;
      await wait(Math.min(err.waitMs, 8_000));
    }
  }
}

async function zernioPost(path: string, body: Record<string, unknown>): Promise<void> {
  const res = await callZernio(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  let detail = '';
  try {
    const j = JSON.parse(text) as { error?: unknown; message?: unknown };
    detail = typeof j.error === 'string' ? j.error : typeof j.message === 'string' ? j.message : '';
  } catch {
    // Corpo que não é JSON não ajuda ninguém na tela.
  }
  if (TOO_MANY.test(detail)) throw new FlowBusy(60_000);
  throw new Error(`A Zernio recusou (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`);
}

/** Corpo do envio, já do jeito que o canal aceita. */
export function sendBody(person: Pick<FlowPerson, 'platform' | 'accountId'>, m: OutMessage): Record<string, unknown> {
  const { text = '', buttons, quickReplies, as } = forChannel(person.platform, m);
  if (as === 'list') {
    const rows = quickReplies!.map((q) => ({ id: q.payload, title: q.title }));
    return { accountId: person.accountId, ...buildListBody({ message: text, buttonLabel: LIST_BUTTON, sectionTitle: '', rows }) };
  }
  if (as === 'link') return { accountId: person.accountId, ...buildCtaUrlBody({ message: text, displayText: buttons![0].title, url: buttons![0].url! }) };
  return {
    accountId: person.accountId,
    ...(text ? { message: text } : {}),
    ...(m.mediaUrl ? { attachmentUrl: m.mediaUrl, attachmentType: m.mediaType ?? 'image' } : {}),
    ...(buttons?.length ? { buttons: buttons.map((b) => ({ ...b, type: b.url ? 'url' : 'postback' })) } : {}),
    ...(quickReplies?.length ? { quickReplies } : {}),
  };
}

/** Telefone digitado no Brasil: o CRM guarda com +55. O que já veio com + fica como está. */
export const withCountry = (phone: string): string =>
  phone.startsWith('+') ? phone : phone.length <= 11 ? `+55${phone}` : `+${phone}`;

const NOT_SENT: Record<string, string> = {
  opted_out: 'A pessoa pediu para não receber mensagens.',
  blocked: 'O telefone está na lista de bloqueio.',
  limit_person: 'Esta pessoa já chegou ao limite de modelos: 3 em 24 horas, para até 2 telefones diferentes em 30 dias.',
  limit_phone: 'Este telefone já recebeu 3 modelos em 24 horas.',
  limit_day: 'Os fluxos chegaram ao limite de 1.500 modelos em 24 horas.',
};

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
    async follows() {
      if (person.platform !== 'instagram') return null;
      // refresh: quem acabou de seguir já aparece. Se a consulta falhar, o fluxo continua como se a pessoa seguisse.
      try {
        const res = await callZernio(`/v1/accounts/${encodeURIComponent(person.accountId)}/follow-status/${encodeURIComponent(person.conversationId)}?refresh=true`, undefined, FOLLOW_TIMEOUT_MS);
        if (!res.ok) throw new Error(`A Zernio respondeu ${res.status}`);
        const { isFollower } = (await res.json()) as { isFollower?: unknown };
        return typeof isFollower === 'boolean' ? isFollower : null;
      } catch (err) {
        if (err instanceof FlowBusy) throw err;
        console.error('flows: segue a conta?', err);
        return null;
      }
    },
    async sendTemplate({ template, phone, params }) {
      const to = withCountry(phone).slice(1);
      // Quem pediu para sair, foi excluído do CRM ou passou do limite não recebe modelo. Sem conseguir conferir, não envia.
      const { data, error } = await db.rpc('flow_may_message', { p_token: token, p_person: person.id, p_phone: `+${to}` });
      if (error) throw new Error('Não foi possível conferir se a pessoa pode receber. O modelo não foi enviado.');
      if (data !== 'ok') throw new Error(NOT_SENT[String(data)] ?? 'O modelo não foi enviado.');
      await zernioPost('/v1/inbox/conversations', {
        accountId: template.accountId,
        participantId: to,
        templateName: template.name,
        templateLanguage: template.language,
        templateParams: params,
      }).catch(async (err: unknown) => {
        // Não saiu e vai para a fila: devolve a vaga, senão cada tentativa contaria como um envio.
        if (err instanceof FlowBusy) {
          const undo = await db.rpc('flow_template_undo', { p_token: token, p_person: person.id, p_phone: `+${to}` });
          if (undo.error) console.error('flows: vaga do modelo não devolvida', undo.error.message);
        }
        throw err;
      });
    },
    async makeLead({ name, phone, answers, node }) {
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
          answers,
          phone: phone ? withCountry(phone) : '',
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
  /** Algum bloco aproveitou o que a pessoa escreveu, em qualquer um dos fluxos da rodada. */
  understood: boolean;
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
  let understood = false;
  for (let jump = 0; ; jump++) {
    const r = await runFlow({ flow, person, vars, start, started, deps });
    events.push(...r.events);
    understood ||= r.understood;
    const next = r.goTo && jump < MAX_JUMPS ? flows.find((f) => f.id === r.goTo) : null;
    const entry = next?.nodes.find((n) => n.type === 'trigger');
    if (!next || !entry) return { events, last: r, flow, understood };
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

/** O robô passou a pessoa para a equipe: avisa nos celulares. Falha aqui não desfaz nada. */
async function callTeam(db: SupabaseClient, token: string, person: FlowPerson, said: string) {
  await pushToTeam(db, token, teamCallPayload(person, said), person.platform).catch((err) => console.error('flows: aviso à equipe', err));
}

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
    if (STOP_WORDS.has(said)) {
      result = { optedOut: true, session: { status: 'done' } };
      did = 'opted_out';
      if (!person.optedOut) {
        await insist(() => depsFor(db, token, person, () => flows[0]).send({ text: STOP_REPLY }))
          .catch((err) => console.error('flows: confirmação de saída', err));
      }
      return did;
    }
    if (person.optedOut && BACK_WORDS.has(said)) {
      result = { optedOut: false };
      return (did = 'opted_in');
    }
    // A atendente assumiu, ou a pessoa pediu para sair: o robô fica quieto.
    if (person.paused || person.optedOut) return (did = person.paused ? 'paused' : 'opted_out');

    const base: Record<string, string> = {
      mensagem: event.text,
      ...(event.commentId ? { comentario_id: event.commentId, post_id: event.postId ?? '', comentario: event.text, ...(event.live ? { comentario_live: '1' } : {}) } : {}),
    };
    const entry = findEntry(flows, event, first);
    const tapped = entry?.handle !== undefined;
    // Na live a pessoa repete a palavra várias vezes: quem já está neste fluxo não recebe tudo de novo.
    if (event.live && entry && session?.flow.id === entry.flow.id) return (did = 'still_waiting');
    // No meio de um fluxo, compartilhar um post ou marcar a conta em um story não responde a pergunta.
    if (session && event.shared) return (did = 'still_waiting');
    // Áudio ou foto no lugar da resposta: pede para escrever e continua esperando; na segunda vez, passa para a equipe.
    if (session?.waiting === 'reply' && event.media && needsText(session.flow, session.nodeId)) {
      const asked = Date.parse(session.vars[MEDIA_AT] ?? '');
      if (Date.now() - asked < MEDIA_BURST_MS) return (did = 'still_waiting');
      const at = { flowId: session.flow.id, nodeId: session.nodeId };
      const row = { id: session.id, flowId: session.flow.id, version: session.flow.version };
      if (asked) {
        result = { handoff: true, events: [{ ...at, kind: 'handoff', detail: 'Respondeu duas vezes com áudio ou foto.' }], session: { ...row, status: 'done' } };
        return (did = 'handoff');
      }
      const failure = await insist(() => depsFor(db, token, person, () => session.flow).send({ text: MEDIA_REPLY }))
        .then(() => null, (err: unknown) => (err instanceof Error ? err.message : String(err)));
      const ms = answerDeadline(session.flow, session.nodeId);
      result = {
        events: [failure ? { ...at, kind: 'failed', detail: failure } : { ...at, kind: 'sent' }],
        // O prazo da pergunta recomeça: a pessoa acabou de receber o pedido.
        session: {
          ...row, status: 'waiting', nodeId: session.nodeId, waiting: 'reply', wakeAt: ms ? new Date(Date.now() + ms).toISOString() : null,
          vars: { ...session.vars, [MEDIA_AT]: new Date().toISOString() },
        },
      };
      return (did = 'asked_text');
    }
    if (session && event.kind === 'message' && !tapped) {
      const back = resumeFrom(session.flow, session, { text: event.text });
      if (back) {
        const vars: Record<string, string> = { ...session.vars, ...base, mensagem: optionTitle(session.flow, session.nodeId, event.text) ?? event.text };
        delete vars[MEDIA_AT];
        const o = await runAll(db, token, { flow: session.flow, person, vars, start: back.start, started: false }, flows);
        o.events.unshift(replyEvent(session.flow, session.nodeId, event.text, { handoff: o.last!.handoff, understood: o.understood }));
        result = outcomeRow(o, session.id);
        return (did = isQueued(o.last!) ? 'queued' : 'resumed');
      }
      // Parada em um botão ou em uma espera, a pessoa escreveu a palavra de um fluxo: começa esse fluxo.
      if (!entry || !startsByWord(entry)) {
        // Escreveu em vez de tocar, e a pergunta não tem saída para isso: o robô ficou mudo.
        if (session.waiting === 'reply' && event.text.trim()) result = { events: [replyEvent(session.flow, session.nodeId, event.text, null)] };
        return (did = 'still_waiting');
      }
    }
    if (!entry) return did;
    const start = entryStart(entry);
    // Botão de um fluxo em que a pessoa já está leva as respostas junto.
    const same = tapped && session?.flow.id === entry.flow.id;
    // O nome do botão vem do fluxo: o texto do toque muda de canal para canal.
    const title = tapped && entry.flow.nodes.find((n) => n.id === entry.nodeId)?.data.options?.find((o) => `opt:${o.id}` === entry.handle)?.title;
    if (title) base.mensagem = title;
    if (tapped && !start) return did;
    const o = await runAll(db, token, { flow: entry.flow, person, vars: same ? { ...session!.vars, ...base } : base, start, started: !tapped }, flows);
    if (title) o.events.unshift({ flowId: entry.flow.id, nodeId: entry.nodeId, kind: 'choice', detail: title });
    result = outcomeRow(o, same ? session!.id : null);
    return (did = isQueued(o.last!) ? 'queued' : tapped ? 'tapped' : 'started');
  } finally {
    // Sempre solta a pessoa, mesmo se algo falhou no caminho.
    await commit(db, token, person, result);
    if (result.handoff) await callTeam(db, token, person, event.text);
  }
}

/** Quantas pessoas o relógio atende ao mesmo tempo, e quanto ele descansa quando a Zernio fica sem espaço. */
const DUE_BATCH = 25;
const DUE_REST_MS = 3_000;

/**
 * Relógio de cada minuto: atende em turmas até acabar ou até o tempo dele. Lembrete marcado para todo mundo
 * na mesma hora e mensagem que ficou na fila saem por aqui, na velocidade que a Zernio aceitar.
 */
export async function drainDue(db: SupabaseClient, token: string, forMs: number): Promise<number> {
  const until = Date.now() + forMs;
  let ran = 0;
  /** Quando volta quem foi para a fila nesta rodada. */
  let back = 0;
  while (Date.now() < until) {
    const { found, queuedUntil } = await runDue(db, token, DUE_BATCH);
    ran += found;
    if (queuedUntil) back = queuedUntil;
    if (queuedUntil) await wait(DUE_REST_MS);
    else if (!found) {
      if (back <= Date.now() || back >= until) break;
      await wait(back - Date.now());
    }
  }
  return ran;
}

/** Quem estava esperando a hora chegar ou deixou o prazo passar. */
export async function runDue(db: SupabaseClient, token: string, limit = 5): Promise<{ found: number; queuedUntil: number }> {
  const { data, error } = await db.rpc('flow_due', { p_token: token, p_limit: limit });
  if (error) throw new Error(`flow_due: ${error.message}`);
  const list = (data ?? []) as { person: FlowPerson; session: SessionRow; flows?: FlowGraph[] }[];
  let queuedUntil = 0;
  await Promise.all(
    list.map(async ({ person, session, flows }) => {
      let result: Record<string, unknown> = { session: { id: session.id, status: 'done' } };
      try {
        if (person.paused || person.optedOut) return;
        const back = resumeFrom(session.flow, session, null);
        if (!back) return;
        const o = await runAll(db, token, { flow: session.flow, person, vars: session.vars, start: back.start, started: false }, flows ?? []);
        if (back.timedOut) o.events.unshift({ flowId: session.flow.id, nodeId: session.nodeId, kind: 'timeout' });
        result = outcomeRow(o, session.id);
        if (o.last && isQueued(o.last)) queuedUntil = Math.max(queuedUntil, Date.parse(o.last.wait?.wakeAt ?? ''));
      } catch (err) {
        console.error('flows: relógio', err instanceof Error ? err.message : err);
      } finally {
        await commit(db, token, person, result)
          .then(() => (result.handoff ? callTeam(db, token, person, '') : undefined))
          .catch((err) => console.error('flows:', err));
      }
    }),
  );
  return { found: list.length, queuedUntil };
}

/** Alguém da equipe respondeu: o robô para nesta conversa por 24 horas. Falha aqui não atrapalha o envio. */
export async function humanReplied(db: SupabaseClient, accountId: string | null, conversationId: string): Promise<void> {
  if (!accountId) return;
  const { error } = await db.rpc('flow_human_replied', { p_account: accountId, p_conversation: conversationId });
  if (error) console.error('flows: pausa do robô', error.message);
}
