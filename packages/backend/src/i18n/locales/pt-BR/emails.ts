/**
 * Transactional e-mails (src/services/emailService.ts). pt-BR is the source.
 *
 * Body texts are plain text with two exceptions handled by emailService:
 * `<strong>…</strong>` becomes the styled bold tag, and `{{vars}}` are filled
 * with values that are already HTML-escaped. Everything else is escaped.
 */
const emails = {
  greeting: 'Olá, {{name}}!',
  /** For an account that has not told us its name yet. */
  greetingNoName: 'Olá!',
  linkFallback: 'Se o botão não funcionar, copie e cole este link no seu navegador:',
  verification: {
    subject: 'Verifique seu email - Jarvi',
    title: 'Verifique seu email',
    preheader: 'Seu código de verificação do Jarvi',
    heading: 'Confirme sua conta',
    intro: 'Olá, {{name}}! Para começar a usar o app, confirme seu e-mail com o código abaixo.',
    introNoName: 'Olá! Para começar a usar o app, confirme seu e-mail com o código abaixo.',
    expiry:
      'Este código expira em 24 horas. Se você não criou uma conta na Jarvi, ignore este email.',
  },
  passwordReset: {
    subject: 'Redefinir sua senha - Jarvi',
    title: 'Redefinir sua senha',
    preheader: 'Link para redefinição de senha do Jarvi',
    body: 'Recebemos uma solicitação para redefinir a senha da sua conta. Clique no botão abaixo para criar uma nova senha:',
    button: 'Redefinir senha',
    expiry:
      'Este link expira em 1 hora. Se você não solicitou a redefinição de senha, ignore este email.',
  },
  emailChange: {
    subject: 'Confirme seu novo email - Jarvi',
    title: 'Confirme seu novo email',
    preheader: 'Confirmação de novo email no Jarvi',
    body: 'Você solicitou a alteração do email da sua conta para <strong>{{email}}</strong>. Clique no botão abaixo para confirmar:',
    button: 'Confirmar novo email',
    expiry:
      'Este link expira em 24 horas. Se você não solicitou essa alteração, ignore este email.',
  },
  googleAccount: {
    subject: 'Sua conta Jarvi - Acesso com Google',
    title: 'Sua conta Jarvi - Acesso com Google',
    preheader: 'Acesso com Google no Jarvi',
    body: 'Recebemos uma solicitação de redefinição de senha para sua conta, mas identificamos que <strong>sua conta foi criada usando o login com Google</strong>.',
    instructions: 'Para acessar sua conta, use o botão "Entrar com Google" na tela de login:',
    button: 'Ir para o login',
    footer:
      'Sua senha é gerenciada pelo Google. Se você não solicitou a redefinição de senha, ignore este email e sua conta permanecerá segura.',
  },
  earlyAccess: {
    subject: 'Seu acesso antecipado foi aprovado - Jarvi',
    title: 'Acesso antecipado aprovado - Jarvi',
    preheader: 'Seu acesso antecipado ao Jarvi foi aprovado',
    heading: 'Boas notícias, {{name}}!',
    body: 'Seu acesso antecipado ao Jarvi foi aprovado. Você já pode entrar na plataforma e criar sua conta.',
    button: 'Criar conta / Entrar',
    footer: 'Se você não solicitou acesso antecipado, ignore este email.',
  },
};

export default emails;
