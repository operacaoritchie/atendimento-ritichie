'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Field, fieldClass, OwnerField, StageFields, TagField, TRIGGERS } from '@/components/flows/fields';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useTeam } from '@/hooks/useCrm';
import { accountLabel, useFlowActions, type FlowContext } from '@/hooks/useFlows';
import { buildTemplate, TEMPLATES, type TemplateId } from '@/lib/flows/templates';
import { usesWords, type FlowPlatform, type TriggerKind } from '@/lib/flows/types';
import { cn } from '@/lib/utils';

const step = 'mb-1.5 text-[13px] font-semibold';

export function CreateFlowDialog({ ctx, onClose }: { ctx: FlowContext; onClose: () => void }) {
  const router = useRouter();
  const team = useTeam();
  const { create } = useFlowActions();
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<TemplateId>('capture');
  const [picked, setPicked] = useState<string | null>(null);
  const [trigger, setTrigger] = useState<TriggerKind>('comment');
  const [word, setWord] = useState('');
  const [link, setLink] = useState('');
  const [makeLead, setMakeLead] = useState(true);
  const [stageId, setStageId] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [tagId, setTagId] = useState('');
  const [opening, setOpening] = useState(false);

  // Enquanto ninguém escolhe, vale a primeira conta do Instagram.
  const account = ctx.accounts.find((a) => a._id === picked) ?? ctx.accounts.find((a) => a.platform === 'instagram') ?? ctx.accounts[0];
  const platform: FlowPlatform = account?.platform === 'whatsapp' ? 'whatsapp' : 'instagram';
  const triggers = TRIGGERS.filter((t) => !t.platform || t.platform === platform);
  const kind = triggers.some((t) => t.value === trigger) ? trigger : 'keyword';
  const needsWord = usesWords(kind);
  const templates = TEMPLATES.filter((t) => !t.platform || t.platform === platform);
  const chosen = templates.some((t) => t.id === template) ? template : 'capture';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return toast.error('Dê um nome ao fluxo.');
    if (makeLead && !stageId) return toast.error('Escolha o funil do lead, ou desligue “Criar lead”.');
    const graph = buildTemplate({
      template: chosen, platform, accountId: account?._id ?? '', trigger: kind, word, link,
      tagId: tagId || undefined, lead: makeLead ? { stageId, ownerId } : null,
    });
    try {
      const id = await create.mutateAsync({ name: name.trim(), ...graph });
      setOpening(true);
      router.push(`/flows/${id}`);
    } catch {
      // o aviso de erro já saiu no hook
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-1.5rem)] flex-col gap-0 rounded-2xl p-0 sm:max-w-[760px]">
        <DialogHeader className="border-b border-[var(--chat-border)] px-5 pt-5 pb-3.5 text-left sm:px-7">
          <DialogTitle className="text-[19px]">Criar fluxo</DialogTitle>
          <DialogDescription>O fluxo nasce como rascunho. Só vai ao ar quando você publicar.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-7">
            <label className="block">
              <span className={cn(step, 'block')}>1 · Nome do fluxo</span>
              <Input className="h-11" maxLength={120} autoComplete="off" placeholder="Exemplo: Boas-vindas do Instagram" value={name} onChange={(e) => setName(e.target.value)} />
            </label>

            <fieldset>
              <legend className={step}>2 · Começar de um modelo</legend>
              <div className="grid gap-2.5 sm:grid-cols-3">
                {templates.map((t) => (
                  <label
                    key={t.id}
                    className={cn(
                      'cursor-pointer rounded-[10px] border-2 p-3 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
                      chosen === t.id ? 'border-[var(--flow-gold)]! bg-[var(--flow-lead-bg)]' : 'border-[var(--chat-border)] hover:bg-muted/50',
                    )}
                  >
                    <input type="radio" name="modelo" className="sr-only" checked={chosen === t.id} onChange={() => setTemplate(t.id)} />
                    <span className="block text-sm font-semibold">{t.title}</span>
                    <span className="mt-1 block text-xs leading-snug text-muted-foreground">
                      {t.id === 'capture' && platform === 'whatsapp' ? 'No WhatsApp o número já vem: pergunta o nome e cria o lead.' : t.help}
                    </span>
                  </label>
                ))}
              </div>
              {chosen.startsWith('agent') && <p className="mt-2.5 text-xs text-muted-foreground">No editor, escreva a base aprovada no bloco do agente e o número no bloco do WhatsApp. Para atender, ligue também em Flows &gt; Agente de IA.</p>}
              {chosen === 'link' && (
                <Field label="Link que será enviado" className="mt-2.5" hint="Dá para preencher depois, no editor.">
                  <Input className="h-11 text-foreground" type="url" placeholder="https://" value={link} onChange={(e) => setLink(e.target.value)} />
                </Field>
              )}
            </fieldset>

            <fieldset>
              <legend className={step}>3 · Quando começa</legend>
              <div className={cn('grid gap-2.5', needsWord ? 'sm:grid-cols-[1fr_1fr_160px]' : 'sm:grid-cols-2')}>
                <Field label="Canal">
                  <select className={fieldClass} value={account?._id ?? ''} onChange={(e) => setPicked(e.target.value)}>
                    {ctx.accounts.length === 0 && <option value="">Nenhuma conta conectada</option>}
                    {ctx.accounts.map((a) => (
                      <option key={a._id} value={a._id}>
                        {accountLabel(a)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Gatilho">
                  <select className={fieldClass} value={kind} onChange={(e) => setTrigger(e.target.value as TriggerKind)}>
                    {triggers.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </Field>
                {needsWord && (
                  <Field label="Palavra">
                    <Input className="h-11 text-foreground" autoComplete="off" placeholder="Escreva a palavra" value={word} onChange={(e) => setWord(e.target.value)} />
                  </Field>
                )}
              </div>
            </fieldset>

            <fieldset className="rounded-xl border-2 border-[var(--flow-gold)]! p-3.5">
              <legend className="sr-only">4 · O que acontece no Zerncrm</legend>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-semibold" aria-hidden>
                  4 · O que acontece no Zerncrm
                </span>
                <label className="flex min-h-9 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  Criar lead ao concluir
                  <input type="checkbox" role="switch" className="peer sr-only" checked={makeLead} onChange={(e) => setMakeLead(e.target.checked)} />
                  <span
                    aria-hidden
                    className="relative h-[22px] w-[38px] rounded-full bg-muted-foreground/40 transition-colors peer-checked:bg-[var(--flow-gold)] peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50 after:absolute after:top-[3px] after:left-[3px] after:size-4 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-4"
                  />
                </label>
              </div>
              <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
                {makeLead && (
                  <>
                    <StageFields ctx={ctx} stageId={stageId} onChange={setStageId} />
                    <OwnerField team={(team.data ?? []).filter((m) => m.approved)} value={ownerId} onChange={setOwnerId} />
                  </>
                )}
                <TagField ctx={ctx} value={tagId} onChange={setTagId} />
                {makeLead && (
                  <div className="space-y-1 text-xs text-muted-foreground sm:col-span-2">
                    <span className="block">Origem que aparece no card</span>
                    <span className="flex h-11 items-center truncate rounded-md bg-muted/60 px-3 text-sm text-foreground">Fluxo · {name.trim() || 'nome do fluxo'}</span>
                  </div>
                )}
              </div>
            </fieldset>
          </div>
          <div className="flex flex-col gap-3 border-t border-[var(--chat-border)] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-7">
            <p className="text-xs text-muted-foreground">Nada é enviado a ninguém nesta etapa.</p>
            <div className="flex gap-2.5">
              <Button type="button" variant="outline" className="h-11 flex-1 sm:flex-none" onClick={onClose}>
                Cancelar
              </Button>
              <Button type="submit" className="h-11 flex-1 sm:flex-none" disabled={create.isPending || opening}>
                {create.isPending || opening ? 'Criando…' : 'Criar e abrir o editor'}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
