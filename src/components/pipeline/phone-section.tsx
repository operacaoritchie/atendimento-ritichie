'use client';

import { useState } from 'react';
import { Section } from '@/components/pipeline/lead-sections';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useSavePhone } from '@/hooks/useCrm';
import type { Lead } from '@/lib/crm-types';
import { formatPhonePretty } from '@/lib/format';
import type { LeadConversation } from '@/lib/lead-conversations';
import { maybeMissingAreaCode, readPhone, withCountry } from '@/lib/phone';

/** O WhatsApp que a pessoa passou no Direct. Quando ela escrever de lá, a conversa entra neste card. */
export function PhoneSection({ lead, conversations }: { lead: Lead; conversations: LeadConversation[] }) {
  const save = useSavePhone();
  const saved = lead.phone ? formatPhonePretty(lead.phone) : '';
  const [text, setText] = useState(saved);
  const [base, setBase] = useState(saved);
  // O fluxo ou outra pessoa salvou enquanto a ficha estava aberta.
  if (base !== saved) {
    setBase(saved);
    setText(saved);
  }
  // Com o WhatsApp já ligado, o número vem da conversa e não se edita.
  if (lead.platform !== 'instagram' || conversations.some((c) => c.platform === 'whatsapp')) return null;

  const typed = text.trim();
  const digits = readPhone(typed);
  const changed = typed !== saved;
  const invalid = changed && typed !== '' && !digits;

  return (
    <Section title="WhatsApp">
      <form
        className="space-y-1.5 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && !invalid) save.mutate({ personId: lead.person_id, phone: digits ? withCountry(digits) : null });
        }}
      >
        <div className="flex gap-2">
          <Input
            type="tel"
            inputMode="tel"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="(85) 99999-0000"
            aria-label="WhatsApp com DDD"
            aria-invalid={invalid}
            aria-describedby="phone-help"
            maxLength={40}
          />
          <Button type="submit" variant="outline" disabled={!changed || invalid || save.isPending}>
            Salvar
          </Button>
        </div>
        <p id="phone-help" className={invalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {invalid
            ? 'Confira o número: precisa do DDD e de 8 ou 9 dígitos.'
            : changed && digits
              ? `Vai salvar ${formatPhonePretty(withCountry(digits))}.${maybeMissingAreaCode(digits) ? ' DDD 55 é do Rio Grande do Sul: confira se não faltou o DDD.' : ''}`
              : saved
                ? 'Quando a pessoa escrever deste número, a conversa entra neste card.'
                : 'Pegou o número no Direct? Salve aqui para o WhatsApp entrar neste mesmo card.'}
        </p>
      </form>
    </Section>
  );
}
