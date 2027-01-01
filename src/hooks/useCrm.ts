'use client';

import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api-client';
import { canSend, seesAllLeads } from '@/lib/crm-access';
import type { LeadHistory } from '@/lib/lead-history';
import type { MetricsData } from '@/lib/crm-metrics';
import type {
  Lead,
  LeadEvent,
  LeadNote,
  LeadTag,
  Pipeline,
  PipelineStage,
  StageKind,
  Tag,
  TeamInvite,
  TeamMember,
} from '@/lib/crm-types';
import type { AutomationOrigin, LeadAutomation } from '@/lib/automations';
import type { DateType } from '@/lib/date-types';
import type { Goal, GoalKind, GoalProgressData } from '@/lib/goals';
import { instagramLeadRow } from '@/lib/instagram-lead';
import type { LeadConversationLink } from '@/lib/lead-conversations';
import { LeadSnapshot } from '@/lib/lead-snapshot';
import { LeadSyncRunner } from '@/lib/lead-sync-runner';
import { phoneKey } from '@/lib/meta-capi';
import { createClient } from '@/lib/supabase/client';
import type { Conversation } from '@/lib/types';

export const SYNC_INTERVAL_MS = 45_000;
const LEADS_REFRESH_MS = 20_000;

export const crmKeys = {
  stages: ['crm', 'stages'] as const,
  pipelines: ['crm', 'pipelines'] as const,
  leads: ['crm', 'leads'] as const,
  leadConversations: ['crm', 'lead-conversations'] as const,
  team: ['crm', 'team'] as const,
  invites: ['crm', 'invites'] as const,
  me: ['crm', 'me'] as const,
  tags: ['crm', 'tags'] as const,
  dateTypes: ['crm', 'date-types'] as const,
  leadTags: ['crm', 'lead-tags'] as const,
  metrics: (from: string, to: string, bucket: string, pipeline: string | null) =>
    ['crm', 'metrics', from, to, bucket, pipeline] as const,
  automations: ['crm', 'automations'] as const,
  goals: (month: string) => ['crm', 'goals', month] as const,
  goalProgress: (from: string, to: string) => ['crm', 'goal-progress', from, to] as const,
  notes: (leadId: string) => ['crm', 'notes', leadId] as const,
  events: (leadId: string) => ['crm', 'events', leadId] as const,
  history: (leadId: string) => ['crm', 'history', leadId] as const,
};

function fail(error: { message: string } | null): asserts error is null {
  if (error) throw new Error(error.message);
}

async function loadStages(): Promise<PipelineStage[]> {
  const { data, error } = await createClient().from('pipeline_stages').select('*').order('position');
  fail(error);
  return (data ?? []) as PipelineStage[];
}

export function useStages() {
  return useQuery({
    queryKey: crmKeys.stages,
    staleTime: 5 * 60_000,
    queryFn: loadStages,
  });
}

export function usePipelines() {
  return useQuery({
    queryKey: crmKeys.pipelines,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Pipeline[]> => {
      const { data, error } = await createClient().from('pipelines').select('*').order('position');
      fail(error);
      return (data ?? []) as Pipeline[];
    },
  });
}

const PAGE = 1000;
const asLeads = (data: unknown): Lead[] =>
  ((data ?? []) as Lead[]).map((l) => ({ ...l, deal_value: l.deal_value === null ? null : Number(l.deal_value) }));

/** Uma lista guardada por aba: baixa inteira uma vez e depois só o que mudou. */
const snapshots = new WeakMap<QueryClient, LeadSnapshot>();
function leadSnapshot(client: QueryClient): LeadSnapshot {
  const have = snapshots.get(client);
  if (have) return have;
  const made = new LeadSnapshot({
    async full() {
      const all: Lead[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await createClient()
          .from('leads')
          .select('*')
          .order('last_message_at', { ascending: false, nullsFirst: false })
          .range(from, from + PAGE - 1);
        fail(error);
        all.push(...asLeads(data));
        if (!data || data.length < PAGE) return all;
      }
    },
    async since(iso) {
      const { data, error } = await createClient().from('leads').select('*').gte('updated_at', iso).limit(PAGE);
      fail(error);
      return (data?.length ?? 0) < PAGE ? asLeads(data) : null;
    },
    async total() {
      const { count, error } = await createClient().from('leads').select('id', { count: 'exact', head: true });
      fail(error);
      return count ?? 0;
    },
  });
  snapshots.set(client, made);
  return made;
}

