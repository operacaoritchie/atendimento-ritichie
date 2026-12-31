'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Plus, Trash2, X } from 'lucide-react';
import { BlockIcon } from '@/components/flows/block-icon';
import { AdPicker } from '@/components/flows/ad-picker';
import { areaClass, Field, fieldClass, OwnerField, StageFields, TagField, TRIGGERS } from '@/components/flows/fields';
import { OptionsPreview } from '@/components/flows/message-preview';
import { PostPicker } from '@/components/flows/post-picker';
import { mainMoment, SendBy, TemplateForm } from '@/components/flows/send-by';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useTeam } from '@/hooks/useCrm';
import { accountLabel, type FlowContext } from '@/hooks/useFlows';
import { BLOCK_HELP, blockTitle, durationLabel, newId } from '@/lib/flows/blocks';
import { fieldSlug } from '@/lib/flows/fields';
import { WA_TEXT } from '@/lib/flows/bridge';
import { WA_BUTTONS, WA_LIST } from '@/lib/flows/message';
import { channelsAt, momentsOf, onlyOnWhatsapp } from '@/lib/flows/moment';
import { BASE_MAX, MAX_REPLIES_DEFAULT, MAX_REPLIES_LIMIT, type AgentCan } from '@/lib/agent/types';
import { flowFields } from '@/lib/flows/simulate';
import { parseWords } from '@/lib/flows/templates';
import { GUIDE_MAX, MAX_VARIANTS, MAX_PAUSE, MAX_REPLIES, MAX_RETRIES, RETRIES, startsByComment, TYPE_LABEL, usesWords, type ConditionOp, type FieldType, type FlowEdge, type FlowNode, type FlowNodeData, type FlowOption, type TimeUnit, type TriggerKind } from '@/lib/flows/types';
import { outputsOf, type FlowIssue } from '@/lib/flows/validate';
import { cn } from '@/lib/utils';

const inputClass = 'h-11 text-foreground';
const check = 'flex min-h-11 items-center gap-2 text-sm text-foreground';

interface PanelProps {
  node: FlowNode;
  nodes: FlowNode[];
  edges: FlowEdge[];
  ctx: FlowContext;
  flowId: string;
  issues: FlowIssue[];
  onChange: (data: FlowNodeData) => void;
  onLink: (handle: string | null, target: string | null) => void;
  onRemove: () => void;
  onClose: () => void;
}

