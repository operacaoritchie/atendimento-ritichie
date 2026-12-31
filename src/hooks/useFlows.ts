'use client';

import { useMemo } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAccounts } from '@/hooks/useAccounts';
import { usePipelines, useStages, useTags } from '@/hooks/useCrm';
import { useTemplates } from '@/hooks/useTemplates';
import { apiFetch } from '@/lib/api-client';
import { SaveConflict } from '@/lib/flows/autosave';
import { accountLabel, flowContextOf, type FlowListItem } from '@/lib/flows/context';
import { stepsOf, type FlowResults } from '@/lib/flows/results';
import type { AdCampaign, FlowEdge, FlowNode, InstagramPost } from '@/lib/flows/types';
import { createClient } from '@/lib/supabase/client';

export type { FlowListItem };
export { accountLabel };

export interface FlowDraft {
  id: string;
  name: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  live_version: number | null;
  /** Revisão: salvar e publicar conferem se ninguém mudou o fluxo no meio. */
  updated_at: string;
}

export interface FlowStats {
  nodes: Record<string, number>;
  totals: Record<string, number>;
}

const keys = {
  all: ['flows'] as const,
  list: ['flows', 'list'] as const,
  one: (id: string) => ['flows', 'one', id] as const,
  stats: (id: string, since: string | null) => ['flows', 'stats', id, since] as const,
  results: (id: string) => ['flows', 'results', id] as const,
  robot: (account?: string, conversation?: string) => ['flows', 'robot', account, conversation] as const,
};
const DRAFT = 'id, name, nodes, edges, live_version, updated_at';

function fail(error: { message: string } | null): asserts error is null {
  if (error) throw new Error(error.message);
}
const message = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

export function useFlowList(enabled = true) {
  return useQuery({
    queryKey: keys.list,
    enabled,
    staleTime: 15_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<FlowListItem[]> => {
      const { data, error } = await createClient().rpc('flow_list');
      fail(error);
      return (data ?? []) as FlowListItem[];
    },
  });
}

/** Publicações da conta, para escolher onde o comentário começa o fluxo. */
export function useInstagramPosts(accountId: string) {
  return useInfiniteQuery({
    queryKey: ['flows', 'posts', accountId],
    enabled: !!accountId,
    staleTime: 5 * 60_000,
    initialPageParam: '',
    queryFn: async ({ pageParam }): Promise<{ posts: InstagramPost[]; next: string | null }> => {
      const res = await fetch(`/api/instagram/posts?${new URLSearchParams({ accountId, ...(pageParam ? { cursor: pageParam } : {}) })}`);
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? 'Não foi possível carregar os posts agora.');
      return res.json();
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
}

/** Campanhas de mensagem da conta de anúncios, para escolher quais começam o fluxo. */
export function useAdCampaigns(platform?: string) {
  return useInfiniteQuery({
    queryKey: ['flows', 'ads', platform ?? ''],
    staleTime: 5 * 60_000,
    initialPageParam: 1,
    queryFn: ({ pageParam }) => apiFetch<{ campaigns: AdCampaign[]; next: number | null }>(`/api/ads/campaigns?${new URLSearchParams({ page: String(pageParam), ...(platform ? { platform } : {}) })}`),
    getNextPageParam: (last) => last.next ?? undefined,
  });
}

export async function loadFlowDraft(id: string): Promise<FlowDraft | null> {
  const { data, error } = await createClient().from('flows').select(DRAFT).eq('id', id).maybeSingle();
  fail(error);
  return data as FlowDraft | null;
}

/** O fluxo aberto no editor. Não recarrega sozinho: quem manda no desenho é a tela. */
export function useFlowDraft(id: string, enabled = true) {
  return useQuery({
    queryKey: keys.one(id),
    enabled,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: () => loadFlowDraft(id),
  });
}

export function useFlowStats(id: string | null, since: string | null = null) {
  return useQuery({
    queryKey: keys.stats(id ?? '', since),
    enabled: !!id,
    staleTime: 30_000,
    queryFn: async (): Promise<FlowStats> => {
      const { data, error } = await createClient().rpc('flow_stats', { p_id: id, p_since: since });
      fail(error);
      return data as FlowStats;
    },
  });
}

/** Os números do painel de Resultados. */
export function useFlowResults(id: string | null, since: string | null) {
  return useQuery({
    queryKey: [...keys.results(id ?? ''), since],
    enabled: !!id,
    staleTime: 30_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<FlowResults> => {
      const load = async (g: string | null) => {
        const { data, error } = await createClient().rpc('flow_results', { p_id: id, p_since: since, p_goal: g });
        fail(error);
        return data as FlowResults;
      };
      const first = await load(null);
      // A última etapa só se sabe depois de ler o fluxo; é ela que compara os anúncios.
      const last = stepsOf(first).at(-1) ?? null;
      return last && first.entered ? load(last) : first;
    },
  });
}

/** Etapas do funil deste fluxo. Lista vazia volta para as automáticas. */
export function useSaveResultSteps(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (steps: string[]) => {
      const table = createClient().from('flow_result_steps');
      const { error } = steps.length ? await table.upsert({ flow_id: id, node_ids: steps, updated_at: new Date().toISOString() }) : await table.delete().eq('flow_id', id);
      fail(error);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.results(id) }),
    onError: () => toast.error('Não foi possível salvar as etapas'),
  });
}

