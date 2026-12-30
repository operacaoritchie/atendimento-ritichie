-- Uma pessoa, vários negócios.
--  * Cada linha de `leads` passa a ser um NEGÓCIO (funil, etapa, valor, responsável). `person_id` diz de quem é:
--    linhas com o mesmo person_id são da mesma pessoa. Quem já existe vira uma pessoa com um negócio.
--  * A conversa continua em um negócio só (a chave conta + conversa é única). O segundo negócio guarda uma
--    conversa provisória, `deal:<id>`, e a tela acha as conversas pela pessoa (função lead_links).
--  * Juntar sozinho, só com prova forte: o número da própria conversa do WhatsApp ou o código do botão do Direct.
--    Telefone digitado não junta: a tela avisa e alguém da equipe confirma (função person_merge).
-- Aplicar ANTES do deploy do código: o código antigo continua funcionando com ela.

-- 1. De quem é cada negócio ------------------------------------------------------------------------------

alter table public.leads add column person_id uuid;

-- Sem os gatilhos, para não mexer em updated_at de todo mundo.
alter table public.leads disable trigger user;
update public.leads set person_id = id;
-- Já repetidos com prova forte: o mesmo número em conversas de verdade do WhatsApp.
update public.leads l set person_id = g.first_id
  from (
    select private.phone_key(phone) as k, (array_agg(id order by created_at, id))[1] as first_id
      from public.leads
     where platform = 'whatsapp' and conversation_id not like 'form:%' and private.phone_key(phone) is not null
     group by 1 having count(*) > 1
  ) g
 where l.platform = 'whatsapp' and l.conversation_id not like 'form:%' and private.phone_key(l.phone) = g.k;
alter table public.leads enable trigger user;

alter table public.leads alter column person_id set not null;
create index leads_person_id_idx on public.leads (person_id);

-- Conversa de verdade, e não a provisória do formulário ou do segundo negócio.
create or replace function private.real_conversation(p_conversation text)
returns boolean language sql immutable set search_path = '' as $$
  select p_conversation not like 'form:%' and p_conversation not like 'deal:%'
$$;

-- A pessoa que já escreveu deste número pelo WhatsApp. Quem só vê os próprios leads não descobre nada por aqui.
create or replace function private.known_person(p_platform text, p_conversation text, p_phone text)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare
  k text := private.phone_key(p_phone);
begin
  if k is null or p_platform <> 'whatsapp' or not private.real_conversation(p_conversation) then
    return null;
  end if;
  if (select auth.uid()) is not null and not (select private.sees_all_leads()) then
    return null;
  end if;
  return (
    select l.person_id from public.leads l
     where l.platform = 'whatsapp' and l.conversation_id not like 'form:%' and private.phone_key(l.phone) = k
     order by l.created_at limit 1
  );
end;
$$;

-- Pela sessão de alguém, a pessoa não é escolhida nem trocada: só as funções abaixo fazem isso.
-- Sem security definer, de propósito: current_user precisa ser quem chamou.
create or replace function private.leads_set_person()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if current_user in ('anon', 'authenticated') then
      new.person_id := old.person_id;
    end if;
    return new;
  end if;
  if current_user in ('anon', 'authenticated') then
    new.person_id := null;
  end if;
  if new.person_id is null then
    new.person_id := coalesce(private.known_person(new.platform, new.conversation_id, new.phone), new.id);
  end if;
  return new;
end;
$$;
create trigger leads_person before insert or update of person_id on public.leads
  for each row execute function private.leads_set_person();

-- 2. O que é da pessoa anda junto em todos os negócios dela ------------------------------------------------