export function useLeads() {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: crmKeys.leads,
    refetchInterval: LEADS_REFRESH_MS,
    queryFn: () => leadSnapshot(queryClient).load(),
  });
}

/** As outras conversas de cada pessoa: o Direct e o WhatsApp, e as que estão no outro negócio dela. */
export function useLeadConversations() {
  return useQuery({
    queryKey: crmKeys.leadConversations,
    refetchInterval: 60_000,
    queryFn: async (): Promise<LeadConversationLink[]> => {
      const { data, error } = await createClient().rpc('lead_links');
      fail(error);
      return (data ?? []) as LeadConversationLink[];
    },
  });
}

/** Signed-in team member (role, approval) and the approved team, for owner pickers. */
export function useTeam() {
  return useQuery({
    queryKey: crmKeys.team,
    staleTime: 60_000,
    queryFn: async (): Promise<TeamMember[]> => {
      const { data, error } = await createClient()
        .from('team_members')
        .select('*')
        .order('created_at');
      fail(error);
      return (data ?? []) as TeamMember[];
    },
  });
}

export function useMe() {
  return useQuery({
    queryKey: crmKeys.me,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const supabase = createClient();
      const { data: userData } = await supabase.auth.getUser();
      const user = userData.user;
      if (!user) return null;
      const { data, error } = await supabase
        .from('team_members')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();
      fail(error);
      return (data as TeamMember | null) ?? null;
    },
  });
}

export interface SyncResult {
  created: number;
  /** Conversas que se encaixaram em um card que veio só do formulário. */
  merged?: number;
  /** Formulários da Meta lidos nesta rodada. */
  forms?: { created: number; linked: number };
  updated: number;
  total: number;
  measured: number;
  pending: number;
}

/** One sync at a time for the whole tab: callers that arrive while it runs share the same request. */
const leadSync = new LeadSyncRunner<SyncResult>((scope) =>
  apiFetch<SyncResult>(`/api/leads/sync${scope === 'recent' ? '?scope=recent' : ''}`, { method: 'POST' }),
);

/** Pulls new WhatsApp conversations from Zernio into the leads table (manual trigger). */
export function useLeadSync() {
  const queryClient = useQueryClient();
  const [syncing, setSyncing] = useState(false);

  const sync = useCallback(
    async (opts?: { silent?: boolean }) => {
      setSyncing(true);
      try {
        const result = await leadSync.run({ full: !opts?.silent });
        await queryClient.invalidateQueries({ queryKey: crmKeys.leads });
        if (result.measured > 0) {
          await queryClient.invalidateQueries({ queryKey: ['crm', 'metrics'] });
        }
        if (!opts?.silent) {
          const added = result.created + (result.forms?.created ?? 0);
          toast.success(added > 0 ? `${added} novo(s) lead(s)` : 'Leads atualizados');
        }
      } catch (err) {
        if (!opts?.silent) {
          toast.error(err instanceof Error ? err.message : 'Falha ao sincronizar');
        }
      } finally {
        setSyncing(false);
      }
    },
    [queryClient],
  );

  return { sync, syncing };
}

/**
 * Leva uma conversa do Direct do Instagram para o pipeline, na etapa "Novo lead".
 * O Instagram não cria lead sozinho: quem decide é a pessoa, conversa por conversa.
 */
export function useSendToPipeline() {
  const queryClient = useQueryClient();
  const stages = useStages();
  const me = useMe();
  return useMutation({
    mutationFn: async (conv: Conversation) => {
      if (me.data && !canSend(me.data)) throw new Error('Você não tem permissão para criar leads.');
      const list: PipelineStage[] = stages.data ?? (await loadStages());
      const stage = list.find((s) => s.slug === 'novo-lead') ?? list.find((s) => s.kind === 'open');
      if (!stage) throw new Error('Etapa "Novo lead" não encontrada.');
      // Quem só vê os próprios leads precisa ser o responsável, senão o lead some da tela dele.
      const ownerId = me.data && !seesAllLeads(me.data) ? me.data.user_id : null;
      const row = instagramLeadRow(conv, { stageId: stage.id, ownerId });
      const { error } = await createClient()
        .from('leads')
        .upsert(row, { onConflict: 'account_id,conversation_id', ignoreDuplicates: true });
      fail(error);
    },
    onSuccess: () => {
      toast.success('Lead criado no pipeline');
      void queryClient.invalidateQueries({ queryKey: crmKeys.leads });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Não foi possível criar o lead');
    },
  });
}