/** Salva o rascunho e devolve a nova revisão. Lança SaveConflict se o fluxo mudou em outra janela. */
export async function saveFlowDraft(draft: Pick<FlowDraft, 'id' | 'name' | 'nodes' | 'edges' | 'updated_at'>): Promise<string> {
  const { data, error } = await createClient()
    .from('flows')
    .update({ name: draft.name, nodes: draft.nodes, edges: draft.edges })
    .eq('id', draft.id)
    .eq('updated_at', draft.updated_at)
    .select('updated_at')
    .maybeSingle();
  fail(error);
  if (!data) throw new SaveConflict('Este fluxo mudou em outra janela.');
  return (data as { updated_at: string }).updated_at;
}

export async function loadLiveVersion(id: string, version: number): Promise<{ name: string; nodes: FlowNode[]; edges: FlowEdge[] } | null> {
  const { data, error } = await createClient().from('flow_versions').select('name, nodes, edges').eq('flow_id', id).eq('version', version).maybeSingle();
  fail(error);
  return data as { name: string; nodes: FlowNode[]; edges: FlowEdge[] } | null;
}

export function useFlowActions() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.list });
  const onError = (err: unknown) => toast.error(message(err, 'Não foi possível salvar o fluxo'));

  const create = useMutation({
    mutationFn: async (v: { name: string; nodes: FlowNode[]; edges: FlowEdge[] }): Promise<string> => {
      const { data, error } = await createClient().from('flows').insert(v).select('id').single();
      fail(error);
      return (data as { id: string }).id;
    },
    onSuccess: refresh,
    onError,
  });
  const duplicate = useMutation({
    mutationFn: async (id: string): Promise<string> => {
      const db = createClient();
      const { data, error } = await db.from('flows').select('name, nodes, edges').eq('id', id).single();
      fail(error);
      const from = data as { name: string; nodes: FlowNode[]; edges: FlowEdge[] };
      const copy = await db.from('flows').insert({ ...from, name: `${from.name.slice(0, 112)} (cópia)` }).select('id').single();
      fail(copy.error);
      return (copy.data as { id: string }).id;
    },
    onSuccess: refresh,
    onError,
  });
  const publish = useMutation({
    mutationFn: async (v: { id: string; updated_at: string }): Promise<number> => {
      const { data, error } = await createClient().rpc('flow_publish', { p_id: v.id, p_expected: v.updated_at });
      fail(error);
      return data as number;
    },
    onSuccess: refresh,
    onError,
  });
  const unpublish = useMutation({
    mutationFn: async (id: string): Promise<number> => {
      const { data, error } = await createClient().rpc('flow_unpublish', { p_id: id });
      fail(error);
      return data as number;
    },
    onSuccess: refresh,
    onError,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await createClient().from('flows').delete().eq('id', id).select('id');
      fail(error);
      if (!data?.length) throw new Error('Tire o fluxo do ar antes de excluir.');
    },
    onSuccess: refresh,
    onError,
  });
  return { create, duplicate, publish, unpublish, remove };
}

