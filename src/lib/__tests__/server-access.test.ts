import { beforeEach, describe, expect, it, vi } from 'vitest';

// Guardas das rotas (src/lib/server/access.ts), com o Supabase e a lista de contas trocados por dados fictícios.

type Member = Record<string, unknown> | null;

const state = {
  /** Quem o token diz que é, e quem o servidor de login confirma. Desconectado: o token vale, a sessão não. */
  user: { id: 'u1' } as { id: string } | null,
  loggedOut: false,
  member: null as Member,
  leadRows: [] as { id?: string; conversation_id?: string }[],
  linkRows: [] as { conversation_id: string }[],
  accounts: [] as { _id: string; platform: string }[],
  accountsFail: false,
};

function fakeDb() {
  return {
    auth: {
      getClaims: async () => ({ data: state.user ? { claims: { sub: state.user.id } } : null }),
      getUser: async () => ({ data: { user: state.loggedOut ? null : state.user } }),
    },
    from(table: string) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        limit: () => Promise.resolve({ data: state.leadRows }),
        maybeSingle: () => Promise.resolve({ data: table === 'team_members' ? state.member : null }),
        then: (resolve: (v: unknown) => void) => resolve({ data: state.leadRows }),
      };
      return chain;
    },
    rpc: async (name: string) => (name === 'lead_links' ? { data: state.linkRows } : { data: null }),
  };
}

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => fakeDb() }));
vi.mock('@/lib/server/settings', () => ({
  fetchMessageAccounts: async () =>
    state.accountsFail ? new Response('{}', { status: 502 }) : { accounts: state.accounts, profiles: [] },
}));

import {
  accountIdOf,
  getAccess,
  guardConversation,
  guardSend,
  visibleConversationIds,
} from '@/lib/server/access';

const base = {
  user_id: 'u1',
  approved: true,
  role: 'member',
  only_own_leads: false,
  can_send_messages: true,
  can_move_leads: true,
  can_view_results: true,
  can_see_whatsapp: true,
  can_see_instagram: true,
};

function req(url = 'https://x.test/api/a', init?: RequestInit) {
  return new Request(url, init);
}

beforeEach(() => {
  state.user = { id: 'u1' };
  state.loggedOut = false;
  state.member = { ...base };
  state.leadRows = [];
  state.linkRows = [];
  state.accounts = [
    { _id: 'wa1', platform: 'whatsapp' },
    { _id: 'ig1', platform: 'instagram' },
  ];
  state.accountsFail = false;
});

describe('getAccess', () => {
  it('sem sessão responde 401', async () => {
    state.user = null;
    const r = await getAccess();
    expect(r).toBeInstanceOf(Response);
    expect((r as Response).status).toBe(401);
  });

  it('desconectado pelo servidor, mesmo com o token ainda no prazo, responde 401', async () => {
    state.loggedOut = true;
    expect(((await getAccess()) as Response).status).toBe(401);
  });

  it('logado mas fora da equipe responde 403', async () => {
    state.member = null;
    expect(((await getAccess()) as Response).status).toBe(403);
  });

  it('na equipe mas sem aprovação responde 403', async () => {
    state.member = { ...base, approved: false };
    expect(((await getAccess()) as Response).status).toBe(403);
  });

  it('aprovado devolve a pessoa', async () => {
    const r = await getAccess();
    expect(r).not.toBeInstanceOf(Response);
    expect((r as { member: { user_id: string } }).member.user_id).toBe('u1');
  });
});

