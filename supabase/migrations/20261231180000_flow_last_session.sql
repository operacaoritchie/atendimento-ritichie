-- "Devolver ao robô" com o Agente de IA: a última conversa automática da pessoa, se já terminou, para o agente
-- continuar de onde parou. Só leitura, e só para o servidor, com o segredo do webhook. Nenhum dado muda.

create function public.flow_last_session(p_token text, p_account text, p_conversation text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.flow_token_ok(p_token);
  return (
    select jsonb_build_object('id', x.id, 'status', x.status, 'nodeId', x.node_id, 'vars', x.vars,
             'startedAt', x.started_at, 'endedAt', x.updated_at, 'flow', private.flow_graph(x.flow_id, x.version))
      from (select s.* from public.flow_sessions s
              join public.flow_people p on p.id = s.person_id
             where p.account_id = p_account and p.conversation_id = p_conversation
             order by s.started_at desc, s.updated_at desc limit 1) x
     where x.status <> 'waiting' and x.updated_at > now() - interval '7 days');
end;
$$;

revoke execute on function public.flow_last_session(text, text, text) from public, anon, authenticated;
grant execute on function public.flow_last_session(text, text, text) to anon;
