'use client';

import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAccounts } from '@/hooks/useAccounts';
import { usePipelines, useStages, useTags } from '@/hooks/useCrm';
import { SaveConflict } from '@/lib/flows/autosave';
import type { Names } from '@/lib/flows/blocks';
import type { FlowEdge, FlowNode } from '@/lib/flows/types';
import type { FlowKnown } from '@/lib/flows/validate';
import { createClient } from '@/lib/supabase/client';

export interface FlowListItem {
  id: string;
  name: string;
  live: boolean;
  dirty: boolean;
  updated_at: string;
  published_at: string | null;
  nodes: FlowNode[];
  started: number;
  leads: number;
  waiting: number;
}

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
  return useMemo(() => {
    const open = (stages.data ?? []).filter((s) => s.kind === 'open');
    const usable = accounts.filter((a) => a.platform === 'instagram' || a.platform === 'whatsapp');
    const flows = list.data ?? [];
    const pipelineName = (id: string) => (pipelines.data ?? []).find((p) => p.id === id)?.name ?? '';
    const names: Names = {
      stage: (id) => {
        const s = open.find((x) => x.id === id);
        return s && `${pipelineName(s.pipeline_id)} › ${s.name}`;
      },
      tag: (id) => (tags.data ?? []).find((t) => t.id === id)?.name,
      flow: (id) => flows.find((f) => f.id === id)?.name,
      account: (id) => {
        const a = usable.find((x) => x._id === id);
        if (!a) return loadingAccounts ? 'Carregando a conta…' : undefined;
        return accountLabel(a);
      },
    };
    const known: FlowKnown = {
      stageIds: new Set(open.map((s) => s.id)),
      tagIds: new Set((tags.data ?? []).map((t) => t.id)),
      liveFlows: flows.filter((f) => f.live),
      accounts: usable.map((a) => ({ id: a._id, platform: a.platform })),
    };
    return { ready: !!stages.data && !!tags.data && !!list.data, open, pipelines: pipelines.data ?? [], tags: tags.data ?? [], accounts: usable, flows, names, known };
  }, [stages.data, pipelines.data, tags.data, list.data, accounts, loadingAccounts]);
}
export type FlowContext = ReturnType<typeof useFlowContext>;

export const accountLabel = (a: { platform: string; username?: string; displayName?: string }): string =>
  a.platform === 'instagram' ? `Instagram · @${(a.username ?? a.displayName ?? '').replace(/^@/, '')}` : `WhatsApp · ${a.displayName || a.username || 'número oficial'}`;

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
    mutationFn: async () => {
      const { error } = await createClient().rpc('flow_robot_resume', { p_account: accountId, p_conversation: conversationId });
      fail(error);
    },
    onSuccess: () => queryClient.setQueryData(key, null),
    onError: (err) => toast.error(message(err, 'Não foi possível devolver a conversa ao robô')),
  });
  return { pausedUntil: paused.data ?? null, resume };
}
