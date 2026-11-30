/**
 * Plans: Grátis (free, monthly limits) and Pro. Prices in reais for Brazil
 * and in dollars elsewhere; the limits come from the API
 * (`/api/subscriptions/status`), these are only the words around them.
 *
 * Checkout uses Stripe Payment Links. When the Stripe prices carry both
 * currencies (BRL + USD), one link per interval is enough and Stripe shows
 * the buyer's currency; separate USD links can be set with the *_USD vars.
 */

export type Currency = 'BRL' | 'USD';
export type BillingInterval = 'monthly' | 'annual';
export type UsageKind = 'task' | 'note' | 'recording' | 'conversation';
export type ProFeature = 'whatsapp' | 'assistants' | 'memory' | 'reminder_channels' | 'watch';

/** Reais in Brazil (Portuguese browser or a Brazilian time zone), dollars elsewhere. */
export function preferredCurrency(): Currency {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    const language = navigator.language?.toLowerCase() ?? '';
    if (language.startsWith('pt') || /^America\/(Sao_Paulo|Recife|Fortaleza|Belem|Manaus|Bahia|Cuiaba|Campo_Grande|Porto_Velho|Boa_Vista|Rio_Branco|Maceio|Araguaina|Santarem|Noronha|Eirunepe)$/.test(zone)) {
      return 'BRL';
    }
  } catch {
    // Fall through to reais: the app is Brazilian first.
    return 'BRL';
  }
  return 'USD';
}

export interface PlanOption {
  id: BillingInterval;
  title: string;
  chip: string | null;
  price: string;
  suffix: string;
  description: string;
}

const PRICES: Record<Currency, PlanOption[]> = {
  BRL: [
    {
      id: 'annual',
      title: 'Anual',
      chip: 'Economize 29%',
      price: 'R$ 24,90',
      suffix: '/mês',
      description: 'Cobrado R$ 298,80 por ano.',
    },
    {
      id: 'monthly',
      title: 'Mensal',
      chip: null,
      price: 'R$ 34,90',
      suffix: '/mês',
      description: 'Cobrado todo mês.',
    },
  ],
  USD: [
    {
      id: 'annual',
      title: 'Anual',
      chip: 'Economize 33%',
      price: 'US$ 4',
      suffix: '/mês',
      description: 'Cobrado US$ 48 por ano.',
    },
    {
      id: 'monthly',
      title: 'Mensal',
      chip: null,
      price: 'US$ 6',
      suffix: '/mês',
      description: 'Cobrado todo mês.',
    },
  ],
};

export function planOptions(currency: Currency = preferredCurrency()): PlanOption[] {
  return PRICES[currency];
}

const PAYMENT_LINKS: Record<Currency, Record<BillingInterval, string>> = {
  BRL: {
    monthly: import.meta.env.VITE_STRIPE_PAYMENT_LINK_URL || '',
    annual: import.meta.env.VITE_STRIPE_PAYMENT_LINK_YEARLY_URL || '',
  },
  USD: {
    monthly: import.meta.env.VITE_STRIPE_PAYMENT_LINK_URL_USD || import.meta.env.VITE_STRIPE_PAYMENT_LINK_URL || '',
    annual:
      import.meta.env.VITE_STRIPE_PAYMENT_LINK_YEARLY_URL_USD ||
      import.meta.env.VITE_STRIPE_PAYMENT_LINK_YEARLY_URL ||
      '',
  },
};

/** The Stripe Payment Link for this interval, signed for this user. */
export function paymentUrl(
  interval: BillingInterval,
  { reference, email, currency = preferredCurrency() }: { reference: string | null; email?: string | null; currency?: Currency },
): string {
  const base = PAYMENT_LINKS[currency][interval];
  if (!base) return base;
  const url = new URL(base);
  if (reference) url.searchParams.set('client_reference_id', reference);
  if (email) url.searchParams.set('prefilled_email', email);
  return url.toString();
}

export const USAGE_LABELS: Record<UsageKind, string> = {
  task: 'Tarefas novas',
  note: 'Notas novas',
  recording: 'Gravações',
  conversation: 'Conversas com a Jarvi',
};

