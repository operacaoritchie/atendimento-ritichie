-- 1. Relógio dos fluxos: o segredo mora só no cofre do banco (Vault), com o nome flows_tick_secret.
--    O servidor pergunta se o que chegou confere, em vez de guardar uma cópia.
create or replace function public.flow_tick_ok(p_secret text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if length(coalesce(p_secret, '')) < 32 then
    return false;
  end if;
  return exists (
    select 1 from vault.decrypted_secrets s
     where s.name = 'flows_tick_secret'
       and extensions.digest(s.decrypted_secret, 'sha256') = extensions.digest(p_secret, 'sha256')
  );
end;
$$;
revoke execute on function public.flow_tick_ok(text) from public, authenticated;
grant execute on function public.flow_tick_ok(text) to anon;

-- 2. Senha trocada pelo admin: os aparelhos já conectados da pessoa saem. Quem troca a própria fica só neste.
create or replace function public.team_set_password(p_user uuid, p_password text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Só administradores podem trocar senhas.' using errcode = '42501';
  end if;
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'A senha precisa ter pelo menos 8 caracteres.';
  end if;
  if not exists (select 1 from public.team_members m where m.user_id = p_user) then
    raise exception 'Pessoa não encontrada.';
  end if;
  update auth.users
     set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')),
         updated_at = now()
   where id = p_user;
  delete from auth.sessions s
   where s.user_id = p_user
     and s.id::text is distinct from (select auth.jwt() ->> 'session_id');
end;
$$;

-- 3. O histórico do pg_cron não se limpa sozinho: uma linha por minuto, para sempre. Fica uma semana.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('limpar-historico-do-cron', '17 6 * * *',
      $job$delete from cron.job_run_details where end_time < now() - interval '7 days'$job$);
  end if;
end;
$$;
