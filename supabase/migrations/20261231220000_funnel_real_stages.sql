-- Funil do Dashboard: cada etapa conta só quem passou por ela de verdade.
-- Antes, estar numa etapa mais à frente contava como ter passado por todas as anteriores: quem ia
-- direto para o acompanhamento aparecia como agendado. A etapa de ganho conta só quem está nela agora
-- (venda desfeita não é venda), igual ao número de ganhos.
-- Cada etapa ganha também: id, `won` (dos que passaram, quantos compraram), `entered` (entradas no
-- período, qualquer que seja a data do lead), `open_now` e `open_without_value` (agora).
do $g$
declare
  d text;
  old_reach text;
  old_row text := $o$'reached', (select count(*) from reach r where r.maxpos >= s.position)$o$;
begin
  d := pg_get_functiondef('private.crm_metrics_base(timestamptz,timestamptz,text,uuid)'::regprocedure);
  old_reach := substring(d from 'reach as \(.*?\n\),\nseg_src as \(');
  if old_reach is null or position(old_row in d) = 0 then
    raise exception 'A definição de crm_metrics_base mudou; ajuste a migration.';
  end if;

  d := replace(d, old_reach, $n$reach as (
  select c.id, c.stage_kind, s.id as stage_id
  from cohort c
  join st s on s.id = c.stage_id
    or (s.kind = 'open' and exists (
      select 1 from lead_events e
      where e.lead_id = c.id and e.kind = 'stage_change' and s.id in (e.to_stage_id, e.from_stage_id)
    ))
),
seg_src as ($n$);

  d := replace(d, old_row, $n$'id', s.id,
      'reached', (select count(*) from reach r where r.stage_id = s.id),
      'won', (select count(*) from reach r where r.stage_id = s.id and r.stage_kind = 'won'),
      'entered', (select count(distinct g.lead_id) from seg_src g where g.stage_id = s.id and g.at >= p_from and g.at < p_to),
      'open_now', (select count(*) from leads l where l.stage_id = s.id and s.kind = 'open'),
      'open_without_value', (select count(*) from leads l where l.stage_id = s.id and s.kind = 'open' and coalesce(l.deal_value, 0) = 0)$n$);
  execute d;
end
$g$;
