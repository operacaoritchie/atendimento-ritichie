-- Bloco "Continuar no WhatsApp": a pessoa sai do Instagram, chega no WhatsApp e o mesmo fluxo continua.
--  * flow_bridges: cada botão enviado, com um código que vale uma vez e por 24 horas.
--  * Quem chega é reconhecido pelo código. Sem ele, pelo telefone que deixou no Instagram, e aí o robô confirma antes.
-- Só acrescenta: nenhuma tabela muda. A única função trocada é flow_results, para o painel contar quem continuou no WhatsApp.

create table public.flow_bridges (
  id uuid primary key default gen_random_uuid(),
  -- As mesmas letras de src/lib/flows/bridge.ts: sem 0, 1, I, L e O, que se confundem.
  code text not null unique check (code ~ '^[2-9A-HJKMNP-Z]{8}$'),
  flow_id uuid not null,
  version integer not null,
  node_id text not null,
  -- A pessoa no Instagram, e quem chegou com o código no WhatsApp.
  origin_id uuid not null references public.flow_people (id) on delete cascade,
  used_by uuid references public.flow_people (id) on delete set null,
  phone_key text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  used_at timestamptz,
  -- Respondeu que não era ela: o telefone não serve mais para reconhecer.
  refused_at timestamptz,
  foreign key (flow_id, version) references public.flow_versions (flow_id, version) on delete cascade
);
create index flow_bridges_origin_idx on public.flow_bridges (origin_id);
create index flow_bridges_flow_idx on public.flow_bridges (flow_id, version);
create index flow_bridges_used_by_idx on public.flow_bridges (used_by) where used_by is not null;
create index flow_bridges_phone_idx on public.flow_bridges (phone_key) where used_at is null and phone_key is not null;

alter table public.flow_bridges enable row level security;
revoke all on public.flow_bridges from anon, authenticated;

create function private.flow_is_live(p_flow uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.flows f where f.id = p_flow and f.live_version is not null);
$$;

