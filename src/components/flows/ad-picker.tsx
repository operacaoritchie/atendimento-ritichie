'use client';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAdCampaigns } from '@/hooks/useFlows';

type Pick = { id: string; name: string };
const box = 'mt-0.5 size-4 flex-none accent-[var(--primary)]';
const row = 'flex min-h-11 cursor-pointer items-start gap-2.5 py-2.5 text-sm text-foreground';

const Off = () => <span className="ml-1.5 text-xs text-muted-foreground">(parado)</span>;

/** Marca as campanhas, ou só alguns anúncios delas, que começam o fluxo. Campanha marcada vale para os anúncios que ela ganhar depois. */
export function AdPicker({ platform, value, onChange }: { platform?: 'instagram' | 'whatsapp'; value: Pick[]; onChange: (list: Pick[]) => void }) {
  const list = useAdCampaigns(platform);
  const loaded = list.data?.pages.flatMap((p) => p.campaigns) ?? [];
  const picked = new Set(value.map((p) => p.id));
  const known = new Set(loaded.flatMap((c) => [c.id, ...c.ads.map((a) => a.id)]));
  // Marcado há tempo e fora da parte carregada: continua à vista, para dar para desmarcar.
  const others = list.isSuccess ? value.filter((p) => !known.has(p.id)) : [];
  const toggle = ({ id, name }: Pick, inside: string[] = []) =>
    // Marcar a campanha dispensa os anúncios dela marcados um a um.
    onChange(picked.has(id) ? value.filter((p) => p.id !== id) : [...value.filter((p) => !inside.includes(p.id)), { id, name }]);

  if (list.isError) {
    return (
      <div className="space-y-2">
        <p className="text-[13px] text-muted-foreground" role="alert">
          {list.error.message} {value.length > 0 && 'O que já estava marcado continua valendo.'}
        </p>
        <Button type="button" variant="outline" size="sm" className="h-10" onClick={() => void list.refetch()}>
          Tentar de novo
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {value.length === 0 ? 'Marque pelo menos uma campanha ou um anúncio.' : value.length === 1 ? '1 marcado' : `${value.length} marcados`}
      </p>
      <div role="group" aria-label="Campanhas e anúncios" className="max-h-96 space-y-2 overflow-y-auto overscroll-contain p-0.5">
        {list.isPending && Array.from({ length: 3 }, (_x, i) => <Skeleton key={i} className="h-16 rounded-lg" />)}
        {loaded.map((c) => {
          const whole = picked.has(c.id);
          const some = c.ads.filter((a) => picked.has(a.id)).length;
          return (
            <div key={c.id} className="rounded-lg border border-[var(--chat-border)] px-3">
              <label className={row}>
                <input type="checkbox" className={box} checked={whole} onChange={() => toggle(c, c.ads.map((a) => a.id))} />
                <span className="min-w-0 break-words">
                  {c.name}
                  {!c.active && <Off />}
                </span>
              </label>
              <details className="border-t border-[var(--chat-border)]">
                <summary className="flex min-h-11 cursor-pointer items-center text-xs text-muted-foreground">
                  {whole ? 'Todos os anúncios, inclusive os novos' : some ? `${some} de ${c.ads.length} anúncios` : c.ads.length === 1 ? 'Ver o anúncio' : `Ver os ${c.ads.length} anúncios`}
                </summary>
                {c.ads.map((a) => (
                  <label key={a.id} className={row}>
                    <input type="checkbox" className={box} disabled={whole} checked={whole || picked.has(a.id)} onChange={() => toggle(a)} />
                    <span className="min-w-0 break-words">
                      {a.name}
                      {!a.active && <Off />}
                      {a.set && <span className="block text-xs text-muted-foreground">{a.set}</span>}
                    </span>
                  </label>
                ))}
              </details>
            </div>
          );
        })}
        {others.map((p) => (
          <label key={p.id} className={`${row} rounded-lg border border-[var(--chat-border)] px-3`}>
            <input type="checkbox" className={box} checked onChange={() => toggle(p)} />
            <span className="min-w-0 break-words">{p.name}</span>
          </label>
        ))}
      </div>
      {list.isSuccess && !loaded.length && !list.hasNextPage && <p className="text-[13px] text-muted-foreground">Nenhum anúncio que abra conversa neste canal.</p>}
      {list.hasNextPage && (
        <Button type="button" variant="outline" size="sm" className="h-10" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
          {list.isFetchingNextPage ? 'Carregando…' : 'Ver campanhas mais antigas'}
        </Button>
      )}
    </div>
  );
}
