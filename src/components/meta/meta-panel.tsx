'use client';

import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Disclosure } from '@/components/ui/disclosure';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe, useStages } from '@/hooks/useCrm';
import { useMetaActions, useMetaOverview, useMetaSettings, useMetaSync, type MetaOverview } from '@/hooks/useMeta';
import { formatDateTimePt } from '@/lib/crm-format';
import { CHANNEL_EVENTS, coverage, MIN_COVERAGE_PCT, type MetaChannel, type MetaEventName } from '@/lib/meta-capi';
import { cn } from '@/lib/utils';

const EVENT_LABEL: Record<MetaEventName, string> = {
  LeadSubmitted: 'Lead enviado',
  QualifiedLead: 'Lead qualificado',
  InitiateCheckout: 'Início de checkout',
  Purchase: 'Compra',
};

const CHANNEL_LABEL: Record<MetaChannel, string> = { lead_form: 'formulário', whatsapp: 'WhatsApp' };

function count(o: MetaOverview, event: MetaEventName, status: string, test: boolean, channel: MetaChannel): number {
  return o.events
    .filter((e) => e.event === event && e.status === status && e.test === test && e.channel === channel)
    .reduce((a, e) => a + e.n, 0);
}

function total(o: MetaOverview, status: string, channel: MetaChannel): number {
  return o.events.filter((e) => e.status === status && !e.test && e.channel === channel).reduce((a, e) => a + e.n, 0);
}

