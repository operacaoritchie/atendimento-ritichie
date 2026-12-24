-- Automações dentro do CRM: criar, publicar e rodar fluxos, sem depender de outro sistema.
--  * flows: o que está sendo editado. O que roda é a versão publicada (live_version → flow_versions).
--  * flow_people: quem passou por algum fluxo (campos respondidos, etiquetas, pausa do robô).
--  * flow_sessions: em que bloco cada pessoa está. Segue a versão em que começou, mesmo se o fluxo mudar.
--  * flow_events: o que aconteceu, para os números. flow_inbound: avisos já tratados, para não repetir.
-- O servidor não tem sessão: as funções dele exigem o mesmo segredo dos outros webhooks.

create table public.flows (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  nodes jsonb not null default '[]' check (jsonb_typeof(nodes) = 'array' and jsonb_array_length(nodes) <= 300),
  edges jsonb not null default '[]' check (jsonb_typeof(edges) = 'array' and jsonb_array_length(edges) <= 600),
  version integer not null default 0,
  live_version integer,
  published_at timestamptz,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index flows_live_idx on public.flows (published_at) where live_version is not null;
create index flows_created_by_idx on public.flows (created_by);

create table public.flow_versions (
  flow_id uuid not null references public.flows (id) on delete cascade,
  version integer not null,
  name text not null,
  nodes jsonb not null,
  edges jsonb not null,
  published_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (flow_id, version)
);
create index flow_versions_published_by_idx on public.flow_versions (published_by);

create table public.flow_people (
  id uuid primary key default gen_random_uuid(),
  account_id text not null,
  -- O mesmo código de conversa que o CRM usa (no Instagram é o código da pessoa).
  conversation_id text not null,
  platform text not null check (platform in ('instagram', 'whatsapp')),
  username text,
  name text,
  phone text,
  fields jsonb not null default '{}',
  tag_ids uuid[] not null default '{}',
  last_inbound_at timestamptz,
  opted_out_at timestamptz,
  paused_until timestamptz,
  -- Trava: uma mensagem de cada vez por pessoa.
  busy_until timestamptz,
  created_at timestamptz not null default now(),
  unique (account_id, conversation_id)
);

create table public.flow_sessions (
  id uuid primary key default gen_random_uuid(),
  flow_id uuid not null,
  version integer not null,
  person_id uuid not null references public.flow_people (id) on delete cascade,
  status text not null check (status in ('waiting', 'done', 'cancelled')),
  node_id text,
  waiting text check (waiting in ('reply', 'time')),
  wake_at timestamptz,
  vars jsonb not null default '{}',
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (flow_id, version) references public.flow_versions (flow_id, version) on delete cascade
);
create unique index flow_sessions_one_waiting on public.flow_sessions (person_id) where status = 'waiting';
create index flow_sessions_wake_idx on public.flow_sessions (wake_at) where status = 'waiting' and wake_at is not null;
create index flow_sessions_flow_idx on public.flow_sessions (flow_id, version);
create index flow_sessions_person_idx on public.flow_sessions (person_id);

create table public.flow_events (
  id bigint generated always as identity primary key,
  flow_id uuid not null references public.flows (id) on delete cascade,
  person_id uuid references public.flow_people (id) on delete set null,
  node_id text,
  kind text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index flow_events_flow_idx on public.flow_events (flow_id, created_at desc);
create index flow_events_person_idx on public.flow_events (person_id) where person_id is not null;

create table public.flow_inbound (
  event_id text primary key,
  received_at timestamptz not null default now()
);
create index flow_inbound_received_idx on public.flow_inbound (received_at);

alter table public.flows enable row level security;
alter table public.flow_versions enable row level security;
alter table public.flow_people enable row level security;
alter table public.flow_sessions enable row level security;
alter table public.flow_events enable row level security;
alter table public.flow_inbound enable row level security;

revoke all on public.flows, public.flow_versions, public.flow_people, public.flow_sessions, public.flow_events, public.flow_inbound
  from anon, authenticated;
-- O administrador edita direto; publicar e desligar passam pelas funções (por isso a permissão é por coluna).
grant select, delete on public.flows to authenticated;
grant insert (name, nodes, edges), update (name, nodes, edges) on public.flows to authenticated;
grant select on public.flow_versions to authenticated;

create policy flows_select on public.flows for select to authenticated using ((select private.is_admin()));
create policy flows_insert on public.flows for insert to authenticated with check ((select private.is_admin()));
create policy flows_update on public.flows for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
create policy flows_delete on public.flows for delete to authenticated
  using ((select private.is_admin()) and live_version is null);
create policy flow_versions_select on public.flow_versions for select to authenticated using ((select private.is_admin()));

-- updated_at é a revisão que o editor confere: só anda quando o desenho ou o nome mudam.
create or replace function private.flows_touch()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.nodes is distinct from old.nodes or new.edges is distinct from old.edges or new.name is distinct from old.name then
    new.updated_at := clock_timestamp();
  end if;
  return new;
end;
$$;
create trigger flows_touch before update on public.flows for each row execute function private.flows_touch();

create or replace function private.flow_token_ok(p_token text)
returns void language plpgsql stable set search_path = '' as $$
begin
  if not exists (
    select 1 from private.push_webhook_secret s
     where s.token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
  ) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
end;
$$;

-- ── Editor (administrador) ──────────────────────────────────────────────────

create or replace function public.flow_publish(p_id uuid, p_expected timestamptz)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v public.flows;
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores publicam fluxos.' using errcode = '42501';
  end if;
  select * into v from public.flows f where f.id = p_id for update;
  if not found then
    raise exception 'Este fluxo não existe mais.' using errcode = '23514';
  end if;
  if v.updated_at is distinct from p_expected then
    raise exception 'O fluxo mudou em outro lugar. Recarregue antes de publicar.' using errcode = '23514';
  end if;
  insert into public.flow_versions (flow_id, version, name, nodes, edges, published_by)
  values (v.id, v.version + 1, v.name, v.nodes, v.edges, auth.uid());
  update public.flows f set version = v.version + 1, live_version = v.version + 1, published_at = now() where f.id = v.id;
  return v.version + 1;
end;
$$;

-- Desliga: ninguém novo entra e quem estava no meio para de receber.
create or replace function public.flow_unpublish(p_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores desligam fluxos.' using errcode = '42501';
  end if;
  update public.flows f set live_version = null where f.id = p_id;
  update public.flow_sessions s set status = 'cancelled', waiting = null, wake_at = null, updated_at = now()
   where s.flow_id = p_id and s.status = 'waiting';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Lista da tela Automações. `dirty`: há mudança ainda não publicada.
create or replace function public.flow_list()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', f.id, 'name', f.name, 'live', f.live_version is not null, 'updated_at', f.updated_at,
      'published_at', f.published_at, 'nodes', f.nodes,
      'dirty', f.live_version is not null and (f.nodes, f.edges, f.name) is distinct from (v.nodes, v.edges, v.name),
      'started', (select count(*) from public.flow_events e where e.flow_id = f.id and e.kind = 'started'),
      'leads', (select count(distinct e.person_id) from public.flow_events e where e.flow_id = f.id and e.kind = 'lead'),
      'waiting', (select count(*) from public.flow_sessions s where s.flow_id = f.id and s.status = 'waiting')
    ) order by (f.live_version is not null) desc, f.updated_at desc)
    from public.flows f
    left join public.flow_versions v on v.flow_id = f.id and v.version = f.live_version
  ), '[]'::jsonb);
