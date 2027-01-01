-- Leitura da IA no card: entra o sentimento "incomodo" (a pessoa diz que algo no rosto a incomoda).
-- Só amplia a lista aceita: as leituras já guardadas continuam valendo e nenhuma é alterada.

alter table public.leads drop constraint leads_ai_reading_check;
alter table public.leads add constraint leads_ai_reading_check check (ai_reading is null or coalesce(
  jsonb_typeof(ai_reading) = 'object' and ai_reading - array['intent', 'objection', 'feeling', 'at'] = '{}'
  and ai_reading ->> 'intent' in ('agendar', 'comparando', 'duvidas', 'proxima', 'sem_interesse')
  and ai_reading ->> 'objection' in ('preco', 'dor', 'artificial', 'confianca', 'data', 'alguem', 'nada')
  and ai_reading ->> 'feeling' in ('animacao', 'confusao', 'inseguranca', 'incomodo', 'irritacao', 'neutro')
  and ai_reading ->> 'at' ~ '^\d{4}-\d\d-\d\dT[0-9:.+-]+$', false));
