import { formatDuration } from './crm-metrics';
import type { Lead, LeadEvent, PipelineStage } from './crm-types';
import type { DateType } from './date-types';
import { buildJourney, type JourneyItem } from './lead-journey';
import { plural } from './utils';

/** O que aconteceu nas conversas de um card, como o banco devolve: do mais antigo ao mais novo, sem texto de mensagem. */
export interface HistoryRow {
  at: string;
  kind:
    | 'started' | 'sent' | 'choice' | 'unknown' | 'timeout' | 'handoff' | 'opted_out' | 'failed' | 'blocked_window' | 'finished'
    /** Mensagens: da pessoa, da equipe, modelo mandado pela conversa, disparo de fora e envio automático fora de um fluxo. */
    | 'lead' | 'team' | 'team_template' | 'broadcast' | 'auto';
  flow?: string;
  ai?: boolean;
  detail?: string;
}

export interface LeadHistory {
  /** A equipe assumiu: o robô está parado. */
  paused: boolean;
  optedOut: boolean;
  /** O fluxo que está esperando a pessoa agora. */
  session: { flow: string; ai: boolean } | null;
  items: HistoryRow[];
}

type Actor = 'ai' | 'robot' | 'team' | 'auto';
interface Talk {
  by: Actor;
  /** A última mensagem dos dois lados, e a última nossa. */
  until: string;
  lastOut: string;
  out: number;
  in: number;
}
interface Step extends JourneyItem {
  kind: Exclude<HistoryRow['kind'], 'sent' | 'team' | 'auto' | 'blocked_window'> | 'talk' | 'follow_up';
  talk?: Talk;
}

const secs = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 1000;
/** Mensagens com menos que isto entre elas são a mesma conversa. */
const TALK_GAP = 6 * 3600;
/** O toque em um botão chega como mensagem e, segundos depois, como escolha: aparece uma vez só. */
const TAP_GAP = 90;

const TALK_TITLE: Record<Actor, string> = { ai: 'IA atendeu', robot: 'Robô respondeu', team: 'Equipe atendeu', auto: 'Mensagem automática' };

/** O motivo de a equipe ter sido chamada. Nas chamadas antigas ele não foi guardado: vale o que aconteceu no mesmo passo. */
function reasonOf(call: HistoryRow, round: HistoryRow[]): string | undefined {
  if (call.detail) return call.detail;
  const choice = round.find((r) => r.kind === 'choice' && r.detail);
  if (choice) return `Escolheu “${choice.detail}”`;
  const has = (kind: HistoryRow['kind']) => round.some((r) => r.kind === kind);
  if (has('timeout')) return 'Não respondeu no prazo';
  if (has('unknown')) return 'Escreveu algo que o robô não entendeu';
  if (has('failed')) return 'Uma mensagem do robô não saiu';
  return undefined;
}