export type LeadPatch = Partial<
  Pick<
    Lead,
    | 'stage_id'
    | 'owner_id'
    | 'deal_value'
    | 'closed_reason'
    | 'call_at'
    | 'date_type_id'
    | 'next_action'
    | 'next_action_at'
    | 'team_called_at'
  >
>;

export function useUpdateLead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: LeadPatch }) => {
      const { error } = await createClient().from('leads').update(patch).eq('id', id);
      fail(error);
    },
    onMutate: async ({ id, patch }) => {
      await queryClient.cancelQueries({ queryKey: crmKeys.leads });
      const previous = queryClient.getQueryData<Lead[]>(crmKeys.leads);
      queryClient.setQueryData<Lead[]>(crmKeys.leads, (old) =>
        old?.map((l) =>
          l.id === id
            ? {
                ...l,
                ...patch,
                ...(patch.stage_id && patch.stage_id !== l.stage_id
                  ? { stage_changed_at: new Date().toISOString() }
                  : {}),
              }
            : l,
        ),
      );
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(crmKeys.leads, ctx.previous);
      toast.error(err instanceof Error ? err.message : 'Não foi possível salvar');
    },
    onSettled: (_d, _e, vars) => {
      void queryClient.invalidateQueries({ queryKey: crmKeys.leads });
      void queryClient.invalidateQueries({ queryKey: crmKeys.events(vars.id) });
    },
  });
}

export function useLeadNotes(leadId: string) {
  return useQuery({
    queryKey: crmKeys.notes(leadId),
    queryFn: async (): Promise<LeadNote[]> => {
      const { data, error } = await createClient()
        .from('lead_notes')
        .select('*')
        .eq('lead_id', leadId)
        .order('created_at', { ascending: false });
      fail(error);
      return (data ?? []) as LeadNote[];
    },
  });
}

export function useAddNote(leadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: string) => {
      const supabase = createClient();
      const { data: userData } = await supabase.auth.getUser();
      if (!userData.user) throw new Error('Sessão expirada. Entre de novo.');
      const { error } = await supabase
        .from('lead_notes')
        .insert({ lead_id: leadId, author_id: userData.user.id, body: body.trim() });
      fail(error);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: crmKeys.notes(leadId) }),
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível salvar a nota'),
  });
}

export function useDeleteNote(leadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await createClient().from('lead_notes').delete().eq('id', id);
      fail(error);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: crmKeys.notes(leadId) }),
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível apagar'),
  });
}

export function useLeadEvents(leadId: string) {
  return useQuery({
    queryKey: crmKeys.events(leadId),
    queryFn: async (): Promise<LeadEvent[]> => {
      const { data, error } = await createClient()
        .from('lead_events')
        .select('*')
        .eq('lead_id', leadId)
        .order('created_at', { ascending: false })
        .limit(50);
      fail(error);
      return ((data ?? []) as LeadEvent[]).map((e) => ({
        ...e,
        value: e.value === null || e.value === undefined ? null : Number(e.value),
      }));
    },
  });
}

/** O que aconteceu nas conversas do card e com quem ele está agora. Só no Pipeline. */
export function useLeadHistory(leadId: string, enabled: boolean) {
  return useQuery({
    queryKey: crmKeys.history(leadId),
    enabled,
    refetchInterval: 60_000,
    queryFn: async (): Promise<LeadHistory> => {
      const { data, error } = await createClient().rpc('lead_history', { p_lead: leadId });
      fail(error);
      return (data as LeadHistory | null) ?? { paused: false, optedOut: false, session: null, items: [] };
    },
  });
}

export function useUpdateMember() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      userId,
      patch,
    }: {
      userId: string;
      patch: Partial<
        Pick<
          TeamMember,
          | 'approved'
          | 'role'
          | 'full_name'
          | 'job_title'
          | 'only_own_leads'
          | 'can_send_messages'
          | 'can_move_leads'
          | 'can_view_results'
          | 'can_see_whatsapp'
          | 'can_see_instagram'
        >
      >;
    }) => {
      const { error } = await createClient().from('team_members').update(patch).eq('user_id', userId);
      fail(error);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: crmKeys.team }),
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível salvar'),
  });
}

/** All Resultados numbers for a period, computed by the `crm_metrics` SQL function. */
/** `pipelineId` só vale quando há mais de um pipeline; com um só, o banco já usa o padrão. */
export function useMetrics(range: { from: string; to: string; bucket: string }, pipelineId: string | null = null) {
  return useQuery({
    queryKey: crmKeys.metrics(range.from, range.to, range.bucket, pipelineId),
    refetchInterval: 60_000,
    queryFn: async (): Promise<MetricsData> => {
      const { data, error } = await createClient().rpc('crm_metrics', {
        p_from: range.from,
        p_to: range.to,
        p_bucket: range.bucket,
        ...(pipelineId ? { p_pipeline: pipelineId } : {}),
      });
      fail(error);
      return data as MetricsData;
    },
  });
}

