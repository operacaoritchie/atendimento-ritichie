-- O Agente de IA passa a atender quem escreve a palavra-chave do fluxo, sem lista de números.
-- Continua valendo: começa desligado, limite do mês e só WhatsApp. A lista saiu sem nenhum número cadastrado.

create or replace function public.agent_may_reply(p_token text, p_person uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v public.agent_settings;
begin
  perform private.flow_token_ok(p_token);
  if not exists (select 1 from public.flow_people p where p.id = p_person and p.platform = 'whatsapp') then
    return 'channel';
  end if;
  select * into v from public.agent_settings;
  if not found or not v.enabled then
    return 'off';
  end if;
  return case when private.agent_month_spent() >= v.monthly_limit_usd then 'limit' else 'ok' end;
end;
$$;

drop function public.agent_number_add(text, text);
drop table public.agent_numbers;