/** Nomes e listas que a tela e a conferência usam: funis, etiquetas, contas e outros fluxos. */
export function useFlowContext() {
  const stages = useStages();
  const pipelines = usePipelines();
  const tags = useTags();
  const list = useFlowList();
  const { accounts, isLoading: loadingAccounts } = useAccounts();
  const { templates } = useTemplates();
  return useMemo(() => {
    const flows = list.data ?? [];
    const parts = { pipelines: pipelines.data ?? [], stages: stages.data ?? [], tags: tags.data ?? [], flows, accounts, templates, loadingAccounts };
    return { ready: !!stages.data && !!tags.data && !!list.data, pipelines: parts.pipelines, tags: parts.tags, flows, ...flowContextOf(parts) };
  }, [stages.data, pipelines.data, tags.data, list.data, accounts, loadingAccounts, templates]);
}
export type FlowContext = ReturnType<typeof useFlowContext>;

/** Fluxos no ar que a equipe pode iniciar nesta conversa. Só carrega quando a janela abre. */
export function useStartFlow(accountId: string, conversationId: string, open: boolean) {
  const queryClient = useQueryClient();
  const path = `/api/conversations/${encodeURIComponent(conversationId)}/flow`;
  const flows = useQuery({
    queryKey: ['flows', 'startable', accountId],
    enabled: open,
    staleTime: 30_000,
    queryFn: () => apiFetch<{ flows: { id: string; name: string }[] }>(`${path}?${new URLSearchParams({ accountId })}`).then((r) => r.flows),
  });
  const start = useMutation({
    mutationFn: (flowId: string) =>
      apiFetch<{ status: 'started' | 'queued' }>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId, flowId }) }),
    onSuccess: (r) => toast.success(r.status === 'queued' ? 'Fluxo iniciado. A mensagem sai em instantes.' : 'Fluxo iniciado. O robô assumiu a conversa.'),
    onError: (err) => toast.error(message(err, 'Não foi possível iniciar o fluxo')),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.robot(accountId, conversationId) }),
  });
  return { flows, start };
}

/** O robô está quieto nesta conversa porque alguém da equipe respondeu? */
export function useRobotPause(accountId?: string, conversationId?: string) {
  const queryClient = useQueryClient();
  const key = keys.robot(accountId, conversationId);
  const paused = useQuery({
    queryKey: key,
    enabled: !!accountId && !!conversationId,
    staleTime: 20_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<string | null> => {
      const { data, error } = await createClient().rpc('flow_robot_paused', { p_account: accountId, p_conversation: conversationId });
      fail(error);
      return (data as string | null) ?? null;
    },
  });
  const resume = useMutation({
    mutationFn: () =>
      apiFetch<{ agent: string; followUp?: boolean }>(`/api/conversations/${encodeURIComponent(conversationId!)}/robot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId }) }),
    onSuccess: ({ agent, followUp }) => {
      queryClient.setQueryData(key, null);
      if (agent === 'answering') toast.success('Conversa devolvida. O agente responde em instantes.');
      else if (agent === 'waiting') toast.success(`Conversa devolvida. O agente continua quando a pessoa escrever.${followUp ? ' Se ela não responder, o follow-up sai no prazo do fluxo.' : ''}`);
      else if (agent === 'closed') toast.warning('O Agente de IA está desligado ou no limite do mês. Ele não vai responder esta pessoa.');
    },
    onError: (err) => toast.error(message(err, 'Não foi possível devolver a conversa ao robô')),
  });
  return { pausedUntil: paused.data ?? null, resume };
}