-- Guarda o código antes de a mensagem sair. Falso: o código já existe e o servidor sorteia outro.
create function public.flow_bridge_open(p_token text, p_person uuid, p_data jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform private.flow_token_ok(p_token);
  insert into public.flow_bridges (code, flow_id, version, node_id, origin_id, phone_key)
  values (p_data ->> 'code', (p_data ->> 'flowId')::uuid, (p_data ->> 'version')::integer, p_data ->> 'nodeId', p_person,
          private.phone_key(p_data ->> 'phone'))
  on conflict (code) do nothing;
  return found;
end;
$$;

-- Antes de o card do WhatsApp nascer: se o código é de alguém que já tem card, a conversa entra nele.
-- Cobre quem chama de um número diferente do que deixou no Instagram.
create function public.flow_bridge_link(p_token text, p_account text, p_conversation text, p_code text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_lead uuid;
begin
  perform private.flow_token_ok(p_token);
  if coalesce(p_account, '') = '' or coalesce(p_conversation, '') = '' then
    return false;
  end if;
  select private.flow_lead_of(o) into v_lead
    from public.flow_bridges b join public.flow_people o on o.id = b.origin_id
   where b.code = p_code and b.used_at is null and b.expires_at > now() and private.flow_is_live(b.flow_id);
  if v_lead is null then
    return false;
  end if;
  perform private.lead_create_lock();
  if exists (select 1 from public.leads l where l.account_id = p_account and l.conversation_id = p_conversation) then
    return false;
  end if;
  insert into public.lead_conversations (account_id, conversation_id, platform, lead_id)
  values (p_account, p_conversation, 'whatsapp', v_lead) on conflict do nothing;
  return found;
end;
$$;

-- Sem código: alguém deixou este telefone no Instagram nas últimas 24 horas? Não diz nada sobre a pessoa.
create function public.flow_bridge_find(p_token text, p_person uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.flow_token_ok(p_token);
  return (
    select jsonb_build_object('id', b.id, 'nodeId', b.node_id, 'flow', private.flow_graph(b.flow_id, b.version))
      from public.flow_people w
      join public.flow_bridges b on b.phone_key = private.phone_key(w.phone)
      join public.flow_people o on o.id = b.origin_id
     where w.id = p_person and w.platform = 'whatsapp'
       and b.used_at is null and b.refused_at is null and b.expires_at > now() and private.flow_is_live(b.flow_id)
       and o.opted_out_at is null and (o.paused_until is null or o.paused_until <= now())
     order by b.created_at desc limit 1);
end;
$$;

create function public.flow_bridge_refuse(p_token text, p_bridge uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.flow_token_ok(p_token);
  update public.flow_bridges x set refused_at = now()
    from public.flow_bridges b
   where b.id = p_bridge and x.origin_id = b.origin_id and x.phone_key = b.phone_key and x.used_at is null and x.refused_at is null;
end;
$$;

-- A pessoa chegou. Fecha a espera no Instagram e devolve por onde continuar, com as respostas de lá.
--   none    código que não existe: a mensagem segue o caminho normal
--   closed  vencido, usado por outra pessoa ou fluxo desligado
--   mine    ela mesma mandou o código de novo
--   busy    o Instagram desta pessoa está sendo atendido agora: tente de novo
--   team    a equipe já assumiu no Instagram: o robô não fala
--   ok      continua
create function public.flow_bridge_claim(p_token text, p_person uuid, p_code text default null, p_bridge uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  b public.flow_bridges;
  o public.flow_people;
  w public.flow_people;
  v_here uuid;
  v_there uuid;
begin
  perform private.flow_token_ok(p_token);
  select * into b from public.flow_bridges x where x.code = p_code or x.id = p_bridge for update;
  if not found then
    return jsonb_build_object('status', 'none');
  end if;
  if b.used_at is not null then
    return jsonb_build_object('status', case when b.used_by = p_person then 'mine' else 'closed' end);
  end if;
  if b.expires_at <= now() or not private.flow_is_live(b.flow_id) then
    return jsonb_build_object('status', 'closed');
  end if;
  select * into w from public.flow_people x where x.id = p_person;
  if w.platform is distinct from 'whatsapp' then
    return jsonb_build_object('status', 'none');
  end if;
  select * into o from public.flow_people x where x.id = b.origin_id for update;
  if o.busy_until > now() then
    return jsonb_build_object('status', 'busy');
  end if;

  -- O lembrete manda outro código: chegou por um, os outros deste fluxo também se encerram.
  update public.flow_bridges x set used_at = now(), used_by = p_person
   where x.origin_id = o.id and x.flow_id = b.flow_id and x.used_at is null;
  update public.flow_sessions s set status = 'done', waiting = null, wake_at = null, updated_at = now()
   where s.person_id = o.id and s.flow_id = b.flow_id and s.status = 'waiting';

  -- Um card só: a conversa que ainda não tem card entra no da outra. Se as duas já tinham, a equipe fica avisada no card.
  perform private.lead_create_lock();
  v_here := private.flow_lead_of(w);
  v_there := private.flow_lead_of(o);
  if v_here is null and v_there is not null then
    insert into public.lead_conversations (account_id, conversation_id, platform, lead_id)
    values (w.account_id, w.conversation_id, w.platform, v_there) on conflict do nothing;
  elsif v_there is null and v_here is not null then
    insert into public.lead_conversations (account_id, conversation_id, platform, lead_id)
    values (o.account_id, o.conversation_id, o.platform, v_here) on conflict do nothing;
  elsif v_here <> v_there then
    update public.leads l set form_answers = l.form_answers || jsonb_build_object('Também falou pelo Instagram',
      coalesce('@' || o.username, o.name, 'sim') || ' (há outro card desta pessoa)')
     where l.id = v_here;
  end if;

  return jsonb_build_object(
    'status', case when o.opted_out_at is not null or o.paused_until > now() then 'team' else 'ok' end,
    'nodeId', b.node_id, 'flow', private.flow_graph(b.flow_id, b.version),
    'fields', w.fields || o.fields,
    'tagIds', (select coalesce(jsonb_agg(distinct t.id), '[]') from unnest(w.tag_ids || o.tag_ids) as t (id)));
end;
$$;

revoke execute on function private.flow_is_live(uuid) from public, anon, authenticated;
revoke execute on function public.flow_bridge_open(text, uuid, jsonb) from public;
revoke execute on function public.flow_bridge_link(text, text, text, text) from public;
revoke execute on function public.flow_bridge_find(text, uuid) from public;
revoke execute on function public.flow_bridge_refuse(text, uuid) from public;
revoke execute on function public.flow_bridge_claim(text, uuid, text, uuid) from public;
grant execute on function public.flow_bridge_open(text, uuid, jsonb), public.flow_bridge_link(text, text, text, text),
  public.flow_bridge_find(text, uuid), public.flow_bridge_refuse(text, uuid), public.flow_bridge_claim(text, uuid, text, uuid)
  to anon, authenticated;

-- Resultados: igual ao de antes, somando o que a pessoa fez depois de ir para o WhatsApp.
create or replace function public.flow_results(p_id uuid, p_since timestamptz default null, p_goal text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_out jsonb;
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores.' using errcode = '42501';
  end if;

  with starts as materialized (
    select e.person_id, min(e.created_at) as at
      from public.flow_events e
     where e.flow_id = p_id and e.kind = 'started' and e.person_id is not null and (p_since is null or e.created_at >= p_since)
     group by e.person_id
  ),
  -- Tudo o que aconteceu com quem entrou no período, a partir da entrada.
  -- Quem saiu do Instagram e continuou no WhatsApp é a mesma pessoa: o que fez lá conta para quem entrou.
  ev as materialized (
    select s.person_id, e.node_id, e.kind, e.detail
      from public.flow_events e
      left join lateral (
        select b.origin_id from public.flow_bridges b
         where b.flow_id = p_id and b.used_by = e.person_id and b.used_at <= e.created_at
         order by b.used_at desc limit 1) b on true
      join starts s on s.person_id = coalesce(b.origin_id, e.person_id) and e.created_at >= s.at
     where e.flow_id = p_id
  ),
  card as materialized (
    select s.person_id, l.id as lead_id, l.deal_value,
           -- Venda que já existia antes de a pessoa entrar no fluxo não conta.
           coalesce(st.kind = 'won' and l.stage_changed_at >= s.at, false) as won,
           coalesce(nullif(l.source ->> 'adName', ''), nullif(l.source ->> 'campaignName', '')) as ad
      from starts s
      join public.flow_people p on p.id = s.person_id
      left join public.leads l on l.id = private.flow_lead_of(p)
      left join public.pipeline_stages st on st.id = l.stage_id
  ),
  -- Resposta de gente: enviada pelo CRM ou pelo celular. O robô entra no registro como sync/api.
  hand as materialized (
    select e.person_id, e.created_at as at, p.name, p.username, p.phone, p.account_id, p.conversation_id,
           private.flow_lead_of(p) as lead_id,
           (select min(m.occurred_at) from public.message_ledger m
             where m.account_id = p.account_id and m.conversation_id = p.conversation_id and m.direction = 'outgoing'
               and (m.source = 'crm' or m.sent_via is distinct from 'api') and m.occurred_at > e.created_at) as answered_at
      from public.flow_events e
      join public.flow_people p on p.id = e.person_id
     where e.flow_id = p_id and e.kind = 'handoff'
       and e.created_at >= least(coalesce(p_since, '-infinity'::timestamptz), now() - interval '30 days')
  ),
  -- Quem está esperando agora, com a mesma marca que o card mostra. Sem card, vale o registro das mensagens.
  waiting as materialized (
    select distinct on (h.person_id) h.*
      from hand h
      left join public.leads l on l.id = h.lead_id
      left join public.pipeline_stages st on st.id = l.stage_id
     where h.at >= now() - interval '30 days'
       and case when l.id is not null then l.team_called_at is not null and st.kind = 'open'
                else h.answered_at is null and not exists (select 1 from public.flow_events x where x.person_id = h.person_id and x.created_at > h.at) end
     order by h.person_id, h.at desc
  )
  select jsonb_build_object(
    'nodes', (select coalesce(v.nodes, f.nodes) from public.flows f left join public.flow_versions v on v.flow_id = f.id and v.version = f.live_version where f.id = p_id),
    'edges', (select coalesce(v.edges, f.edges) from public.flows f left join public.flow_versions v on v.flow_id = f.id and v.version = f.live_version where f.id = p_id),
    'steps', (select to_jsonb(r.node_ids) from public.flow_result_steps r where r.flow_id = p_id),
    'entered', (select count(*) from starts),
    'entered_before', case when p_since is null then null else (
      select count(distinct e.person_id) from public.flow_events e
       where e.flow_id = p_id and e.kind = 'started' and e.created_at >= p_since - (now() - p_since) and e.created_at < p_since) end,
    'replied', (select count(distinct ev.person_id) from ev where ev.kind in ('choice', 'reply', 'unknown', 'invalid')),
    'reply_since', (select min(e.created_at) from public.flow_events e where e.flow_id = p_id and e.kind in ('choice', 'reply', 'unknown')),
    'won', (select count(distinct c.lead_id) from card c where c.won),
    'won_value', (select coalesce(sum(d.deal_value), 0) from (select distinct c.lead_id, c.deal_value from card c where c.won) d),
    'won_without_value', (select count(distinct c.lead_id) from card c where c.won and c.deal_value is null),
    'not_sent', (select count(*) from ev where ev.kind in ('failed', 'blocked_window')),
    'people', coalesce((select jsonb_object_agg(x.node_id, x.n) from (
      select ev.node_id, count(distinct ev.person_id) as n from ev where ev.kind = 'node' and ev.node_id is not null group by 1) x), '{}'),
    'timeouts', coalesce((select jsonb_object_agg(x.node_id, x.n) from (
      select ev.node_id, count(distinct ev.person_id) as n from ev where ev.kind = 'timeout' and ev.node_id is not null group by 1) x), '{}'),
    'choices', coalesce((select jsonb_agg(jsonb_build_object('node', x.node_id, 'title', x.detail, 'people', x.n) order by x.n desc, x.detail) from (
      select ev.node_id, ev.detail, count(distinct ev.person_id) as n from ev where ev.kind = 'choice' and ev.detail is not null group by 1, 2) x), '[]'),
    'unknown', coalesce((select jsonb_agg(jsonb_build_object('text', x.text, 'node', x.node_id, 'times', x.n) order by x.n desc, x.last desc) from (
      select max(e.detail) as text, (array_agg(e.node_id order by e.created_at desc))[1] as node_id, count(*) as n, max(e.created_at) as last
        from public.flow_events e
       where e.flow_id = p_id and e.kind = 'unknown' and e.detail is not null and (p_since is null or e.created_at >= p_since)
       group by lower(btrim(e.detail, ' .!?')) order by count(*) desc, max(e.created_at) desc limit 12) x), '[]'),
    'ads', coalesce((select jsonb_agg(jsonb_build_object('name', x.ad, 'entered', x.entered, 'goal', x.goal, 'won', x.won, 'value', x.value)
        order by x.won desc, x.goal desc, x.entered desc) from (
      select c.ad, count(*) as entered,
             count(*) filter (where exists (select 1 from ev where ev.person_id = c.person_id and ev.kind = 'node' and ev.node_id = p_goal)) as goal,
             count(distinct c.lead_id) filter (where c.won) as won,
             (select coalesce(sum(d.deal_value), 0) from (select distinct k.lead_id, k.deal_value from card k where k.won and k.ad is not distinct from c.ad) d) as value
        from card c group by c.ad order by 4 desc, 3 desc, 2 desc limit 10) x), '[]'),
    'team', jsonb_build_object(
      'handoffs', (select count(*) from hand h where p_since is null or h.at >= p_since),
      'answered', (select count(*) from hand h where (p_since is null or h.at >= p_since) and h.answered_at is not null),
      'median_minutes', (select round((percentile_cont(0.5) within group (order by extract(epoch from h.answered_at - h.at)) / 60)::numeric)
        from hand h where (p_since is null or h.at >= p_since) and h.answered_at is not null),
      'waiting', (select count(*) from waiting),
      'waiting_list', coalesce((select jsonb_agg(jsonb_build_object(
          'name', coalesce(nullif(w.name, ''), nullif(w.username, ''), w.phone), 'account_id', w.account_id, 'conversation_id', w.conversation_id, 'since', w.at) order by w.at)
        from (select * from waiting order by at limit 20) w), '[]'))
  ) into v_out;
  return v_out;
end;
$$;
