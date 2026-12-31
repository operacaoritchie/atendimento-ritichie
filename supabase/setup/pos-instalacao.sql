-- Rode UMA vez no SQL Editor, depois de todas as migrations. Pode ser repetido sem estragar nada.
-- Antes, troque os dois valores entre << >>. Nunca salve este arquivo preenchido no repositório.
--   <<SHA256_DO_PUSH_WEBHOOK_TOKEN>>  hash em hexadecimal (64 letras e números), não o token:
--                                     printf %s "$PUSH_WEBHOOK_TOKEN" | sha256sum
--   <<ENDERECO_DO_APP>>               https://seu-app.vercel.app, sem barra no fim

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 1. O servidor prova quem é com o PUSH_WEBHOOK_TOKEN. No banco fica só o hash.
insert into private.push_webhook_secret (id, token_hash)
values (true, lower('<<SHA256_DO_PUSH_WEBHOOK_TOKEN>>'))
on conflict (id) do update set token_hash = excluded.token_hash;

-- 2. Só o servidor chama estas funções.
revoke execute on function public.push_webhook_prune(text, text[]) from public, authenticated;
revoke execute on function public.push_webhook_is_blocked(text, text) from public, authenticated;

-- 3. As migrations trazem ids da instalação original. Aqui eles são apagados.
--    Se for usar as conversões da Meta, preencha depois com os ids da SUA conta (passo 9 do guia).
update public.meta_settings
   set profile_id = '', account_id = '', destination_id = '', whatsapp_dataset_id = null,
       enabled = false, whatsapp_enabled = false
 where id and profile_id = '6ae88dc2a8bb3c8ced32d5b7';

-- 4. Segredo do relógio dos fluxos: nasce no cofre e ninguém precisa ver.
do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'flows_tick_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'flows_tick_secret');
  end if;
end;
$$;

-- 5. Relógio dos fluxos: a cada minuto, mas só chama o servidor quando há alguém para atender.
select cron.schedule('flows-tick', '* * * * *', $job$
  select net.http_post(
    url := '<<ENDERECO_DO_APP>>/api/webhooks/flows-tick',
    headers := jsonb_build_object('content-type', 'application/json', 'authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'flows_tick_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)
  where exists (select 1 from public.flow_sessions s where s.status = 'waiting' and s.wake_at <= now());
$job$);

-- 6. O histórico do pg_cron não se limpa sozinho.
select cron.schedule('limpar-historico-do-cron', '17 6 * * *',
  $job$delete from cron.job_run_details where end_time < now() - interval '7 days'$job$);

-- 7. A memória do Agente de IA sai 7 dias depois que a conversa termina.
select cron.schedule('limpar-memoria-do-agente', '27 6 * * *', $job$select private.agent_forget()$job$);