describe('guardConversation', () => {
  it('sem sessão e não aprovado são barrados em leitura e em envio', async () => {
    state.user = null;
    expect((await guardConversation('c1', 'read', req()))?.status).toBe(401);
    state.user = { id: 'u1' };
    state.member = { ...base, approved: false };
    expect((await guardConversation('c1', 'send', req()))?.status).toBe(403);
  });

  it('sem a permissão de enviar, envio é 403 mas leitura passa', async () => {
    state.member = { ...base, can_send_messages: false };
    const send = await guardConversation('c1', 'send', req());
    expect(send?.status).toBe(403);
    expect(((await send!.json()) as { error: string }).error).toMatch(/enviar mensagens/);
    expect(await guardConversation('c1', 'read', req())).toBeNull();
  });

  it('membro comum com tudo liberado passa sem consultar contas', async () => {
    state.accountsFail = true; // se consultasse, falharia
    expect(await guardConversation('c1', 'send', req())).toBeNull();
  });

  it('administrador ignora permissões desligadas', async () => {
    state.member = {
      ...base,
      role: 'admin',
      can_send_messages: false,
      only_own_leads: true,
      can_see_whatsapp: false,
      can_see_instagram: false,
    };
    expect(await guardConversation('c1', 'send', req('https://x.test/api/a?accountId=ig1'))).toBeNull();
  });

  describe('canais', () => {
    beforeEach(() => {
      state.member = { ...base, can_see_instagram: false };
    });

    it('conta de canal liberado passa', async () => {
      expect(await guardConversation(null, 'read', req('https://x.test/api/a?accountId=wa1'))).toBeNull();
    });

    it('conta de canal bloqueado é 403', async () => {
      const r = await guardConversation(null, 'read', req('https://x.test/api/a?accountId=ig1'));
      expect(r?.status).toBe(403);
      expect(((await r!.json()) as { error: string }).error).toMatch(/canal/);
    });

    it('sem conta informada não há prova de canal: 403', async () => {
      expect((await guardConversation(null, 'read', req()))?.status).toBe(403);
    });

    it('conta desconhecida: 403', async () => {
      expect((await guardConversation(null, 'read', req('https://x.test/api/a?accountId=zz')))?.status).toBe(403);
    });

    it('lista de contas indisponível: 403 (nunca libera por falha)', async () => {
      state.accountsFail = true;
      expect((await guardConversation(null, 'read', req('https://x.test/api/a?accountId=wa1')))?.status).toBe(403);
    });

    it('sem req nenhuma, quem tem canal bloqueado é barrado', async () => {
      expect((await guardConversation('c1', 'read'))?.status).toBe(403);
    });

    it('lê a conta do corpo JSON e do formulário', async () => {
      const json = req('https://x.test/api/a', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: 'ig1' }),
      });
      expect((await guardConversation(null, 'send', json))?.status).toBe(403);
      const form = new FormData();
      form.set('accountId', 'wa1');
      const multipart = req('https://x.test/api/a', { method: 'POST', body: form });
      expect(await guardConversation(null, 'send', multipart)).toBeNull();
    });

    it('sem o WhatsApp, conta de WhatsApp é 403', async () => {
      state.member = { ...base, can_see_whatsapp: false };
      expect((await guardConversation(null, 'read', req('https://x.test/api/a?accountId=wa1')))?.status).toBe(403);
      expect(await guardConversation(null, 'read', req('https://x.test/api/a?accountId=ig1'))).toBeNull();
    });
  });

  describe('só os próprios leads', () => {
    beforeEach(() => {
      state.member = { ...base, only_own_leads: true };
    });

    it('conversa de lead dele passa', async () => {
      state.leadRows = [{ id: 'l1' }];
      expect(await guardConversation('c1', 'read', req())).toBeNull();
    });

    it('conversa de outro responsável é 403', async () => {
      state.leadRows = [];
      const r = await guardConversation('c1', 'send', req());
      expect(r?.status).toBe(403);
      expect(((await r!.json()) as { error: string }).error).toMatch(/outro responsável/);
    });

    it('sem conversa específica (nova conversa) não consulta leads', async () => {
      state.leadRows = [];
      expect(await guardConversation(null, 'send', req())).toBeNull();
    });
  });
});

describe('guardSend', () => {
  it('exige a permissão de enviar', async () => {
    state.member = { ...base, can_send_messages: false };
    expect((await guardSend(req()))?.status).toBe(403);
  });

  it('sem sessão é 401', async () => {
    state.user = null;
    expect((await guardSend(req()))?.status).toBe(401);
  });

  it('liberado passa', async () => {
    expect(await guardSend(req())).toBeNull();
  });
});

describe('visibleConversationIds', () => {
  it('quem vê todos os leads recebe null', async () => {
    expect(await visibleConversationIds()).toBeNull();
  });

  it('quem vê só os próprios recebe o conjunto das conversas dele', async () => {
    state.member = { ...base, only_own_leads: true };
    state.leadRows = [{ conversation_id: 'c1' }, { conversation_id: 'c2' }];
    const r = await visibleConversationIds();
    expect(r).toBeInstanceOf(Set);
    expect([...(r as Set<string>)].sort()).toEqual(['c1', 'c2']);
  });

  it('sem sessão devolve a resposta de erro', async () => {
    state.user = null;
    expect(((await visibleConversationIds()) as Response).status).toBe(401);
  });
});

describe('accountIdOf', () => {
  it('prefere a URL, depois o JSON, depois o formulário', async () => {
    expect(await accountIdOf(req('https://x.test/a?accountId=u'))).toBe('u');
    const json = req('https://x.test/a', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"accountId":"j"}',
    });
    expect(await accountIdOf(json)).toBe('j');
  });

  it('corpo ilegível ou sem texto dá nulo', async () => {
    const bad = req('https://x.test/a', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{nao-e-json',
    });
    expect(await accountIdOf(bad)).toBeNull();
    const num = req('https://x.test/a', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"accountId":5}',
    });
    expect(await accountIdOf(num)).toBeNull();
    expect(await accountIdOf(req())).toBeNull();
  });

  it('não consome o corpo da chamada original', async () => {
    const r = req('https://x.test/a', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"accountId":"j","text":"oi"}',
    });
    await accountIdOf(r);
    expect(await r.json()).toEqual({ accountId: 'j', text: 'oi' });
  });
});

describe('segunda conversa do lead (Direct + WhatsApp)', () => {
  it('quem só vê os próprios leads abre a segunda conversa do próprio lead', async () => {
    state.member = { ...base, only_own_leads: true };
    state.leadRows = [];
    state.linkRows = [{ conversation_id: 'w1' }];
    expect(await guardConversation('w1', 'read', req())).toBeNull();
    expect(await visibleConversationIds()).toEqual(new Set(['w1']));
    state.linkRows = [];
    expect(((await guardConversation('w1', 'read', req())) as Response).status).toBe(403);
  });
});
