/**
 * Lê o telefone que alguém digitou e devolve só os números, ou null se não dá para saber qual é.
 * Aceita com ou sem 55, com ou sem o 9, com zero antes do DDD, com pontuação e no meio de uma frase.
 * Sem DDD não aceita: não há como saber de quem é. Dois números diferentes na mesma frase também não.
 */
export function readPhone(raw: string | null | undefined): string | null {
  const found = new Set<string>();
  for (const part of (raw ?? '').match(/\+?\d[\d\s().-]*\d/g) ?? []) {
    const digits = oneNumber(part);
    if (digits) found.add(digits);
  }
  return found.size === 1 ? [...found][0] : null;
}

function oneNumber(part: string): string | null {
  // 085…, 0055… e 55 085… são jeitos de discar: o zero não faz parte do número.
  const digits = part.replace(/\D/g, '').replace(/^0+/, '').replace(/^550(?=\d{10,11}$)/, '55');
  if (part.startsWith('+') && !digits.startsWith('55')) return digits.length >= 10 && digits.length <= 13 ? digits : null;
  const local = /^55\d{10,11}$/.test(digits) ? digits.slice(2) : digits;
  if (local.length === 10 || local.length === 11) {
    // DDD não tem zero, e com 11 dígitos o primeiro depois do DDD é sempre 9 (senão é CPF ou erro).
    return /^[1-9][1-9]/.test(local) && (local.length === 10 || local[2] === '9') ? digits : null;
  }
  return local.length === 12 || local.length === 13 ? digits : null;
}

/** Como o CRM guarda: com + e o código do país. */
export const withCountry = (phone: string): string =>
  phone.startsWith('+') ? phone : phone.length <= 11 ? `+55${phone}` : `+${phone}`;

/** "55 99999-0001" é o DDD 55 (RS) ou o código do país sem o DDD? Não dá para saber: a tela pede para conferir. */
export function maybeMissingAreaCode(digits: string): boolean {
  return digits.length <= 11 && digits.startsWith('55');
}
