-- Etapa que só conta com data marcada (agendamento).
-- Mover o card para a etapa não prova que a pessoa agendou. Com `needs_date` ligado, a meta, a conversão
-- e o Dashboard contam só quem tem data marcada no card (`leads.call_at`); os outros saem à parte, como
-- pendentes. Começa desligado em todas as etapas; só o administrador liga (política stages_admin_write).
alter table public.pipeline_stages add column needs_date boolean not null default false;
comment on column public.pipeline_stages.needs_date is
  'Só conta com data marcada no card. Vale apenas em etapa em andamento.';

do $g$
declare
  d text;
  pair text[];
  pairs text[][] := array[
    array[
      $o$select id, slug, name, position, kind, color from pipeline_stages$o$,
      $n$select id, slug, name, position, kind, color, (needs_date and kind = 'open') as needs_date from pipeline_stages$n$
    ],
    array[
      $o$select c.id, c.stage_kind, s.id as stage_id
  from cohort c$o$,
      $n$select c.id, c.stage_kind, s.id as stage_id, (not s.needs_date or c.call_at is not null) as counted
  from cohort c$n$
    ],
    array[
      $o$'reached', (select count(*) from reach r where r.stage_id = s.id),$o$,
      $n$'needs_date', s.needs_date,
      'reached', (select count(*) from reach r where r.stage_id = s.id and r.counted),
      'pending', (select count(*) from reach r where r.stage_id = s.id and not r.counted),$n$
    ],
    array[
      $o$where r.stage_id = s.id and r.stage_kind = 'won')$o$,
      $n$where r.stage_id = s.id and r.counted and r.stage_kind = 'won')$n$
    ],
    array[
      $o$'entered', (select count(distinct g.lead_id) from seg_src g where g.stage_id = s.id and g.at >= p_from and g.at < p_to),$o$,
      $n$'entered', (select count(distinct g.lead_id) from seg_src g join leads l on l.id = g.lead_id
        where g.stage_id = s.id and g.at >= p_from and g.at < p_to and (not s.needs_date or l.call_at is not null)),
      'entered_pending', (select count(distinct g.lead_id) from seg_src g join leads l on l.id = g.lead_id
        where g.stage_id = s.id and g.at >= p_from and g.at < p_to and s.needs_date and l.call_at is null),$n$
    ]
  ];
begin
  d := pg_get_functiondef('private.crm_metrics_base(timestamptz,timestamptz,text,uuid)'::regprocedure);
  foreach pair slice 1 in array pairs loop
    if position(pair[1] in d) = 0 then
      raise exception 'A definição de crm_metrics_base mudou; ajuste a migration.';
    end if;
    d := replace(d, pair[1], pair[2]);
  end loop;
  execute d;

  d := pg_get_functiondef('public.crm_goal_progress(timestamptz,timestamptz)'::regprocedure);
  pairs := array[
    array[
      $o$select en.stage_id, l.owner_id, count(*) as n, coalesce(sum(l.deal_value), 0) as v
      from entered en join public.leads l on l.id = en.lead_id$o$,
      $n$select en.stage_id, l.owner_id,
        count(*) filter (where c.ok) as n,
        coalesce(sum(l.deal_value) filter (where c.ok), 0) as v,
        count(*) filter (where not c.ok) as p
      from entered en join public.leads l on l.id = en.lead_id
      join public.pipeline_stages s on s.id = en.stage_id
      cross join lateral (select not (s.needs_date and s.kind = 'open') or l.call_at is not null as ok) c$n$
    ],
    array[$o$'value', b.v)$o$, $n$'value', b.v, 'pending', b.p)$n$]
  ];
  foreach pair slice 1 in array pairs loop
    if position(pair[1] in d) = 0 then
      raise exception 'A definição de crm_goal_progress mudou; ajuste a migration.';
    end if;
    d := replace(d, pair[1], pair[2]);
  end loop;
  execute d;
end
$g$;
