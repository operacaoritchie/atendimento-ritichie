import { CRM_PLATFORMS } from '@/lib/capabilities';
import type { Account, Profile } from '@/lib/types';
import { remember } from './shared-cache';
import { passthrough, zernioFetch } from './zernio';

export const SETTINGS_COOKIE_NAME = 'unified-inbox-settings';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

const ACCOUNTS_TTL_SECONDS = 5 * 60;

interface ConnectedAccounts {
  accounts: Account[];
  profiles: Profile[];
}

/**
 * Fetch connected accounts (filtered to the CRM platforms: WhatsApp and Instagram) + profiles.
 * On upstream failure returns the passthrough Response so 401/403 envelopes
 * reach the client intact; callers must check `instanceof Response`.
 *
 * Successful results are shared by every server instance for 5 minutes (this runs on
 * every conversations poll and every lead sync, and would otherwise burn rate-limit
 * budget upstream). Error Responses are never cached. Pass `forceRefresh: true` to
 * read again and replace the cached list (settings page, where staleness is user-visible).
 */
export async function fetchMessageAccounts(opts?: {
  forceRefresh?: boolean;
}): Promise<ConnectedAccounts | Response> {
  let failed: Response | null = null;
  const data = await remember<ConnectedAccounts>(
    'accounts',
    ACCOUNTS_TTL_SECONDS,
    async () => {
      const result = await loadAccounts();
      if (!(result instanceof Response)) return result;
      failed = result;
      return null;
    },
    { fresh: opts?.forceRefresh },
  );
  return data ?? failed ?? Response.json({ error: 'A Zernio não devolveu as contas.' }, { status: 502 });
}

async function loadAccounts(): Promise<ConnectedAccounts | Response> {
  const [accountsRes, profilesRes] = await Promise.all([
    zernioFetch('/v1/accounts'),
    zernioFetch('/v1/profiles'),
  ]);
  if (!accountsRes.ok) return passthrough(accountsRes);
  if (!profilesRes.ok) return passthrough(profilesRes);

  const accountsBody = (await accountsRes.json()) as { accounts?: Account[] };
  const profilesBody = (await profilesRes.json()) as { profiles?: Profile[] };

  const accounts = (accountsBody.accounts ?? []).filter(
    (a) =>
      CRM_PLATFORMS.includes(a.platform) && a.isActive !== false && a.enabled !== false,
  );
  return { accounts, profiles: profilesBody.profiles ?? [] };
}

export function hasSettingsCookie(cookieHeader: string | null): boolean {
  return parseSettingsCookie(cookieHeader) !== null;
}

const unique = (ids: string[]) => [...new Set(ids)];

export function readSettings(opts: {
  accounts: Account[];
  cookieHeader: string | null;
}): { selectedAccountIds: string[] } {
  const liveIds = opts.accounts.map((a) => a._id);
  const stored = parseSettingsCookie(opts.cookieHeader);
  if (stored) {
    const live = new Set(liveIds);
    const kept = unique(stored).filter((id) => live.has(id));
    // Conta que o cookie nunca viu entra marcada, para uma conta nova não ficar de fora sem ninguém notar.
    // Cookie de antes da lista de contas conhecidas: só o Instagram, que chegou depois, conta como novo.
    const known = parseKnownAccountIds(opts.cookieHeader);
    const added = opts.accounts
      .filter((a) => (known ? !known.has(a._id) : a.platform === 'instagram'))
      .map((a) => a._id);
    const merged = unique([...kept, ...added]);
    if (merged.length > 0) return { selectedAccountIds: merged };
  }
  // No cookie (or it references no live accounts): default to all live accounts.
  return { selectedAccountIds: liveIds };
}

export function serializeSettingsCookie(selectedAccountIds: string[], knownAccountIds?: string[]): string {
  const value = encodeURIComponent(JSON.stringify({ selectedAccountIds, knownAccountIds }));
  const attrs = [
    `${SETTINGS_COOKIE_NAME}=${value}`,
    'Path=/',
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (process.env.NODE_ENV === 'production') attrs.push('Secure');
  return attrs.join('; ');
}

function readCookieJson(cookieHeader: string | null): Record<string, unknown> | null {
  if (!cookieHeader) return null;
  const pair = cookieHeader
    .split(/;\s*/)
    .find((c) => c.startsWith(`${SETTINGS_COOKIE_NAME}=`));
  if (!pair) return null;
  try {
    const raw = decodeURIComponent(pair.slice(SETTINGS_COOKIE_NAME.length + 1));
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    // Malformed cookie: treat as absent.
    return null;
  }
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null;
}

function parseSettingsCookie(cookieHeader: string | null): string[] | null {
  return stringList(readCookieJson(cookieHeader)?.selectedAccountIds);
}

/** Contas que existiam quando a seleção foi salva (nulo em cookie antigo). */
function parseKnownAccountIds(cookieHeader: string | null): Set<string> | null {
  const list = stringList(readCookieJson(cookieHeader)?.knownAccountIds);
  return list ? new Set(list) : null;
}