/** Junta as mensagens seguidas de um mesmo lado e transforma cada passo em uma linha. */
function stepsOf(rows: HistoryRow[]): Step[] {
  const out: Step[] = [];
  const add = (step: Omit<Step, 'id' | 'tone'> & { tone?: JourneyItem['tone'] }) => void out.push({ id: `h${out.length}`, tone: 'neutral', ...step });
  /** O mesmo passo do robô já tem esta linha. */
  const has = (kind: Step['kind'], at: string) => out.some((x) => x.kind === kind && x.at === at);
  const say = (by: Actor, at: string) => {
    const t = out.at(-1)?.talk;
    if (t?.by === by && secs(t.until, at) < TALK_GAP) Object.assign(t, { out: t.out + 1, until: at, lastOut: at });
    else add({ kind: 'talk', at, title: TALK_TITLE[by], talk: { by, until: at, lastOut: at, out: 1, in: 0 } });
  };

  rows.forEach((r, i) => {
    // Tudo o que o robô fez de uma vez é gravado com a mesma hora.
    const round = r.flow ? rows.filter((x) => x.at === r.at && x.flow) : [];
    const before = out.at(-1);
    switch (r.kind) {
      case 'lead': {
        if (rows.slice(i + 1).some((x) => x.kind === 'choice' && secs(r.at, x.at) <= TAP_GAP)) return;
        const t = before?.talk;
        if (t && secs(t.until, r.at) < TALK_GAP) Object.assign(t, { in: t.in + 1, until: r.at });
        else if (before?.kind !== 'lead' || secs(before.at, r.at) >= TALK_GAP) add({ kind: 'lead', at: r.at, title: 'Lead escreveu', tone: 'good' });
        return;
      }
      case 'started':
        return add({ kind: 'started', at: r.at, title: `Robô começou: ${r.flow}` });
      case 'choice':
        return add({ kind: 'choice', at: r.at, title: `Escolheu “${r.detail ?? 'uma opção'}”`, tone: 'good' });
      case 'unknown':
        return add({ kind: 'unknown', at: r.at, title: 'Escreveu algo que o robô não entendeu', tone: 'warn' });
      case 'timeout':
        // Com mensagem ou chamado no mesmo passo, a linha é a deles.
        if (!round.some((x) => x.kind === 'sent' || x.kind === 'handoff')) add({ kind: 'timeout', at: r.at, title: 'Não respondeu no prazo' });
        return;
      case 'sent':
        if (!round.some((x) => x.kind === 'timeout')) say(r.ai ? 'ai' : 'robot', r.at);
        else if (!has('follow_up', r.at)) add({ kind: 'follow_up', at: r.at, title: 'Follow-up enviado pelo robô' });
        return;
      case 'handoff':
        if (!has('handoff', r.at)) add({ kind: 'handoff', at: r.at, title: `${round.some((x) => x.ai) ? 'IA' : 'Robô'} chamou a equipe`, detail: reasonOf(r, round), tone: 'warn' });
        return;
      case 'team': {
        say('team', r.at);
        const now = out.at(-1)!;
        // A primeira fala da equipe depois de um chamado, ou de a pessoa escrever, mostra quanto ela esperou.
        if (before && now !== before && ['handoff', 'lead', 'choice'].includes(before.kind)) now.detail = `Respondeu em ${formatDuration(secs(before.at, r.at))}`;
        return;
      }
      case 'team_template':
        return add({ kind: 'team_template', at: r.at, title: r.detail ? `Equipe enviou o modelo ${r.detail}` : 'Equipe enviou um modelo' });
      case 'broadcast':
        return add({ kind: 'broadcast', at: r.at, title: `Disparo: ${r.detail ?? 'modelo'}` });
      case 'auto':
        return say('auto', r.at);
      case 'failed':
      case 'blocked_window':
        if (!has('failed', r.at)) add({ kind: 'failed', at: r.at, title: 'Uma mensagem do robô não saiu', tone: 'bad' });
        return;
      case 'opted_out':
        return add({ kind: 'opted_out', at: r.at, title: 'Pediu para não receber mensagens', tone: 'bad' });
      case 'finished':
        return add({ kind: 'finished', at: r.at, title: 'Robô terminou o fluxo' });
    }
  });
  for (const s of out) {
    const t = s.talk;
    if (!t || t.out + t.in < 2) continue;
    const count = [plural(t.out, 'mensagem nossa', 'mensagens nossas'), ...(t.in ? [`${t.in} da pessoa`] : [])].join(' e ');
    s.detail = [s.detail, count].filter(Boolean).join(' · ');
  }
  return out;
}