/** Funnel configuration (admins only; the database enforces it). */
export function useStageAdmin() {
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: crmKeys.stages }),
      queryClient.invalidateQueries({ queryKey: crmKeys.leads }),
      queryClient.invalidateQueries({ queryKey: ['crm', 'metrics'] }),
    ]);
  const onError = (err: unknown) => {
    const code = (err as { code?: string }).code;
    toast.error(
      code === '23503'
        ? 'Essa etapa tem leads ou histórico e não pode ser excluída. Mova os leads para outra etapa.'
        : err instanceof Error
          ? err.message
          : 'Não foi possível salvar',
    );
  };
  const run = async (fn: () => PromiseLike<{ error: { message: string; code?: string } | null }>) => {
    const { error } = await fn();
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
  };

  const update = useMutation({
    mutationFn: (v: { id: string; patch: Partial<Pick<PipelineStage, 'name' | 'color' | 'kind' | 'needs_date'>> }) =>
      run(() => createClient().from('pipeline_stages').update(v.patch).eq('id', v.id)),
    onSuccess: refresh,
    onError,
  });
  const reorder = useMutation({
    mutationFn: (ids: string[]) => run(() => createClient().rpc('reorder_stages', { p_ids: ids })),
    onSuccess: refresh,
    onError,
  });
  const create = useMutation({
    mutationFn: (v: { name: string; color: string; kind: StageKind; pipelineId?: string }) =>
      run(() =>
        createClient().rpc('create_stage', {
          p_name: v.name,
          p_color: v.color,
          p_kind: v.kind,
          ...(v.pipelineId ? { p_pipeline: v.pipelineId } : {}),
        }),
      ),
    onSuccess: () => {
      toast.success('Etapa criada');
      return refresh();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => run(() => createClient().from('pipeline_stages').delete().eq('id', id)),
    onSuccess: () => {
      toast.success('Etapa excluída');
      return refresh();
    },
    onError,
  });
  return { update, reorder, create, remove };
}

/** Gerenciar os pipelines (só administrador; o banco confere). */
export function usePipelineAdmin() {
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: crmKeys.pipelines }),
      queryClient.invalidateQueries({ queryKey: crmKeys.stages }),
      queryClient.invalidateQueries({ queryKey: crmKeys.leads }),
      queryClient.invalidateQueries({ queryKey: ['crm', 'metrics'] }),
    ]);
  const onError = (err: unknown) => {
    const code = (err as { code?: string }).code;
    toast.error(
      code === '23505'
        ? 'Já existe um pipeline com esse nome.'
        : code === '23503'
          ? 'Esse pipeline tem leads ou histórico e não pode ser excluído. Mova os leads para outro pipeline.'
          : err instanceof Error
            ? err.message
            : 'Não foi possível salvar',
    );
  };
  const run = async (fn: () => PromiseLike<{ error: { message: string; code?: string } | null }>) => {
    const { error } = await fn();
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
  };

  const create = useMutation({
    mutationFn: (name: string) => run(() => createClient().rpc('create_pipeline', { p_name: name })),
    onSuccess: () => {
      toast.success('Pipeline criado');
      return refresh();
    },
    onError,
  });
  const rename = useMutation({
    mutationFn: (v: { id: string; name: string }) =>
      run(() => createClient().from('pipelines').update({ name: v.name }).eq('id', v.id)),
    onSuccess: refresh,
    onError,
  });
  const reorder = useMutation({
    mutationFn: async (ids: string[]) => {
      // Cada pipeline guarda a própria posição; regrava na ordem nova.
      for (const [i, id] of ids.entries()) {
        await run(() => createClient().from('pipelines').update({ position: i + 1 }).eq('id', id));
      }
    },
    onSuccess: refresh,
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => run(() => createClient().from('pipelines').delete().eq('id', id)),
    onSuccess: () => {
      toast.success('Pipeline excluído');
      return refresh();
    },
    onError,
  });
  return { create, rename, reorder, remove };
}

export const TAG_COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'];

export function useTags() {
  return useQuery({
    queryKey: crmKeys.tags,
    staleTime: 60_000,
    queryFn: async (): Promise<Tag[]> => {
      const { data, error } = await createClient().from('tags').select('*').order('name');
      fail(error);
      return (data ?? []) as Tag[];
    },
  });
}

