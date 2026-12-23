-- Lead nasce no servidor, na hora em que a mensagem chega.
-- Antes: só a tela aberta de alguém que vê todos os leads conseguia criar. Quem só vê os próprios leads
-- recebia 42501 (o lead nascia sem dono e a regra de leitura o recusava) e a sincronização inteira caía.
--
-- Quem chama é o servidor do CRM, sem sessão de usuário, com o mesmo segredo do webhook de notificações
-- (no banco fica só o hash). Sem usuário na sessão, a automação de responsável roda normalmente.
-- Cada item: account_id, conversation_id, phone, name, last_message, last_message_at, last_direction,
-- picture_url, source, form_answers, ctwa_captured_at. Resultado por conversa:
--   updated   o lead já existia e recebeu a mensagem mais nova
--   unchanged o lead já existia e já estava em dia
--   missing   não existe (só com p_touch_only: nada é criado)
--   merged    a pessoa tinha um card só de formulário, que ganhou a conversa
--   created   lead novo
--   skipped   não criado (contato excluído sem atividade nova, ou criado por outra chamada ao mesmo tempo)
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

    elsif p_touch_only then
      v_result := 'missing';

    else
      -- Card que veio só do formulário da mesma pessoa: ganha a conversa em vez de nascer outro.
      v_card := null;
      if private.phone_key(item ->> 'phone') is not null then
        select l.id into v_card from public.leads l
         where l.conversation_id like 'form:%'
           and private.phone_key(l.phone) = private.phone_key(item ->> 'phone')
         order by l.created_at
         limit 1
           for update;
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

-- Liga as notificações deste aparelho para quem está logado. O mesmo aparelho pode ter sido ligado antes na
-- conta de outra pessoa; a regra da tabela recusava a troca. Só troca quem apresenta as chaves do próprio
-- aparelho (endpoint + p256dh + auth), que só ele conhece.
create or replace function public.push_save_device(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null or not (select private.is_approved()) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  delete from public.push_subscriptions ps
   where ps.endpoint = p_endpoint and ps.user_id <> uid and ps.p256dh = p_p256dh and ps.auth = p_auth;
  insert into public.push_subscriptions as ps (user_id, endpoint, p256dh, auth, user_agent)
  values (uid, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent
    where ps.user_id = uid;
  if not found then
    raise exception 'aparelho de outra pessoa' using errcode = '42501';
  end if;
end;
$$;

revoke execute on function public.push_save_device(text, text, text, text) from public, anon;
grant execute on function public.push_save_device(text, text, text, text) to authenticated;