create or replace function private.leads_share_person()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Nome, @ e foto: só para o negócio sem conversa própria, senão o do Direct e o do WhatsApp brigariam.
  if new.name is distinct from old.name or new.username is distinct from old.username
     or new.picture_url is distinct from old.picture_url then
    update public.leads s set
      name = coalesce(new.name, s.name),
      username = coalesce(new.username, s.username),
      picture_url = coalesce(new.picture_url, s.picture_url)
    where s.person_id = new.person_id and s.id <> new.id and s.conversation_id like 'deal:%'
      and (s.name, s.username, s.picture_url) is distinct from
          (coalesce(new.name, s.name), coalesce(new.username, s.username), coalesce(new.picture_url, s.picture_url));
  end if;
  if new.phone is distinct from old.phone and new.phone is not null then
    update public.leads s set phone = new.phone
     where s.person_id = new.person_id and s.id <> new.id and s.phone is null;
  end if;
  -- Última mensagem: o negócio sem conversa própria mostra a mais nova da pessoa, e nunca anda para trás.
  if new.last_message_at is not null
     and (new.last_message_at is distinct from old.last_message_at or new.last_direction is distinct from old.last_direction) then
    update public.leads s set
      last_message = new.last_message, last_message_at = new.last_message_at, last_direction = new.last_direction
    where s.person_id = new.person_id and s.id <> new.id and s.conversation_id like 'deal:%'
      and (s.last_message_at is null or s.last_message_at < new.last_message_at
        or (s.last_message_at = new.last_message_at and s.last_direction is distinct from new.last_direction));
  end if;
  return null;
end;
$$;
create trigger leads_share_person
  after update of name, username, picture_url, phone, last_message_at, last_direction on public.leads
  for each row execute function private.leads_share_person();

-- Apagar um negócio não leva a conversa embora quando a pessoa tem outro.
create or replace function private.leads_keep_conversation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_heir uuid;
begin
  if tg_when = 'BEFORE' then
    select l.id into v_heir from public.leads l
     where l.person_id = old.person_id and l.id <> old.id
     order by (l.conversation_id like 'deal:%') desc, l.created_at limit 1;
    if v_heir is not null then
      update public.lead_conversations c set lead_id = v_heir where c.lead_id = old.id;
      if private.real_conversation(old.conversation_id) then
        insert into public.lead_conversations (account_id, conversation_id, platform, lead_id)
        values (old.account_id, old.conversation_id, old.platform, v_heir) on conflict do nothing;
      end if;
    end if;
    return old;
  end if;
  -- Depois de apagada a linha, a chave está livre: o herdeiro sem conversa própria fica com ela.
  if private.real_conversation(old.conversation_id) then
    update public.leads l set
      account_id = old.account_id, conversation_id = old.conversation_id, platform = old.platform,
      messages_synced_at = null, ledger_synced_at = null
    from public.lead_conversations c
    where c.account_id = old.account_id and c.conversation_id = old.conversation_id
      and l.id = c.lead_id and l.conversation_id like 'deal:%';
    if found then
      delete from public.lead_conversations c where c.account_id = old.account_id and c.conversation_id = old.conversation_id;
    end if;
  end if;
  return null;
end;
$$;
create trigger leads_keep_conversation before delete on public.leads
  for each row execute function private.leads_keep_conversation();
create trigger leads_pass_conversation after delete on public.leads
  for each row execute function private.leads_keep_conversation();

-- As automações olham de onde a pessoa veio. O segundo negócio não é uma chegada nova.
drop trigger leads_automation_owner on public.leads;
create trigger leads_automation_owner before insert on public.leads
  for each row when (new.conversation_id not like 'deal:%') execute function private.automation_set_owner();
drop trigger leads_automation_tags on public.leads;
create trigger leads_automation_tags after insert on public.leads
  for each row when (new.conversation_id not like 'deal:%') execute function private.automation_add_tags();

-- 3. Quem vê o quê -----------------------------------------------------------------------------------------

-- A mesma regra de leitura da tabela leads, para as funções que rodam como dono do banco.
create or replace function private.sees_lead(p_owner uuid, p_platform text)
returns boolean language sql stable security definer set search_path = '' as $$
  select (select private.is_approved())
     and ((select private.sees_all_leads()) or p_owner = (select auth.uid()))
     and private.sees_channel(p_platform)
$$;

-- As conversas de cada negócio que a pessoa logada vê, fora a dele mesmo. Vem em uma linha só, sem limite de página.
-- Quem cuida de um negócio vê as conversas da pessoa inteira, nos canais liberados para ele.
create or replace function public.lead_links()
returns jsonb language sql stable security definer set search_path = '' as $$
  with ch as (
    select x.p, private.sees_channel(x.p) as ok from (values ('whatsapp'), ('instagram')) x (p)
  ),
  mine as (
    select l.id, l.person_id, l.account_id, l.conversation_id
      from public.leads l join ch on ch.p = l.platform and ch.ok
     where (select private.is_approved()) and ((select private.sees_all_leads()) or l.owner_id = (select auth.uid()))
  ),
  talks as (
    select l.person_id, l.account_id, l.conversation_id, l.platform
      from public.leads l where private.real_conversation(l.conversation_id)
    union
    select l.person_id, c.account_id, c.conversation_id, c.platform
      from public.lead_conversations c join public.leads l on l.id = c.lead_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'account_id', t.account_id, 'conversation_id', t.conversation_id, 'platform', t.platform, 'lead_id', m.id)), '[]')
    from mine m
    join talks t on t.person_id = m.person_id
    join ch on ch.p = t.platform and ch.ok
   where (t.account_id, t.conversation_id) is distinct from (m.account_id, m.conversation_id)