export function useDateTypes() {
  return useQuery({
    queryKey: crmKeys.dateTypes,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<DateType[]> => {
      const { data, error } = await createClient()
        .from('lead_date_types')
        .select('id, name, date_only, position')
        .order('position')
        .order('created_at');
      fail(error);
      return (data ?? []) as DateType[];
    },
  });
}

/** Criar, renomear e apagar tipos de data (as regras do banco só deixam o administrador). */
export function useDateTypeActions() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: crmKeys.dateTypes });
  const onError = (err: unknown) => {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('violates foreign key')) {
      toast.error('Esse tipo está em uso por algum lead. Mude o tipo desses leads antes de apagar.');
    } else if (msg.includes('lead_date_types_name_ci_idx') || msg.includes('duplicate key')) {
      toast.error('Já existe um tipo com esse nome.');
    } else {
      toast.error(msg || 'Não foi possível salvar o tipo de data');
    }
  };

  const create = useMutation({
    mutationFn: async (v: { name: string; dateOnly: boolean; position: number }) => {
      const { error } = await createClient()
        .from('lead_date_types')
        .insert({ name: v.name.trim(), date_only: v.dateOnly, position: v.position });
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  const update = useMutation({
    mutationFn: async (v: { id: string; patch: Partial<Pick<DateType, 'name' | 'date_only'>> }) => {
      const { error } = await createClient().from('lead_date_types').update(v.patch).eq('id', v.id);
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await createClient().from('lead_date_types').delete().eq('id', id);
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  return { create, update, remove };
}

function useLeadTagRows() {
  return useQuery({
    queryKey: crmKeys.leadTags,
    staleTime: 30_000,
    queryFn: async (): Promise<LeadTag[]> => {
      const supabase = createClient();
      const all: LeadTag[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from('lead_tags').select('lead_id, tag_id').range(from, from + 999);
        fail(error);
        all.push(...((data ?? []) as LeadTag[]));
        if (!data || data.length < 1000) break;
      }
      return all;
    },
  });
}

/** Tags of every lead, keyed by lead id, in the tags' alphabetical order. */
export function useTagsByLead(): Map<string, Tag[]> {
  const tags = useTags();
  const rows = useLeadTagRows();
  return useMemo(() => {
    const byId = new Map((tags.data ?? []).map((t) => [t.id, t]));
    const map = new Map<string, Tag[]>();
    for (const row of rows.data ?? []) {
      const tag = byId.get(row.tag_id);
      if (!tag) continue;
      const list = map.get(row.lead_id) ?? [];
      list.push(tag);
      map.set(row.lead_id, list);
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return map;
  }, [tags.data, rows.data]);
}

/** How many leads carry each tag. */
export function useTagCounts(): Map<string, number> {
  const rows = useLeadTagRows();
  return useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rows.data ?? []) map.set(r.tag_id, (map.get(r.tag_id) ?? 0) + 1);
    return map;
  }, [rows.data]);
}

export function useTagActions() {
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: crmKeys.tags }),
      queryClient.invalidateQueries({ queryKey: crmKeys.leadTags }),
    ]);
  const onError = (err: unknown) =>
    toast.error(err instanceof Error ? err.message : 'Não foi possível salvar a etiqueta');

  const create = useMutation({
    mutationFn: async (v: { name: string; color?: string }): Promise<Tag> => {
      const supabase = createClient();
      const name = v.name.trim();
      const existing = queryClient.getQueryData<Tag[]>(crmKeys.tags) ?? [];
      const color = v.color ?? TAG_COLORS[existing.length % TAG_COLORS.length];
      const { data, error } = await supabase.from('tags').insert({ name, color }).select().single();
      if (error?.code === '23505') throw new Error(`A etiqueta "${name}" já existe.`);
      fail(error);
      return data as Tag;
    },
    onSuccess: refresh,
    onError,
  });
  const toggle = useMutation({
    mutationFn: async (v: { leadId: string; tagId: string; on: boolean }) => {
      const q = createClient().from('lead_tags');
      const { error } = v.on
        ? await q.upsert({ lead_id: v.leadId, tag_id: v.tagId }, { onConflict: 'lead_id,tag_id', ignoreDuplicates: true })
        : await q.delete().eq('lead_id', v.leadId).eq('tag_id', v.tagId);
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  const update = useMutation({
    mutationFn: async (v: { id: string; patch: Partial<Pick<Tag, 'name' | 'color'>> }) => {
      const { error } = await createClient().from('tags').update(v.patch).eq('id', v.id);
      if (error?.code === '23505') throw new Error('Já existe uma etiqueta com esse nome.');
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await createClient().from('tags').delete().eq('id', id);
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  return { create, toggle, update, remove };
}

/** Os ids vão na URL do pedido: em lotes de 100 para a lista grande não estourar o tamanho. */
async function inChunks(
  ids: string[],
  run: (chunk: string[]) => PromiseLike<{ error: { message: string } | null }>,
): Promise<{ error: { message: string } | null }> {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await run(ids.slice(i, i + 100));
    if (error) return { error };
  }
  return { error: null };
}

/** Telefone que a equipe pegou no Direct. Vale para os negócios da pessoa; o do WhatsApp vem da conversa e não muda. */
export function useSavePhone() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (v: { personId: string; phone: string | null }) => {
      const { data, error } = await createClient()
        .from('leads')
        .update({ phone: v.phone })
        .eq('person_id', v.personId)
        .eq('platform', 'instagram')
        .select('id');
      fail(error);
      if (!data?.length) throw new Error('Você não tem acesso a este lead.');
    },
    onSuccess: async (_d, v) => {
      await queryClient.invalidateQueries({ queryKey: crmKeys.leads });
      toast.success(v.phone ? 'Telefone salvo' : 'Telefone removido');
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível salvar o telefone'),
  });
}

/** Abre outro negócio para a pessoa deste lead, em um funil onde ela ainda não tem um aberto. Devolve o id. */
export function useNewDeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (v: { leadId: string; stageId: string }) => {
      const { data, error } = await createClient().rpc('person_new_deal', { p_lead: v.leadId, p_stage: v.stageId });
      fail(error);
      return data as string;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: crmKeys.leads }),
        queryClient.invalidateQueries({ queryKey: crmKeys.leadConversations }),
      ]);
      toast.success('Negócio aberto');
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível abrir o negócio'),
  });
}

