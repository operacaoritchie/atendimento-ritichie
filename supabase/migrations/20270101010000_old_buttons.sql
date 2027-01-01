-- Botão de um fluxo que saiu do ar: antes, quem tocava não recebia nada.
-- O servidor pergunta aqui como aquele fluxo começava, para achar o que está no ar no lugar dele.
create function public.flow_old_button(p_token text, p_person uuid, p_flow uuid, p_node text, p_option text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.flow_token_ok(p_token);
  return (
    select jsonb_build_object(
      'starts', coalesce((select jsonb_agg(n.value -> 'data') from jsonb_array_elements(v.nodes) n where n.value ->> 'type' = 'trigger'), '[]'),
      -- O nome do botão na última versão que ainda tinha aquele bloco.
      'title', (select o.value ->> 'title'
                  from public.flow_versions w, jsonb_array_elements(w.nodes) n, jsonb_array_elements(n.value -> 'data' -> 'options') o
                 where w.flow_id = p_flow and n.value ->> 'id' = p_node and jsonb_typeof(n.value -> 'data' -> 'options') = 'array'
                   and o.value ->> 'id' = p_option
                 order by w.version desc limit 1),
      -- Quem já tem data marcada, ou já comprou, não volta para o começo: quem atende é a equipe.
      'booked', exists (
        select 1 from public.flow_people p
          join public.leads l on l.id = private.flow_lead_of(p)
          join public.pipeline_stages s on s.id = l.stage_id
         where p.id = p_person and (s.kind = 'won' or l.call_at > now() - interval '1 day')))
      from public.flow_versions v where v.flow_id = p_flow order by v.version desc limit 1);
end;
$$;
revoke all on function public.flow_old_button(text, uuid, uuid, text, text) from public, authenticated;
grant execute on function public.flow_old_button(text, uuid, uuid, text, text) to anon, service_role;