function TextField({ label, value, onChange, rows = 4 }: { label: string; value: string; onChange: (v: string) => void; rows?: number }) {
  return (
    <Field label={label}>
      <textarea className={areaClass} rows={rows} maxLength={1000} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

function Duration({ data, onChange, label, optional }: { data: FlowNodeData; onChange: (p: FlowNodeData) => void; label: string; optional?: boolean }) {
  return (
    <div className="grid grid-cols-[90px_1fr] items-end gap-2">
      <Field label={label} className="col-span-2 -mb-1">
        <span />
      </Field>
      <Input
        type="number"
        inputMode="numeric"
        min={optional ? 0 : 1}
        aria-label={`${label}: quantidade`}
        placeholder={optional ? 'Sem prazo' : ''}
        className={inputClass}
        value={data.amount || ''}
        onChange={(e) => onChange({ amount: Math.min(9999, Math.max(0, Math.floor(Number(e.target.value)))) })}
      />
      <select aria-label={`${label}: unidade`} className={fieldClass} value={data.unit ?? 'minutes'} onChange={(e) => onChange({ unit: e.target.value as TimeUnit })}>
        <option value="minutes">minutos</option>
        <option value="hours">horas</option>
        <option value="days">dias</option>
        {!optional && <option value="seconds">segundos</option>}
      </select>
    </div>
  );
}

const Row = ({ children, onRemove, label }: { children: React.ReactNode; onRemove?: () => void; label: string }) => (
  <div className="relative space-y-2 rounded-lg border border-[var(--chat-border)] p-3">
    {onRemove && (
      <button type="button" onClick={onRemove} aria-label={label} className="absolute top-1 right-1 grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
        <X className="size-4" />
      </button>
    )}
    {children}
  </div>
);
const Add = ({ onClick, children }: { onClick: () => void; children: React.ReactNode }) => (
  <Button type="button" variant="outline" size="sm" className="h-10" onClick={onClick}>
    <Plus /> {children}
  </Button>
);
const put = <T,>(list: T[], i: number, patch: Partial<T>) => list.map((x, j) => (j === i ? { ...x, ...patch } : x));
const drop = <T,>(list: T[], i: number) => list.filter((_x, j) => j !== i);

/** Quando a pergunta é uma retomada: texto fixo com variações, ou a IA escrevendo a partir da conversa. */
function FollowUpForm({ d, set }: { d: FlowNodeData; set: (p: FlowNodeData) => void }) {
  const variants = d.variants ?? [];
  const save = (next: string[]) => set({ variants: next.length ? next : undefined });
  const ai = d.followMode === 'ai';
  return (
    <fieldset className="space-y-2 border-t border-[var(--chat-border)] pt-3">
      <legend className="float-left mb-2 text-sm font-medium">Retomada (follow-up)</legend>
      <div className="clear-both" />
      <Field label="Como escrever">
        <select className={fieldClass} value={ai ? 'ai' : 'fixed'} onChange={(e) => set({ followMode: e.target.value === 'ai' ? 'ai' : undefined })}>
          <option value="fixed">Texto fixo</option>
          <option value="ai">IA, a partir da conversa</option>
        </select>
      </Field>
      {ai && (
        <>
          <Field label="Orientação para a IA (opcional)">
            <textarea className={areaClass} rows={3} maxLength={GUIDE_MAX} value={d.followGuide ?? ''} onChange={(e) => set({ followGuide: e.target.value || undefined })} />
          </Field>
          <Note>Use na saída “Não respondeu” de um fluxo com o Agente de IA. Cada retomada usa créditos da IA. Se a IA falhar, sai o texto acima.</Note>
        </>
      )}
      {variants.map((t, i) => (
        <Row key={i} label={`Tirar a variação ${i + 1}`} onRemove={() => save(drop(variants, i))}>
          <TextField label={`Variação ${i + 1}`} value={t} onChange={(v) => save(variants.map((x, j) => (j === i ? v : x)))} />
        </Row>
      ))}
      {variants.length < MAX_VARIANTS && <Add onClick={() => save([...variants, ''])}>Variação de texto</Add>}
      {variants.length > 0 && <Note>O robô sorteia entre o texto acima e as variações. A variação substitui todas as mensagens do bloco.</Note>}
    </fieldset>
  );
}

/** Até três respostas públicas. O robô sorteia uma para cada pessoa. */
function ReplyForm({ d, set }: { d: FlowNodeData; set: (p: FlowNodeData) => void }) {
  const texts = [d.text ?? '', ...(d.moreTexts ?? [])];
  const save = ([text, ...rest]: string[]) => set({ text: text ?? '', moreTexts: rest.length ? rest : undefined });
  return (
    <>
      {texts.map((t, i) => (
        <Row key={i} label={`Tirar a resposta ${i + 1}`} onRemove={texts.length > 1 ? () => save(drop(texts, i)) : undefined}>
          <TextField label={texts.length > 1 ? `Resposta pública ${i + 1}` : 'Resposta pública'} value={t} onChange={(v) => save(texts.map((x, j) => (j === i ? v : x)))} />
        </Row>
      ))}
      {texts.length < MAX_REPLIES && <Add onClick={() => save([...texts, ''])}>Outra resposta</Add>}
      <Note>{texts.length > 1 ? 'O robô sorteia uma destas respostas para cada pessoa.' : `Coloque até ${MAX_REPLIES} respostas, e o robô sorteia uma para cada pessoa.`}</Note>
    </>
  );
}

/** Do Instagram para o WhatsApp, no mesmo fluxo. O código e o link são por conta do CRM. */
function WhatsappForm({ d, set, fields }: { d: FlowNodeData; set: (p: FlowNodeData) => void; fields: { key: string; label: string }[] }) {
  return (
    <>
      <Field label="Mensagem no Instagram">
        <textarea className={areaClass} rows={4} maxLength={640} value={d.text ?? ''} onChange={(e) => set({ text: e.target.value })} />
      </Field>
      <Field label="Nome do botão">
        <Input className={inputClass} maxLength={20} placeholder="Abrir o WhatsApp" value={d.buttonText ?? ''} onChange={(e) => set({ buttonText: e.target.value || undefined })} />
      </Field>
      <Field label="Número do WhatsApp" hint="Com DDD. Precisa ser o número que está conectado ao CRM.">
        <Input className={inputClass} type="tel" inputMode="tel" autoComplete="off" maxLength={30} placeholder="(11) 90000-0000" value={d.waNumber ?? ''} onChange={(e) => set({ waNumber: e.target.value || undefined })} />
      </Field>
      <Field label="Texto pronto que a pessoa manda" hint="O código que identifica a pessoa entra sozinho no fim.">
        <textarea className={areaClass} rows={3} maxLength={500} placeholder={WA_TEXT} value={d.waText ?? ''} onChange={(e) => set({ waText: e.target.value || undefined })} />
      </Field>
      <Field label="Telefone que a pessoa informou" hint="Serve para reconhecer quem apagar o código. Nesse caso, o robô pergunta se é ela antes de continuar.">
        <select className={fieldClass} value={d.phoneField ?? ''} onChange={(e) => set({ phoneField: e.target.value || undefined })}>
          <option value="">O fluxo não pergunta o telefone</option>
          {fields.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
          {d.phoneField && !fields.some((f) => f.key === d.phoneField) && <option value={d.phoneField}>{d.phoneField}</option>}
        </select>
      </Field>
      <Duration label="Quanto tempo esperar a pessoa chegar" data={d} onChange={set} />
      <Note>Quem chega depois desse tempo ainda continua o fluxo, desde que seja em até 24 horas e a equipe não tenha assumido.</Note>
    </>
  );
}

const AGENT_CAN: { key: keyof AgentCan; label: string }[] = [
  { key: 'answers', label: 'Responder dúvidas e valores' },
  { key: 'buttons', label: 'Mandar botões de dia e horário' },
  { key: 'notes', label: 'Anotar área, dia e horário no card' },
];

function AgentForm({ d, set, ctx }: { d: FlowNodeData; set: (p: FlowNodeData) => void; ctx: FlowContext }) {
  const stages = d.stages ?? [];
  const limited = d.stages !== undefined;
  return (
    <>
      <Field label="Base aprovada" hint="Preços, datas, endereço e regras. O agente só responde o que está aqui; o resto vai para a equipe.">
        <textarea className={areaClass} rows={12} maxLength={BASE_MAX} value={d.base ?? ''} onChange={(e) => set({ base: e.target.value })} />
      </Field>
      <Field label="Máximo de respostas" hint="Depois disso, a conversa vai para a equipe.">
        <Input
          className={inputClass}
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_REPLIES_LIMIT}
          placeholder={String(MAX_REPLIES_DEFAULT)}
          value={d.maxReplies || ''}
          onChange={(e) => set({ maxReplies: Math.min(MAX_REPLIES_LIMIT, Math.max(0, Math.floor(Number(e.target.value)))) || undefined })}
        />
      </Field>
      <Duration label="Quanto tempo esperar a resposta" optional data={d} onChange={set} />
      <fieldset>
        <legend className="text-sm font-medium">O que ele pode fazer</legend>
        {AGENT_CAN.map((c) => (
          <label key={c.key} className={check}>
            <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={!!d.can?.[c.key]} onChange={(e) => set({ can: { ...d.can, [c.key]: e.target.checked } })} />
            {c.label}
          </label>
        ))}
        <label className={check}>
          <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={d.interestStageId !== undefined} onChange={(e) => set({ interestStageId: e.target.checked ? '' : undefined })} />
          Mudar a etapa do card quando a pessoa escolher o dia
        </label>
        {d.interestStageId !== undefined && (
          <div className="grid gap-2 pl-6">
            <StageFields ctx={ctx} stageId={d.interestStageId} onChange={(id) => set({ interestStageId: id })} />
          </div>
        )}
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium">Onde ele responde</legend>
        <label className={check}>
          <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={limited} onChange={(e) => set({ stages: e.target.checked ? [] : undefined })} />
          Só em algumas etapas
        </label>
        {limited &&
          ctx.pipelines.map((p) => (
            <details key={p.id} className="pl-6" open={ctx.open.some((s) => s.pipeline_id === p.id && stages.includes(s.id)) || undefined}>
              <summary className="min-h-9 cursor-pointer py-2 text-[13px] font-medium">{p.name}</summary>
              {ctx.open.filter((s) => s.pipeline_id === p.id).sort((a, b) => a.position - b.position).map((s) => (
                <label key={s.id} className={check}>
                  <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={stages.includes(s.id)} onChange={(e) => set({ stages: e.target.checked ? [...stages, s.id] : stages.filter((x) => x !== s.id) })} />
                  {s.name}
                </label>
              ))}
            </details>
          ))}
        {limited && !stages.length && <Note>Marque pelo menos uma etapa. Sem marcar, ele responde em todas.</Note>}
      </fieldset>
      <Note>Em fluxo do Instagram, o lugar do bloco decide onde ele conversa: antes de “Continuar no WhatsApp”, no Instagram; depois de “Chegou”, no WhatsApp.</Note>
      <Note>Antes de cada resposta, o CRM confere PARAR e urgência. Quando a equipe assume, o agente fica quieto. O limite de gasto e as regras fixas estão na <Link href="/flows/agente" className="font-medium text-primary underline">tela do agente</Link>.</Note>
    </>
  );
}

function TriggerForm({ d, set, ctx }: { d: FlowNodeData; set: (p: FlowNodeData) => void; ctx: FlowContext }) {
  // O texto digitado fica na tela como está; a lista de palavras sai dele.
  const [words, setWords] = useState((d.keywords ?? []).map((k) => k.value).join(', '));
  const [not, setNot] = useState((d.exclude ?? []).join(', '));
  const [ads, setAds] = useState((d.ads ?? []).join(', '));
  const kind = d.trigger ?? 'keyword';
  const match = d.keywords?.[0]?.match ?? 'contains';
  const platform = ctx.accounts.find((a) => a._id === d.accountId)?.platform;
  // Os posts são de uma conta: marcar um post já escolhe a conta.
  const instagram = platform === 'instagram' ? d.accountId! : d.accountId ? '' : (ctx.accounts.find((a) => a.platform === 'instagram')?._id ?? '');
  return (
    <>
      <Field label="Canal">
        <select className={fieldClass} value={d.accountId ?? ''} onChange={(e) => set({ accountId: e.target.value || undefined, posts: undefined })}>
          <option value="">Qualquer conta conectada</option>
          {ctx.accounts.map((a) => (
            <option key={a._id} value={a._id}>
              {accountLabel(a)}
            </option>
          ))}
          {d.accountId && !platform && <option value={d.accountId}>Conta que não está mais conectada</option>}
        </select>
      </Field>
      <Field label="Gatilho" hint={kind === 'live' ? 'O robô chama no Direct quem comentar enquanto a live está no ar. Em live não há resposta pública.' : undefined}>
        <select className={fieldClass} value={kind} onChange={(e) => set({ trigger: e.target.value as TriggerKind, posts: undefined, ads: undefined, adList: undefined })}>
          {TRIGGERS.filter((t) => !t.platform || platform !== 'whatsapp' || t.value === kind).map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </Field>
      {kind === 'comment' && instagram && (
        <>
          <Field label="Em quais posts" hint={d.posts ? 'Vale também para o anúncio feito a partir do post marcado.' : 'Vale para os posts de hoje e os que você publicar depois.'}>
            <select className={fieldClass} value={d.posts ? 'some' : 'all'} onChange={(e) => set(e.target.value === 'some' ? { posts: [], accountId: instagram } : { posts: undefined })}>
              <option value="all">Todos os posts</option>
              <option value="some">Só os posts que eu marcar</option>
            </select>
          </Field>
          {d.posts && <PostPicker accountId={instagram} value={d.posts} onChange={(posts) => set({ posts })} />}
        </>
      )}
      {kind === 'ad' && (
        <>
          <Field label="Quais anúncios" hint="Vale para a primeira mensagem depois do clique, seja qual for o texto.">
            <select
              className={fieldClass}
              value={d.adList ? 'list' : d.ads ? 'name' : 'all'}
              onChange={(e) => {
                setAds('');
                set({ ads: e.target.value === 'name' ? [] : undefined, adList: e.target.value === 'list' ? [] : undefined });
              }}
            >
              <option value="all">Qualquer anúncio</option>
              <option value="list">Marcar em uma lista</option>
              <option value="name">Pelo nome</option>
            </select>
          </Field>
          {d.adList && <AdPicker platform={platform === 'whatsapp' || platform === 'instagram' ? platform : undefined} value={d.adList} onChange={(adList) => set({ adList })} />}
          {d.ads && (
            <Field label="Nome da campanha, do conjunto ou do anúncio" hint="Basta uma parte do nome. Separe por vírgula. Vale também para campanhas novas com esse nome. Exemplo: Paciente Modelo.">
              <Input
                className={inputClass}
                autoComplete="off"
                value={ads}
                onChange={(e) => {
                  setAds(e.target.value);
                  set({ ads: parseWords(e.target.value).map((k) => k.value) });
                }}
              />
            </Field>
          )}
        </>
      )}
      {usesWords(kind) && (
        <>
          <Field label="Palavras" hint="Separe por vírgula. Maiúscula e acento não fazem diferença.">
            <Input
              className={inputClass}
              autoComplete="off"
              value={words}
              onChange={(e) => {
                setWords(e.target.value);
                set({ keywords: parseWords(e.target.value, match) });
              }}
            />
          </Field>
          <Field label="A mensagem precisa">
            <select className={fieldClass} value={match} onChange={(e) => set({ keywords: parseWords(words, e.target.value as 'contains') })}>
              <option value="contains">Ter a palavra em qualquer lugar</option>
              <option value="exact">Ser só a palavra</option>
              <option value="startsWith">Começar com a palavra</option>
            </select>
          </Field>
        </>
      )}
      <Field label="Palavras que não ativam (opcional)" hint="Separe por vírgula. Se a mensagem tiver uma delas, este fluxo não começa. Exemplo: cancelar, já fiz.">
        <Input
          className={inputClass}
          autoComplete="off"
          value={not}
          onChange={(e) => {
            setNot(e.target.value);
            const list = parseWords(e.target.value).map((k) => k.value);
            set({ exclude: list.length ? list : undefined });
          }}
        />
      </Field>
      {!startsByComment(kind) && (
        <label className="flex min-h-11 items-start gap-2.5 py-1 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 flex-none accent-[var(--primary)]" checked={!!d.manual} onChange={(e) => set({ manual: e.target.checked || undefined })} />
          <span>
            A equipe pode iniciar este fluxo pela conversa
            <span className="block text-xs text-muted-foreground">Ele aparece no botão “Iniciar fluxo” das conversas.</span>
          </span>
        </label>
      )}
    </>
  );
}

/** Como repetir no texto o que a pessoa respondeu. */
function Repeats({ fields }: { fields: { key: string; label: string }[] }) {
  return (
    <Note>
      Para repetir uma resposta no texto, escreva o código dela: <code>{'{{nome}}'}</code>
      {fields.slice(0, 12).map((f) => (
        <span key={f.key}>
          , <code>{`{{${f.key}}}`}</code>
        </span>
      ))}
      . Se a pessoa não respondeu, o espaço some.
    </Note>
  );
}

function MessageForm({ n, set, noMedia, whatsapp }: { n: FlowNode; set: (p: FlowNodeData) => void; noMedia: boolean; whatsapp: boolean }) {
  const d = n.data;
  const messages = d.messages?.length ? d.messages : [{ text: '' }];
  const options = d.options ?? [];
  const quick = d.optionStyle === 'quick';
  const links = options.some((o) => o.url !== undefined);
  // No WhatsApp a quantidade decide sozinha: até 3 são botões, de 4 a 10 é a lista de tocar.
  const max = whatsapp ? (links ? WA_BUTTONS : WA_LIST) : quick ? 13 : WA_BUTTONS;
  const setOptions = (next: FlowOption[]) => set({ options: next, ...(whatsapp ? { optionStyle: next.length > WA_BUTTONS ? 'quick' : 'buttons' } : {}) });
  return (
    <>
      {messages.map((m, i) => (
        <Row key={i} label="Tirar esta mensagem" onRemove={messages.length > 1 ? () => set({ messages: drop(messages, i) }) : undefined}>
          {i > 0 && (
            <Field label="Antes desta mensagem" className="pr-8">
              <select className={fieldClass} value={m.pause ?? 0} onChange={(e) => set({ messages: put(messages, i, { pause: Number(e.target.value) || undefined }) })}>
                <option value={0}>Sem pausa</option>
                {Array.from({ length: MAX_PAUSE }, (_x, s) => (
                  <option key={s} value={s + 1}>
                    Esperar {durationLabel(s + 1, 'seconds')}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <TextField label={messages.length > 1 ? `Texto ${i + 1}` : n.type === 'question' ? 'Texto da pergunta' : 'Texto enviado'} value={m.text ?? ''} onChange={(text) => set({ messages: put(messages, i, { text }) })} />
          {m.mediaUrl === undefined && noMedia ? (
            <p className="text-[13px] text-muted-foreground">Imagem, vídeo, áudio e PDF liberam depois que a pessoa responder.</p>
          ) : m.mediaUrl === undefined ? (
            <Button type="button" variant="ghost" size="sm" className="-ml-2 h-9 text-muted-foreground" onClick={() => set({ messages: put(messages, i, { mediaUrl: '', mediaType: 'image' }) })}>
              <Plus /> Imagem, vídeo, áudio ou PDF
            </Button>
          ) : (
            <div className="space-y-2">
              <Field label="Mídia">
                <select className={fieldClass} value={m.mediaType ?? 'image'} onChange={(e) => set({ messages: put(messages, i, { mediaType: e.target.value as 'image' }) })}>
                  <option value="image">Imagem</option>
                  <option value="video">Vídeo</option>
                  <option value="audio">Áudio</option>
                  <option value="file">PDF</option>
                </select>
              </Field>
              <Field label="Endereço do arquivo" hint={m.mediaType === 'file' && !whatsapp ? 'Link público, que abra sem senha. O Instagram não recebe PDF: lá vai o link no texto.' : 'Precisa ser um link público, que abra sem senha.'}>
                <Input className={inputClass} type="url" placeholder="https://" value={m.mediaUrl} onChange={(e) => set({ messages: put(messages, i, { mediaUrl: e.target.value }) })} />
              </Field>
              <Button type="button" variant="ghost" size="sm" className="-ml-2 h-9 text-muted-foreground" onClick={() => set({ messages: put(messages, i, { mediaUrl: undefined, mediaType: undefined }) })}>
                <X /> Tirar a mídia
              </Button>
            </div>
          )}
        </Row>
      ))}
      {messages.length < 5 && <Add onClick={() => set({ messages: [...messages, { text: '' }] })}>Outra mensagem</Add>}

      <fieldset className="space-y-2 border-t border-[var(--chat-border)] pt-3">
        <legend className="float-left mb-2 text-sm font-medium">{whatsapp ? 'Opções para a pessoa tocar' : 'Botões'}</legend>
        <div className="clear-both" />
        {options.map((o, i) => (
          <Row key={o.id} label={`Tirar o botão ${o.title || i + 1}`} onRemove={() => setOptions(drop(options, i))}>
            <Field label={`Opção ${i + 1}`} className="pr-8">
              <Input className={inputClass} maxLength={20} value={o.title} onChange={(e) => set({ options: put(options, i, { title: e.target.value }) })} />
            </Field>
            {!quick && (
              <Field label="Ao tocar">
                <select className={fieldClass} value={o.url === undefined ? 'go' : 'link'} onChange={(e) => set({ options: put(options, i, { url: e.target.value === 'link' ? '' : undefined }) })}>
                  <option value="go">Segue para um bloco</option>
                  <option value="link">Abre um link</option>
                </select>
              </Field>
            )}
            {o.url !== undefined && (
              <Field label="Link">
                <Input className={inputClass} type="url" placeholder="https://" value={o.url} onChange={(e) => set({ options: put(options, i, { url: e.target.value }) })} />
              </Field>
            )}
          </Row>
        ))}
        {options.length < max && <Add onClick={() => setOptions([...options, { id: newId(), title: '' }])}>{whatsapp ? 'Opção' : 'Botão'}</Add>}
        {!whatsapp && options.length > 0 && !links && (
          <label className={check}>
            <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={quick} onChange={(e) => set({ optionStyle: e.target.checked ? 'quick' : 'buttons' })} />
            Mostrar como respostas rápidas (até 13)
          </label>
        )}
        <OptionsPreview d={d} platform={whatsapp ? 'whatsapp' : 'instagram'} />
      </fieldset>
      {n.type === 'question' && <FollowUpForm d={d} set={set} />}
      {n.type === 'question' && <Duration label="Quanto tempo esperar a resposta" optional data={d} onChange={set} />}
      {n.type === 'question' && !!d.amount && <Note>Prazo que vence entre 21h e 8h espera até as 8h, para ninguém receber mensagem de madrugada.</Note>}
    </>
  );
}

const OPS: [ConditionOp, string][] = [
  ['equals', 'é igual a'],
  ['notEquals', 'é diferente de'],
  ['contains', 'contém'],
  ['exists', 'está preenchido'],
  ['notExists', 'está vazio'],
  ['gt', 'é maior que'],
  ['lt', 'é menor que'],
];

function ConditionForm({ d, set, ctx, fields, whatsapp }: { d: FlowNodeData; set: (p: FlowNodeData) => void; ctx: FlowContext; fields: { key: string; label: string }[]; whatsapp: boolean }) {
  const list = d.conditions ?? [];
  return (
    <>
      {list.length > 1 && (
        <Field label="Segue pelo Sim quando">
          <select className={fieldClass} value={d.logic ?? 'and'} onChange={(e) => set({ logic: e.target.value as 'and' })}>
            <option value="and">Todas as regras valem</option>
            <option value="or">Pelo menos uma vale</option>
          </select>
        </Field>
      )}
      {list.map((c, i) => {
        const upd = (p: Partial<typeof c>) => set({ conditions: put(list, i, p) });
        return (
          <Row key={i} label="Tirar esta regra" onRemove={list.length > 1 ? () => set({ conditions: drop(list, i) }) : undefined}>
            <Field label="O que conferir" className={list.length > 1 ? 'pr-8' : undefined}>
              <select
                className={fieldClass}
                value={c.field}
                onChange={(e) => upd({ field: e.target.value, op: e.target.value === 'message' ? 'contains' : 'equals', value: e.target.value === 'platform' ? 'instagram' : '' })}
              >
                <option value="message">Última resposta</option>
                <option value="tag">Etiqueta</option>
                <option value="platform">Canal</option>
                {(!whatsapp || c.field === 'follows') && <option value="follows">Segue a conta (Instagram)</option>}
                <option value="name">Nome</option>
                {fields.map((f) => (
                  <option key={f.key} value={`field:${f.key}`}>
                    {f.label}
                  </option>
                ))}
                {c.field.startsWith('field:') && !fields.some((f) => `field:${f.key}` === c.field) && <option value={c.field}>{c.field.slice(6)}</option>}
              </select>
            </Field>
            {c.field === 'tag' ? (
              <>
                <Field label="Regra">
                  <select className={fieldClass} value={c.op === 'notEquals' ? 'notEquals' : 'equals'} onChange={(e) => upd({ op: e.target.value as ConditionOp })}>
                    <option value="equals">Tem a etiqueta</option>
                    <option value="notEquals">Não tem a etiqueta</option>
                  </select>
                </Field>
                <TagField ctx={ctx} value={c.value} onChange={(value) => upd({ value })} empty="Escolha a etiqueta" />
              </>
            ) : c.field === 'follows' ? (
              <>
                <Field label="Regra">
                  <select className={fieldClass} value={c.op === 'notEquals' ? 'notEquals' : 'equals'} onChange={(e) => upd({ op: e.target.value as ConditionOp })}>
                    <option value="equals">Segue a conta</option>
                    <option value="notEquals">Não segue a conta</option>
                  </select>
                </Field>
                <Note>O Instagram só informa quem segue depois que a pessoa responde no Direct. Quando não dá para saber, ela vale como quem segue.</Note>
              </>
            ) : c.field === 'platform' ? (
              <Field label="É">
                <select className={fieldClass} value={c.value} onChange={(e) => upd({ op: 'equals', value: e.target.value })}>
                  <option value="instagram">Instagram</option>
                  <option value="whatsapp">WhatsApp</option>
                </select>
              </Field>
            ) : (
              <>
                <Field label="Regra">
                  <select className={fieldClass} value={c.op} onChange={(e) => upd({ op: e.target.value as ConditionOp })}>
                    {OPS.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </Field>
                {c.op !== 'exists' && c.op !== 'notExists' && (
                  <Field label="Valor">
                    <Input className={inputClass} value={c.value} onChange={(e) => upd({ value: e.target.value })} />
                  </Field>
                )}
              </>
            )}
          </Row>
        );
      })}
      <Add onClick={() => set({ conditions: [...list, { field: 'message', op: 'contains', value: '' }] })}>Outra regra</Add>
    </>
  );
}

function FieldForm({ d, set }: { d: FlowNodeData; set: (p: FlowNodeData) => void }) {
  return (
    <>
      <Field label="Campo" hint="Exemplo: Telefone, Cidade.">
        <Input className={inputClass} maxLength={40} autoComplete="off" value={d.fieldLabel ?? d.field ?? ''} onChange={(e) => set({ fieldLabel: e.target.value, field: fieldSlug(e.target.value) || undefined })} />
      </Field>
      <Field label="Formato">
        <select className={fieldClass} value={d.fieldType ?? 'text'} onChange={(e) => set({ fieldType: e.target.value as FieldType })}>
          <option value="text">Qualquer texto</option>
          <option value="phone">Telefone</option>
          <option value="email">E-mail</option>
          <option value="number">Número</option>
          <option value="cpf">CPF</option>
        </select>
      </Field>
      {d.fieldType && d.fieldType !== 'text' && (
        <>
          <Field label="Se vier errado, pedir de novo com (opcional)" hint="Exemplo: Não consegui ler o número. Me manda com o DDD?">
            <textarea className={areaClass} rows={3} maxLength={1000} value={d.retryText ?? ''} onChange={(e) => set({ retryText: e.target.value || undefined })} />
          </Field>
          {d.retryText?.trim() && (
            <Field label="Quantas vezes pedir de novo">
              <select className={fieldClass} value={d.retries || RETRIES} onChange={(e) => set({ retries: Number(e.target.value) })}>
                {Array.from({ length: MAX_RETRIES }, (_x, i) => (
                  <option key={i} value={i + 1}>
                    {i ? `${i + 1} vezes` : '1 vez'}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Note>{d.retryText?.trim() ? 'Se ainda vier errado depois disso, a pessoa segue por “Não é válido”.' : 'Sem esse texto, resposta fora do formato sai direto por “Não é válido”.'}</Note>
        </>
      )}
    </>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => <p className="rounded-lg bg-[var(--flow-note)] px-3 py-2.5 text-[13px] leading-normal">{children}</p>;

function LeadForm({ d, set, ctx, fields }: { d: FlowNodeData; set: (p: FlowNodeData) => void; ctx: FlowContext; fields: { key: string; label: string }[] }) {
  const team = useTeam();
  const pick = (label: string, key: 'phoneField' | 'nameField', none: string) => (
    <Field label={label}>
      <select className={fieldClass} value={d[key] ?? ''} onChange={(e) => set({ [key]: e.target.value || undefined })}>
        <option value="">{none}</option>
        {fields.map((f) => (
          <option key={f.key} value={f.key}>
            {f.label}
          </option>
        ))}
        {d[key] && !fields.some((f) => f.key === d[key]) && <option value={d[key]}>{d[key]}</option>}
      </select>
    </Field>
  );
  return (
    <>
      <StageFields ctx={ctx} stageId={d.stageId ?? ''} onChange={(stageId) => set({ stageId: stageId || undefined })} />
      <OwnerField team={(team.data ?? []).filter((m) => m.approved)} value={d.ownerId ?? ''} onChange={(ownerId) => set({ ownerId: ownerId || undefined })} />
      <TagField ctx={ctx} value={d.tagIds?.[0] ?? ''} onChange={(id) => set({ tagIds: id ? [id] : [] })} />
      {pick('Telefone do card', 'phoneField', 'O do canal, se houver')}
      {pick('Nome do card', 'nameField', 'O do perfil')}
      <label className={check}>
        <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={!!d.moveExisting} onChange={(e) => set({ moveExisting: e.target.checked })} />
        Mover para esta etapa quem já tem card
      </label>
      <Note>Mesmo telefone no CRM? O card que já existe é atualizado, sem criar outro. O responsável atual não é trocado.</Note>
    </>
  );
}

export function BlockPanel({ node: n, nodes, edges, ctx, flowId, issues, onChange, onLink, onRemove, onClose }: PanelProps) {
  const d = n.data;
  const set = (patch: FlowNodeData) => onChange({ ...d, ...patch });
  const fields = flowFields(nodes);
  const at = useMemo(() => momentsOf(nodes, edges).get(n.id), [nodes, edges, n.id]);
  const outs = outputsOf(n);
  const targets = nodes.filter((x) => x.id !== n.id && x.type !== 'trigger');
  const whatsapp = useMemo(() => onlyOnWhatsapp(channelsAt(nodes, edges, (id) => ctx.accounts.find((a) => a._id === id)?.platform).get(n.id)), [nodes, edges, ctx.accounts, n.id]);
  return (
    <div className="space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <BlockIcon type={n.type} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">{TYPE_LABEL[n.type]}</h2>
          <p className="mt-1 text-[13px] leading-normal text-muted-foreground">{BLOCK_HELP[n.type]}</p>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Fechar o bloco" className="-mt-1 -mr-2 size-11">
          <X className="size-4" />
        </Button>
      </div>
      {issues.length > 0 && (
        <ul className="space-y-1">
          {issues.map((i) => (
            <li key={i.message} className={cn('rounded-lg px-3 py-2 text-[13px]', i.level === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-[var(--chat-warning-bg)] text-[var(--chat-warning-fg)]')}>
              {i.message}
            </li>
          ))}
        </ul>
      )}
      <Field label="Nome do bloco">
        <Input className={inputClass} maxLength={60} autoComplete="off" placeholder={blockTitle({ ...n, data: { ...d, label: undefined } })} value={d.label ?? ''} onChange={(e) => set({ label: e.target.value || undefined })} />
      </Field>

      {n.type === 'agent' && <AgentForm d={d} set={set} ctx={ctx} />}
      {n.type === 'trigger' && <TriggerForm d={d} set={set} ctx={ctx} />}
      {n.type === 'message' && <SendBy d={d} set={set} at={at} />}
      {n.type === 'message' && d.via === 'template' ? (
        <TemplateForm d={d} set={set} fields={fields} />
      ) : (
        (n.type === 'message' || n.type === 'question') && <MessageForm n={n} set={set} noMedia={mainMoment(at) === 'comment'} whatsapp={whatsapp} />
      )}
      {n.type === 'commentReply' && <ReplyForm d={d} set={set} />}
      {n.type === 'whatsapp' && <WhatsappForm d={d} set={set} fields={fields} />}
      {n.type === 'delay' && <Duration label="Tempo" data={d} onChange={set} />}
      {n.type === 'condition' && <ConditionForm d={d} set={set} ctx={ctx} fields={fields} whatsapp={whatsapp} />}
      {n.type === 'split' && (
        <>
          {(d.paths ?? []).map((p, i) => (
            <Row key={p.id} label={`Tirar o caminho ${p.name}`} onRemove={(d.paths?.length ?? 0) > 2 ? () => set({ paths: drop(d.paths!, i) }) : undefined}>
              <div className="grid grid-cols-[1fr_84px] gap-2 pr-8">
                <Field label="Caminho">
                  <Input className={inputClass} maxLength={20} value={p.name} onChange={(e) => set({ paths: put(d.paths!, i, { name: e.target.value }) })} />
                </Field>
                <Field label="Pessoas %">
                  <Input className={inputClass} type="number" inputMode="numeric" min={0} max={100} value={p.weight} onChange={(e) => set({ paths: put(d.paths!, i, { weight: Math.min(100, Math.max(0, Math.round(Number(e.target.value)))) }) })} />
                </Field>
              </div>
            </Row>
          ))}
          {(d.paths?.length ?? 0) < 5 && <Add onClick={() => set({ paths: [...(d.paths ?? []), { id: newId(), name: String.fromCharCode(65 + (d.paths?.length ?? 0)), weight: 0 }] })}>Caminho</Add>}
        </>
      )}
      {n.type === 'setField' && <FieldForm d={d} set={set} />}
      {n.type === 'tag' && (
        <>
          <Field label="O que fazer">
            <select className={fieldClass} value={d.remove ? 'remove' : 'add'} onChange={(e) => set({ remove: e.target.value === 'remove' })}>
              <option value="add">Colocar a etiqueta</option>
              <option value="remove">Tirar a etiqueta</option>
            </select>
          </Field>
          <TagField ctx={ctx} value={d.tagId ?? ''} onChange={(id) => set({ tagId: id || undefined })} empty="Escolha a etiqueta" />
          <Note>Se a pessoa já tem card no funil, a etiqueta aparece nele também.</Note>
        </>
      )}
      {n.type === 'lead' && <LeadForm d={d} set={set} ctx={ctx} fields={fields} />}
      {n.type === 'goTo' && (
        <Field label="Fluxo">
          <select className={fieldClass} value={d.flowId ?? ''} onChange={(e) => set({ flowId: e.target.value || undefined })}>
            <option value="">Escolha o fluxo</option>
            {ctx.flows.filter((f) => f.id !== flowId).map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
                {f.live ? '' : ' (rascunho)'}
              </option>
            ))}
          </select>
        </Field>
      )}
      {n.type === 'handoff' && (
        <>
          <label className={check}>
            <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={!!d.keepButtons} onChange={(e) => set({ keepButtons: e.target.checked || undefined })} />
            Deixar os botões funcionando até a equipe responder
          </label>
          <Note>{d.keepButtons ? 'A equipe é avisada na hora. Quem toca em um botão continua o fluxo, e o que a pessoa escreve fica com a equipe.' : 'O robô fica quieto nesta conversa por 24 horas, mesmo que a pessoa toque em um botão.'}</Note>
        </>
      )}
      {n.type === 'optOut' && <Note>A pessoa volta a receber quando escrever VOLTAR.</Note>}

      {(n.type === 'question' || n.type === 'whatsapp' || (n.type === 'message' && d.via !== 'template')) && <Repeats fields={fields} />}

      {outs.length > 0 && (
        <fieldset className="space-y-2 border-t border-[var(--chat-border)] pt-3">
          <legend className="float-left mb-2 text-sm font-medium">Para onde vai</legend>
          <div className="clear-both" />
          {outs.map((o) => (
            <label key={o.handle ?? 'main'} className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="w-24 flex-none truncate">{o.label ?? 'Próximo bloco'}</span>
              <ArrowRight className="size-3.5 flex-none" aria-hidden />
              <select
                className={fieldClass}
                value={edges.find((e) => e.source === n.id && (e.sourceHandle ?? null) === (o.handle ?? null))?.target ?? ''}
                onChange={(e) => onLink(o.handle ?? null, e.target.value || null)}
              >
                <option value="">Termina aqui</option>
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {blockTitle(t)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </fieldset>
      )}
      {n.type !== 'trigger' && (
        <Button variant="outline" className="h-11 border-destructive/40! text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={onRemove}>
          <Trash2 /> Remover bloco
        </Button>
      )}
    </div>
  );
}
