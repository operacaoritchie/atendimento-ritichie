import type { SupabaseClient } from '@supabase/supabase-js';
import { withCountry } from '@/lib/phone';
import { agentHere, doorNow, onlyExactWord } from '@/lib/flows/agent-at';
import { ARRIVED, ASK, ASKING, CAME, COMMENTED, newCode, readCode, saidYes, withoutCode } from '@/lib/flows/bridge';
import { plain } from '@/lib/flows/fields';
import { entryStart, findEntry, manualEntry, nextNode, readPayload, replacementOf, startsByWord } from '@/lib/flows/match';
import { isUrgent, wantsPerson } from '@/lib/agent/rules';
import { AGENT_MEDIA_REPLY, AUDIO_REPLY, BACK_WORDS, forChannel, LIST_BUTTON, MEDIA_BURST_MS, MEDIA_REPLY, STOP_REPLY, STOP_WORDS } from '@/lib/flows/message';
import { afterNight } from '@/lib/flows/night';
import { answerDeadline, FlowBusy, isQueued, needsText, optionTitle, PersonLeft, renewAgent, replyEvent, resumeFrom, runFlow, type FlowDeps, type FlowRunResult, type OutMessage } from '@/lib/flows/run';
import { durationMs, TIMEOUT, type FlowEvent, type FlowGraph, type FlowInbound, type FlowNode, type FlowNodeData, type FlowPerson } from '@/lib/flows/types';
import type { AgentLine } from '@/lib/agent/types';
import { supportsTyping } from '@/lib/capabilities';
import { teamCallPayload } from '@/lib/push';
import { onlyTyped, type ReadFiles } from '@/lib/server/agent-files';
import { askedToStop, openEar, READ, readUpTo } from '@/lib/server/agent-listen';
import { pickUp, readConversation, type LastSession } from '@/lib/server/agent-return';
import { liveAgent, mayReply, openFlows, readForAgent, readTalk, restartTest, TALK, usesAgent, writeTalk, type AgentHears } from '@/lib/server/agent-live';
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

/** Quem escreve enquanto o agente ainda digita espera a vez dele, que pode levar mais de meio minuto. */
const BUSY_TRIES = 45;
/** A mensagem que chegou não pode se perder: espera o banco soltar a pessoa, o que leva no máximo 90 segundos. */
const INBOUND_TRIES = 95;
/** As mensagens do agente precisam deste tempo para sair, com as pausas, antes de o banco soltar a pessoa. */
const AGENT_UNTIL_MS = 90_000 - 22_000;
/** Esperas antes de repetir o começo quando o banco cancela por demora. */
const TIMEOUT_WAITS_MS = [1_000, 3_000, 6_000];
/** Quando o robô pediu para a pessoa escrever, no lugar do áudio ou da foto. */
const MEDIA_AT = 'pediu_texto_em';
const MAX_JUMPS = 5;
const FOLLOW_TIMEOUT_MS = 8_000;
const TYPING_TIMEOUT_MS = 3_000;

/** O código do botão vale isto; a confirmação pelo telefone também. */
const DAY_MS = 24 * 3_600_000;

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

const NOT_SENT: Record<string, string> = {
  opted_out: 'A pessoa pediu para não receber mensagens.',
  blocked: 'O telefone está na lista de bloqueio.',
  limit_person: 'Esta pessoa já chegou ao limite de modelos: 3 em 24 horas, para até 2 telefones diferentes em 30 dias.',
  limit_phone: 'Este telefone já recebeu 3 modelos em 24 horas.',
  limit_day: 'Os fluxos chegaram ao limite de 1.500 modelos em 24 horas.',
};