/** Junta duas pessoas. No mesmo funil os dois cards viram um (fica `keepId`); em funis diferentes os dois continuam. */
export function useMergePeople() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (v: { keepId: string; otherId: string }) => {
      const { data, error } = await createClient().rpc('person_merge', { p_keep: v.keepId, p_other: v.otherId });
      fail(error);
      return data as 'merged' | 'linked';
    },
    onSuccess: async (result, v) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: crmKeys.leads }),
        queryClient.invalidateQueries({ queryKey: crmKeys.leadConversations }),
        queryClient.invalidateQueries({ queryKey: crmKeys.leadTags }),
        queryClient.invalidateQueries({ queryKey: crmKeys.notes(v.keepId) }),
      ]);
      toast.success(result === 'merged' ? 'Agora é um card só' : 'Agora são negócios da mesma pessoa');
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível juntar'),
  });
}

/** Ações em lote da lista de contatos: etiqueta e responsável de vários leads de uma vez. */
export function useBulkLeadActions() {
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: crmKeys.leads }),
      queryClient.invalidateQueries({ queryKey: crmKeys.leadTags }),
    ]);
  const onError = (err: unknown) =>
    toast.error(err instanceof Error ? err.message : 'Não foi possível aplicar em todos os contatos');

  const tag = useMutation({
    mutationFn: async (v: { leadIds: string[]; tagId: string; on: boolean }) => {
      const q = createClient().from('lead_tags');
      const { error } = v.on
        ? await q.upsert(
            v.leadIds.map((lead_id) => ({ lead_id, tag_id: v.tagId })),
            { onConflict: 'lead_id,tag_id', ignoreDuplicates: true },
          )
        : await inChunks(v.leadIds, (ids) => q.delete().in('lead_id', ids).eq('tag_id', v.tagId));
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  const owner = useMutation({
    mutationFn: async (v: { leadIds: string[]; ownerId: string | null }) => {
      const supabase = createClient();
      const { error } = await inChunks(v.leadIds, (ids) =>
        supabase.from('leads').update({ owner_id: v.ownerId }).in('id', ids),
      );
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  return { tag, owner };
}

/**
 * Exclui leads (só administrador: o banco recusa a quem não for). Antes de apagar, põe o telefone de cada um
 * na lista de bloqueio, senão a sincronização com a Zernio recriaria o card na próxima rodada.
 * Apagar também leva as notas, o histórico, as etiquetas e os envios à Meta do lead; não dá para desfazer.
 * Quem ainda fica com outro negócio não é bloqueado: a pessoa continua no CRM, e o banco passa a conversa para ele.
 */
export function useDeleteLeads() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (leads: Pick<Lead, 'id' | 'phone' | 'person_id'>[]) => {
      const supabase = createClient();
      const going = new Set(leads.map((l) => l.id));
      const staying = new Set(
        (queryClient.getQueryData<Lead[]>(crmKeys.leads) ?? []).filter((l) => !going.has(l.id)).map((l) => l.person_id),
      );
      const keys = [
        ...new Set(leads.filter((l) => !staying.has(l.person_id)).map((l) => phoneKey(l.phone)).filter((k): k is string => !!k)),
      ];
      if (keys.length > 0) {
        const { error } = await supabase
          .from('lead_blocklist')
          .upsert(
            keys.map((phone_key) => ({ phone_key, reason: 'Excluído pelo CRM' })),
            { onConflict: 'phone_key', ignoreDuplicates: true },
          );
        fail(error);
      }
      const { error } = await inChunks(
        leads.map((l) => l.id),
        (ids) => supabase.from('leads').delete().in('id', ids),
      );
      fail(error);
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: crmKeys.leads }),
        queryClient.invalidateQueries({ queryKey: crmKeys.leadTags }),
        queryClient.invalidateQueries({ queryKey: crmKeys.leadConversations }),
      ]),
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível excluir os contatos'),
  });
}