/** O histórico completo: as conversas junto com etapas, próximas ações, data marcada e devoluções ao robô. */
export function buildHistory(
  lead: Lead,
  events: LeadEvent[],
  history: LeadHistory,
  stages: PipelineStage[],
  who: (userId: string | null) => string,
  now: Date = new Date(),
  dateType?: DateType,
): JourneyItem[] {
  const rows = stepsOf(history.items);
  const heard = history.items.some((r) => r.kind === 'lead');
  // Mudança sem autor é a que o fluxo fez.
  const author = (id: string | null) => (id ? who(id) : 'Robô');
  const base = buildJourney(lead, events, stages, author, now, dateType)
    // Com as mensagens na lista, estas linhas do resumo antigo seriam repetidas. “Agora” fica no resumo do card.
    .filter((x) => x.id !== 'now' && !(heard && ['first-in', 'first-reply', 'engaged'].includes(x.id)));
  const back = events.filter((e) => e.kind === 'robot_back').map((e): JourneyItem => ({ id: e.id, at: e.created_at, title: 'Conversa devolvida ao robô', detail: who(e.user_id), tone: 'neutral' }));
  return [...base, ...rows.map(({ id, at, title, detail, tone }) => ({ id, at, title, detail, tone })), ...back]
    .map((x, i) => [x, i] as const)
    .sort(([a, i], [b, j]) => Date.parse(a.at) - Date.parse(b.at) || i - j)
    .map(([x]) => x);
}

export interface Attendance {
  who: string;
  /** A pessoa espera alguém: a equipe foi chamada, ou ela falou por último e nada está em andamento. */
  waiting: boolean;
  since?: string;
  why: string;
  last?: { what: string; at: string };
}

const LAST: Partial<Record<Step['kind'] | Actor, string>> = {
  ai: 'IA', robot: 'Robô', team: 'Equipe', auto: 'Mensagem automática', follow_up: 'Follow-up', broadcast: 'Disparo', team_template: 'Equipe, com um modelo',
};

/** O resumo do card: com quem a pessoa está agora, por quê, e o último contato nosso. */
export function attendanceOf(lead: Pick<Lead, 'team_called_at'>, events: LeadEvent[], history: LeadHistory, who: (userId: string | null) => string): Attendance {
  const rows = stepsOf(history.items);
  const latest = (test: (s: Step) => boolean) => rows.findLast(test);
  const ours = latest((s) => !!LAST[s.talk?.by ?? s.kind]);
  const last = ours && { what: LAST[ours.talk?.by ?? ours.kind]!, at: ours.talk?.lastOut ?? ours.at };
  const call = latest((s) => s.kind === 'handoff');

  if (history.optedOut) return { who: 'Ninguém', waiting: false, why: 'Pediu para não receber mensagens', last };
  if (lead.team_called_at) return { who: 'Esperando a equipe', waiting: true, since: lead.team_called_at, why: call?.detail ?? 'O robô chamou a equipe', last };
  if (history.paused) {
    const team = latest((s) => s.talk?.by === 'team' || s.kind === 'team_template');
    // Chamado que a equipe já atendeu continua sendo o motivo; conversa que ela pegou sozinha, não.
    const from = call && (!team || Date.parse(call.at) >= Date.parse(team.at) - TALK_GAP * 1000) ? call : undefined;
    return { who: 'Equipe', waiting: false, since: team?.at ?? call?.at, why: from?.detail ?? 'A equipe assumiu a conversa', last };
  }
  if (history.session) {
    const start = latest((s) => s.kind === 'started');
    const back = events.filter((e) => e.kind === 'robot_back' && (!start || Date.parse(e.created_at) > Date.parse(start.at))).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    return {
      who: history.session.ai ? 'IA' : 'Robô',
      waiting: false,
      since: back?.created_at ?? start?.at,
      why: back ? `${who(back.user_id)} devolveu ao robô` : `Fluxo ${history.session.flow}`,
      last,
    };
  }
  const end = rows.at(-1);
  if (!end) return { who: 'Ninguém agora', waiting: false, why: 'Ainda não há conversa registrada' };
  const theirs = end.kind === 'lead' || end.kind === 'choice' || (!!end.talk && end.talk.until !== end.talk.lastOut);
  return { who: 'Ninguém agora', waiting: theirs, why: theirs ? 'A pessoa falou por último' : end.talk?.by === 'team' || end.kind === 'team_template' ? 'A equipe falou por último' : 'O robô terminou a parte dele', last };
}