$$;

-- 4. O robô e os vários negócios ---------------------------------------------------------------------------

-- O negócio atual de quem está conversando: o aberto mais novo entre o card desta conversa e os abertos depois dele.
-- O card de outra conversa da mesma pessoa só vale se não houver esses. Sem nenhum aberto, o mais novo.
create or replace function private.current_deal(p_lead uuid)
returns uuid language sql stable set search_path = '' as $$
  select l.id
    from public.leads o
    join public.leads l on l.person_id = o.person_id
    join public.pipeline_stages s on s.id = l.stage_id
   where o.id = p_lead
   order by (s.kind = 'open') desc, (l.id = o.id or l.conversation_id like 'deal:%') desc, l.created_at desc, l.id limit 1
$$;

create or replace function private.flow_lead_of(p public.flow_people)
returns uuid language sql stable set search_path = '' as $$
  select private.current_deal(coalesce(
    (select l.id from public.leads l where l.account_id = p.account_id and l.conversation_id = p.conversation_id),
    (select c.lead_id from public.lead_conversations c where c.account_id = p.account_id and c.conversation_id = p.conversation_id)
  ));
$$;

-- A equipe respondeu: o aviso sai de todos os negócios da pessoa.
create or replace function private.team_answered(p_account text, p_conversation text, p_at timestamptz)
returns void language sql security definer set search_path = '' as $$
  update public.leads l set team_called_at = null
   where l.team_called_at < p_at
     and l.person_id in (
       select o.person_id from public.leads o
        where o.conversation_id = p_conversation and (p_account is null or o.account_id = p_account)
       union
       select o.person_id from public.lead_conversations c join public.leads o on o.id = c.lead_id
        where c.conversation_id = p_conversation and (p_account is null or c.account_id = p_account));
$$;