/** Convites ainda não usados (só administrador enxerga). */
export function useInvites() {
  return useQuery({
    queryKey: crmKeys.invites,
    queryFn: async (): Promise<TeamInvite[]> => {
      const { data, error } = await createClient().from('team_invites').select('*').order('created_at', { ascending: false });
      fail(error);
      return (data ?? []) as TeamInvite[];
    },
  });
}

export interface InviteInput {
  email: string;
  full_name: string;
  job_title: string;
  role: 'admin' | 'member';
  only_own_leads: boolean;
  can_send_messages: boolean;
  can_move_leads: boolean;
  can_view_results: boolean;
  can_see_whatsapp: boolean;
  can_see_instagram: boolean;
}

export interface CreateMemberInput extends Omit<InviteInput, 'email'> {
  email: string;
  password: string;
}

/** O admin cria o acesso: a conta nasce confirmada, com e-mail e senha definidos por ele. */
export function useCreateMember() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateMemberInput): Promise<void> => {
      const { error } = await createClient().rpc('team_create_member', {
        p_email: input.email,
        p_password: input.password,
        p_full_name: input.full_name,
        p_job_title: input.job_title,
        p_role: input.role,
        p_only_own_leads: input.only_own_leads,
        p_can_send_messages: input.can_send_messages,
        p_can_move_leads: input.can_move_leads,
        p_can_view_results: input.can_view_results,
        p_can_see_whatsapp: input.can_see_whatsapp,
        p_can_see_instagram: input.can_see_instagram,
      });
      fail(error);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: crmKeys.invites });
      void queryClient.invalidateQueries({ queryKey: crmKeys.team });
    },
  });
}

/** O admin define uma nova senha para alguém da equipe. */
export function useSetMemberPassword() {
  return useMutation({
    mutationFn: async ({ userId, password }: { userId: string; password: string }): Promise<void> => {
      const { error } = await createClient().rpc('team_set_password', { p_user: userId, p_password: password });
      fail(error);
    },
  });
}

/** Cadastra o convite. Devolve 'applied' se a pessoa já tinha conta confirmada e entrou na hora. */
export function useInviteMember() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: InviteInput): Promise<'invited' | 'applied'> => {
      const { data, error } = await createClient().rpc('team_invite', {
        p_email: input.email,
        p_full_name: input.full_name,
        p_job_title: input.job_title,
        p_role: input.role,
        p_only_own_leads: input.only_own_leads,
        p_can_send_messages: input.can_send_messages,
        p_can_move_leads: input.can_move_leads,
        p_can_view_results: input.can_view_results,
        p_can_see_whatsapp: input.can_see_whatsapp,
        p_can_see_instagram: input.can_see_instagram,
      });
      fail(error);
      return data === 'applied' ? 'applied' : 'invited';
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: crmKeys.invites });
      void queryClient.invalidateQueries({ queryKey: crmKeys.team });
    },
  });
}

export function useDeleteInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (email: string) => {
      const { error } = await createClient().from('team_invites').delete().eq('email', email);
      fail(error);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: crmKeys.invites }),
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível apagar'),
  });
}

