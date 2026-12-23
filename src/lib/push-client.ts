/** Notificações push no navegador/celular (lado do cliente). */

export interface PushSupport {
  /** O navegador sabe fazer push (service worker + PushManager + Notification). */
  supported: boolean;
  isIos: boolean;
  /** Aberto como app da Tela de Início. */
  standalone: boolean;
  /** iPhone/iPad só recebe push de app instalado na Tela de Início. */
  needsInstall: boolean;
}

export function getPushSupport(): PushSupport {
  if (typeof window === 'undefined') return { supported: false, isIos: false, standalone: false, needsInstall: false };
  const ua = navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return { supported, isIos, standalone, needsInstall: isIos && !standalone };
}

export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing) return existing;
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return navigator.serviceWorker.ready;
}

/** A assinatura deste aparelho, se houver. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!getPushSupport().supported) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

async function post(path: string, body?: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function errorOf(res: Response, fallback: string): Promise<Error> {
  const j = (await res.json().catch(() => null)) as { error?: string } | null;
  return new Error(j?.error || fallback);
}

/**
 * Situação real deste aparelho:
 *  - off: não está ligado aqui;
 *  - on: ligado aqui e guardado no servidor (é o que faz a notificação chegar);
 *  - unsaved: ligado aqui, mas o servidor não tem o aparelho e não conseguiu guardar agora.
 */
export type PushStatus = 'off' | 'on' | 'unsaved';

/** Confere com o servidor e, se faltar lá, guarda de novo. Não pede permissão: só age no que já estava ligado. */
export async function syncPush(): Promise<PushStatus> {
  if (!getPushSupport().supported || Notification.permission !== 'granted') return 'off';
  const sub = await currentSubscription();
  if (!sub) return 'off';
  const res = await post('/api/push/subscribe', sub.toJSON()).catch(() => null);
  return res?.ok ? 'on' : 'unsaved';
}

/** Pede permissão, assina e guarda no servidor. Precisa ser chamado por um toque do usuário. */
export async function enablePush(): Promise<void> {
  const support = getPushSupport();
  if (!support.supported) throw new Error('Este navegador não suporta notificações.');
  if (support.needsInstall) throw new Error('No iPhone, primeiro adicione o Zerncrm à Tela de Início.');

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'As notificações estão bloqueadas nas configurações do aparelho.'
        : 'Permissão não concedida.',
    );
  }

  const cfg = await fetch('/api/push/config');
  if (!cfg.ok) throw await errorOf(cfg, 'Notificações indisponíveis no servidor.');
  const { publicKey } = (await cfg.json()) as { publicKey: string };

  const reg = await registration();
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) }));

  const res = await post('/api/push/subscribe', sub.toJSON());
  if (!res.ok) {
    await sub.unsubscribe().catch(() => {});
    throw await errorOf(res, 'Não foi possível ligar as notificações.');
  }
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}

export async function sendTestPush(): Promise<void> {
  const res = await post('/api/push/test');
  if (!res.ok) throw await errorOf(res, 'Não foi possível enviar o teste.');
}