-- Abre mais um negócio para a pessoa do negócio p_from. Devolve nulo se o contato está bloqueado.
create or replace function private.open_deal(p_from uuid, p_stage uuid, p_owner uuid, p_source jsonb, p_answers jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_id uuid := gen_random_uuid();
  v_out uuid;
begin
  insert into public.leads (id, person_id, account_id, conversation_id, platform, name, phone, username, picture_url,
                            stage_id, owner_id, source, form_answers, last_message, last_message_at, last_direction)
  select v_id, l.person_id, l.account_id, 'deal:' || v_id, l.platform, l.name, l.phone, l.username, l.picture_url,
         p_stage, coalesce(p_owner, l.owner_id), p_source, p_answers, l.last_message, l.last_message_at, l.last_direction
    from public.leads l where l.id = p_from
  returning id into v_out;
  return v_out;
end;
$$;

-- Igual à versão anterior, mais: o bloco que manda para OUTRO funil abre outro negócio, em vez de tirar a pessoa
-- do funil em que ela está. O card que ainda está em "Novo lead" continua sendo só movido: ninguém trabalhou nele.
create or replace function public.flow_make_lead(p_token text, p_person uuid, p_data jsonb)
returns text language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  p public.flow_people;
  v_stage uuid;
  v_pipeline uuid;
  v_owner uuid;
  v_tags uuid[];
  v_name text := nullif(left(btrim(p_data ->> 'name'), 200), '');
  v_phone text := nullif(p_data ->> 'phone', '');
  v_key text := private.phone_key(p_data ->> 'phone');
  v_source jsonb := jsonb_strip_nulls(jsonb_build_object('flowId', p_data ->> 'flowId', 'flowName', p_data ->> 'flowName', 'flowAt', now()));
  v_answers jsonb := case when jsonb_typeof(p_data -> 'answers') = 'object' then p_data -> 'answers' else '{}'::jsonb end;
  v_lead uuid;
  v_here uuid;
  v_new uuid;
  v_direct boolean;
  v_card_key text;
  v_warning text;
  v_result text;
begin
  perform private.flow_token_ok(p_token);
  select * into p from public.flow_people x where x.id = p_person;
  if not found then
    raise exception 'pessoa não encontrada' using errcode = '22023';
  end if;
  select s.id, s.pipeline_id into v_stage, v_pipeline from public.pipeline_stages s
   where s.id::text = p_data ->> 'stageId' and s.kind = 'open';
  if v_stage is null then
    raise exception 'A etapa escolhida no bloco não existe mais.' using errcode = '23514';
  end if;
  select m.user_id into v_owner from public.team_members m where m.user_id::text = p_data ->> 'ownerId' and m.approved;
  select coalesce(array_agg(t.id), '{}') into v_tags from public.tags t
   where t.id::text in (select jsonb_array_elements_text(coalesce(p_data -> 'tagIds', '[]')));

  perform private.lead_create_lock();
  v_lead := private.flow_lead_of(p);
  v_direct := v_lead is not null;
  -- Só o telefone da própria conversa junta esta pessoa a um card que já existe.
  if v_lead is null and private.phone_key(p.phone) is not null then
    select l.id into v_lead from public.leads l
     where private.phone_key(l.phone) = private.phone_key(p.phone)
     order by coalesce(l.last_message_at, l.created_at) desc limit 1;
  end if;

  if v_key is not null and v_key is distinct from private.phone_key(p.phone) then
    select private.phone_key(l.phone) into v_card_key from public.leads l where l.id = v_lead;
    v_warning := case
      when exists (select 1 from public.leads l where private.phone_key(l.phone) = v_key and l.id is distinct from v_lead
                     and l.person_id is distinct from (select o.person_id from public.leads o where o.id = v_lead))
        then ' (já está em outro card: confirme com a pessoa)'
      when exists (select 1 from public.lead_blocklist b where b.phone_key = v_key)
        then ' (número de um contato excluído: confirme com a pessoa)'
      when coalesce(v_card_key, private.phone_key(p.phone), v_key) <> v_key then '' end;
    if v_warning is not null then
      v_answers := v_answers || jsonb_build_object('Telefone informado', v_phone || v_warning);
      v_phone := null;
    end if;
  end if;

  if v_lead is not null then
    if not v_direct then
      insert into public.lead_conversations (account_id, conversation_id, platform, lead_id)
      values (p.account_id, p.conversation_id, p.platform, v_lead) on conflict do nothing;
    end if;
    -- O negócio desta pessoa no funil do bloco, se houver: primeiro o aberto, depois o mais novo.
    select l.id into v_here
      from public.leads o join public.leads l on l.person_id = o.person_id
      join public.pipeline_stages s on s.id = l.stage_id
     where o.id = v_lead and s.pipeline_id = v_pipeline
     order by (s.kind = 'open') desc, (l.id = o.id) desc, l.created_at desc limit 1;
    if v_here is null and not exists (
      select 1 from public.leads l join public.pipeline_stages s on s.id = l.stage_id where l.id = v_lead and s.slug = 'novo-lead'
    ) then
      v_new := private.open_deal(v_lead, v_stage, v_owner, v_source, v_answers);
      if v_new is null then
        return 'blocked';
      end if;
      v_lead := v_new;
      v_result := 'created';
    else
      v_lead := coalesce(v_here, v_lead);
      update public.leads l set
        phone = coalesce(l.phone, p.phone, v_phone),
        username = coalesce(l.username, p.username),
        name = coalesce(l.name, v_name, p.name),
        source = l.source || v_source,
        form_answers = l.form_answers || v_answers,
        stage_id = case when (p_data ->> 'moveExisting')::boolean then v_stage else l.stage_id end,
        owner_id = coalesce(l.owner_id, v_owner)
      where l.id = v_lead;
      v_result := 'updated';
    end if;
  else
    insert into public.leads (account_id, conversation_id, platform, name, phone, username, stage_id, owner_id, source, form_answers)
    values (p.account_id, p.conversation_id, p.platform, coalesce(v_name, p.name), coalesce(p.phone, v_phone),
            p.username, v_stage, v_owner, v_source, v_answers)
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

-- Botão do Direct com código: é prova forte. Se as duas conversas já tinham card, agora viram a mesma pessoa.
do $$
declare
  v_def text := pg_get_functiondef('public.flow_bridge_claim(text,uuid,text,uuid)'::regprocedure);
  v_old text := '  elsif v_here <> v_there then';
  v_new text := '  elsif (select l.person_id from public.leads l where l.id = v_here) is distinct from (select l.person_id from public.leads l where l.id = v_there) then
    update public.leads l set person_id = (select x.person_id from public.leads x where x.id = v_here)
     where l.person_id = (select x.person_id from public.leads x where x.id = v_there);';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'flow_bridge_claim mudou: confira a migration antes de aplicar';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;

-- 5. O que a equipe faz na tela ------------------------------------------------------------------------------

create or replace function public.person_new_deal(p_lead uuid, p_stage uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_from public.leads;
  v_id uuid;
begin
  if not (select private.member_allows('move')) then
    raise exception 'Você não tem permissão para abrir negócios.' using errcode = '42501';
  end if;
  perform private.lead_create_lock();
  select * into v_from from public.leads l where l.id = p_lead and private.sees_lead(l.owner_id, l.platform);
  if not found then
    raise exception 'Lead não encontrado, ou você não tem acesso a ele.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.pipeline_stages s where s.id = p_stage and s.kind = 'open') then
    raise exception 'O negócio só pode começar em uma etapa em andamento.' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.leads l join public.pipeline_stages s on s.id = l.stage_id
     where l.person_id = v_from.person_id and s.kind = 'open'
       and s.pipeline_id = (select x.pipeline_id from public.pipeline_stages x where x.id = p_stage)
  ) then
    raise exception 'Esta pessoa já tem um negócio aberto neste funil.' using errcode = '23505';
  end if;
  v_id := private.open_deal(p_lead, p_stage,
    -- Quem só vê os próprios leads fica com o negócio que abriu, senão ele some da tela.
    case when (select private.sees_all_leads()) then v_from.owner_id else (select auth.uid()) end, '{}', '{}');
  if v_id is null then
    raise exception 'Este contato foi excluído e está bloqueado.' using errcode = '23514';
  end if;
  return v_id;
end;
$$;

-- O que sumiu quando dois cards viraram um, para poder conferir ou refazer. Some junto com o card que ficou.
create table public.lead_merges (
  id bigint generated always as identity primary key,
  lead_id uuid not null references public.leads (id) on delete cascade,
  merged_by uuid,
  merged_at timestamptz not null default now(),
  removed jsonb not null
);
create index lead_merges_lead_idx on public.lead_merges (lead_id);
alter table public.lead_merges enable row level security;
create policy lead_merges_select on public.lead_merges for select to authenticated using ((select private.is_admin()));
revoke all on public.lead_merges from anon, authenticated;
grant select on public.lead_merges to authenticated;

-- Junta duas pessoas. Dois negócios abertos no mesmo funil viram um card (fica p_keep: 'merged').
-- Em funis diferentes, ou com um já fechado, os dois continuam, agora da mesma pessoa ('linked').
create or replace function public.person_merge(p_keep uuid, p_other uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  k public.leads;
  o public.leads;
begin
  if not (select private.member_allows('move')) then
    raise exception 'Você não tem permissão para juntar contatos.' using errcode = '42501';
  end if;
  if p_keep = p_other then
    raise exception 'Escolha dois contatos diferentes.' using errcode = '22023';
  end if;
  perform private.lead_create_lock();
  select * into k from public.leads l where l.id = p_keep and private.sees_lead(l.owner_id, l.platform) for update;
  select * into o from public.leads l where l.id = p_other and private.sees_lead(l.owner_id, l.platform) for update;
  if k.id is null or o.id is null then
    raise exception 'Lead não encontrado, ou você não tem acesso a ele.' using errcode = '42501';
  end if;

  update public.leads l set person_id = k.person_id where l.person_id = o.person_id and o.person_id <> k.person_id;

  if not exists (
    select 1 from public.pipeline_stages a join public.pipeline_stages b on b.pipeline_id = a.pipeline_id
     where a.id = k.stage_id and b.id = o.stage_id and a.kind = 'open' and b.kind = 'open'
  ) then
    return 'linked';
  end if;

  insert into public.lead_merges (lead_id, merged_by, removed) values (k.id, (select auth.uid()), jsonb_build_object(
    'lead', to_jsonb(o),
    'events', (select coalesce(jsonb_agg(to_jsonb(e)), '[]') from public.lead_events e where e.lead_id = o.id),
    'tags', (select coalesce(jsonb_agg(t.tag_id), '[]') from public.lead_tags t where t.lead_id = o.id)));

  update public.lead_notes n set lead_id = k.id where n.lead_id = o.id;
  insert into public.lead_tags (lead_id, tag_id) select k.id, t.tag_id from public.lead_tags t where t.lead_id = o.id on conflict do nothing;
  update public.meta_events m set lead_id = k.id where m.lead_id = o.id and not exists (
    select 1 from public.meta_events x
     where x.lead_id = k.id and x.event_name = m.event_name and x.is_test = m.is_test and x.channel = m.channel);
  update public.lead_conversations c set lead_id = k.id where c.lead_id = o.id;
  if private.real_conversation(o.conversation_id) then
    insert into public.lead_conversations (account_id, conversation_id, platform, lead_id)
    values (o.account_id, o.conversation_id, o.platform, k.id) on conflict do nothing;
  end if;
  delete from public.leads l where l.id = o.id;

  update public.leads l set
    name = coalesce(l.name, o.name),
    phone = coalesce(l.phone, o.phone),
    username = coalesce(l.username, o.username),
    picture_url = coalesce(l.picture_url, o.picture_url),
    owner_id = coalesce(l.owner_id, o.owner_id),
    deal_value = coalesce(l.deal_value, o.deal_value),
    call_at = coalesce(l.call_at, o.call_at),
    date_type_id = case when l.call_at is null then o.date_type_id else l.date_type_id end,
    source = o.source || l.source,
    form_answers = o.form_answers || l.form_answers,
    meta_lead_id = coalesce(l.meta_lead_id, o.meta_lead_id),
    meta_lead_created_at = case when l.meta_lead_id is null then o.meta_lead_created_at else l.meta_lead_created_at end,
    first_inbound_at = least(l.first_inbound_at, o.first_inbound_at),
    team_called_at = coalesce(l.team_called_at, o.team_called_at),
    last_message = case when o.last_message_at > coalesce(l.last_message_at, '-infinity') then o.last_message else l.last_message end,
    last_direction = case when o.last_message_at > coalesce(l.last_message_at, '-infinity') then o.last_direction else l.last_direction end,
    last_message_at = greatest(l.last_message_at, o.last_message_at),
    messages_synced_at = null
  where l.id = k.id;
  return 'merged';
end;
$$;

-- 6. Metas: o negócio que começou em outro funil conta na etapa em que começou, e não na primeira do funil padrão -

do $$
declare
  v_def text := pg_get_functiondef('public.crm_goal_progress(timestamptz,timestamptz)'::regprocedure);
  v_old text := 'select l.id, (select s.id from public.pipeline_stages s join public.pipelines pl on pl.id = s.pipeline_id where pl.is_default order by s.position limit 1)';
  v_new text := 'select l.id, coalesce((
        select s.id from public.pipeline_stages s join public.pipelines pl on pl.id = s.pipeline_id
         where not pl.is_default and s.id = coalesce((select e.from_stage_id from public.lead_events e where e.lead_id = l.id and e.kind = ''stage_change'' order by e.created_at limit 1), l.stage_id)
      ), (select s.id from public.pipeline_stages s join public.pipelines pl on pl.id = s.pipeline_id where pl.is_default order by s.position limit 1))';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'crm_goal_progress mudou: confira a migration antes de aplicar';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;

-- 7. Quem pode chamar --------------------------------------------------------------------------------------------

revoke execute on function private.leads_set_person(), private.leads_share_person(), private.leads_keep_conversation(),
  private.current_deal(uuid), private.open_deal(uuid, uuid, uuid, jsonb, jsonb), private.sees_lead(uuid, text)
  from public, anon, authenticated;
revoke execute on function private.known_person(text, text, text), private.real_conversation(text) from public, anon;
grant execute on function private.known_person(text, text, text), private.real_conversation(text) to authenticated;
revoke execute on function public.lead_links(), public.person_new_deal(uuid, uuid), public.person_merge(uuid, uuid) from public, anon;
grant execute on function public.lead_links(), public.person_new_deal(uuid, uuid), public.person_merge(uuid, uuid) to authenticated;