/** The day the Grátis limits come back (months turn over in UTC, so read it in UTC). */
export function formatResetDate(iso: string): string {
  return new Date(iso).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

/** Why the upgrade dialog opened. */
export type UpgradeReason =
  | { type: 'limit'; kind: UsageKind; limit: number | null; resetsAt?: string | null }
  | { type: 'pro'; feature: ProFeature }
  | { type: 'trial_ended' }
  | { type: 'manual' };

const LIMIT_TEXT: Record<UsageKind, (limit: number) => string> = {
  task: (n) => `Você já criou as ${n} tarefas do plano Grátis neste mês.`,
  note: (n) => `Você já criou as ${n} notas do plano Grátis neste mês.`,
  recording: (n) => `Você já fez as ${n} gravações do plano Grátis neste mês.`,
  conversation: (n) => `Você já teve as ${n} conversas com a Jarvi do plano Grátis neste mês.`,
};

const FEATURE_TEXT: Record<ProFeature, string> = {
  whatsapp: 'Criar tarefas pelo WhatsApp é do plano Pro.',
  assistants: 'Usar a Jarvi pelo ChatGPT e pelo Claude é do plano Pro.',
  memory: 'A memória da Jarvi é do plano Pro.',
  reminder_channels: 'Lembretes por WhatsApp ou ligação são do plano Pro.',
  watch: 'A Jarvi no Apple Watch é do plano Pro.',
};

export function upgradeCopy(reason: UpgradeReason): { title: string; description: string } {
  switch (reason.type) {
    case 'limit': {
      const when = reason.resetsAt
        ? formatResetDate(reason.resetsAt)
        : null;
      return {
        title: LIMIT_TEXT[reason.kind](reason.limit ?? 0),
        description: when
          ? `Assine o Pro para continuar sem limite, ou espere até ${when}, quando o limite volta.`
          : 'Assine o Pro para continuar sem limite, ou espere o próximo mês.',
      };
    }
    case 'pro':
      return {
        title: FEATURE_TEXT[reason.feature],
        description: 'Com o Pro, a Jarvi tira as coisas da sua cabeça: por voz, WhatsApp ou conversa.',
      };
    case 'trial_ended':
      return {
        title: 'Seus 7 dias de Pro acabaram',
        description:
          'Você continua na Jarvi de graça, com tudo o que guardou. Assine o Pro quando quiser capturar sem limite.',
      };
    case 'manual':
      return {
        title: 'Assine o Pro',
        description: 'Sem limites, com WhatsApp, ChatGPT e Claude, memória, lembretes por WhatsApp ou ligação e Apple Watch.',
      };
  }
}

/** Event the API client fires on 403 `plan_limit_reached` / `pro_required`. */
export const PLAN_EVENT = 'jarvi:plan_required';

/** Fires PLAN_EVENT for a plan error body. Returns whether it was one. */
export function notifyPlanError(status: number, body: unknown): boolean {
  if (status !== 403 || typeof body !== 'object' || body === null) return false;
  const data = body as Record<string, unknown>;
  let reason: UpgradeReason | null = null;
  if (data.error === 'plan_limit_reached' && typeof data.kind === 'string') {
    reason = {
      type: 'limit',
      kind: data.kind as UsageKind,
      limit: typeof data.limit === 'number' ? data.limit : null,
      resetsAt: typeof data.resetsAt === 'string' ? data.resetsAt : null,
    };
  } else if (data.error === 'pro_required' && typeof data.feature === 'string') {
    reason = { type: 'pro', feature: data.feature as ProFeature };
  }
  if (!reason) return false;
  window.dispatchEvent(new CustomEvent<UpgradeReason>(PLAN_EVENT, { detail: reason }));
  return true;
}

/** Opens the upgrade dialog from anywhere (UpgradeButton, links). */
export function openUpgrade(reason: UpgradeReason = { type: 'manual' }): void {
  window.dispatchEvent(new CustomEvent<UpgradeReason>(PLAN_EVENT, { detail: reason }));
}
