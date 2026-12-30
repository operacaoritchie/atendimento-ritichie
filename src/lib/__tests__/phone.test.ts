import { describe, expect, it } from 'vitest';
import { parseField } from '@/lib/flows/fields';
import { phoneKey } from '@/lib/meta-capi';
import { maybeMissingAreaCode, readPhone, withCountry } from '@/lib/phone';

const KEY = '8599990001';
/** Como a pessoa digita ou a equipe cola. */
const SAME = [
  '5585999990001', '+5585999990001', '+55 (85) 99999-0001', '558599990001', '+55 85 9999-0001', '85999990001',
  '(85) 99999-0001', '85 9 9999 0001', '8599990001', '(85) 9999-0001', '85.99999.0001', '85-99999-0001', ' 85 99999-0001 ',
  '085999990001', '08599990001', '(085) 99999-0001', '005585999990001', '55085999990001', '55 085 9999-0001',
  'meu zap é 85 99999-0001', '(85) 99999-0001 pode chamar', 'https://wa.me/5585999990001',
];
/** Como o WhatsApp entrega. */
const WHATSAPP = ['+558599990001', '+5585999990001', '5585999990001'];

describe('telefone digitado x telefone do WhatsApp', () => {
  it.each(SAME)('"%s" bate com o número do WhatsApp, com ou sem o 9', (typed) => {
    const digits = readPhone(typed);
    expect(digits).not.toBeNull();
    for (const wa of WHATSAPP) expect(phoneKey(withCountry(digits!))).toBe(phoneKey(wa));
    expect(phoneKey(withCountry(digits!))).toBe(KEY);
    expect(parseField('phone', typed)).toBe(digits);
  });

  it.each(['999990001', '99990001', '9999-0001', '55', '85', '', 'oi', '123.456.789-09', '00999990001', '85 99999-0001 85 98888-0002', '85 99999-0001 ou 85 98888-0002'])(
    '"%s" não vira telefone',
    (typed) => expect(readPhone(typed)).toBeNull(),
  );

  it('outro DDD ou um dígito diferente é outra pessoa', () => {
    expect(phoneKey(withCountry(readPhone('11 99999-0001')!))).not.toBe(KEY);
    expect(phoneKey(withCountry(readPhone('85 99999-0002')!))).not.toBe(KEY);
  });

  it('DDD 55 funciona, e sem o código do país a tela pede para conferir', () => {
    expect(phoneKey(withCountry(readPhone('55 99999-0001')!))).toBe(phoneKey('+555599990001'));
    expect(maybeMissingAreaCode(readPhone('55 99999-0001')!)).toBe(true);
    expect(maybeMissingAreaCode(readPhone('+55 85 99999-0001')!)).toBe(false);
  });

  it('número de fora do Brasil com + continua aceito', () => {
    expect(readPhone('+351 912 345 678')).toBe('351912345678');
  });
});
