-- Histórico completo do card: o que já era registrado passa a ser lido, e o que faltava passa a ser guardado.
-- Nenhum texto de mensagem entra aqui: só quem falou, quando, e o nome do modelo ou do botão.

-- 1. Disparo: o nome do modelo enviado.
alter table public.message_ledger add column template text check (length(template) <= 200);

-- Mensagem que já estava no registro sem o nome do modelo. Só completa o que falta.
create function public.ledger_mark_templates(p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  if not (select private.is_approved()) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  update public.message_ledger m set template = left(r.template, 200), kind = 'template'
    from jsonb_to_recordset(p_rows) as r(message_id text, template text)
   where m.message_id = r.message_id and m.direction = 'outgoing' and m.template is null and nullif(r.template, '') is not null;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.ledger_mark_templates(jsonb) from public, anon;
grant execute on function public.ledger_mark_templates(jsonb) to authenticated;

-- 2. Disparo feito fora do CRM não é resposta da equipe: a marca de quem espera continua no card.
-- Modelo enviado pela conversa do CRM é alguém da equipe falando com aquela pessoa, e continua valendo.
drop trigger message_ledger_team_answered on public.message_ledger;
create trigger message_ledger_team_answered after insert on public.message_ledger
  for each row when (new.direction = 'outgoing' and (new.source = 'crm' or (new.sent_via is distinct from 'api' and new.template is null)))
  execute function private.ledger_team_answered();

do $g$
declare
  d text := pg_get_functiondef('public.flow_results(uuid,timestamptz,text)'::regprocedure);
  o text := $o$(m.source = 'crm' or m.sent_via is distinct from 'api')$o$;
begin
  if position(o in d) = 0 then
    raise exception 'A definição de flow_results mudou; ajuste a migration.';
  end if;
  execute replace(d, o, $n$(m.source = 'crm' or (m.sent_via is distinct from 'api' and m.template is null))$n$);
end
$g$;

-- 3. "Devolver ao robô" fica registrado, com quem devolveu.
create or replace function public.flow_robot_resume(p_account text, p_conversation text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_lead uuid;
begin
  if not (select private.is_approved()) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  select private.flow_lead_of(p) into v_lead from public.flow_people p
   where p.account_id = p_account and p.conversation_id = p_conversation and p.paused_until > now();
  update public.flow_people p set paused_until = null
   where p.account_id = p_account and p.conversation_id = p_conversation;
  if v_lead is not null then
    insert into public.lead_events (lead_id, user_id, kind) values (v_lead, (select auth.uid()), 'robot_back');
  end if;
  perform private.team_answered(p_account, p_conversation, now() + interval '1 second');
end;
$$;

-- 4. Tudo o que aconteceu nas conversas de um card, do mais antigo ao mais novo, e com quem ele está agora.
create function private.lead_history(p_lead uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as materialized (
    -- O segundo negócio da pessoa não tem conversa própria: usa as dela, a partir do dia em que nasceu.
    select l.id, l.person_id, case when l.conversation_id like 'deal:%' then l.created_at end as since from public.leads l where l.id = p_lead
  ),
  cards as materialized (
    select l.id, l.account_id, l.conversation_id, l.platform
      from me join public.leads l on l.id = me.id or (me.since is not null and l.person_id = me.person_id)
  ),
  conv as materialized (
    select c.account_id, c.conversation_id from cards c where c.conversation_id not like 'deal:%' and private.sees_channel(c.platform)
    union
    select c.account_id, c.conversation_id from cards k join public.lead_conversations c on c.lead_id = k.id where private.sees_channel(c.platform)
  ),
  people as materialized (
    select p.id, p.paused_until, p.opted_out_at from conv join public.flow_people p on p.account_id = conv.account_id and p.conversation_id = conv.conversation_id
  ),
  robot as materialized (
    select e.id, e.created_at, e.kind, e.flow_id, e.node_id, case when e.kind in ('choice', 'handoff') then e.detail end as detail
      from people p join public.flow_events e on e.person_id = p.id, me
     where e.kind in ('started', 'sent', 'choice', 'unknown', 'timeout', 'handoff', 'opted_out', 'failed', 'blocked_window', 'finished')
       and (me.since is null or e.created_at >= me.since)
     order by e.created_at desc, e.id desc limit 400
  ),
  agents as materialized (
    select distinct v.flow_id, n.value ->> 'id' as node_id
      from (select distinct r.flow_id from robot r) f
      join public.flow_versions v on v.flow_id = f.flow_id, jsonb_array_elements(v.nodes) n
     where n.value ->> 'type' = 'agent'
  ),
  msgs as materialized (
    select m.id, m.occurred_at, m.direction, m.source, m.sent_via, m.template, m.kind
      from conv join public.message_ledger m on m.conversation_id = conv.conversation_id and (m.account_id is null or m.account_id = conv.account_id), me
     where me.since is null or m.occurred_at >= me.since
     order by m.occurred_at desc limit 600
  ),
  items as (
    select r.created_at as at, r.id, r.kind, f.name as flow, a.node_id is not null as ai, r.detail
      from robot r join public.flows f on f.id = r.flow_id
      left join agents a on a.flow_id = r.flow_id and a.node_id = r.node_id
    union all
    select m.occurred_at, m.id,
           case when m.direction = 'incoming' then 'lead'
                when m.source = 'crm' then case when m.kind = 'template' then 'team_template' else 'team' end
                when m.template is not null then 'broadcast'
                when m.sent_via is distinct from 'api' then 'team'
                else 'auto' end,
           null, false, m.template
      from msgs m
     -- O que o robô mandou já está nos passos dele: aqui só entra envio automático que não veio de um fluxo.
     where m.direction = 'incoming' or m.source = 'crm' or m.sent_via is distinct from 'api'
        or not exists (select 1 from robot r where r.kind = 'sent' and r.created_at between m.occurred_at - interval '10 seconds' and m.occurred_at + interval '3 minutes')
  )
  select jsonb_build_object(
    'paused', exists (select 1 from people p where p.paused_until > now()),
    'optedOut', exists (select 1 from people p where p.opted_out_at is not null),
    'session', (
      -- Fluxo com o agente: é a IA que responde quando a pessoa escrever.
      select jsonb_build_object('flow', f.name, 'ai', exists (
               select 1 from public.flow_versions v, jsonb_array_elements(v.nodes) n
                where v.flow_id = s.flow_id and v.version = s.version and n.value ->> 'type' = 'agent'))
        from people p join public.flow_sessions s on s.person_id = p.id and s.status = 'waiting' join public.flows f on f.id = s.flow_id
       order by s.started_at desc limit 1),
    'items', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('at', i.at, 'kind', i.kind, 'flow', i.flow, 'ai', nullif(i.ai, false), 'detail', i.detail)) order by i.at, i.id) from items i), '[]'))
$$;

-- Quem não vê o card não vê o histórico: a regra é a da tabela de leads.
create function public.lead_history(p_lead uuid)
returns jsonb language sql stable set search_path = '' as $$
  select private.lead_history(l.id) from public.leads l where l.id = p_lead;
$$;
revoke all on function private.lead_history(uuid), public.lead_history(uuid) from public, anon;
grant execute on function private.lead_history(uuid), public.lead_history(uuid) to authenticated;