function Health({ o, showWhatsApp }: { o: MetaOverview; showWhatsApp: boolean }) {
  const cov = coverage(o.ad_leads, o.matched);
  const failed = total(o, 'failed', 'lead_form') + total(o, 'failed', 'whatsapp');
  const pending = total(o, 'pending', 'lead_form') + total(o, 'pending', 'whatsapp');
  const rows: { label: string; value: string; tone?: 'warn' | 'bad' | 'ok' }[] = [
    {
      label: 'Leads de anúncio com Lead ID (30 dias)',
      value: cov.pct === null ? 'Sem leads de anúncio ainda' : `${o.matched} de ${o.ad_leads} (${cov.pct}%)`,
      tone: cov.level === 'ok' ? 'ok' : cov.level === 'low' ? 'warn' : undefined,
    },
    ...(showWhatsApp
      ? [
          {
            label: 'Leads com clique de anúncio de WhatsApp (30 dias)',
            value: o.ad_leads <= 0 ? 'Sem leads de anúncio ainda' : `${o.ctwa} de ${o.ad_leads}`,
          },
        ]
      : []),
    ...(['QualifiedLead', 'Purchase'] as const).map((e) => ({
      label: `${EVENT_LABEL[e]} enviados (formulário)`,
      value: String(count(o, e, 'sent', false, 'lead_form')),
    })),
    ...(showWhatsApp
      ? (['LeadSubmitted', 'QualifiedLead', 'InitiateCheckout', 'Purchase'] as const).map((e) => ({
          label: `${EVENT_LABEL[e]} enviados (WhatsApp)`,
          value: String(count(o, e, 'sent', false, 'whatsapp')),
        }))
      : []),
    ...(showWhatsApp && total(o, 'skipped', 'whatsapp') > 0
      ? [{ label: 'WhatsApp sem clique de anúncio (ignorados)', value: String(total(o, 'skipped', 'whatsapp')) }]
      : []),
    { label: 'Na fila', value: String(pending) },
    { label: 'Com erro', value: String(failed), tone: failed > 0 ? ('bad' as const) : undefined },
    { label: 'Último envio', value: o.last_sent_at ? formatDateTimePt(o.last_sent_at) : 'Nenhum ainda' },
  ];
  return (
    <div>
      <dl className="divide-y divide-[var(--chat-border)] rounded-lg border border-[var(--chat-border)] text-sm">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted-foreground">{r.label}</dt>
            <dd
              className={cn(
                'text-right font-medium tabular-nums',
                r.tone === 'ok' && 'text-emerald-600 dark:text-emerald-400',
                r.tone === 'warn' && 'text-amber-600 dark:text-amber-400',
                r.tone === 'bad' && 'text-red-600 dark:text-red-400',
              )}
            >
              {r.value}
            </dd>
          </div>
        ))}
      </dl>
      {cov.level === 'low' && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
          A Meta pede o Lead ID em pelo menos {MIN_COVERAGE_PCT}% dos leads. Abaixo disso a otimização por qualidade de lead pode
          não funcionar. Só entram leads cujo telefone aparece no formulário do anúncio.
        </p>
      )}
      {o.purchases_without_value > 0 && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
          {o.purchases_without_value} compra(s) foram enviadas sem valor. Preencha o valor ao mover o lead para a etapa de compra.
        </p>
      )}
      {o.recent_errors.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs text-red-700 dark:text-red-400">
          {o.recent_errors.map((e, i) => (
            <li key={i}>
              {EVENT_LABEL[e.event]} ({CHANNEL_LABEL[e.channel]}
              {e.test ? ', teste' : ''}): {e.error ?? 'erro sem detalhe'}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Integrações: envio das etapas do funil para a Meta (Conversions API para CRM), pela Zernio. */
export function MetaPanel() {
  const { data: me } = useMe();
  const isAdmin = me?.role === 'admin';
  const settings = useMetaSettings();
  const { data: stages = [] } = useStages();
  const overview = useMetaOverview(!!settings.data);
  const { saveSettings, setStageEvent, retryFailed } = useMetaActions();
  const { sync, syncing } = useMetaSync();
  const s = settings.data;

  const [testCode, setTestCode] = useState('');
  const [source, setSource] = useState('');
  const [waTestCode, setWaTestCode] = useState('');
  useEffect(() => {
    if (s) {
      setTestCode(s.test_code ?? '');
      setSource(s.lead_event_source);
      setWaTestCode(s.whatsapp_test_code ?? '');
    }
  }, [s]);

  const run = (p: Promise<unknown>, ok: string) =>
    p.then(
      () => toast.success(ok),
      (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível salvar'),
    );

  if (settings.isLoading || !s) {
    return (
      <section className="mt-8">
        <h2 className="text-sm font-semibold">Meta: conversão de leads</h2>
        <Skeleton className="mt-3 h-40 w-full rounded-xl" />
      </section>
    );
  }

  const testing = Boolean(s.test_code);
  const status = !s.enabled
    ? { text: 'Desligado', cls: 'bg-muted text-muted-foreground' }
    : testing
      ? { text: 'Ligado em modo de teste', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400' }
      : { text: 'Ligado: enviando de verdade', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' };

  const waOn = Boolean(s.whatsapp_enabled);
  const waTesting = Boolean(s.whatsapp_test_code);
  const waStatus = !waOn
    ? { text: 'WhatsApp desligado', cls: 'bg-muted text-muted-foreground' }
    : waTesting
      ? { text: 'WhatsApp em modo de teste', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400' }
      : { text: 'WhatsApp enviando de verdade', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' };

  const openStages = stages.filter((st) => st.kind !== 'lost');
  /** Eventos que deram erro de verdade (os de teste não contam); aparece na etiqueta mesmo com o bloco fechado. */
  const failedEvents = overview.data ? total(overview.data, 'failed', 'lead_form') + total(overview.data, 'failed', 'whatsapp') : 0;

  return (
    <section className="mt-8" id="meta">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Meta: conversão de leads</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Quando um lead muda de etapa, o CRM avisa a Meta (pela Zernio) para o anúncio aprender quais leads viram cliente.
          </p>
        </div>
        <div className="flex flex-none flex-col items-end gap-1">
          <span className={cn('rounded-full px-2.5 py-1 text-xs font-medium', status.cls)}>{status.text}</span>
          <span className={cn('rounded-full px-2.5 py-1 text-xs font-medium', waStatus.cls)}>{waStatus.text}</span>
        </div>
      </div>

      <div className="mt-3 space-y-4 rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4">
        {isAdmin ? (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={s.enabled}
              disabled={saveSettings.isPending}
              onChange={(e) =>
                void run(
                  saveSettings.mutateAsync({ enabled: e.target.checked }),
                  e.target.checked ? 'Integração ligada' : 'Integração desligada',
                )
              }
            />
            <span>
              Enviar as etapas do funil para a Meta
              <span className="block text-xs text-muted-foreground">
                Comece com um código de teste: os eventos vão só para a aba “Eventos de teste” da Meta e não contam.
              </span>
            </span>
          </label>
        ) : (
          <p className="text-xs text-muted-foreground">Só o administrador liga ou muda esta integração.</p>
        )}

        {isAdmin && (
          <div className="space-y-3 rounded-lg border border-[var(--chat-border)] p-3">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-primary"
                checked={waOn}
                disabled={saveSettings.isPending}
                onChange={(e) =>
                  void run(
                    saveSettings.mutateAsync({ whatsapp_enabled: e.target.checked }),
                    e.target.checked ? 'Envio pelo WhatsApp ligado' : 'Envio pelo WhatsApp desligado',
                  )
                }
              />
              <span>
                Enviar também pela conversa do WhatsApp (clique no anúncio)
                <span className="block text-xs text-muted-foreground">
                  Vale para quem chegou por anúncio e tem o clique registrado pela Zernio. O agendamento vai como “Lead
                  qualificado”, porque a Meta não aceita “Schedule” nesse caminho.
                  {s.whatsapp_dataset_id ? ` Conjunto de dados: ${s.whatsapp_dataset_id}.` : ''}
                </span>
              </span>
            </label>
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-[14rem] flex-1 space-y-1 text-xs text-muted-foreground">
                Código de teste do conjunto de dados do WhatsApp (vazio = envia de verdade)
                <Input
                  value={waTestCode}
                  onChange={(e) => setWaTestCode(e.target.value)}
                  placeholder="Ex.: TEST12345"
                  maxLength={40}
                />
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={saveSettings.isPending || waTestCode.trim() === (s.whatsapp_test_code ?? '')}
                onClick={() => void run(saveSettings.mutateAsync({ whatsapp_test_code: waTestCode.trim() || null }), 'Salvo')}
              >
                Salvar código
              </Button>
            </div>
          </div>
        )}

        <Disclosure
          title="Qual evento cada etapa envia"
          hint={`${openStages.length} ${openStages.length === 1 ? 'etapa' : 'etapas'}, uma escolha para formulário e outra para WhatsApp`}
        >
          <p className="text-xs text-muted-foreground">
            Cada caminho tem a sua coluna e só oferece o que a Meta aceita nele. O evento “Lead” a Zernio já cria sozinha para
            cada formulário preenchido. Cada evento sai uma vez por lead e por caminho.
          </p>
          <ul className="mt-2 divide-y divide-[var(--chat-border)] rounded-lg border border-[var(--chat-border)]">
            {openStages.map((st) => (
              <li key={st.id} className="space-y-2 px-3 py-2 text-sm sm:flex sm:items-center sm:justify-between sm:gap-3 sm:space-y-0">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="size-2.5 flex-none rounded-full" style={{ background: st.color }} />
                  <span className="truncate">{st.name}</span>
                </span>
                <span className="flex flex-wrap gap-3">
                  {(['lead_form', 'whatsapp'] as const).map((ch) => (
                    <label key={ch} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="w-[4.5rem] flex-none">{ch === 'lead_form' ? 'Formulário' : 'WhatsApp'}</span>
                      <select
                        aria-label={`Evento da etapa ${st.name} (${CHANNEL_LABEL[ch]})`}
                        className="h-8 rounded-md border border-[var(--chat-border)] bg-[var(--chat-input)] px-2 text-xs text-foreground"
                        value={(ch === 'whatsapp' ? st.meta_event_whatsapp : st.meta_event) ?? ''}
                        disabled={!isAdmin || setStageEvent.isPending}
                        onChange={(e) =>
                          void run(
                            setStageEvent.mutateAsync({
                              stageId: st.id,
                              channel: ch,
                              event: (e.target.value || null) as MetaEventName | null,
                            }),
                            'Etapa atualizada',
                          )
                        }
                      >
                        <option value="">Não envia</option>
                        {CHANNEL_EVENTS[ch].map((ev) => (
                          <option key={ev} value={ev}>
                            {EVENT_LABEL[ev]}
                            {ev === 'Purchase' ? ' (com valor)' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          {!waOn && (
            <p className="mt-1 text-xs text-muted-foreground">
              A coluna WhatsApp só envia depois de ligar “Enviar também pela conversa do WhatsApp”.
            </p>
          )}
        </Disclosure>

        {isAdmin && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs text-muted-foreground">
              Código de teste da Meta (deixe vazio para enviar de verdade)
              <Input value={testCode} onChange={(e) => setTestCode(e.target.value)} placeholder="Ex.: TEST12345" maxLength={40} />
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">
              Nome da origem dos eventos
              <Input value={source} onChange={(e) => setSource(e.target.value)} maxLength={40} />
            </label>
            <div className="sm:col-span-2">
              <Button
                size="sm"
                variant="outline"
                disabled={
                  saveSettings.isPending ||
                  (testCode.trim() === (s.test_code ?? '') && source.trim() === s.lead_event_source) ||
                  source.trim() === ''
                }
                onClick={() =>
                  void run(
                    saveSettings.mutateAsync({ test_code: testCode.trim() || null, lead_event_source: source.trim() }),
                    'Salvo',
                  )
                }
              >
                Salvar código e origem
              </Button>
            </div>
          </div>
        )}

        <Disclosure
          title="Saúde do envio"
          hint="Quantos eventos saíram, quais estão na fila e quais deram erro"
          badge={
            failedEvents > 0 ? (
              <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-700 dark:text-red-400">
                {failedEvents} com erro
              </span>
            ) : null
          }
        >
          <div className="flex flex-wrap items-center justify-end gap-2">
            {isAdmin && (overview.data?.events ?? []).some((e) => e.status === 'failed') && (
              <Button
                size="sm"
                variant="ghost"
                disabled={retryFailed.isPending}
                onClick={() => void run(retryFailed.mutateAsync().then(() => sync({ silent: true })), 'Eventos com erro voltaram para a fila')}
              >
                Tentar de novo os erros
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={syncing || (!s.enabled && !waOn)} onClick={() => void sync()}>
              <RefreshCw className={cn('size-4', syncing && 'animate-spin')} />
              Sincronizar agora
            </Button>
          </div>
          <div className="mt-2">
            {overview.data ? <Health o={overview.data} showWhatsApp={waOn || overview.data.ctwa > 0} /> : <Skeleton className="h-32 w-full rounded-lg" />}
          </div>
        </Disclosure>
      </div>
    </section>
  );
}