function depsFor(db: SupabaseClient, token: string, person: FlowPerson, flow: () => FlowGraph, talk: AgentLine[] = [], hears?: AgentHears): FlowDeps {
  const conversation = `/v1/inbox/conversations/${encodeURIComponent(person.conversationId)}`;
  const comments = (c: { postId: string }) => `/v1/inbox/comments/${encodeURIComponent(c.postId)}`;
  return {
    now: () => Date.now(),
    random: () => Math.random(),
    sleep: wait,
    async send(m) {
      const post = () => zernioPost(`${conversation}/messages`, sendBody(person, m));
      // A fala do agente não volta para a fila: ele teria de pensar, e cobrar, outra vez.
      await (agentHere(flow(), person.platform) ? insist(post) : post());
      const buttons = [...(m.buttons ?? []), ...(m.quickReplies ?? [])].map((b) => b.title);
      if (m.text) talk.push({ from: 'robot', text: m.text, ...(buttons.length ? { buttons } : {}) });
    },
    agent: (turn) => liveAgent(db, token, person, flow(), turn, talk, hears),
    async typing() {
      if (!supportsTyping(person.platform)) return;
      // É só um agrado: se falhar, a mensagem sai do mesmo jeito.
      await zernioFetch(`${conversation}/typing`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountId: person.accountId }) }, TYPING_TIMEOUT_MS).catch(() => {});
    },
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
    async openBridge({ nodeId, phone }) {
      for (let i = 0; i < 3; i++) {
        const code = newCode();
        const { data, error } = await db.rpc('flow_bridge_open', {
          p_token: token, p_person: person.id, p_data: { code, flowId: flow().id, version: flow().version, nodeId, phone },
        });
        if (error) break;
        if (data === true) return code;
      }
      throw new Error('O código do WhatsApp não foi gravado. O botão não foi enviado.');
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
  /** said: o que a pessoa acabou de escrever. Vazio no relógio, que roda sem ela dizer nada. */
  first: { flow: FlowGraph; person: FlowPerson; vars: Record<string, string>; start: FlowNode | null; started: boolean; said?: string; event?: FlowInbound; hears?: AgentHears },
  flows: FlowGraph[],
): Promise<Outcome> {
  let { flow, person, vars, start, started } = first;
  const talk = readTalk(vars[TALK]);
  if (first.said?.trim()) talk.push({ from: 'person', text: first.said });
  const deps = depsFor(db, token, person, () => flow, talk, first.hears);
  const events: FlowEvent[] = [];
  let understood = false;
  for (let jump = 0; ; jump++) {
    const r = await runFlow({ flow, person, vars, start, started, deps });
    events.push(...r.events);
    understood ||= r.understood;
    const next = r.goTo && jump < MAX_JUMPS ? flows.find((f) => f.id === r.goTo) : null;
    const entry = next?.nodes.find((n) => n.type === 'trigger');
    if (!next || !entry) {
      if (r.wait && agentHere(flow, person.platform)) {
        r.vars[TALK] = writeTalk(talk);
        // A mensagem que começou a conversa, e as de antes dela, não voltam como pergunta.
        if (first.event) r.vars[READ] ??= readUpTo(first.event);
      }
      return { events, last: r, flow, understood };
    }
    person = { ...person, fields: r.fields, tagIds: r.tagIds };
    vars = r.vars;
    flow = next;
    start = nextNode(next, entry.id);
    started = true;
  }
}

async function commit(db: SupabaseClient, token: string, person: FlowPerson, result: Record<string, unknown>) {
  for (let i = 0; ; i++) {
    const { error } = await db.rpc('flow_commit', { p_token: token, p_person: person.id, p_result: result });
    if (!error) return;
    // Cancelado por demora, nada foi gravado: repetir é seguro, e sem isso a pessoa perdia o lugar na conversa.
    if (error.code !== '57014' || i >= TIMEOUT_WAITS_MS.length) throw new Error(`flow_commit: ${error.message}`);
    await wait(TIMEOUT_WAITS_MS[i]);
  }
}

