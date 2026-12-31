-- A memória do Agente de IA (o que foi dito na conversa) não fica no banco para sempre: sai 7 dias depois que a
-- conversa termina, o mesmo prazo em que `flow_last_session` ainda a usa para "Devolver ao robô".
-- A linha continua, para os números do fluxo. Conversa aberta, card, registro do agente e os outros fluxos não mudam.

create function private.agent_forget()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
begin
  -- `updated_at` fica como está: mudar a data faria a conversa parecer recente.
  update public.flow_sessions s set vars = '{}'
   where s.status <> 'waiting' and s.updated_at <= now() - interval '7 days' and s.vars ? 'conversa';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke execute on function private.agent_forget() from public, anon, authenticated;

-- Todo dia às 3h27 de Brasília.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('limpar-memoria-do-agente', '27 6 * * *', $job$select private.agent_forget()$job$);
  end if;
end;
$$;
