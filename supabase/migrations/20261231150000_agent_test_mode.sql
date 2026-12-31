-- Agente de IA em modo teste no WhatsApp: só responde a números autorizados, começa desligado e para no limite do mês.
-- Três tabelas novas. Nenhum dado existente muda.

-- Uma linha só. Quem liga é o administrador; o limite desliga sozinho.
create table public.agent_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  monthly_limit_usd numeric(8, 2) not null default 10 check (monthly_limit_usd between 0 and 1000),
  -- Quando o limite desligou o agente. Ligar de novo limpa.
  stopped_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
insert into public.agent_settings default values;
create index agent_settings_updated_by_idx on public.agent_settings (updated_by);

create table public.agent_numbers (
  id uuid primary key default gen_random_uuid(),
  phone text not null,
  -- A mesma chave dos cards: com ou sem 55, com ou sem o 9.
  phone_key text not null unique,
  name text check (length(name) <= 60),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);
create index agent_numbers_created_by_idx on public.agent_numbers (created_by);

-- Cada pedido à IA: o que ela respondeu, o que decidiu e quanto custou. O que a pessoa escreveu fica só na conversa.
create table public.agent_replies (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  source text not null check (source in ('whatsapp', 'test')),
  flow_id uuid references public.flows (id) on delete set null,
  person_id uuid references public.flow_people (id) on delete set null,
  action text not null check (length(action) <= 40),
  reply text,
  error text,
  usd numeric(10, 6) not null default 0 check (usd >= 0)
);
create index agent_replies_created_idx on public.agent_replies (created_at desc);
create index agent_replies_flow_idx on public.agent_replies (flow_id);
create index agent_replies_person_idx on public.agent_replies (person_id);

alter table public.agent_settings enable row level security;
alter table public.agent_numbers enable row level security;
alter table public.agent_replies enable row level security;

-- Só administrador vê. Número novo e registro entram pelas funções abaixo.
revoke all on public.agent_settings, public.agent_numbers, public.agent_replies from anon, authenticated, public;
grant select on public.agent_settings, public.agent_numbers, public.agent_replies to authenticated;
grant update (enabled, monthly_limit_usd) on public.agent_settings to authenticated;
grant delete on public.agent_numbers to authenticated;
create policy agent_settings_select on public.agent_settings for select to authenticated using ((select private.is_admin()));
create policy agent_settings_update on public.agent_settings for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
create policy agent_numbers_select on public.agent_numbers for select to authenticated using ((select private.is_admin()));
create policy agent_numbers_delete on public.agent_numbers for delete to authenticated using ((select private.is_admin()));
create policy agent_replies_select on public.agent_replies for select to authenticated using ((select private.is_admin()));

create function private.agent_settings_touch()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  if new.enabled and not old.enabled then
    new.stopped_at := null;
  end if;
  return new;
end;
$$;
create trigger agent_settings_touch before update on public.agent_settings
  for each row execute function private.agent_settings_touch();

-- Gasto do mês, no fuso de São Paulo. Testes da tela e WhatsApp somam juntos.
create function private.agent_month_spent()
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce(sum(r.usd), 0) from public.agent_replies r
   where r.created_at >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
$$;

-- Grava e, no limite, desliga. Devolve verdadeiro só para quem desligou, para a equipe ser avisada uma vez.
create function private.agent_record(p_source text, p_flow uuid, p_person uuid, p_data jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into public.agent_replies (source, flow_id, person_id, action, reply, error, usd)
  values (p_source, (select f.id from public.flows f where f.id = p_flow), (select p.id from public.flow_people p where p.id = p_person),
          left(coalesce(nullif(p_data ->> 'action', ''), 'falha'), 40), left(p_data ->> 'reply', 4000), left(p_data ->> 'error', 300),
          greatest(coalesce((p_data ->> 'usd')::numeric, 0), 0));
  update public.agent_settings s set enabled = false, stopped_at = now()
   where s.enabled and (select private.agent_month_spent()) >= s.monthly_limit_usd;
  return found;
end;
$$;

-- O agente pode falar com esta pessoa agora? 'ok', 'off' (desligado), 'number' (não autorizado) ou 'limit'.
create function public.agent_may_reply(p_token text, p_person uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v public.agent_settings;
begin
  perform private.flow_token_ok(p_token);
  if not exists (
    select 1 from public.flow_people p join public.agent_numbers n on n.phone_key = private.phone_key(p.phone)
     where p.id = p_person and p.platform = 'whatsapp') then
    return 'number';
  end if;
  select * into v from public.agent_settings;
  if not found or not v.enabled then
    return 'off';
  end if;
  return case when private.agent_month_spent() >= v.monthly_limit_usd then 'limit' else 'ok' end;
end;
$$;

create function public.agent_log(p_token text, p_person uuid, p_flow uuid, p_data jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform private.flow_token_ok(p_token);
  return private.agent_record('whatsapp', p_flow, p_person, p_data);
end;
$$;

-- Quem está testando mandou a palavra de novo: o robô volta a atender, sem esperar as 24 horas da pausa. Só número autorizado.
create function public.agent_test_restart(p_token text, p_person uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.agent_may_reply(p_token, p_person) = 'ok' then
    update public.flow_people p set paused_until = null where p.id = p_person;
  end if;
end;
$$;

-- Para a tela: situação e gasto do mês.
create function public.agent_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores.' using errcode = '42501';
  end if;
  return (select jsonb_build_object('enabled', s.enabled, 'limit', s.monthly_limit_usd, 'stoppedAt', s.stopped_at, 'spent', private.agent_month_spent(),
    'replies', (select count(*) from public.agent_replies r
                 where r.created_at >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'))
    from public.agent_settings s);
end;
$$;

-- Botão Testar da tela: entra no mesmo registro e no mesmo limite.
create function public.agent_log_test(p_data jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores.' using errcode = '42501';
  end if;
  return private.agent_record('test', nullif(p_data ->> 'flowId', '')::uuid, null, p_data);
end;
$$;

create function public.agent_number_add(p_phone text, p_name text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_key text := private.phone_key(p_phone);
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores.' using errcode = '42501';
  end if;
  if v_key is null then
    raise exception 'Confira o número: precisa do DDD.' using errcode = '23514';
  end if;
  if (select count(*) from public.agent_numbers) >= 20 then
    raise exception 'O modo teste aceita até 20 números.' using errcode = '23514';
  end if;
  insert into public.agent_numbers (phone, phone_key, name, created_by)
  values (p_phone, v_key, nullif(left(btrim(p_name), 60), ''), auth.uid())
  on conflict (phone_key) do update set name = coalesce(excluded.name, public.agent_numbers.name);
end;
$$;

revoke execute on function private.agent_settings_touch(), private.agent_month_spent(), private.agent_record(text, uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.agent_may_reply(text, uuid), public.agent_log(text, uuid, uuid, jsonb), public.agent_test_restart(text, uuid),
  public.agent_status(), public.agent_log_test(jsonb), public.agent_number_add(text, text) from public, anon, authenticated;
-- O servidor chama sem sessão, com o segredo do webhook.
grant execute on function public.agent_may_reply(text, uuid), public.agent_log(text, uuid, uuid, jsonb), public.agent_test_restart(text, uuid) to anon;
grant execute on function public.agent_status(), public.agent_log_test(jsonb), public.agent_number_add(text, text) to authenticated;
