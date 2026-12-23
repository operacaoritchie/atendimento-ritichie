import { describe, expect, it } from 'vitest';
import {
  avatarStyle,
  dateSeparatorLabel,
  formatPhonePretty,
  localizePreview,
  formatRelativeTime,
  initials,
  messagePreviewText,
  systemNotice,
} from '../format';

describe('formatRelativeTime', () => {
  const now = new Date('2026-03-12T12:00:00');

  it('30 seconds ago -> now', () => {
    expect(formatRelativeTime(new Date('2026-03-12T11:59:30').toISOString(), now)).toBe('agora');
  });

  it('just under a minute -> now', () => {
    expect(formatRelativeTime(new Date('2026-03-12T11:59:00.001').toISOString(), now)).toBe('agora');
  });

  it('5 minutes ago -> 5m', () => {
    expect(formatRelativeTime(new Date('2026-03-12T11:55:00').toISOString(), now)).toBe('5m');
  });

  it('3 hours ago -> 3h', () => {
    expect(formatRelativeTime(new Date('2026-03-12T09:00:00').toISOString(), now)).toBe('3h');
  });

  it('previous calendar day beyond 24h -> yesterday', () => {
    // 26h ago, crossing midnight into the prior calendar day
    expect(formatRelativeTime(new Date('2026-03-11T10:00:00').toISOString(), now)).toBe('ontem');
  });

  it('4 calendar days ago -> 4d', () => {
    expect(formatRelativeTime(new Date('2026-03-08T09:00:00').toISOString(), now)).toBe('4d');
  });

  it('more than 7 days ago -> short month format', () => {
    expect(formatRelativeTime(new Date('2026-03-01T09:00:00').toISOString(), now)).toBe('1 de mar.');
  });
});

describe('messagePreviewText', () => {
  it('non-empty trimmed text wins over attachments', () => {
    expect(messagePreviewText({ message: '  hello  ', attachments: [{ type: 'image' }] })).toBe('hello');
  });

  it('audio attachment -> voice message', () => {
    expect(messagePreviewText({ message: '', attachments: [{ type: 'audio' }] })).toBe('🎤 Mensagem de voz');
  });

  it('image attachment -> photo', () => {
    expect(messagePreviewText({ message: '   ', attachments: [{ type: 'image' }] })).toBe('📷 Foto');
  });

  it('video attachment -> video', () => {
    expect(messagePreviewText({ message: '', attachments: [{ type: 'video' }] })).toBe('🎥 Vídeo');
  });

  it('other attachment -> generic attachment', () => {
    expect(messagePreviewText({ message: '', attachments: [{ type: 'document' }] })).toBe('📎 Anexo');
  });

  it('only first attachment matters', () => {
    expect(messagePreviewText({ message: '', attachments: [{ type: 'audio' }, { type: 'image' }] })).toBe(
      '🎤 Mensagem de voz'
    );
  });

  it('no text and no attachments -> Message', () => {
    expect(messagePreviewText({ message: '', attachments: [] })).toBe('Mensagem');
    expect(messagePreviewText({ message: '' })).toBe('Mensagem');
  });
});

describe('formatPhonePretty', () => {
  it('formats +34666777888', () => {
    expect(formatPhonePretty('+34666777888')).toBe('+34 666 777 888');
  });

  it('strips non-digits and re-normalizes', () => {
    expect(formatPhonePretty('34 666-777-888')).toBe('+34 666 777 888');
  });

  it('is deterministic', () => {
    expect(formatPhonePretty('+34666777888')).toBe(formatPhonePretty('+34666777888'));
  });

  it('formats NANP numbers as +1 XXX XXX XXXX', () => {
    expect(formatPhonePretty('+14155552671')).toBe('+1 415 555 2671');
    expect(formatPhonePretty('14155552671')).toBe('+1 415 555 2671');
    expect(formatPhonePretty('1 (415) 555-2671')).toBe('+1 415 555 2671');
  });

  it('keeps the generic 2-digit-cc grouping for non-11-digit numbers starting with 1', () => {
    expect(formatPhonePretty('123456789012')).toBe('+12 345 678 901 2');
  });
});

