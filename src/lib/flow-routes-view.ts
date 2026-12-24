import { plural } from '@/lib/utils';

/** Regras puras da tela Automações: juntar os fluxos com os destinos e escrever os resumos. */

export interface ZernflowFlow {
  id: string;
  name: string;
  status: string;
  hasBlock: boolean;
}

export type FlowCounts = Partial<Record<'created' | 'updated' | 'invalid' | 'blocked' | 'duplicate' | 'waiting', number>>;

/** Linha de `flow_leads_overview`: o destino e a saúde do fluxo. */
export interface FlowRoute {
  flow_id: string;
  flow_name: string;
  enabled: boolean;
  stage_id: string | null;
  owner_id: string | null;
  tag_ids: string[];
  waiting: number;
  last_at: string | null;
  day: FlowCounts;
}

export interface FlowRow {
  id: string;
  name: string;
  /** Nulo quando o fluxo não existe mais no Zernflow (ou ele não respondeu). */
  status: string | null;
  hasBlock: boolean;
  route: FlowRoute | null;
  /** Tem o bloco ou já tem destino: aparece aberto; os outros ficam recolhidos. */
  main: boolean;
}

export function mergeFlows(flows: ZernflowFlow[], routes: FlowRoute[]): FlowRow[] {
  const byId = new Map(routes.map((r) => [r.flow_id, r]));
  const known = new Set(flows.map((f) => f.id));
  const rows: FlowRow[] = flows.map((f) => {
    const route = byId.get(f.id) ?? null;
    return { id: f.id, name: f.name || 'Fluxo sem nome', status: f.status, hasBlock: f.hasBlock, route, main: f.hasBlock || route !== null };
  });
  for (const r of routes) {
    if (known.has(r.flow_id)) continue;
    rows.push({ id: r.flow_id, name: r.flow_name || 'Fluxo sem nome', status: null, hasBlock: false, route: r, main: true });
  }
  return rows.sort((a, b) => Number(b.main) - Number(a.main) || a.name.localeCompare(b.name, 'pt-BR'));
}

export function recentSummary(day: FlowCounts): string | null {
  const parts: string[] = [];
  if (day.created) parts.push(plural(day.created, 'criado', 'criados'));
  if (day.updated) parts.push(plural(day.updated, 'já estava no CRM', 'já estavam no CRM'));
  if (day.invalid) parts.push(`${day.invalid} com telefone inválido`);
  if (day.blocked) parts.push(plural(day.blocked, 'excluído antes', 'excluídos antes'));
  return parts.length ? parts.join(', ') : null;
}

export function importSummary(c: FlowCounts): string[] {
  const lines: string[] = [];
  if (c.created) lines.push(plural(c.created, 'card novo', 'cards novos'));
  if (c.updated) lines.push(plural(c.updated, 'já está no CRM e só ganha a origem', 'já estão no CRM e só ganham a origem'));
  if (c.invalid) lines.push(plural(c.invalid, 'com telefone inválido fica de fora', 'com telefone inválido ficam de fora'));
  if (c.blocked) lines.push(plural(c.blocked, 'excluído antes fica de fora', 'excluídos antes ficam de fora'));
  if (c.duplicate) lines.push(plural(c.duplicate, 'já importado antes', 'já importados antes'));
  return lines;
}
