/**
 * WhatsApp messages sent to the user (services/whatsappService.ts,
 * queues/whatsappQueue.ts, controllers/whatsappWebhookController.ts) and the
 * media markers handed to the agent. Meta templates are picked with
 * pickTemplateSid (src/i18n/templates.ts); the strings here are freeform
 * bodies, template variables and stored previews. pt-BR is the source.
 */
const whatsapp = {
  /** Quick ack while the agent works. */
  thinking: 'Pensando...',
  unlinkedNumber:
    '❌ Seu número não está vinculado a uma conta Jarvi. Vá em Configurações para vincular.',
  emptyMessage: 'Envie uma mensagem ou arquivo e eu te ajudo!',
  /** Grátis users: the WhatsApp channel is Pro ({{url}} opens the plans). */
  proRequired:
    'Criar tarefas pelo WhatsApp faz parte do plano Pro da Jarvi. 💜\n\nVocê continua usando a Jarvi de graça no app, e pode assinar o Pro quando quiser: {{url}}',
  /** Single-plan accounts without a valid trial or subscription. */
  subscriptionRequired:
    'Para usar a Jarvi pelo WhatsApp, sua conta precisa de um teste ou de uma assinatura do Pro em dia. 💜\n\nVeja como está em: {{url}}',
  errors: {
    tooLarge:
      '⚠️ Esse conteúdo é grande demais para eu processar de uma vez. Tente enviar um arquivo ou imagem menor. 🙏',
    rateLimited:
      '⚠️ Estou recebendo muitas mensagens agora e atingi um limite temporário. Tente de novo em alguns instantes. 🙏',
    generic: '⚠️ Tive um problema para processar sua mensagem agora. Tente novamente em alguns segundos.',
  },
  /**
   * Blocks prepended to the user's message before it reaches the agent. The
   * agent prompt (services/agent/core/prompt.ts) refers to these markers, so
   * any change here must be mirrored there for the same language.
   */
  markers: {
    audio: '[Áudio transcrito]: {{text}}',
    image: '[Imagem recebida]: {{text}}',
    pdf: '[Documento PDF]: {{text}}',
    mediaFailed: '[{{label}} não processado]: não consegui baixar ou interpretar este arquivo.',
    systemNoteMediaFailed:
      '[Nota do sistema: falha ao processar {{labels}} — informe o usuário se relevante.]',
    mediaLabels: {
      audio: 'áudio',
      image: 'imagem',
      file: 'arquivo',
    },
  },
  onboardingWelcome: {
    /** {{1}} of the welcome template when the name is empty. */
    nameFallback: 'oi',
  },
  onboardingRescue: {
    /** Freeform body (dev fallback) and the stored preview of the rescue template. */
    body: 'Oi! Jarvi aqui 💜 Sua conta está pronta.\n\nAgora é só me mandar qualquer coisa que vc precise fazer ou lembrar.\n\nEu anoto tudo por aqui e depois, se quiser, vc pode organizar / ver melhor pelo computador.',
  },
  taskConfirmation: {
    title: '🤖 *Entendi! Quer criar essa tarefa?*',
    priority: {
      low: 'Baixa prioridade',
      medium: 'Média prioridade',
      high: 'Alta prioridade',
    },
    reply: 'Responda *sim* para confirmar ou *não* para cancelar.',
  },
};

export default whatsapp;
