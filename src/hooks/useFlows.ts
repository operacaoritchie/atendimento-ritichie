'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { crmKeys } from '@/hooks/useCrm';
import { apiFetch } from '@/lib/api-client';
import type { FlowCounts, FlowRoute, ZernflowFlow } from '@/lib/flow-routes-view';
import { createClient } from '@/lib/supabase/client';

export const flowKeys = {
  flows: ['crm', 'flows', 'list'] as const,
  routes: ['crm', 'flows', 'routes'] as const,
};

/** Fluxos do Zernflow (só administrador). `configured: false` quando as chaves do servidor ainda não existem. */
export function useFlows(enabled: boolean) {
  return useQuery({
    queryKey: flowKeys.flows,
    enabled,
    staleTime: 60_000,
    queryFn: () => apiFetch<{ configured: boolean; editorUrl?: string; flows: ZernflowFlow[] }>('/api/flows'),
  });
}

/** Destino e saúde de cada fluxo (só administrador). */
export function useFlowRoutes(enabled: boolean) {
  return useQuery({
    queryKey: flowKeys.routes,
    enabled,
    refetchInterval: 60_000,
    queryFn: async (): Promise<FlowRoute[]> => {
      const { data, error } = await createClient().rpc('flow_leads_overview');
      if (error) throw new Error('Não foi possível ler os destinos dos fluxos.');
      return (data ?? []) as FlowRoute[];
    },
  });
}

export interface FlowRouteInput {
  flowId: string;
  flowName: string;
  enabled: boolean;
  stageId: string | null;
  ownerId: string | null;
  tagIds: string[];
}

export function useFlowActions() {
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: crmKeys.leads });
    void queryClient.invalidateQueries({ queryKey: crmKeys.leadConversations });
    void queryClient.invalidateQueries({ queryKey: crmKeys.leadTags });
    return queryClient.invalidateQueries({ queryKey: flowKeys.routes });
  };

  const save = useMutation({
    mutationFn: async (v: FlowRouteInput): Promise<{ created: number; updated: number }> => {
      const { data, error } = await createClient().rpc('flow_route_save', {
        p_flow_id: v.flowId,
        p_flow_name: v.flowName,
        p_enabled: v.enabled,
        p_stage: v.stageId,
        p_owner: v.ownerId,
        p_tags: v.tagIds,
      });
      // As regras do banco (23514) já vêm escritas para quem usa.
      if (error) throw new Error(error.code === '23514' ? error.message : 'Não foi possível salvar o destino.');
      return data as { created: number; updated: number };
    },
    onSuccess: refresh,
  });

  /** Sem `commit` é só a prévia: nada é gravado. */
  const importPeople = useMutation({
    mutationFn: (v: { flowId: string; commit: boolean }) =>
      apiFetch<{ total: number; counts: FlowCounts }>('/api/flows/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(v),
      }),
    onSuccess: (_data, v) => (v.commit ? refresh() : undefined),
  });

  return { save, importPeople };
}
