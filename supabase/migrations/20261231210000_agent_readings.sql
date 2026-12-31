-- Leitura da IA no card: intenção, o que está pesando e sentimento, marcados pelo Agente de IA enquanto conversa.
-- É um palpite para a equipe. Nada no banco muda de etapa, de dono ou de situação por causa dela.
-- Nasce desligada, e nenhum dado existente é alterado.

alter table public.agent_settings add column readings boolean not null default false;
grant update (readings) on public.agent_settings to authenticated;

-- {"intent", "objection", "feeling", "at"}: só os códigos das listas de src/lib/agent/reading.ts, nunca texto livre.
-- A conferência fica na coluna: vale para o servidor e para quem altera o lead pela API.
alter table public.leads add column ai_reading jsonb constraint leads_ai_reading_check check (ai_reading is null or coalesce(
  jsonb_typeof(ai_reading) = 'object' and ai_reading - array['intent', 'objection', 'feeling', 'at'] = '{}'
  and ai_reading ->> 'intent' in ('agendar', 'comparando', 'duvidas', 'proxima', 'sem_interesse')
  and ai_reading ->> 'objection' in ('preco', 'dor', 'artificial', 'confianca', 'data', 'alguem', 'nada')
  and ai_reading ->> 'feeling' in ('animacao', 'confusao', 'inseguranca', 'irritacao', 'neutro')
  and ai_reading ->> 'at' ~ '^\d{4}-\d\d-\d\dT[0-9:.+-]+$', false));

-- O agente deve marcar a leitura? O servidor pergunta antes de cada resposta.
create function public.agent_reads(p_token text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.flow_token_ok(p_token);
  return coalesce((select s.enabled and s.readings from public.agent_settings s), false);
end;
$$;

-- Guarda no negócio atual da pessoa. Verdadeiro: ela acabou de ficar irritada, e a equipe ainda não foi avisada.
create function public.agent_read(p_token text, p_person uuid, p_data jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_lead uuid;
  v_before text;
begin
  if not public.agent_reads(p_token) then
    return false;
  end if;
  select private.flow_lead_of(p) into v_lead from public.flow_people p where p.id = p_person;
  select l.ai_reading ->> 'feeling' into v_before from public.leads l where l.id = v_lead for update;
  if not found then
    return false;
  end if;
  update public.leads l set ai_reading = jsonb_build_object(
    'intent', p_data ->> 'intent', 'objection', p_data ->> 'objection', 'feeling', p_data ->> 'feeling', 'at', now())
   where l.id = v_lead;
  return p_data ->> 'feeling' = 'irritacao' and v_before is distinct from 'irritacao';
end;
$$;

create or replace function public.agent_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores.' using errcode = '42501';
  end if;
  return (select jsonb_build_object('enabled', s.enabled, 'instagram', s.instagram, 'arrivals', s.arrivals, 'readings', s.readings,
    'limit', s.monthly_limit_usd, 'stoppedAt', s.stopped_at, 'spent', private.agent_month_spent(),
    'replies', (select count(*) from public.agent_replies r
                 where r.created_at >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'))
    from public.agent_settings s);
end;
$$;

revoke execute on function public.agent_reads(text), public.agent_read(text, uuid, jsonb) from public, anon, authenticated;
-- O servidor chama sem sessão, com o segredo do webhook.
grant execute on function public.agent_reads(text), public.agent_read(text, uuid, jsonb) to anon;
