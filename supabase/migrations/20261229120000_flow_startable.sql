-- Botão "Iniciar fluxo" na conversa: quem atende precisa ver o nome dos fluxos no ar, sem poder abrir nem mudar nenhum.
-- Só leitura, e só código e nome. Entram só os que o administrador liberou no começo do fluxo (manual) e que têm um
-- começo que não seja comentário: esse responde a um comentário.
create function public.flow_startable(p_account text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_approved()) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', v.flow_id, 'name', v.name) order by v.name)
      from public.flows f
      join public.flow_versions v on v.flow_id = f.id and v.version = f.live_version
     where exists (
       select 1 from jsonb_array_elements(v.nodes) m
        where m.value ->> 'type' = 'trigger' and m.value -> 'data' -> 'manual' = 'true'::jsonb)
       and exists (
       select 1 from jsonb_array_elements(v.nodes) n
        where n.value ->> 'type' = 'trigger'
          and coalesce(n.value -> 'data' ->> 'trigger', 'keyword') not in ('comment', 'live')
          and coalesce(nullif(n.value -> 'data' ->> 'accountId', ''), p_account) = p_account)
  ), '[]'::jsonb);
end;
$$;
revoke execute on function public.flow_startable(text) from public, anon;
grant execute on function public.flow_startable(text) to authenticated;