describe('dateSeparatorLabel', () => {
  const now = new Date('2026-03-12T12:00:00');

  it('same calendar day -> Today', () => {
    expect(dateSeparatorLabel(new Date('2026-03-12T00:30:00'), now)).toBe('Hoje');
  });

  it('previous calendar day -> Yesterday', () => {
    expect(dateSeparatorLabel(new Date('2026-03-11T23:59:00'), now)).toBe('Ontem');
  });

  it('same year -> weekday + month + day, no year', () => {
    // 2026-03-05 is a Thursday
    expect(dateSeparatorLabel(new Date('2026-03-05T10:00:00'), now)).toBe('qui., 5 de mar.');
  });

  it('different year -> includes year', () => {
    // 2025-12-31 is a Wednesday
    expect(dateSeparatorLabel(new Date('2025-12-31T10:00:00'), now)).toBe('qua., 31 de dez. de 2025');
  });
});

describe('initials', () => {
  it('first + last word initials, uppercase', () => {
    expect(initials('john doe')).toBe('JD');
  });

  it('middle words ignored', () => {
    expect(initials('John Fitzgerald Kennedy')).toBe('JK');
  });

  it('single word -> single initial', () => {
    expect(initials('madonna')).toBe('M');
  });

  it('empty / undefined -> ?', () => {
    expect(initials('')).toBe('?');
    expect(initials('   ')).toBe('?');
    expect(initials(undefined)).toBe('?');
  });
});

describe('avatarStyle', () => {
  it('is stable per person and differs between people', () => {
    expect(avatarStyle('558592494552')).toEqual(avatarStyle('558592494552'));
    expect(avatarStyle('558592494552').backgroundColor).not.toBe(avatarStyle('556692070212').backgroundColor);
    expect(avatarStyle('').backgroundColor).toMatch(/^hsl\(/);
  });
});

describe('formatPhonePretty (Brasil)', () => {
  it('celular com 9 dígitos: +55 DD 9XXXX-XXXX', () => {
    expect(formatPhonePretty('+5585992494552')).toBe('+55 85 99249-4552');
    expect(formatPhonePretty('55 (11) 99999-1234')).toBe('+55 11 99999-1234');
  });

  it('número com 8 dígitos: +55 DD XXXX-XXXX', () => {
    expect(formatPhonePretty('+558592494552')).toBe('+55 85 9249-4552');
  });

  it('não mexe em números de outros países', () => {
    expect(formatPhonePretty('+34666777888')).toBe('+34 666 777 888');
  });
});

describe('localizePreview', () => {
  it('traduz os marcadores que a Zernio manda sem texto', () => {
    expect(localizePreview('[image]')).toBe('📷 Foto');
    expect(localizePreview('[Video]')).toBe('🎥 Vídeo');
    expect(localizePreview('[sticker]')).toBe('Figurinha');
  });

  it('mantém texto normal e marcadores desconhecidos', () => {
    expect(localizePreview('Olá! [image] ficou boa')).toBe('Olá! [image] ficou boa');
    expect(localizePreview('[algo_novo]')).toBe('[algo_novo]');
    expect(localizePreview(undefined)).toBe('');
  });
});

describe('avisos do WhatsApp em português', () => {
  it('mensagem editada, com o tipo que a Zernio manda', () => {
    const notice = systemNotice('[Unsupported message]', 'edit');
    expect(notice?.short).toBe('✏️ Mensagem editada');
    expect(notice?.long).toContain('O cliente editou uma mensagem');
  });

  it('outro conteúdo não suportado, ou sem o tipo (lista de conversas)', () => {
    expect(systemNotice('[Unsupported message]')?.long).toContain('Peça para enviar de novo em texto');
    expect(localizePreview('[Unsupported message]')).toBe('⚠️ Mensagem que não dá para exibir');
  });

  it('respostas ao pedido de ligação', () => {
    expect(localizePreview('[Call permission accepted, permanent]')).toBe('📞 Cliente autorizou ligações');
    expect(localizePreview('[Call permission accepted, temporary]')).toBe(
      '📞 Cliente autorizou ligações por um tempo',
    );
    expect(localizePreview('[Call permission rejected]')).toBe('📞 Cliente não autorizou ligações');
  });

  it('não mexe em texto escrito pela pessoa', () => {
    expect(systemNotice('veio [Unsupported message] aqui')).toBeNull();
    expect(systemNotice('oi')).toBeNull();
  });

  it('a citação da mensagem também aparece em português', () => {
    expect(messagePreviewText({ message: '[Call permission accepted, permanent]' })).toBe(
      '📞 Cliente autorizou ligações',
    );
  });
});
