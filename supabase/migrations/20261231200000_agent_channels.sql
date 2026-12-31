-- Agente de IA também no Instagram e na chegada pelo botão "Continuar no WhatsApp", cada um com a sua chave.
-- As duas chaves nascem desligadas: nada muda para quem já é atendido. Nenhum dado existente é alterado.

alter table public.agent_settings
  add column instagram boolean not null default false,
  -- Quem chegou no WhatsApp pelo botão de um fluxo do Instagram.
  add column arrivals boolean not null default false;
grant update (instagram, arrivals) on public.agent_settings to authenticated;

alter table public.agent_replies drop constraint agent_replies_source_check;
alter table public.agent_replies add constraint agent_replies_source_check check (source in ('whatsapp', 'instagram', 'test'));

-- p_where: por onde o fluxo leva até o agente ('whatsapp', 'instagram', 'arrival'). Todas precisam estar abertas.
-- Sem isso, vale o canal da pessoa. 'ok', 'off' (desligado), 'channel' (porta fechada) ou 'limit'.
drop function public.agent_may_reply(text, uuid);
create function public.agent_may_reply(p_token text, p_person uuid, p_where text[] default null)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v public.agent_settings;
  v_where text[];
begin
  perform private.flow_token_ok(p_token);
  select coalesce(p_where, array[p.platform]) into v_where from public.flow_people p where p.id = p_person;
  select * into v from public.agent_settings;
  if v_where is null or not v_where <@ array['whatsapp', 'instagram', 'arrival'] or cardinality(v_where) = 0
     or ('instagram' = any (v_where) and not coalesce(v.instagram, false))
     or ('arrival' = any (v_where) and not coalesce(v.arrivals, false)) then
    return 'channel';
  end if;
  if not coalesce(v.enabled, false) then
    return 'off';
  end if;
  return case when private.agent_month_spent() >= v.monthly_limit_usd then 'limit' else 'ok' end;
end;
$$;

drop function public.agent_test_restart(text, uuid);
create function public.agent_test_restart(p_token text, p_person uuid, p_where text[] default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.agent_may_reply(p_token, p_person, p_where) = 'ok' then
    update public.flow_people p set paused_until = null where p.id = p_person;
  end if;
end;
$$;

-- A origem do registro passa a ser o canal da pessoa.
create or replace function public.agent_log(p_token text, p_person uuid, p_flow uuid, p_data jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform private.flow_token_ok(p_token);
  return private.agent_record(
    case when exists (select 1 from public.flow_people p where p.id = p_person and p.platform = 'instagram') then 'instagram' else 'whatsapp' end,
    p_flow, p_person, p_data);
end;
$$;

create or replace function public.agent_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores.' using errcode = '42501';
  end if;
  return (select jsonb_build_object('enabled', s.enabled, 'instagram', s.instagram, 'arrivals', s.arrivals,
    'limit', s.monthly_limit_usd, 'stoppedAt', s.stopped_at, 'spent', private.agent_month_spent(),
    'replies', (select count(*) from public.agent_replies r
                 where r.created_at >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'))
    from public.agent_settings s);
end;
$$;

-- "Devolver ao robô" precisa saber em que canal a pessoa está.
create or replace function public.flow_last_session(p_token text, p_account text, p_conversation text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.flow_token_ok(p_token);
  return (
    select jsonb_build_object('id', x.id, 'status', x.status, 'nodeId', x.node_id, 'vars', x.vars, 'platform', x.platform,
             'startedAt', x.started_at, 'endedAt', x.updated_at, 'flow', private.flow_graph(x.flow_id, x.version))
      from (select s.*, p.platform from public.flow_sessions s
              join public.flow_people p on p.id = s.person_id
             where p.account_id = p_account and p.conversation_id = p_conversation
             order by s.started_at desc, s.updated_at desc limit 1) x
     where x.status <> 'waiting' and x.updated_at > now() - interval '7 days');
end;
$$;

revoke execute on function public.agent_may_reply(text, uuid, text[]), public.agent_test_restart(text, uuid, text[]) from public, anon, authenticated;
-- O servidor chama sem sessão, com o segredo do webhook.
grant execute on function public.agent_may_reply(text, uuid, text[]), public.agent_test_restart(text, uuid, text[]) to anon;
