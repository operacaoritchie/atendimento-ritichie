export const queryKeys = {
  accounts: ['accounts'] as const,
  conversations: (platform: string, accountId: string, sortOrder: string) =>
    ['conversations', platform, accountId, sortOrder] as const,
  conversation: (conversationId: string, accountId: string) =>
    ['conversation', conversationId, accountId] as const,
  messages: (conversationId: string, accountId: string) =>
    ['messages', conversationId, accountId] as const,
  templates: (accountId: string) => ['whatsapp-templates', accountId] as const,
  flows: (accountId: string) => ['whatsapp-flows', accountId] as const,
  settings: ['settings'] as const,
};