/** Metas do mês (empresa e por pessoa). Quem vê só os próprios leads recebe só a dele. */
export function useGoals(month: string) {
  return useQuery({
    queryKey: crmKeys.goals(month),
    staleTime: 60_000,
    queryFn: async (): Promise<Goal[]> => {
      const { data, error } = await createClient().from('crm_goals').select('id, month, kind, owner_id, target, name, stage_id').eq('month', month);
      fail(error);
      return ((data ?? []) as Goal[]).map((g) => ({ ...g, target: Number(g.target) }));
    },
  });
}

/** O que já fechou no período e o que está em negociação, para comparar com a meta. */
export function useGoalProgress(range: { from: string; to: string }) {
  return useQuery({
    queryKey: crmKeys.goalProgress(range.from, range.to),
    refetchInterval: 60_000,
    queryFn: async (): Promise<GoalProgressData> => {
      const { data, error } = await createClient().rpc('crm_goal_progress', {
        p_from: range.from,
        p_to: range.to,
      });
      fail(error);
      return data as GoalProgressData;
    },
  });
}

/** Uma meta como a tela a grava. Sem `id` é meta nova. */
export interface GoalInput {
  id: string | null;
  kind: GoalKind;
  ownerId: string | null;
  stageId: string | null;
  name: string;
  target: number;
}

export interface GoalChanges {
  upsert: GoalInput[];
  remove: string[];
}

/** Cria, altera e apaga as metas do mês (só administrador; as regras do banco recusam os demais). */
export function useSaveGoals(month: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ upsert, remove }: GoalChanges): Promise<void> => {
      const supabase = createClient();
      if (remove.length > 0) {
        const { error } = await supabase.from('crm_goals').delete().in('id', remove);
        fail(error);
      }
      for (const g of upsert) {
        const row = {
          kind: g.kind,
          owner_id: g.ownerId,
          stage_id: g.stageId,
          name: g.name.trim(),
          target: g.target,
          updated_at: new Date().toISOString(),
        };
        const { error } = g.id
          ? await supabase.from('crm_goals').update(row).eq('id', g.id)
          : await supabase.from('crm_goals').insert({ ...row, month });
        if (error?.code === '23505') throw new Error('Já existe uma meta igual para essa pessoa, etapa e medida.');
        fail(error);
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: crmKeys.goals(month) }),
  });
}

/** Automações por origem (só administrador enxerga). */
export function useAutomations(enabled = true) {
  return useQuery({
    queryKey: crmKeys.automations,
    enabled,
    staleTime: 30_000,
    queryFn: async (): Promise<LeadAutomation[]> => {
      const { data, error } = await createClient()
        .from('lead_automations')
        .select('id, name, origin, form_id, tag_ids, owner_id, enabled, created_at')
        .order('created_at');
      fail(error);
      return (data ?? []) as LeadAutomation[];
    },
  });
}

export interface AutomationInput {
  id: string | null;
  name: string;
  origin: AutomationOrigin;
  formId: string | null;
  tagIds: string[];
  ownerId: string | null;
}

export function useAutomationActions() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: crmKeys.automations });
  const onError = (err: unknown) =>
    toast.error(err instanceof Error ? err.message : 'Não foi possível salvar a automação');

  const save = useMutation({
    mutationFn: async (v: AutomationInput) => {
      const row = {
        name: v.name.trim(),
        origin: v.origin,
        form_id: v.origin === 'form' ? v.formId : null,
        tag_ids: v.tagIds,
        owner_id: v.ownerId,
        updated_at: new Date().toISOString(),
      };
      const q = createClient().from('lead_automations');
      const { error } = v.id ? await q.update(row).eq('id', v.id) : await q.insert(row);
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  const setEnabled = useMutation({
    mutationFn: async (v: { id: string; enabled: boolean }) => {
      const { error } = await createClient()
        .from('lead_automations')
        .update({ enabled: v.enabled, updated_at: new Date().toISOString() })
        .eq('id', v.id);
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await createClient().from('lead_automations').delete().eq('id', id);
      fail(error);
    },
    onSuccess: refresh,
    onError,
  });
  /** Aplica a regra aos leads que já existem: etiquetas em todos os que casam, responsável só onde está vazio. */
  const applyExisting = useMutation({
    mutationFn: async (id: string): Promise<{ tags_added: number; owners_set: number }> => {
      const { data, error } = await createClient().rpc('automation_apply_existing', { p_rule: id });
      fail(error);
      return data as { tags_added: number; owners_set: number };
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: crmKeys.leadTags }),
        queryClient.invalidateQueries({ queryKey: crmKeys.leads }),
      ]),
    onError,
  });
  return { save, setEnabled, remove, applyExisting };
}
