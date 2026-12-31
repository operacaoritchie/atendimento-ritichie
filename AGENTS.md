# Instruções para agentes de IA

Zerncrm: CRM de conversas (WhatsApp e Instagram). Next.js 15, React 19, Supabase, Vercel e API da Zernio. Interface e documentação em pt-BR.

## Pediram para instalar ou subir em outra conta?

Siga [`docs/instalar-do-zero.md`](docs/instalar-do-zero.md) na ordem, com a conferência de cada passo. Não improvise a ordem nem pule `supabase/setup/`.

## Antes de mudar o código

- Leia [`docs/arquitetura.md`](docs/arquitetura.md) (banco, permissões, segurança) e [`docs/funcionalidades.md`](docs/funcionalidades.md). Para mexer no Agente de IA, também [`docs/agente-de-ia.md`](docs/agente-de-ia.md).
- Rode `npm run typecheck && npm run lint && npm test` antes de enviar. O CI roda o mesmo, mais o build.
- **Push em `main` publica em produção.** Trabalhe em outra branch e peça autorização antes de juntar.

## Regras que não podem quebrar

- O repositório pode ser público: nada de segredo, id de conta, telefone ou nome de lead em código, teste, documento ou commit.
- `ZERNIO_API_KEY` fica só no servidor. O app não usa a chave `secret` (service role) do Supabase; não a introduza.
- Rota de escrita nova em `src/app/api` precisa de guarda (`src/lib/server/access.ts`). Um teste falha se faltar.
- Tabela nova nasce com RLS ligado e regras.
- Mudança de banco é sempre um arquivo novo em `supabase/migrations/`, com data no nome. Não edite os antigos. Se mudar o número de tabelas, atualize `supabase/setup/conferir.sql`.
- `private.phone_key` (banco) e `phoneKey()` (código) precisam dar o mesmo resultado.
- Servidor e banco ficam na mesma região (`vercel.json`).
- A Zernio tem limite de chamadas por minuto, dividido por toda a conta. Use `src/lib/server/shared-cache.ts` antes de criar consulta repetida.
