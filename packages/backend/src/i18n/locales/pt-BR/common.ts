/** Shared words used by several server surfaces (pt-BR is the source). */
const common = {
  appName: 'Jarvi',
  /** Display label for the stored `users.name = 'Você'` sentinel. */
  you: 'Você',
  yes: 'Sim',
  no: 'Não',
  today: 'hoje',
  tomorrow: 'amanhã',
  yesterday: 'ontem',
  languages: {
    'pt-BR': 'Português (Brasil)',
    'en-US': 'English (US)',
  },
  /** Success messages returned by the API (`message` field). */
  messages: {
    auth: {
      accountCreated: 'Conta criada. Verifique seu email para entrar.',
      emailVerified: 'Email verificado com sucesso! Você já pode fazer login.',
      verificationCodeIfExists: 'Se o email existir, você receberá um código de verificação.',
      verificationCodeSent: 'Código de verificação enviado!',
      resetLinkIfExists: 'Se o email existir, você receberá um link para redefinir sua senha.',
      passwordReset: 'Senha redefinida com sucesso! Você já pode fazer login.',
      passwordCreated: 'Senha criada com sucesso! Sua conta agora usa email/senha.',
      googleUnlinkedWhatsapp: 'Google desvinculado. Você passa a entrar só com o WhatsApp.',
      googleUnlinked:
        'Google desvinculado com sucesso. Faça login com email e senha na próxima vez.',
      googleLinked: 'Google vinculado com sucesso.',
      emailCodeSent: 'Enviamos um código para este email. Confirme para ativá-lo.',
      emailDisconnected: 'Email desconectado. Você passa a entrar só com o WhatsApp.',
    },
    account: {
      avatarUpdated: 'Avatar atualizado com sucesso',
      avatarRemoved: 'Avatar removido com sucesso',
      profileUpdated: 'Perfil atualizado com sucesso',
      confirmationEmailSent:
        'Email de confirmação enviado para o novo endereço. Verifique sua caixa de entrada.',
      passwordUpdated: 'Senha atualizada com sucesso',
      whatsappCodeSent: 'Código enviado via WhatsApp.',
      whatsappLocalCode: 'WhatsApp indisponível neste ambiente. Use o código local para continuar.',
      whatsappLinked: 'WhatsApp vinculado com sucesso.',
      whatsappUnlinked: 'Vinculação do WhatsApp removida.',
      memoryUpdated: 'Memória atualizada com sucesso',
      accountDeleted: 'Conta deletada com sucesso',
    },
    earlyAccess: {
      received: 'Cadastro recebido! Em breve entraremos em contato.',
      updated: 'Seu onboarding foi atualizado com sucesso.',
    },
    tasks: {
      subtaskDeleted: 'Subtarefa excluída.',
      reminderDeleted: 'Lembrete excluído.',
    },
    notes: {
      shared: 'Nota compartilhada.',
      sharePermissionUpdated: 'Permissão atualizada.',
      unshared: 'Compartilhamento removido.',
    },
    subscription: {
      created: 'Assinatura criada.',
      cancelled: 'Assinatura cancelada.',
      trialExtended: 'Seu período de teste foi estendido em 1 dia.',
    },
  },
  onboarding: {
    /** Starting AI memory when the user skipped it (stored in the user's language). */
    memorySeed: 'Você se chama {{name}}. Resultado ideal: {{idealOutcome}}',
  },
  mcp: {
    /** Shown for a personal MCP key saved without a name (stored as `Chave`). */
    defaultTokenName: 'Chave',
  },
};

export default common;
