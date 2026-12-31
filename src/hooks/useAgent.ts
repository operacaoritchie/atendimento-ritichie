'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createClient } from '@/lib/supabase/client';

/** Agente de IA: situação, números do modo teste e registro. O banco só responde ao administrador. */

const KEY = ['agent'] as const;

export interface AgentStatus {
  enabled: boolean;
  /** US$ por mês. */
  limit: number;
  /** Quando o limite desligou o agente. */
  stoppedAt: string | null;
  spent: number;
  replies: number;
}
export interface AgentNumber {
  id: string;
  phone: string;
  name: string | null;
}
export interface AgentLogRow {
  id: number;
  created_at: string;
  source: 'whatsapp' | 'test';
  action: string;
  reply: string | null;
  error: string | null;
  usd: number;
}

export const useAgentKey = () =>
  useQuery({
    queryKey: [...KEY, 'key'],
    queryFn: async () => {
      const res = await fetch('/api/flows/agent');
      if (!res.ok) throw new Error('Não foi possível conferir a chave.');
      return ((await res.json()) as { key: boolean }).key;
    },
  });

export const useAgentStatus = () =>
  useQuery({
    queryKey: [...KEY, 'status'],
    refetchInterval: 30_000,
    queryFn: async (): Promise<AgentStatus> => {
      const { data, error } = await createClient().rpc('agent_status');
      if (error || !data) throw new Error('Não foi possível ler a situação do agente.');
      const s = data as AgentStatus;
      return { ...s, limit: Number(s.limit), spent: Number(s.spent), replies: Number(s.replies) };
    },
  });

export const useAgentNumbers = () =>
  useQuery({
    queryKey: [...KEY, 'numbers'],
    queryFn: async (): Promise<AgentNumber[]> => {
      const { data, error } = await createClient().from('agent_numbers').select('id, phone, name').order('created_at');
      if (error) throw new Error('Não foi possível ler os números.');
      return data as AgentNumber[];
    },
  });

export const useAgentLog = () =>
  useQuery({
    queryKey: [...KEY, 'log'],
    refetchInterval: 30_000,
    queryFn: async (): Promise<AgentLogRow[]> => {
      const { data, error } = await createClient().from('agent_replies').select('id, created_at, source, action, reply, error, usd').order('created_at', { ascending: false }).limit(20);
      if (error) throw new Error('Não foi possível ler o registro.');
      return (data as AgentLogRow[]).map((r) => ({ ...r, usd: Number(r.usd) }));
    },
  });

function useAgentChange<T>(change: (value: T) => Promise<void>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: change, onSettled: () => void qc.invalidateQueries({ queryKey: KEY }) });
}

export const useSaveAgent = () =>
  useAgentChange(async (patch: { enabled?: boolean; monthly_limit_usd?: number }) => {
    const { data, error } = await createClient().from('agent_settings').update(patch).eq('id', true).select('id');
    if (error) throw new Error('Não foi possível salvar.');
    // A regra do banco não devolve erro para quem não é administrador: só não altera nada.
    if (!data?.length) throw new Error('Só o administrador muda o agente.');
  });

export const useAddAgentNumber = () =>
  useAgentChange(async ({ phone, name }: { phone: string; name: string }) => {
    const { error } = await createClient().rpc('agent_number_add', { p_phone: phone, p_name: name });
    if (error) throw new Error(error.code === '23514' ? error.message : 'Não foi possível autorizar o número.');
  });

export const useRemoveAgentNumber = () =>
  useAgentChange(async (id: string) => {
    const { error } = await createClient().from('agent_numbers').delete().eq('id', id);
    if (error) throw new Error('Não foi possível tirar o número.');
  });
