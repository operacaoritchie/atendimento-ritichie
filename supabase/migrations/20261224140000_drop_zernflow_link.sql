-- A ligação com o Zernflow sai: os fluxos agora são criados e rodam dentro do CRM (native_flows).
-- A segunda conversa do lead (lead_conversations) continua: os fluxos nativos usam.
do $$
begin
  if exists (select 1 from public.flow_lead_deliveries) then
    raise exception 'Há avisos do Zernflow guardados. Confira antes de apagar.';
  end if;
end;
$$;
drop function public.flow_leads_overview();
drop function public.flow_leads_import(text, jsonb, boolean);
drop function public.flow_route_save(text, text, boolean, uuid, uuid, uuid[]);
drop function public.flow_lead_receive(text, jsonb);
drop function private.flow_lead_apply(public.flow_lead_routes, jsonb);
drop table public.flow_lead_deliveries;
drop table public.flow_lead_routes;