end;
$$;

-- Números de um fluxo: por bloco (vezes e pessoas) e o resumo.
create or replace function public.flow_stats(p_id uuid, p_since timestamptz default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'nodes', coalesce((
      select jsonb_object_agg(x.node_id, x.people) from (
        select e.node_id, count(distinct e.person_id) as people from public.flow_events e
         where e.flow_id = p_id and e.kind = 'node' and e.node_id is not null and (p_since is null or e.created_at >= p_since)
         group by e.node_id
      ) x), '{}'::jsonb),
    'totals', coalesce((
      select jsonb_object_agg(x.kind, x.n) from (
        select e.kind, count(*) as n from public.flow_events e
         where e.flow_id = p_id and e.kind <> 'node' and (p_since is null or e.created_at >= p_since)
         group by e.kind
      ) x), '{}'::jsonb)
  );
end;
$$;

-- ── Atendente x robô ────────────────────────────────────────────────────────

-- Alguém respondeu pelo CRM: o robô para nesta conversa por 24 h (renova a cada resposta).
create or replace function public.flow_human_replied(p_account text, p_conversation text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_person uuid;
begin
  if not (select private.is_approved()) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  update public.flow_people p set paused_until = now() + interval '24 hours'
   where p.account_id = p_account and p.conversation_id = p_conversation
  returning p.id into v_person;
  update public.flow_sessions s set status = 'cancelled', waiting = null, wake_at = null, updated_at = now()
   where s.person_id = v_person and s.status = 'waiting';
end;
$$;

create or replace function public.flow_robot_paused(p_account text, p_conversation text)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select p.paused_until from public.flow_people p
   where (select private.is_approved()) and p.account_id = p_account and p.conversation_id = p_conversation
     and p.paused_until > now();
$$;

create or replace function public.flow_robot_resume(p_account text, p_conversation text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (select private.is_approved()) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  update public.flow_people p set paused_until = null
   where p.account_id = p_account and p.conversation_id = p_conversation;
end;
$$;

-- ── Motor (servidor, com segredo) ───────────────────────────────────────────

create or replace function private.flow_person_json(p public.flow_people)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'accountId', p.account_id, 'conversationId', p.conversation_id, 'platform', p.platform,
    'username', p.username, 'name', p.name, 'phone', p.phone, 'fields', p.fields, 'tagIds', to_jsonb(p.tag_ids),
    'lastInboundAt', p.last_inbound_at, 'optedOut', p.opted_out_at is not null,
    'paused', coalesce(p.paused_until > now(), false)
  );
$$;

create or replace function private.flow_graph(p_flow uuid, p_version integer)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', v.flow_id, 'name', v.name, 'version', v.version, 'nodes', v.nodes, 'edges', v.edges)
    from public.flow_versions v where v.flow_id = p_flow and v.version = p_version;
$$;

-- Chegou uma mensagem ou um comentário. Prende a pessoa e devolve tudo de que o motor precisa.
-- {status: 'duplicate' | 'busy' | 'ok', person, first, session, flows}
create or replace function public.flow_begin(p_token text, p_event jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_event text := nullif(p_event ->> 'eventId', '');
  v_message boolean := p_event ->> 'kind' = 'message';
  v_at timestamptz := least(coalesce((p_event ->> 'at')::timestamptz, now()), now());
  v_flows jsonb;
  v_person public.flow_people;
  v_first boolean;
  v_session public.flow_sessions;
begin
  perform private.flow_token_ok(p_token);
  select jsonb_agg(private.flow_graph(f.id, f.live_version) order by f.published_at)
    into v_flows from public.flows f where f.live_version is not null;
  -- Sem fluxo no ar não há o que fazer: não guarda ninguém.
  if v_flows is null then
    return jsonb_build_object('status', 'idle');
  end if;
  if v_event is not null and exists (select 1 from public.flow_inbound i where i.event_id = v_event) then
    return jsonb_build_object('status', 'duplicate');
  end if;

  insert into public.flow_people as p (account_id, conversation_id, platform, username, name, phone, last_inbound_at)
  values (
    p_event ->> 'accountId', p_event ->> 'conversationId', p_event ->> 'platform',
    nullif(p_event ->> 'username', ''), nullif(left(p_event ->> 'name', 200), ''), nullif(p_event ->> 'phone', ''),
    case when v_message then v_at end
  )
  on conflict (account_id, conversation_id) do nothing
  returning * into v_person;
  v_first := found;
  if not v_first then
    select * into v_person from public.flow_people p
     where p.account_id = p_event ->> 'accountId' and p.conversation_id = p_event ->> 'conversationId' for update;
    if v_person.busy_until > now() then
      return jsonb_build_object('status', 'busy');
    end if;
  end if;
  if v_event is not null then
    insert into public.flow_inbound (event_id) values (v_event) on conflict do nothing;
    if not found then
      return jsonb_build_object('status', 'duplicate');
    end if;
  end if;

  v_first := v_message and v_person.last_inbound_at is null or v_first;
  update public.flow_people p set
    username = coalesce(nullif(p_event ->> 'username', ''), p.username),
    name = coalesce(nullif(left(p_event ->> 'name', 200), ''), p.name),
    phone = coalesce(nullif(p_event ->> 'phone', ''), p.phone),
    last_inbound_at = case when v_message then greatest(p.last_inbound_at, v_at) else p.last_inbound_at end,
    busy_until = now() + interval '90 seconds'
  where p.id = v_person.id
  returning * into v_person;

  select * into v_session from public.flow_sessions s where s.person_id = v_person.id and s.status = 'waiting';
  return jsonb_build_object(
    'status', 'ok', 'person', private.flow_person_json(v_person), 'first', v_first, 'flows', v_flows,
    'session', case when v_session.id is null then null else jsonb_build_object(
      'id', v_session.id, 'nodeId', v_session.node_id, 'waiting', v_session.waiting, 'vars', v_session.vars,
      'flow', private.flow_graph(v_session.flow_id, v_session.version)) end
  );
end;
$$;

-- Fim de uma rodada: guarda onde a pessoa parou, o que respondeu e o que aconteceu, e solta a trava.
create or replace function public.flow_commit(p_token text, p_person uuid, p_result jsonb)
returns void language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_session jsonb := p_result -> 'session';
  v_flow uuid := nullif(v_session ->> 'flowId', '')::uuid;
  v_version integer := (v_session ->> 'version')::integer;
  v_tags uuid[];
  v_lead uuid;
begin
  perform private.flow_token_ok(p_token);
  select coalesce(array_agg(t.id), '{}') into v_tags
    from public.tags t
   where t.id::text in (select jsonb_array_elements_text(coalesce(p_result -> 'tagIds', '[]')));

  update public.flow_people p set
    fields = coalesce(p_result -> 'fields', p.fields),
    tag_ids = case when p_result ? 'tagIds' then v_tags else p.tag_ids end,
    opted_out_at = case (p_result ->> 'optedOut')::boolean when true then coalesce(p.opted_out_at, now()) when false then null else p.opted_out_at end,
    paused_until = case when (p_result ->> 'handoff')::boolean then now() + interval '24 hours' else p.paused_until end,
    busy_until = null
  where p.id = p_person;

  if v_session is not null and jsonb_typeof(v_session) = 'object' then
    -- Uma conversa automática por pessoa: a nova substitui a que estava esperando.
    update public.flow_sessions s set status = case when s.id::text = v_session ->> 'id' then 'done' else 'cancelled' end,
      waiting = null, wake_at = null, updated_at = now()
     where s.person_id = p_person and s.status = 'waiting';
    -- Se desligaram o fluxo durante a rodada, ninguém fica esperando nele.
    if v_session ->> 'status' = 'waiting' and exists (select 1 from public.flows f where f.id = v_flow and f.live_version is not null) then
      insert into public.flow_sessions (flow_id, version, person_id, status, node_id, waiting, wake_at, vars)
      values (v_flow, v_version, p_person, 'waiting', v_session ->> 'nodeId', v_session ->> 'waiting',
              (v_session ->> 'wakeAt')::timestamptz, coalesce(v_session -> 'vars', '{}'));
    end if;
  end if;

  insert into public.flow_events (flow_id, person_id, node_id, kind, detail)
  select (e.value ->> 'flowId')::uuid, p_person, e.value ->> 'nodeId', e.value ->> 'kind', left(e.value ->> 'detail', 300)
    from jsonb_array_elements(coalesce(p_result -> 'events', '[]')) e
   where exists (select 1 from public.flows f where f.id = (e.value ->> 'flowId')::uuid);

  -- Etiqueta nova aparece também no card, se a pessoa já for lead.
  if cardinality(coalesce(v_tags, '{}')) > 0 or p_result ? 'removedTagIds' then
    select private.flow_lead_of(p) into v_lead from public.flow_people p where p.id = p_person;
    if v_lead is not null then
      insert into public.lead_tags (lead_id, tag_id) select v_lead, unnest(v_tags) on conflict do nothing;
      delete from public.lead_tags lt where lt.lead_id = v_lead
        and lt.tag_id::text in (select jsonb_array_elements_text(coalesce(p_result -> 'removedTagIds', '[]')));
    end if;
  end if;
end;
$$;

-- O card desta conversa, seja a principal ou a segunda.
create or replace function private.flow_lead_of(p public.flow_people)
returns uuid language sql stable set search_path = '' as $$
  select coalesce(
    (select l.id from public.leads l where l.account_id = p.account_id and l.conversation_id = p.conversation_id),
    (select c.lead_id from public.lead_conversations c where c.account_id = p.account_id and c.conversation_id = p.conversation_id)
  );
$$;

-- Bloco "Lead no funil": cria o card, ou completa o que já existe. Devolve created | updated | blocked.
create or replace function public.flow_make_lead(p_token text, p_person uuid, p_data jsonb)
returns text language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  p public.flow_people;
  v_stage uuid;
  v_owner uuid;
  v_tags uuid[];
  v_name text := nullif(left(btrim(p_data ->> 'name'), 200), '');
  v_phone text := nullif(p_data ->> 'phone', '');
  v_source jsonb := jsonb_strip_nulls(jsonb_build_object('flowId', p_data ->> 'flowId', 'flowName', p_data ->> 'flowName', 'flowAt', now()));
  v_lead uuid;
  v_direct boolean;
  v_result text;
begin
  perform private.flow_token_ok(p_token);
  select * into p from public.flow_people x where x.id = p_person;
  if not found then
    raise exception 'pessoa não encontrada' using errcode = '22023';
  end if;
  select s.id into v_stage from public.pipeline_stages s where s.id::text = p_data ->> 'stageId' and s.kind = 'open';
  if v_stage is null then
    raise exception 'A etapa escolhida no bloco não existe mais.' using errcode = '23514';
  end if;
  select m.user_id into v_owner from public.team_members m where m.user_id::text = p_data ->> 'ownerId' and m.approved;
  select coalesce(array_agg(t.id), '{}') into v_tags from public.tags t
   where t.id::text in (select jsonb_array_elements_text(coalesce(p_data -> 'tagIds', '[]')));

  perform private.lead_create_lock();
  v_lead := private.flow_lead_of(p);
  v_direct := v_lead is not null;
  if v_lead is null and private.phone_key(coalesce(v_phone, p.phone)) is not null then
    select l.id into v_lead from public.leads l
     where private.phone_key(l.phone) = private.phone_key(coalesce(v_phone, p.phone))
     order by coalesce(l.last_message_at, l.created_at) desc limit 1;
  end if;

  if v_lead is not null then
    update public.leads l set
      phone = coalesce(l.phone, v_phone, p.phone),
      username = coalesce(l.username, p.username),
      name = coalesce(l.name, v_name, p.name),
      source = l.source || v_source,
      stage_id = case when (p_data ->> 'moveExisting')::boolean then v_stage else l.stage_id end,
      owner_id = coalesce(l.owner_id, v_owner)
    where l.id = v_lead;
    if not v_direct then
      insert into public.lead_conversations (account_id, conversation_id, platform, lead_id)
      values (p.account_id, p.conversation_id, p.platform, v_lead) on conflict do nothing;
    end if;
    v_result := 'updated';
  else
    insert into public.leads (account_id, conversation_id, platform, name, phone, username, stage_id, owner_id, source)
    values (p.account_id, p.conversation_id, p.platform, coalesce(v_name, p.name), coalesce(v_phone, p.phone),
            p.username, v_stage, v_owner, v_source)
    returning id into v_lead;
    if v_lead is null then
      return 'blocked';
    end if;
    v_result := 'created';
  end if;

  insert into public.lead_tags (lead_id, tag_id)
  select v_lead, t.id from public.tags t where t.id = any (v_tags || p.tag_ids) on conflict do nothing;
  return v_result;
end;
$$;

-- Quem estava esperando a hora (ou deixou o prazo de resposta passar). Já devolve cada pessoa presa.
create or replace function public.flow_due(p_token text, p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_out jsonb := '[]';
  r record;
begin
  perform private.flow_token_ok(p_token);
  delete from public.flow_inbound i where i.received_at < now() - interval '7 days';
  for r in
    select s, p from public.flow_sessions s join public.flow_people p on p.id = s.person_id
     where s.status = 'waiting' and s.wake_at <= now() and (p.busy_until is null or p.busy_until <= now())
     order by s.wake_at limit least(greatest(p_limit, 1), 50)
     for update of s, p skip locked
  loop
    update public.flow_people x set busy_until = now() + interval '90 seconds' where x.id = (r.p).id;
    -- Tira do relógio antes de rodar: se o servidor cair no meio, a mensagem não sai duas vezes.
    update public.flow_sessions x set wake_at = null, updated_at = now() where x.id = (r.s).id;
    v_out := v_out || jsonb_build_object(
      'person', private.flow_person_json(r.p),
      'session', jsonb_build_object('id', (r.s).id, 'nodeId', (r.s).node_id, 'waiting', (r.s).waiting, 'vars', (r.s).vars,
        'flow', private.flow_graph((r.s).flow_id, (r.s).version)));
  end loop;
  return v_out;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'private.flows_touch()', 'private.flow_token_ok(text)', 'private.flow_person_json(public.flow_people)',
    'private.flow_graph(uuid, integer)', 'private.flow_lead_of(public.flow_people)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array[
    'public.flow_publish(uuid, timestamptz)', 'public.flow_unpublish(uuid)', 'public.flow_list()',
    'public.flow_stats(uuid, timestamptz)', 'public.flow_human_replied(text, text)',
    'public.flow_robot_paused(text, text)', 'public.flow_robot_resume(text, text)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array[
    'public.flow_begin(text, jsonb)', 'public.flow_commit(text, uuid, jsonb)',
    'public.flow_make_lead(text, uuid, jsonb)', 'public.flow_due(text, integer)'
  ] loop
    execute format('revoke execute on function %s from public, authenticated', f);
    execute format('grant execute on function %s to anon', f);
  end loop;
end;
$$;