const outcomeRow = (o: Outcome, sessionId: string | null) => ({
  fields: o.last!.fields,
  tagIds: o.last!.tagIds,
  removedTagIds: o.last!.removedTagIds,
  optedOut: o.last!.optedOut,
  handoff: o.last!.handoff,
  callTeam: o.last!.callTeam,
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

type Claim =
  | { status: 'none' | 'closed' | 'mine' | 'busy' }
  | { status: 'ok' | 'team'; nodeId: string; flow: FlowGraph; fields: Record<string, string>; tagIds: string[] };

/** A pessoa chegou no WhatsApp: fecha a espera no Instagram. Se o Instagram dela está sendo atendido agora, espera a vez. */
async function claimBridge(db: SupabaseClient, token: string, person: FlowPerson, by: { p_code: string } | { p_bridge: string }): Promise<Claim> {
  for (let i = 0; i < BUSY_TRIES; i++) {
    if (i) await wait(1000);
    const { data, error } = await db.rpc('flow_bridge_claim', { p_token: token, p_person: person.id, ...by });
    if (error) throw new Error(`flow_bridge_claim: ${error.message}`);
    if ((data as Claim).status !== 'busy') return data as Claim;
  }
  return { status: 'closed' };
}

/** Continua o fluxo no WhatsApp, com as respostas do Instagram. Se a equipe já assumiu, só avisa que a pessoa chegou. */
async function arrive(
  db: SupabaseClient, token: string, person: FlowPerson, c: Extract<Claim, { nodeId: string }>, event: FlowInbound, how: string, flows: FlowGraph[],
): Promise<{ did: string; result: Record<string, unknown> }> {
  const { text } = event;
  const at = { flowId: c.flow.id, nodeId: c.nodeId };
  const came: FlowEvent = { ...at, kind: 'choice', detail: how };
  const kept = { fields: c.fields, tagIds: c.tagIds };
  if (person.paused || person.optedOut) return { did: person.paused ? 'paused' : 'opted_out', result: { ...kept, events: [came] } };
  if (c.status === 'team') {
    const events: FlowEvent[] = [came, { ...at, kind: 'handoff', detail: 'Chegou no WhatsApp com a equipe já atendendo no Instagram.' }];
    return { did: 'handoff', result: { ...kept, handoff: true, events, session: { status: 'done' } } };
  }
  // O agente sabe que ela veio do Instagram, e o que escolheu lá vale como anotado.
  const agent = agentHere(c.flow, 'whatsapp');
  const vars = { mensagem: text, ...(agent ? { [ARRIVED]: '1', [TALK]: writeTalk([{ from: 'robot', text: CAME }]) } : {}) };
  const o = await runAll(db, token, { flow: c.flow, person: { ...person, ...kept }, vars, start: nextNode(c.flow, c.nodeId), started: false, said: withoutCode(text), event }, flows);
  o.events.unshift(came);
  return { did: isQueued(o.last!) ? 'queued' : 'arrived', result: outcomeRow(o, null) };
}

/** Antes de o card do WhatsApp nascer: quem traz o código de alguém que já tem card entra nele. */
export async function linkBridge(db: SupabaseClient, token: string, event: FlowInbound): Promise<void> {
  const code = event.platform === 'whatsapp' && event.kind === 'message' ? readCode(event.text) : null;
  if (!code) return;
  const { error } = await db.rpc('flow_bridge_link', { p_token: token, p_account: event.accountId, p_conversation: event.conversationId, p_code: code });
  if (error) console.error('flows: card do Instagram', error.message);
}

/**
 * Prende a pessoa no banco. Quando o banco cancela por demora (57014), nada foi gravado: dá para repetir
 * sem responder duas vezes. Sem isso, uma travada de segundos deixava a mensagem sem resposta do robô.
 */
async function callBegin(db: SupabaseClient, token: string, event: FlowInbound): Promise<Begin> {
  for (let i = 0; ; i++) {
    const { data, error } = await db.rpc('flow_begin', { p_token: token, p_event: event });
    if (!error) return data as Begin;
    if (error.code !== '57014' || i >= TIMEOUT_WAITS_MS.length) throw new Error(`flow_begin: ${error.message}`);
    await wait(TIMEOUT_WAITS_MS[i]);
  }
}

/**
 * Tocou em um botão de um fluxo que saiu do ar. Responde o fluxo que ficou no lugar dele; sem nenhum, ou se a pessoa
 * já tem data marcada, a equipe é avisada. Antes, ela não recebia nada.
 */
async function oldButton(
  db: SupabaseClient, token: string,
  { person, event, old, base, flows }: { person: FlowPerson; event: FlowInbound; old: NonNullable<ReturnType<typeof readPayload>>; base: Record<string, string>; flows: FlowGraph[] },
): Promise<{ title: string; outcome: Outcome | null; events: FlowEvent[] }> {
  const { data, error } = await db.rpc('flow_old_button', { p_token: token, p_person: person.id, p_flow: old.flowId, p_node: old.nodeId, p_option: old.optionId });
  if (error) console.error('flows: botão antigo', error.message);
  const was = (data ?? {}) as { starts?: FlowNodeData[]; title?: string | null; booked?: boolean };
  const title = was.title || event.text;
  const at = { flowId: old.flowId, nodeId: old.nodeId };
  const tap: FlowEvent = { ...at, kind: 'choice', detail: title };
  const next = was.booked ? null : replacementOf(flows, was.starts ?? [], event.accountId);
  const start = next && entryStart(next);
  if (!next || !start) {
    return { title, outcome: null, events: [tap, { ...at, kind: 'handoff', detail: was.booked ? 'Já tem data marcada e tocou em um botão antigo' : 'Tocou em um botão de um fluxo que saiu do ar' }] };
  }
  const outcome = await runAll(db, token, { flow: next.flow, person, vars: { ...base, mensagem: title }, start, started: true, said: title, event }, flows);
  outcome.events.unshift(tap);
  return { title, outcome, events: outcome.events };
}

/** Uma mensagem ou um comentário que chegou. Devolve o que fez, para o registro. */
export async function handleInbound(db: SupabaseClient, token: string, event: FlowInbound): Promise<string> {
  const arrivedAt = Date.now();
  let begin: Begin = { status: 'busy' };
  for (let i = 0; begin.status === 'busy' && i < INBOUND_TRIES; i++) {
    if (i) await wait(1000);
    begin = await callBegin(db, token, event);
  }
  return begin.status === 'ok' ? respond(db, token, event, begin, arrivedAt) : begin.status;
}

/** Responde com a pessoa já presa, e a solta no fim. `arrivedAt`: quando o aviso chegou. `result`: o que fica gravado se nada mudar no caminho. */
async function respond(db: SupabaseClient, token: string, event: FlowInbound, begin: Extract<Begin, { status: 'ok' }>, arrivedAt = 0, result: Record<string, unknown> = {}): Promise<string> {
  const lockedAt = Date.now();
  const { person, first, session } = begin;
  let flows = begin.flows;

  let did = 'ignored';
  /** Avisa a equipe sem parar o robô. */
  let tellTeam = false;
  /** O que a pessoa disse: o texto dela e, com o agente, o que ela falou em áudio. */
  let text = event.text;
  const optOut = async (): Promise<string> => {
    result = { optedOut: true, session: { status: 'done' } };
    if (!person.optedOut) {
      await insist(() => depsFor(db, token, person, () => flows[0]).send({ text: STOP_REPLY }))
        .catch((err) => console.error('flows: confirmação de saída', err));
    }
    return (did = 'opted_out');
  };
  try {
    const said = event.kind === 'message' ? plain(event.text) : '';
    if (STOP_WORDS.has(said)) return await optOut();
    if (person.optedOut && BACK_WORDS.has(said)) {
      result = { optedOut: false };
      return (did = 'opted_in');
    }
    flows = await openFlows(db, token, person, flows);
    // A palavra do agente sempre recomeça a conversa, mesmo com a equipe já chamada. Fluxo aberto ao público não faz isso:
    // lá a palavra aparece no meio da conversa, e passaria por cima da equipe.
    const byWord = flows.filter((f) => usesAgent(f) && onlyExactWord(f.nodes));
    const test = event.kind === 'message' && !person.optedOut ? findEntry(byWord, event, false) : null;
    if (test && startsByWord(test)) {
      if (person.paused) await restartTest(db, token, person, test.flow);
      const o = await runAll(db, token, { flow: test.flow, person: { ...person, paused: false }, vars: { mensagem: event.text }, start: entryStart(test), started: true, said: event.text, event }, flows);
      result = outcomeRow(o, null);
      return (did = isQueued(o.last!) ? 'queued' : 'started');
    }
    const onWhatsapp = event.platform === 'whatsapp' && event.kind === 'message';
    const code = onWhatsapp ? readCode(event.text) : null;
    if (code) {
      // O código vale mais que o fluxo em que ela estiver: foi ela quem tocou no botão.
      const c = await claimBridge(db, token, person, { p_code: code });
      if ('nodeId' in c) {
        ({ did, result } = await arrive(db, token, person, c, event, 'Chegou pelo código', flows));
        return did;
      }
      // Mandou de novo, ou o código não vale mais: a mensagem não responde pergunta nem começa outro fluxo.
      if (c.status !== 'none') return (did = c.status === 'mine' ? 'still_waiting' : 'code_closed');
    }
    // A atendente assumiu, ou a pessoa pediu para sair: o robô fica quieto.
    if (person.paused || person.optedOut) return (did = person.paused ? 'paused' : 'opted_out');

    const asking = onWhatsapp ? session?.vars[ASKING] : undefined;
    if (session && asking) {
      const c: Claim = saidYes(event.text) ? await claimBridge(db, token, person, { p_bridge: asking }) : { status: 'closed' };
      if ('nodeId' in c) {
        ({ did, result } = await arrive(db, token, person, c, event, 'Chegou pelo telefone', flows));
        return did;
      }
      // Não era ela, escreveu outra coisa ou o prazo venceu: nada do Instagram aparece aqui, e a equipe atende.
      const { error } = await db.rpc('flow_bridge_refuse', { p_token: token, p_bridge: asking });
      if (error) console.error('flows: telefone recusado', error.message);
      const at = { flowId: session.flow.id, nodeId: session.nodeId };
      result = { handoff: true, events: [{ ...at, kind: 'handoff', detail: 'Não confirmou que veio do Instagram.' }], session: { id: session.id, status: 'done' } };
      return (did = 'handoff');
    }

    const base: Record<string, string> = {
      mensagem: event.text,
      ...(event.commentId ? { comentario_id: event.commentId, post_id: event.postId ?? '', comentario: event.text, ...(event.live ? { comentario_live: '1' } : {}) } : {}),
    };
    const entry = findEntry(flows, event, first);
    const tapped = entry?.handle !== undefined;
    /** Botão de um fluxo que saiu do ar, ou de um bloco que não existe mais: o código dele não leva a lugar nenhum. */
    const old = !entry && event.kind === 'message' ? readPayload(event.payload) : null;
    // Sem código e fora de qualquer fluxo: pode ser alguém que apagou o código e deixou este telefone no Instagram.
    if (onWhatsapp && !session && !tapped && !old && (!entry || !startsByWord(entry)) && flows.some((f) => f.nodes.some((n) => n.type === 'whatsapp'))) {
      const { data, error } = await db.rpc('flow_bridge_find', { p_token: token, p_person: person.id });
      if (error) console.error('flows: chegada pelo telefone', error.message);
      const found = data as { id: string; nodeId: string; flow: FlowGraph } | null;
      if (found) {
        await insist(() => depsFor(db, token, person, () => found.flow).send(ASK));
        result = {
          events: [{ flowId: found.flow.id, nodeId: found.nodeId, kind: 'sent' }],
          session: {
            flowId: found.flow.id, version: found.flow.version, status: 'waiting', nodeId: found.nodeId, waiting: 'reply',
            wakeAt: new Date(Date.now() + DAY_MS).toISOString(), vars: { [ASKING]: found.id },
          },
        };
        return (did = 'asked_who');
      }
    }
    // Na live a pessoa repete a palavra várias vezes: quem já está neste fluxo não recebe tudo de novo.
    if (event.live && entry && session?.flow.id === entry.flow.id) return (did = 'still_waiting');
    // No meio de um fluxo, compartilhar um post ou marcar a conta em um story não responde a pergunta.
    if (session && event.shared) return (did = 'still_waiting');
    const agent = session ? agentHere(session.flow, person.platform, session.vars) : undefined;
    const withAgent = !!session && !!agent;
    // Quem está conversando com o agente e comenta em outro post não perde a conversa.
    if (event.kind === 'comment' && agent && session?.nodeId === agent.id && Date.now() - Date.parse(person.lastInboundAt ?? '') < DAY_MS) return (did = 'still_waiting');
    /** A palavra que recomeça a conversa e o código do Instagram são atendidos no aviso deles. */
    const apart = (t: string): boolean => {
      const word = findEntry(byWord, { ...event, text: t }, false);
      return !!readCode(t) || (!!word && startsByWord(word));
    };
    const ear = withAgent && event.kind === 'message' ? openEar(person, event, session.vars[READ], arrivedAt, apart) : null;
    // O agente já respondeu esta junto com a anterior.
    if (ear?.knows(event)) return (did = 'still_waiting');
    let read: ReadFiles | undefined;
    if (ear && session && session.waiting === 'reply' && !tapped && !event.payload && (event.text.trim() || event.files)) {
      const messages = await ear.listen();
      if (askedToStop(messages)) return await optOut();
      const typed = onlyTyped(messages);
      if (messages.some((m) => m.files.length)) void depsFor(db, token, person, () => session.flow).typing?.();
      // Urgência e pedido de pessoa não esperam a leitura do arquivo.
      read = isUrgent(typed.text) || wantsPerson(typed.text) ? typed : await readForAgent(db, token, person, session.flow, messages);
      text = read.text;
      // “Parar” dito em áudio vale como escrito.
      if (askedToStop(read.spoken.map((t) => ({ text: t })))) return await optOut();
    }
    // Um áudio que não deu para ouvir, sem nada mais que diga o que ela quer.
    const unheard = !!read?.unheard && !read.error && !text && !read.files.length;
    // Áudio ou foto no lugar da resposta: pede para escrever e continua esperando; na segunda vez, passa para a equipe.
    if (session?.waiting === 'reply' && event.media && (withAgent ? !event.files || unheard : needsText(session.flow, session.nodeId))) {
      const asked = Date.parse(session.vars[MEDIA_AT] ?? '');
      const burst = Date.now() - asked < MEDIA_BURST_MS;
      if (burst && !ear) return (did = 'still_waiting');
      const at = { flowId: session.flow.id, nodeId: session.nodeId };
      const row = { id: session.id, flowId: session.flow.id, version: session.flow.version };
      if (asked && !burst) {
        result = { handoff: true, events: [{ ...at, kind: 'handoff', detail: withAgent ? 'Mandou duas vezes algo que o agente não conseguiu abrir.' : 'Respondeu duas vezes com áudio ou foto.' }], session: { ...row, status: 'done' } };
        return (did = 'handoff');
      }
      // Outro logo em seguida: o pedido já foi feito.
      const failure = burst ? null : await insist(() => depsFor(db, token, person, () => session.flow).send({ text: unheard ? AUDIO_REPLY : withAgent ? AGENT_MEDIA_REPLY : MEDIA_REPLY }))
        .then(() => null, (err: unknown) => (err instanceof Error ? err.message : String(err)));
      const ms = answerDeadline(session.flow, session.nodeId);
      result = {
        events: burst ? [] : [failure ? { ...at, kind: 'failed', detail: failure } : { ...at, kind: 'sent' }],
        // O prazo da pergunta recomeça: a pessoa acabou de receber o pedido.
        session: {
          ...row, status: 'waiting', nodeId: session.nodeId, waiting: 'reply', wakeAt: ms ? new Date(afterNight(Date.now() + ms, Date.now(), person.lastInboundAt)).toISOString() : null,
          vars: { ...session.vars, ...(burst ? {} : { [MEDIA_AT]: new Date().toISOString() }), ...(ear ? { [READ]: ear.saved() } : {}) },
        },
      };
      return (did = burst ? 'still_waiting' : 'asked_text');
    }
    if (session && event.kind === 'message' && !tapped) {
      const back = resumeFrom(session.flow, session, { text });
      if (back) {
        const vars: Record<string, string> = { ...session.vars, ...base, mensagem: optionTitle(session.flow, session.nodeId, text) ?? text };
        delete vars[MEDIA_AT];
        const hears: AgentHears | undefined = ear && read ? { read, until: lockedAt + AGENT_UNTIL_MS } : undefined;
        let left = false;
        if (hears && ear) {
          hears.more = async () => {
            const messages = await ear.more();
            if (!messages.length) return null;
            const later = askedToStop(messages) ? null : await readForAgent(db, token, person, session.flow, messages);
            if (!later || askedToStop(later.spoken.map((t) => ({ text: t })))) {
              left = true;
              throw new PersonLeft();
            }
            text = [text, later.text].filter(Boolean).join('\n');
            hears.read = { ...later, files: [...(hears.read?.files ?? []), ...later.files] };
            return later.said;
          };
        }
        const o = await runAll(db, token, { flow: session.flow, person, vars, start: back.start, started: false, said: read?.said ?? event.text, hears }, flows);
        if (left) return await optOut();
        if (ear && o.last!.wait) o.last!.vars[READ] = ear.saved();
        o.events.unshift(replyEvent(session.flow, session.nodeId, event.text, { handoff: o.last!.handoff || !!o.last!.callTeam, understood: o.understood }));
        result = outcomeRow(o, session.id);
        return (did = isQueued(o.last!) ? 'queued' : 'resumed');
      }
      // Parada em um botão ou em uma espera, a pessoa escreveu a palavra de um fluxo: começa esse fluxo.
      // Presa em um fluxo que saiu do ar, ela também sai dele ao tocar em um botão antigo.
      const stuck = !!old && !flows.some((f) => f.id === session.flow.id);
      if (!stuck && (!entry || !startsByWord(entry))) {
        // Escreveu no Instagram enquanto é esperada no WhatsApp: a equipe vê, e o fluxo continua esperando.
        if (event.text.trim() && session.flow.nodes.find((n) => n.id === session.nodeId)?.type === 'whatsapp') {
          result = { events: [{ flowId: session.flow.id, nodeId: session.nodeId, kind: 'handoff', detail: 'Escreveu no Instagram antes de chegar no WhatsApp.' }] };
          tellTeam = true;
          return (did = 'still_waiting');
        }
        // Escreveu em vez de tocar, e a pergunta não tem saída para isso: o robô ficou mudo.
        if (session.waiting === 'reply' && event.text.trim()) result = { events: [replyEvent(session.flow, session.nodeId, event.text, null)] };
        return (did = 'still_waiting');
      }
    }
    if (old) {
      const o = await oldButton(db, token, { person, event, old, base, flows });
      tellTeam = !o.outcome;
      if (o.title) text = o.title;
      result = o.outcome ? outcomeRow(o.outcome, null) : { events: o.events };
      return (did = o.outcome ? (isQueued(o.outcome.last!) ? 'queued' : 'old_button') : 'old_button_team');
    }
    if (!entry) return did;
    const start = entryStart(entry);
    // Botão de um fluxo em que a pessoa já está leva as respostas junto.
    const same = tapped && session?.flow.id === entry.flow.id;
    // O nome do botão vem do fluxo: o texto do toque muda de canal para canal.
    const title = tapped && entry.flow.nodes.find((n) => n.id === entry.nodeId)?.data.options?.find((o) => `opt:${o.id}` === entry.handle)?.title;
    if (title) base.mensagem = title;
    if (tapped && !start) return did;
    const o = await runAll(db, token, { flow: entry.flow, person, vars: same ? { ...session!.vars, ...base } : base, start, started: !tapped, said: event.kind === 'comment' ? `${COMMENTED} ${base.mensagem}` : base.mensagem, event }, flows);
    if (title) o.events.unshift({ flowId: entry.flow.id, nodeId: entry.nodeId, kind: 'choice', detail: title });
    result = outcomeRow(o, same ? session!.id : null);
    return (did = isQueued(o.last!) ? 'queued' : tapped ? 'tapped' : 'started');
  } finally {
    // Sempre solta a pessoa, mesmo se algo falhou no caminho.
    await commit(db, token, person, result);
    if (result.handoff || result.callTeam || tellTeam) await callTeam(db, token, person, text);
  }
}

export type StartResult =
  | { status: 'started' | 'queued' }
  | { status: 'failed'; detail: string }
  | { status: 'busy' | 'not_live' | 'opted_out' | 'already' };

/**
 * A equipe iniciou o fluxo pela conversa. `event` é a última mensagem da pessoa: é ela que o fluxo lê, e é a hora dela
 * que conta para as 24 horas. Quem já está no meio de um fluxo não recebe outro por cima.
 */
export async function startFlow(db: SupabaseClient, token: string, event: FlowInbound, flowId: string): Promise<StartResult> {
  let begin: Begin = { status: 'busy' };
  for (let i = 0; begin.status === 'busy' && i < BUSY_TRIES; i++) {
    if (i) await wait(1000);
    // Sem código de aviso: a mensagem já passou pelo robô quando chegou, e isto não é ela de novo.
    begin = await callBegin(db, token, { ...event, eventId: null });
  }
  if (begin.status !== 'ok') return { status: begin.status === 'busy' ? 'busy' : 'not_live' };
  const { person, session } = begin;

  let result: Record<string, unknown> = {};
  try {
    if (person.optedOut) return { status: 'opted_out' };
    if (session) return { status: 'already' };
    const flows = await openFlows(db, token, person, begin.flows);
    const flow = flows.find((f) => f.id === flowId);
    const entry = flow && manualEntry(flow, event.accountId, event.ad);
    if (!flow || !entry) return { status: 'not_live' };
    const o = await runAll(db, token, { flow, person, vars: { mensagem: event.text }, start: nextNode(flow, entry.id), started: true, said: event.text, event }, flows);
    result = outcomeRow(o, null);
    if (isQueued(o.last!)) return { status: 'queued' };
    const lost = o.events.find((e) => e.kind === 'failed' || e.kind === 'blocked_window');
    return lost ? { status: 'failed', detail: lost.detail ?? 'A mensagem não saiu.' } : { status: 'started' };
  } finally {
    await commit(db, token, person, result);
    if (result.handoff || result.callTeam) await callTeam(db, token, person, event.text);
  }
}

/** Quem clicou espera a tela: aqui o robô desiste antes. */
const RETURN_TRIES = 8;

export interface RobotReturn {
  /**
   * `none`: não era conversa do agente, só saiu a pausa. `closed`: era, mas ele está desligado ou no limite.
   * `waiting`: ele continua quando a pessoa escrever. `answering`: falta chamar `answer`.
   */
  agent: 'busy' | 'none' | 'closed' | 'waiting' | 'answering';
  /** Ficou uma mensagem da pessoa sem resposta. */
  pending?: boolean;
  /** A equipe falou por último: sem resposta da pessoa, o follow-up do fluxo sai no prazo dele. */
  followUp?: boolean;
  answer?: () => Promise<unknown>;
}

/**
 * "Devolver ao robô". `user`: o banco com a pessoa logada, que é quem tira a pausa. A conversa do Agente de IA terminou
 * quando a equipe entrou; aqui ela é reaberta com tudo o que foi dito. Com `mayAnswer`, o agente também responde o que ficou parado.
 */
export async function returnToRobot(user: SupabaseClient, db: SupabaseClient | null, token: string | undefined, at: { accountId: string; conversationId: string }, mayAnswer: boolean): Promise<RobotReturn> {
  const where = { p_account: at.accountId, p_conversation: at.conversationId };
  const unpause = async () => {
    const { error } = await user.rpc('flow_robot_resume', where);
    if (error) throw new Error(`flow_robot_resume: ${error.message}`);
  };
  const only = async (): Promise<RobotReturn> => {
    await unpause();
    return { agent: 'none' };
  };
  if (!db || !token) return only();
  const found = await db.rpc('flow_last_session', { p_token: token, ...where });
  if (found.error) throw new Error(`flow_last_session: ${found.error.message}`);
  const last = found.data as LastSession | null;
  const platform = last?.platform ?? 'whatsapp';
  // Fluxo com o agente só do outro lado da passagem: aqui a conversa era dos blocos prontos.
  const node = last ? agentHere(last.flow, platform, last.vars) : undefined;
  if (!last || !node) return only();

  let messages = await readConversation(at.accountId, at.conversationId);
  const newest = messages.findLast((m) => m.direction === 'incoming');
  if (!newest) return only();
  const event: FlowInbound = { ...at, eventId: null, kind: 'message', platform, username: null, name: null, phone: null, text: '', payload: null, at: newest.createdAt };
  let begin: Begin = { status: 'busy' };
  for (let i = 0; begin.status === 'busy' && i < RETURN_TRIES; i++) {
    if (i) await wait(1000);
    begin = await callBegin(db, token, event);
  }
  if (begin.status === 'busy') return { agent: 'busy' };
  if (begin.status !== 'ok') return only();
  const person = { ...begin.person, paused: false };

  let result: Record<string, unknown> = {};
  let answering = false;
  try {
    // Ela escreveu entre a leitura e a trava: essa mensagem também conta.
    if (Date.parse(person.lastInboundAt ?? '') > Date.parse(newest.createdAt)) messages = await readConversation(at.accountId, at.conversationId);
    await unpause();
    if (person.optedOut || begin.session || !begin.flows.some((f) => f.id === last.flow.id)) return { agent: 'none' };
    if ((await mayReply(db, token, person, [doorNow(last.flow, person.platform)])) !== 'ok') return { agent: 'closed' };
    const { talk, left, teamLast, pending } = pickUp(messages, last);
    const now = !!pending && mayAnswer;
    const vars: Record<string, string> = { ...renewAgent(last.vars, node.id), [TALK]: writeTalk(now ? talk : [...talk, ...left]) };
    delete vars[MEDIA_AT];
    // O que já está na conversa não volta como mensagem nova. A que vai ser respondida agora fica de fora desta conta.
    const seen = messages.filter((m) => m.direction === 'incoming').map((m) => ({ at: m.createdAt, text: m.message ?? '' }));
    vars[READ] = readUpTo(seen.at(-1) ?? event, seen, now ? pending : undefined);
    // O follow-up já tinha saído, e ela não respondeu: segue dali, sem mandar o mesmo texto de novo.
    const sentNode = nextNode(last.flow, node.id, TIMEOUT);
    const resend = !(last.status === 'cancelled' && sentNode?.type === 'question' && sentNode.id === last.nodeId && nextNode(last.flow, sentNode.id)?.id === node.id);
    const waitAt = pending || resend || !sentNode ? node : sentNode;
    // Quem espera uma resposta nossa não recebe "ainda tem interesse?": o prazo só corre se a equipe falou por último.
    const ms = teamLast && nextNode(last.flow, waitAt.id, TIMEOUT) ? durationMs(waitAt.data.amount, waitAt.data.unit) : 0;
    const dueAt = ms ? afterNight(Date.now() + ms, Date.now(), person.lastInboundAt) : 0;
    // Só com a conversa ativa: se as 24 horas da pessoa fecham antes, o follow-up não é marcado.
    const wakeAt = dueAt && dueAt < Date.parse(person.lastInboundAt ?? '') + DAY_MS ? new Date(dueAt).toISOString() : null;
    result = { session: { flowId: last.flow.id, version: last.flow.version, status: 'waiting', nodeId: waitAt.id, waiting: 'reply', wakeAt, vars } };
    if (!now) return { agent: 'waiting', pending: !!pending, followUp: !!wakeAt };
    answering = true;
    const held = { ...begin, person, first: false, session: { id: last.id, nodeId: node.id, waiting: 'reply' as const, vars, flow: last.flow } };
    return { agent: 'answering', pending: true, answer: () => respond(db, token, { ...event, ...pending }, held, 0, result) };
  } finally {
    if (!answering) await commit(db, token, person, result);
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
        // Ninguém confirmou se era a pessoa do Instagram: a pergunta só vence.
        if (session.vars[ASKING]) return;
        const back = resumeFrom(session.flow, session, null);
        if (!back) return;
        const open = await openFlows(db, token, person, [session.flow, ...(flows ?? [])]);
        // Desligaram o agente ou o mês chegou ao limite: o lembrete dele não sai. Onde só há blocos prontos, o fluxo segue.
        if (agentHere(session.flow, person.platform) && !open.includes(session.flow)) return;
        const o = await runAll(db, token, { flow: session.flow, person, vars: session.vars, start: back.start, started: false }, open);
        if (back.timedOut) o.events.unshift({ flowId: session.flow.id, nodeId: session.nodeId, kind: 'timeout' });
        result = outcomeRow(o, session.id);
        if (o.last && isQueued(o.last)) queuedUntil = Math.max(queuedUntil, Date.parse(o.last.wait?.wakeAt ?? ''));
      } catch (err) {
        console.error('flows: relógio', err instanceof Error ? err.message : err);
      } finally {
        await commit(db, token, person, result)
          .then(() => (result.handoff || result.callTeam ? callTeam(db, token, person, '') : undefined))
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
