// Content of the pricing page (Figma: "Preços v2 — Desktop 1440").
// Keep the table, the cards and the FAQ in step when a plan changes.

export type Billing = 'annual' | 'monthly';

export type Currency = 'BRL' | 'USD';

/** Reais in Brazil, dollars elsewhere (same prices as the app and Stripe). */
export const PRICES: Record<
  Currency,
  { free: string; annualDiscount: string; pro: Record<Billing, { perMonth: string; note: string }> }
> = {
  BRL: {
    free: 'R$ 0',
    annualDiscount: '−29%',
    pro: {
      annual: { perMonth: 'R$ 24,90', note: 'Cobrado R$ 298,80 por ano' },
      monthly: { perMonth: 'R$ 34,90', note: 'Cobrado todo mês' },
    },
  },
  USD: {
    free: 'US$ 0',
    annualDiscount: '−33%',
    pro: {
      annual: { perMonth: 'US$ 4', note: 'Cobrado US$ 48 por ano' },
      monthly: { perMonth: 'US$ 6', note: 'Cobrado todo mês' },
    },
  },
};

/** Browser side only: reais for a Portuguese browser or a Brazilian time zone. */
export function detectCurrency(): Currency {
  try {
    const language = navigator.language?.toLowerCase() ?? '';
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    if (language.startsWith('pt') || /^America\/(Sao_Paulo|Recife|Fortaleza|Belem|Manaus|Bahia|Cuiaba|Campo_Grande|Porto_Velho|Boa_Vista|Rio_Branco|Maceio|Araguaina|Santarem|Noronha|Eirunepe)$/.test(zone)) {
      return 'BRL';
    }
    return 'USD';
  } catch {
    return 'BRL';
  }
}

export const FREE_FEATURES = [
  '15 tarefas e 5 notas por mês',
  'Categorias, datas e recorrência',
  'Editar texto com IA',
  '10 conversas com a Jarvi por mês',
  '2 gravações com transcrição e resumo por mês',
  'Web e mobile, sempre sincronizados',
];

export const PRO_FEATURES = [
  'Tudo do plano grátis e mais:',
  'Tarefas por texto, áudio e foto no WhatsApp',
  'Integração com assistentes de IA',
  'Construção de memória',
  'Lembretes no app, por WhatsApp ou ligação',
  'Apple Watch',
];

/** `true` = check, `false` = not included, string = a limit such as "50 por mês". */
export type PlanValue = boolean | string;

export type ComparisonRow = {
  label: string;
  tooltip: string;
  free: PlanValue;
  pro: PlanValue;
};

export type ComparisonGroup = {
  title: string;
  rows: ComparisonRow[];
};

export const COMPARISON: ComparisonGroup[] = [
  {
    title: 'Captura',
    rows: [
      {
        label: 'Tarefas novas',
        tooltip: 'No Grátis, você cria até 15 tarefas novas por mês. No Pro, quantas quiser.',
        free: '15 por mês',
        pro: 'Sem limite',
      },
      {
        label: 'Notas novas',
        tooltip: 'No Grátis, você cria até 5 notas novas por mês. No Pro, quantas quiser.',
        free: '5 por mês',
        pro: 'Sem limite',
      },
      {
        label: 'Tarefas pelo WhatsApp',
        tooltip:
          'Converse com a Jarvi no WhatsApp: mande texto, áudio ou foto e ela cria as tarefas para você.',
        free: false,
        pro: true,
      },
      {
        label: 'ChatGPT e Claude',
        tooltip:
          'Conecte a Jarvi ao ChatGPT ou ao Claude e crie ou consulte suas tarefas direto por lá.',
        free: false,
        pro: 'Sem limite',
      },
      {
        label: 'Gravação com transcrição e resumo',
        tooltip:
          'Grave uma reunião ou um áudio no app. A Jarvi transcreve, resume e sugere os próximos passos. No Grátis, são 2 gravações por mês.',
        free: '2 por mês',
        pro: 'Sem limite',
      },
    ],
  },
  {
    title: 'Gestão',
    rows: [
      {
        label: 'Categorias e datas',
        tooltip: 'Organize suas tarefas por categoria e defina datas e horários.',
        free: true,
        pro: true,
      },
      {
        label: 'Recorrência',
        tooltip:
          'Repita tarefas todo dia, toda semana, todo mês ou do jeito que quiser. A Jarvi cria a próxima sozinha.',
        free: true,
        pro: true,
      },
      {
        label: 'Editar texto com IA',
        tooltip: 'Selecione um trecho e peça para a IA reescrever, corrigir ou resumir.',
        free: true,
        pro: true,
      },
      {
        label: 'Conversa com a Jarvi',
        tooltip:
          'Converse com a Jarvi para planejar o dia, reorganizar tarefas ou tirar dúvidas sobre a sua lista. No Grátis, são 10 conversas por mês.',
        free: '10 conversas/mês',
        pro: 'Sem limite',
      },
      {
        label: 'Memória',
        tooltip:
          'Com o tempo, a Jarvi aprende sobre as pessoas, projetos e preferências que você menciona e usa isso para te ajudar melhor.',
        free: false,
        pro: true,
      },
      {
        label: 'Lembretes',
        tooltip: 'A Jarvi te avisa na hora certa: no app, por mensagem no WhatsApp ou por ligação.',
        free: false,
        pro: true,
      },
      {
        label: 'Temas e aparência',
        tooltip: 'Escolha tema claro ou escuro e ajuste a aparência do app.',
        free: true,
        pro: true,
      },
    ],
  },
  {
    title: 'Dispositivos',
    rows: [
      {
        label: 'Web e mobile',
        tooltip: 'Use a Jarvi no navegador e no app do celular.',
        free: true,
        pro: true,
      },
      {
        label: 'Apple Watch',
        tooltip: 'Fale no relógio e a tarefa é criada. Veja e conclua tarefas direto no pulso.',
        free: false,
        pro: true,
      },
      {
        label: 'Sincronização entre aparelhos',
        tooltip: 'O que você muda num aparelho aparece nos outros na hora.',
        free: true,
        pro: true,
      },
    ],
  },
];

export const FAQ = [
  {
    question: 'Como funciona o plano Grátis?',
    answer:
      'Você cria e organiza tarefas e notas à mão, sem limite e sem prazo, na web e no iPhone. Também pode pedir para a IA reescrever ou corrigir um texto. O resto da IA fica no Pro.',
  },
  {
    question: 'O que é do Pro?',
    answer:
      'Tudo em que a Jarvi trabalha por você: transformar texto, áudio ou foto do WhatsApp e pedidos do ChatGPT e do Claude em tarefa, gravar reuniões com resumo, conversar com a Jarvi, lembrar do seu contexto, Apple Watch e lembretes por WhatsApp ou ligação.',
  },
  {
    question: 'O que acontece depois dos 7 dias de teste?',
    answer:
      'Você passa para o plano Grátis e continua com tudo o que guardou, inclusive o que a IA criou. Se quiser manter o Pro, é só assinar.',
  },
];
