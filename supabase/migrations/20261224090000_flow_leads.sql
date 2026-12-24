-- Leads que vêm de um fluxo de automação (Zernflow): quem passa pelo bloco "Lead no Zerncrm" vira card.
--  * flow_lead_routes: para onde vai quem passa por cada fluxo (funil/etapa, responsável, etiquetas).
--    Fica no CRM, e não no bloco: trocar o destino não mexe no fluxo que está no ar.
--  * flow_lead_deliveries: um registro por aviso recebido, para não repetir. Só guarda nome e telefone
--    enquanto a pessoa aguarda o fluxo ter destino.
--  * lead_conversations: a segunda conversa de um lead (Direct + WhatsApp da mesma pessoa, um card só).
-- Nenhuma tabela existente é alterada; server_save_leads é trocada por uma versão que reconhece a segunda conversa.

create table public.flow_lead_routes (
  flow_id text primary key check (length(flow_id) between 1 and 100),
  flow_name text not null default '' check (length(flow_name) <= 200),
  enabled boolean not null default false,
  stage_id uuid references public.pipeline_stages (id) on delete set null,
  owner_id uuid references auth.users (id) on delete set null,
  tag_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.flow_lead_deliveries (
  id text primary key check (length(id) between 1 and 200),
  flow_id text not null references public.flow_lead_routes (flow_id) on delete cascade,
  result text not null check (result in ('waiting', 'created', 'updated', 'blocked', 'invalid')),
  lead_id uuid references public.leads (id) on delete set null,
  payload jsonb,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  check (payload is null or result = 'waiting')
);
create index flow_lead_deliveries_flow_idx on public.flow_lead_deliveries (flow_id, received_at desc);
create index flow_lead_deliveries_lead_idx on public.flow_lead_deliveries (lead_id) where lead_id is not null;

create table public.lead_conversations (
  account_id text not null,
  conversation_id text not null,
  platform text not null check (platform in ('whatsapp', 'instagram')),
  lead_id uuid not null references public.leads (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (account_id, conversation_id)
);
create index lead_conversations_lead_idx on public.lead_conversations (lead_id);

alter table public.flow_lead_routes enable row level security;
alter table public.flow_lead_deliveries enable row level security;
alter table public.lead_conversations enable row level security;

-- Destinos e avisos: só administrador lê. Ninguém grava direto, só pelas funções abaixo.
create policy flow_lead_routes_select on public.flow_lead_routes for select to authenticated
  using ((select private.is_admin()));
create policy flow_lead_deliveries_select on public.flow_lead_deliveries for select to authenticated
  using ((select private.is_admin()));
-- Segunda conversa: vê quem vê o lead (a consulta a `leads` passa pela regra de lá) e o canal dela.
create policy lead_conversations_select on public.lead_conversations for select to authenticated
  using (
    (select private.is_approved())
    and private.sees_channel(platform)
    and exists (select 1 from public.leads l where l.id = lead_id)
  );
revoke all on public.flow_lead_routes, public.flow_lead_deliveries, public.lead_conversations from anon, authenticated;
grant select on public.flow_lead_routes, public.flow_lead_deliveries, public.lead_conversations to authenticated;

-- Uma criação de lead por vez: o aviso do Instagram e a primeira mensagem do WhatsApp da mesma pessoa podem
-- chegar no mesmo segundo, e sem a trava nasceriam dois cards. Vale até o fim da transação.
create or replace function private.lead_create_lock()
returns void
language sql
set search_path = ''
as $$
  select pg_advisory_xact_lock(7240912240901);
$$;

-- Decide o que fazer com uma pessoa que passou pelo fluxo, já com destino escolhido.
create or replace function private.flow_lead_apply(
  p_route public.flow_lead_routes, p_item jsonb, out result text, out lead_id uuid
)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_platform text := coalesce(nullif(p_item ->> 'platform', ''), 'instagram');
  v_account text := nullif(p_item ->> 'account_id', '');
  v_person text := nullif(p_item ->> 'person_id', '');
  v_name text := nullif(left(btrim(p_item ->> 'name'), 200), '');
  v_user text := nullif(ltrim(btrim(p_item ->> 'username'), '@'), '');
  v_phone text := nullif(p_item ->> 'phone', '');
  v_key text := private.phone_key(p_item ->> 'phone');
  v_at timestamptz := least(coalesce((p_item ->> 'captured_at')::timestamptz, now()), now());
  v_source jsonb;
  v_lead uuid;
  v_has_direct boolean;
begin
  if v_key is null or (v_platform = 'instagram' and (v_account is null or v_person is null)) then
    result := 'invalid';
    return;
  end if;
  v_source := jsonb_build_object('flowId', p_route.flow_id, 'flowName', p_route.flow_name, 'flowAt', v_at);
  perform private.lead_create_lock();

  if v_platform = 'instagram' then
    select l.id into v_lead from public.leads l where l.account_id = v_account and l.conversation_id = v_person;
    if v_lead is null then
      select c.lead_id into v_lead from public.lead_conversations c
       where c.account_id = v_account and c.conversation_id = v_person;
    end if;
  end if;
  v_has_direct := v_lead is not null;
  if v_lead is null then
    select l.id into v_lead from public.leads l
     where private.phone_key(l.phone) = v_key
     order by coalesce(l.last_message_at, l.created_at) desc
     limit 1;
  end if;

  if v_lead is not null then
    -- Já está no CRM: etapa, responsável e valor ficam como estão.
    update public.leads l set
      phone = coalesce(l.phone, v_phone),
      username = coalesce(l.username, v_user),
      name = coalesce(l.name, v_name),
      source = l.source || v_source
    where l.id = v_lead;
    if v_platform = 'instagram' and not v_has_direct then
      insert into public.lead_conversations (account_id, conversation_id, platform, lead_id)
      values (v_account, v_person, 'instagram', v_lead)
      on conflict do nothing;
    end if;
    result := 'updated';
  elsif v_platform <> 'instagram' then
    -- No WhatsApp o card nasce na primeira mensagem, por outro aviso. Se ainda não chegou, quem chamou tenta de novo.
    raise exception 'o card desta conversa ainda não existe' using errcode = 'P0002';
  else
    -- Os gatilhos da tabela cuidam do contato excluído (devolvem nada) e das automações por origem.
    insert into public.leads (
      account_id, conversation_id, platform, name, phone, username, stage_id, owner_id, source, created_at
    ) values (
      v_account, v_person, 'instagram', v_name, v_phone, v_user, p_route.stage_id, p_route.owner_id, v_source, v_at
    )
    returning id into v_lead;
    if v_lead is null then
      result := 'blocked';
      return;
    end if;
    result := 'created';
  end if;

  insert into public.lead_tags (lead_id, tag_id)
  select v_lead, t.id from public.tags t where t.id = any (p_route.tag_ids)
  on conflict do nothing;
  lead_id := v_lead;
end;
$$;

-- Aviso de um fluxo. Quem chama é o servidor do CRM, sem sessão, com o mesmo segredo dos outros webhooks.
-- Fluxo sem destino (ou desligado) deixa a pessoa aguardando: entra quando o destino for escolhido.
create or replace function public.flow_lead_receive(p_token text, p_item jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_route public.flow_lead_routes;
  v_id text := nullif(p_item ->> 'delivery_id', '');
  v_flow text := nullif(p_item ->> 'flow_id', '');
  v_result text;
  v_lead uuid;
begin
  if not exists (
    select 1 from private.push_webhook_secret s
     where s.token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
  ) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if v_id is null or v_flow is null then
    raise exception 'aviso sem identificação' using errcode = '22023';
  end if;

  insert into public.flow_lead_routes as r (flow_id, flow_name) values (v_flow, left(coalesce(p_item ->> 'flow_name', ''), 200))
  on conflict (flow_id) do update
    set flow_name = case when excluded.flow_name <> '' then excluded.flow_name else r.flow_name end
  returning * into v_route;

  insert into public.flow_lead_deliveries (id, flow_id, result, payload)
  values (v_id, v_flow, 'waiting', p_item)
  on conflict (id) do nothing;
  if not found then
    return 'duplicate';
  end if;

  if private.phone_key(p_item ->> 'phone') is null then
    v_result := 'invalid';
  elsif not v_route.enabled or v_route.stage_id is null then
    return 'waiting';
  else
    select a.result, a.lead_id into v_result, v_lead from private.flow_lead_apply(v_route, p_item) a;
  end if;
  update public.flow_lead_deliveries d
     set result = v_result, lead_id = v_lead, payload = null, processed_at = now()
   where d.id = v_id;
  return v_result;
end;
$$;

-- Salva o destino de um fluxo e, se ele ficou ligado, põe no funil quem estava aguardando.
create or replace function public.flow_route_save(
  p_flow_id text, p_flow_name text, p_enabled boolean, p_stage uuid, p_owner uuid, p_tags uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_route public.flow_lead_routes;
  v_wait record;
  v_result text;
  v_lead uuid;
  v_created integer := 0;
  v_updated integer := 0;
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores escolhem o destino dos fluxos.' using errcode = '42501';
  end if;
  if p_enabled and p_stage is null then
    raise exception 'Escolha a etapa antes de ligar o fluxo.' using errcode = '23514';
  end if;
  if p_stage is not null and not exists (
    select 1 from public.pipeline_stages s where s.id = p_stage and s.kind = 'open'
  ) then
    raise exception 'O lead só pode entrar em uma etapa em andamento.' using errcode = '23514';
  end if;
  if p_owner is not null and not exists (
    select 1 from public.team_members m where m.user_id = p_owner and m.approved
  ) then
    raise exception 'O responsável precisa ser alguém aprovado na equipe.' using errcode = '23514';
  end if;

  insert into public.flow_lead_routes as r (flow_id, flow_name, enabled, stage_id, owner_id, tag_ids)
  values (p_flow_id, left(coalesce(p_flow_name, ''), 200), p_enabled, p_stage, p_owner, coalesce(p_tags, '{}'))
  on conflict (flow_id) do update set
    flow_name = case when excluded.flow_name <> '' then excluded.flow_name else r.flow_name end,
    enabled = excluded.enabled, stage_id = excluded.stage_id, owner_id = excluded.owner_id,
    tag_ids = excluded.tag_ids, updated_at = now()
  returning * into v_route;

  if v_route.enabled then
    for v_wait in
      select d.id, d.payload from public.flow_lead_deliveries d
       where d.flow_id = p_flow_id and d.result = 'waiting' and d.payload is not null
       order by d.received_at
       for update skip locked
    loop
      begin
        select a.result, a.lead_id into v_result, v_lead from private.flow_lead_apply(v_route, v_wait.payload) a;
        update public.flow_lead_deliveries d
           set result = v_result, lead_id = v_lead, payload = null, processed_at = now()
         where d.id = v_wait.id;
        if v_result = 'created' then v_created := v_created + 1; end if;
        if v_result = 'updated' then v_updated := v_updated + 1; end if;
      exception when no_data_found then
        null; -- Continua aguardando: o card do WhatsApp ainda não existe.
      end;
    end loop;
  end if;
  return jsonb_build_object('created', v_created, 'updated', v_updated);
end;
$$;

-- Traz quem já tinha passado pelo fluxo. Sem p_commit só conta: faz tudo e desfaz, então a prévia usa a mesma regra.
create or replace function public.flow_leads_import(p_flow_id text, p_items jsonb, p_commit boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_route public.flow_lead_routes;
  v_item jsonb;
  v_id text;
  v_result text;
  v_lead uuid;
  v_counts jsonb := '{"created":0,"updated":0,"invalid":0,"blocked":0,"duplicate":0}';
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores importam contatos.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 2000 then
    raise exception 'lista de contatos inválida' using errcode = '22023';
  end if;
  select * into v_route from public.flow_lead_routes r where r.flow_id = p_flow_id;
  if not found or not v_route.enabled or v_route.stage_id is null then
    raise exception 'Escolha o destino e ligue o fluxo antes de importar.' using errcode = '23514';
  end if;

  begin
    for v_item in select x.value from jsonb_array_elements(p_items) as x loop
      v_lead := null;
      v_id := left('import:' || p_flow_id || ':' || coalesce(v_item ->> 'contact_id', ''), 200);
      insert into public.flow_lead_deliveries (id, flow_id, result) values (v_id, p_flow_id, 'waiting')
      on conflict (id) do nothing;
      if not found then
        v_result := 'duplicate';
      else
        select a.result, a.lead_id into v_result, v_lead from private.flow_lead_apply(v_route, v_item) a;
        update public.flow_lead_deliveries d
           set result = v_result, lead_id = v_lead, processed_at = now()
         where d.id = v_id;
      end if;
      v_counts := jsonb_set(v_counts, array[v_result], to_jsonb((v_counts ->> v_result)::integer + 1));
    end loop;
    if not p_commit then
      raise exception 'previa' using errcode = 'ZC001';
    end if;
  exception when sqlstate 'ZC001' then
    null; -- Prévia: tudo acima foi desfeito, só a contagem fica.
  end;
  return v_counts;
end;
$$;

-- Destinos com a saúde de cada fluxo: últimas 24 h e quem aguarda.
create or replace function public.flow_leads_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(
      to_jsonb(r) || jsonb_build_object(
        'waiting', (select count(*) from public.flow_lead_deliveries d where d.flow_id = r.flow_id and d.result = 'waiting'),
        'last_at', (select max(d.received_at) from public.flow_lead_deliveries d where d.flow_id = r.flow_id),
        'day', (
          select coalesce(jsonb_object_agg(x.result, x.n), '{}'::jsonb) from (
            select d.result, count(*) as n from public.flow_lead_deliveries d
             where d.flow_id = r.flow_id and d.received_at > now() - interval '24 hours'
             group by d.result
          ) x
        )
      ) order by r.created_at
    ) from public.flow_lead_routes r
  ), '[]'::jsonb);
end;
$$;

revoke execute on function private.lead_create_lock() from public, anon, authenticated;
revoke execute on function private.flow_lead_apply(public.flow_lead_routes, jsonb) from public, anon, authenticated;
revoke execute on function public.flow_lead_receive(text, jsonb) from public, authenticated;
grant execute on function public.flow_lead_receive(text, jsonb) to anon;
revoke execute on function public.flow_route_save(text, text, boolean, uuid, uuid, uuid[]) from public, anon;
grant execute on function public.flow_route_save(text, text, boolean, uuid, uuid, uuid[]) to authenticated;
revoke execute on function public.flow_leads_import(text, jsonb, boolean) from public, anon;
grant execute on function public.flow_leads_import(text, jsonb, boolean) to authenticated;
revoke execute on function public.flow_leads_overview() from public, anon;
grant execute on function public.flow_leads_overview() to authenticated;

-- Igual à versão anterior, mais: a segunda conversa de um lead e o lead do Instagram achado pelo telefone.
create or replace function public.server_save_leads(p_token text, p_leads jsonb, p_touch_only boolean default false)
returns table (conversation_id text, result text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  item jsonb;
  v_account text;
  v_conv text;
  v_at timestamptz;
  v_ctwa timestamptz;
  v_stage uuid;
  v_lead public.leads%rowtype;
  v_card uuid;
  v_direct uuid;
  v_result text;
begin
  if not exists (
    select 1 from private.push_webhook_secret s
     where s.token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
  ) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if jsonb_typeof(p_leads) is distinct from 'array' or jsonb_array_length(p_leads) > 1000 then
    raise exception 'lista de leads inválida' using errcode = '22023';
  end if;

  select st.id into v_stage from public.pipeline_stages st where st.slug = 'novo-lead';

  for item in select x.value from jsonb_array_elements(p_leads) as x loop
    v_account := nullif(item ->> 'account_id', '');
    v_conv := nullif(item ->> 'conversation_id', '');
    if v_account is null or v_conv is null then
      continue;
    end if;
    v_at := (item ->> 'last_message_at')::timestamptz;
    v_ctwa := (item ->> 'ctwa_captured_at')::timestamptz;

    select l.* into v_lead from public.leads l
     where l.account_id = v_account and l.conversation_id = v_conv
       for update;

    if found then
      if v_at is not null and (v_lead.last_message_at is null or v_at > v_lead.last_message_at) then
        update public.leads l set
          last_message = left(item ->> 'last_message', 500),
          last_message_at = v_at,
          last_direction = coalesce(item ->> 'last_direction', l.last_direction),
          name = coalesce(nullif(left(item ->> 'name', 200), ''), l.name),
          picture_url = coalesce(nullif(item ->> 'picture_url', ''), l.picture_url),
          ctwa_captured_at = coalesce(v_ctwa, l.ctwa_captured_at)
        where l.id = v_lead.id;
        v_result := 'updated';
      else
        v_result := 'unchanged';
      end if;

    elsif exists (
      select 1 from public.lead_conversations c where c.account_id = v_account and c.conversation_id = v_conv
    ) then
      -- Segunda conversa de um lead: só a última mensagem anda, e nunca para trás.
      update public.leads l set
        last_message = left(item ->> 'last_message', 500),
        last_message_at = v_at,
        last_direction = coalesce(item ->> 'last_direction', l.last_direction)
      from public.lead_conversations c
      where c.account_id = v_account and c.conversation_id = v_conv and l.id = c.lead_id
        and v_at is not null and (l.last_message_at is null or v_at > l.last_message_at);
      v_result := case when found then 'updated' else 'unchanged' end;

    elsif p_touch_only then
      v_result := 'missing';

    else
      -- Card que veio só do formulário da mesma pessoa: ganha a conversa em vez de nascer outro.
      perform private.lead_create_lock();
      v_card := null;
      v_direct := null;
      if private.phone_key(item ->> 'phone') is not null then
        select l.id into v_card from public.leads l
         where l.conversation_id like 'form:%'
           and private.phone_key(l.phone) = private.phone_key(item ->> 'phone')
         order by l.created_at
         limit 1
           for update;
        if v_card is null then
          -- A pessoa deixou o telefone no Instagram e agora escreveu no WhatsApp: mesmo card, segunda conversa.
          select l.id into v_direct from public.leads l
           where l.platform = 'instagram'
             and private.phone_key(l.phone) = private.phone_key(item ->> 'phone')
           order by l.created_at
           limit 1
             for update;
        end if;
      end if;

      if v_card is not null then
        update public.leads l set
          account_id = v_account,
          conversation_id = v_conv,
          name = coalesce(nullif(left(item ->> 'name', 200), ''), l.name),
          source = l.source || coalesce(item -> 'source', '{}'::jsonb),
          ctwa_captured_at = v_ctwa,
          last_message = left(item ->> 'last_message', 500),
          last_message_at = v_at,
          last_direction = coalesce(item ->> 'last_direction', l.last_direction),
          picture_url = coalesce(nullif(item ->> 'picture_url', ''), l.picture_url),
          messages_synced_at = null,
          ledger_synced_at = null
        where l.id = v_card;
        v_result := 'merged';
      elsif v_direct is not null then
        -- Clique de anúncio e origem do WhatsApp não entram: lead do Instagram não manda evento à Meta.
        insert into public.lead_conversations (account_id, conversation_id, platform, lead_id)
        values (v_account, v_conv, 'whatsapp', v_direct)
        on conflict do nothing;
        update public.leads l set
          last_message = left(item ->> 'last_message', 500),
          last_message_at = v_at,
          last_direction = coalesce(item ->> 'last_direction', l.last_direction),
          messages_synced_at = null
        where l.id = v_direct and v_at is not null and (l.last_message_at is null or v_at > l.last_message_at);
        v_result := 'merged';
      else
        -- Os gatilhos da tabela cuidam do resto: contato excluído, responsável e etiquetas da automação.
        insert into public.leads (
          account_id, conversation_id, platform, name, phone, username, stage_id, source, form_answers,
          last_message, last_message_at, last_direction, picture_url, ctwa_captured_at
        ) values (
          v_account, v_conv, 'whatsapp', nullif(left(item ->> 'name', 200), ''),
          nullif(item ->> 'phone', ''), nullif(item ->> 'phone', ''), v_stage,
          coalesce(item -> 'source', '{}'::jsonb), coalesce(item -> 'form_answers', '{}'::jsonb),
          left(item ->> 'last_message', 500), v_at, item ->> 'last_direction',
          nullif(item ->> 'picture_url', ''), v_ctwa
        )
        on conflict (account_id, conversation_id) do nothing;
        v_result := case when found then 'created' else 'skipped' end;
      end if;
    end if;

    conversation_id := v_conv;
    result := v_result;
    return next;
  end loop;
end;
$$;

revoke execute on function public.server_save_leads(text, jsonb, boolean) from public;
grant execute on function public.server_save_leads(text, jsonb, boolean) to anon, authenticated;
