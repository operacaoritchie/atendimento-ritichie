'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Field } from '@/components/flows/fields';
import { Input } from '@/components/ui/input';
import { loadAgent, saveAgent, usd, type AgentSettings } from '@/lib/agent/settings';

const RULES = [
  'Responde só o que está na base aprovada. Fora dela, chama a equipe.',
  'Urgência é conferida antes da IA: a pessoa é orientada a buscar atendimento e a equipe é chamada.',
  'Não envia valor, porcentagem, data ou link que não esteja na base.',
  'Não confirma reserva nem pagamento. Isso é da equipe.',
  'Não diagnostica nem promete resultado. Se perguntarem, diz que é IA.',
  'Não apaga cards nem marca como ganho ou perdido.',
];

const card = 'rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4 md:p-5';

export function AgentScreen() {
  const key = useQuery({
    queryKey: ['agent', 'key'],
    queryFn: async () => {
      const res = await fetch('/api/flows/agent');
      if (!res.ok) throw new Error('Não foi possível conferir a chave.');
      return ((await res.json()) as { key: boolean }).key;
    },
  });
  // O navegador só é lido depois de abrir: no servidor não há essa memória.
  const [s, setS] = useState<AgentSettings | null>(null);
  const [limit, setLimit] = useState('');
  useEffect(() => {
    const now = loadAgent();
    setS(now);
    setLimit(String(now.limit));
  }, []);

  return (
    <div className="space-y-4">
      <section className={card}>
        <h2 className="text-base font-semibold">Situação</h2>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Para leads</dt>
            <dd className="font-medium">Desligado. Só responde no botão Testar.</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Chave da IA</dt>
            <dd className="font-medium">{key.isLoading ? 'Conferindo…' : key.isError ? 'Não foi possível conferir' : key.data ? 'Cadastrada no servidor' : 'Falta cadastrar no servidor'}</dd>
          </div>
        </dl>
        {key.data === false && (
          <p className="mt-3 rounded-lg bg-[var(--chat-warning-bg)] px-3 py-2 text-[13px] text-[var(--chat-warning-fg)]">
            Na Vercel, crie a variável <code>ANTHROPIC_API_KEY</code> com a chave da Anthropic e publique de novo. Até lá, o agente passa toda conversa do teste para a equipe.
          </p>
        )}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">Gasto nos testes</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">Conta só os testes feitos neste navegador. Para um limite que valha para todos, defina também o limite de gasto na conta da Anthropic.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="text-sm">
            <p className="text-xs text-muted-foreground">Neste mês</p>
            <p className="mt-1 text-lg font-semibold tabular-nums">{s ? usd(s.spent.usd) : '…'}</p>
            <p className="text-xs text-muted-foreground">{s ? `${s.spent.replies} ${s.spent.replies === 1 ? 'resposta' : 'respostas'} · custo estimado` : ''}</p>
          </div>
          <Field label="Limite por mês, em dólares" hint="No limite, o agente para e a conversa do teste vai para a equipe.">
            <Input
              className="h-11 text-foreground"
              type="number"
              inputMode="decimal"
              min={0}
              step="1"
              value={limit}
              onChange={(e) => {
                setLimit(e.target.value);
                const v = Number(e.target.value);
                if (e.target.value !== '' && v >= 0) saveAgent({ limit: v });
              }}
            />
          </Field>
        </div>
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">Regras fixas</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">Valem em todo fluxo. Preços, datas e endereço ficam na base aprovada, dentro do bloco Agente de IA.</p>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm">
          {RULES.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
