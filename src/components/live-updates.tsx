'use client';

import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { crmKeys, SYNC_INTERVAL_MS, useLeadSync, useMe } from '@/hooks/useCrm';
import { useMetaSettings, useMetaSync } from '@/hooks/useMeta';
import { usageKey, useUsageSync } from '@/hooks/useUsage';
import { conversationsSignature } from '@/lib/live';
import { syncPush } from '@/lib/push-client';
import { createClient } from '@/lib/supabase/client';
import type { Conversation } from '@/lib/types';

const MIN_GAP_MS = 8_000;
/** Leitura do livro-caixa de mensagens (consumo): pouco depois de abrir e a cada 5 min. */
const USAGE_FIRST_MS = 6_000;
const USAGE_SYNC_MS = 5 * 60_000;
/** Integração com a Meta: ao abrir, a cada 5 min e logo depois de o time mexer nos leads. */
const META_FIRST_MS = 10_000;
const META_SYNC_MS = 5 * 60_000;
const META_MIN_GAP_MS = 20_000;
const TABLES = ['leads', 'lead_events', 'lead_notes', 'pipeline_stages', 'pipelines', 'tags', 'lead_tags'] as const;

/**
 * Keeps the whole app live for an approved user:
 * - database changes (the team moving leads, notes, stages) arrive instantly;
 * - new WhatsApp messages trigger a lead sync as soon as the inbox sees them;
 * - a light sync still runs every 30 s and when the tab comes back to the foreground.
 */
export function LiveUpdates() {
  const queryClient = useQueryClient();
  const { data: me } = useMe();
  const { sync } = useLeadSync();
  const enabled = !!me?.approved;
  const lastRun = useRef(0);
  const syncRef = useRef(sync);
  syncRef.current = sync;

  // Rate-limited sync entry point shared by every trigger below.
  const request = useRef(() => {
    const now = Date.now();
    if (now - lastRun.current < MIN_GAP_MS) return;
    lastRun.current = now;
    void syncRef.current({ silent: true });
  });

  useEffect(() => {
    if (!enabled) return;
    request.current();
    const id = setInterval(() => {
      if (!document.hidden) request.current();
    }, SYNC_INTERVAL_MS);
    const onVisible = () => {
      if (!document.hidden) request.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);

  // Notificações: aparelho já ligado confirma o registro no servidor a cada abertura (conserta cadastro perdido).
  useEffect(() => {
    if (enabled) void syncPush().catch(() => {});
  }, [enabled]);

  // Consumo de mensagens: lê da Zernio o que o CRM ainda não viu (recebidas, envios de fora).
  const { sync: syncUsage } = useUsageSync();
  const usageRef = useRef(syncUsage);
  usageRef.current = syncUsage;
  useEffect(() => {
    if (!enabled) return;
    const first = setTimeout(() => void usageRef.current({ silent: true }), USAGE_FIRST_MS);
    const id = setInterval(() => {
      if (!document.hidden) void usageRef.current({ silent: true });
    }, USAGE_SYNC_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [enabled]);

  // Meta (conversão de leads): só trabalha com a integração ligada em Integrações.
  const { data: metaSettings } = useMetaSettings(enabled);
  const { sync: syncMeta } = useMetaSync();
  const metaOn = enabled && metaSettings?.enabled === true;
  const metaRef = useRef(syncMeta);
  metaRef.current = syncMeta;
  const metaLast = useRef(0);
  const requestMeta = useRef((force = false) => {
    const now = Date.now();
    if (!force && now - metaLast.current < META_MIN_GAP_MS) return;
    metaLast.current = now;
    void metaRef.current({ silent: true });
  });
  const metaOnRef = useRef(metaOn);
  metaOnRef.current = metaOn;
  useEffect(() => {
    if (!metaOn) return;
    const first = setTimeout(() => requestMeta.current(true), META_FIRST_MS);
    const id = setInterval(() => {
      if (!document.hidden) requestMeta.current(true);
    }, META_SYNC_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [metaOn]);

  // The inbox list polls every 20 s: a change there means a message arrived.
  useEffect(() => {
    if (!enabled) return;
    let previous: string | undefined;
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (event.query.queryKey[0] !== 'conversations') return;
      const list = (event.query.state.data as { conversations?: Conversation[] } | undefined)
        ?.conversations;
      if (!list) return;
      const signature = conversationsSignature(list);
      if (previous !== undefined && signature !== previous) request.current();
      previous = signature;
    });
  }, [enabled, queryClient]);

  // Database changes pushed by Supabase Realtime (row access rules still apply).
  useEffect(() => {
    if (!enabled) return;
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: crmKeys.leads });
        void queryClient.invalidateQueries({ queryKey: crmKeys.leadConversations });
        void queryClient.invalidateQueries({ queryKey: crmKeys.stages });
        void queryClient.invalidateQueries({ queryKey: crmKeys.pipelines });
        void queryClient.invalidateQueries({ queryKey: ['crm', 'events'] });
        void queryClient.invalidateQueries({ queryKey: ['crm', 'history'] });
        void queryClient.invalidateQueries({ queryKey: ['crm', 'notes'] });
        void queryClient.invalidateQueries({ queryKey: crmKeys.tags });
        void queryClient.invalidateQueries({ queryKey: crmKeys.leadTags });
        void queryClient.invalidateQueries({ queryKey: ['crm', 'metrics'] });
        void queryClient.invalidateQueries({ queryKey: usageKey });
        if (metaOnRef.current) requestMeta.current();
      }, 300);
    };
    let channel = supabase.channel('crm-live');
    for (const table of TABLES) {
      channel = channel.on('postgres_changes', { event: '*', schema: 'public', table }, refresh);
    }
    channel.subscribe();
    return () => {
      clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [enabled, queryClient]);

  return null;
}
