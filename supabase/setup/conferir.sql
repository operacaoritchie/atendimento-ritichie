-- Só leitura. Toda linha precisa sair com ok = true.
select 'tabelas públicas: 35' as conferencia,
       (select count(*) from pg_tables where schemaname = 'public') = 35 as ok
union all select 'RLS ligado em todas',
       not exists (select 1 from pg_tables where schemaname = 'public' and not rowsecurity)
union all select 'hash do PUSH_WEBHOOK_TOKEN',
       exists (select 1 from private.push_webhook_secret where token_hash ~ '^[0-9a-f]{64}$')
union all select 'ids da Meta não são os da instalação original',
       not exists (select 1 from public.meta_settings where profile_id = '6ae88dc2a8bb3c8ced32d5b7')
union all select 'segredo do relógio no cofre',
       exists (select 1 from vault.decrypted_secrets where name = 'flows_tick_secret')
union all select 'relógio dos fluxos agendado',
       exists (select 1 from cron.job where jobname = 'flows-tick' and active and command not like '%<<%')
union all select 'limpeza do histórico agendada',
       exists (select 1 from cron.job where jobname = 'limpar-historico-do-cron' and active)
union all select 'limpeza da memória do Agente de IA agendada',
       exists (select 1 from cron.job where jobname = 'limpar-memoria-do-agente' and active)
union all select 'existe um administrador aprovado',
       exists (select 1 from public.team_members where role = 'admin' and approved);
