-- Depois de uma espera ou de um prazo, "Ir para outro fluxo" precisa dos fluxos que estão no ar, como já acontece quando chega uma mensagem.
create or replace function public.flow_due(p_token text, p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_out jsonb := '[]';
  v_flows jsonb;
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
    if v_flows is null then
      select coalesce(jsonb_agg(private.flow_graph(f.id, f.live_version) order by f.published_at), '[]')
        into v_flows from public.flows f where f.live_version is not null;
    end if;
    update public.flow_people x set busy_until = now() + interval '90 seconds' where x.id = (r.p).id;
    -- Tira do relógio antes de rodar: se o servidor cair no meio, a mensagem não sai duas vezes.
    update public.flow_sessions x set wake_at = null, updated_at = now() where x.id = (r.s).id;
    v_out := v_out || jsonb_build_object(
      'person', private.flow_person_json(r.p),
      'flows', v_flows,
      'session', jsonb_build_object('id', (r.s).id, 'nodeId', (r.s).node_id, 'waiting', (r.s).waiting, 'vars', (r.s).vars,
        'flow', private.flow_graph((r.s).flow_id, (r.s).version)));
  end loop;
  return v_out;
end;
$$;
