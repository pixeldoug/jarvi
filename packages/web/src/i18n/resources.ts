/**
 * Translation catalogs, bundled statically (no lazy loading, no backend).
 *
 * pt-BR is the source of truth. en-US must have exactly the same keys:
 * `enUS` is typed as `typeof ptBR`, so a key missing in en-US fails
 * `tsc`, and `npm run check:locales` also catches extra keys, plural pairs
 * and `{{variable}}` mismatches.
 *
 * Adding a namespace: create `src/locales/<locale>/<ns>.json` for every
 * locale, import both here, add it to `NAMESPACES`, `ptBR` and `enUS`.
 */

import type { Locale } from '@jarvi/shared';

import ptBRCommon from '../locales/pt-BR/common.json';
import ptBRAuth from '../locales/pt-BR/auth.json';
import ptBROnboarding from '../locales/pt-BR/onboarding.json';
import ptBRTasks from '../locales/pt-BR/tasks.json';
import ptBRTaskDetails from '../locales/pt-BR/taskDetails.json';
import ptBRDates from '../locales/pt-BR/dates.json';
import ptBRChat from '../locales/pt-BR/chat.json';
import ptBRNotes from '../locales/pt-BR/notes.json';
import ptBRAccount from '../locales/pt-BR/account.json';
import ptBRSettings from '../locales/pt-BR/settings.json';
import ptBRSubscription from '../locales/pt-BR/subscription.json';
import ptBRApps from '../locales/pt-BR/apps.json';
import ptBRLayout from '../locales/pt-BR/layout.json';
import ptBRSearch from '../locales/pt-BR/search.json';
import ptBRUi from '../locales/pt-BR/ui.json';

import enUSCommon from '../locales/en-US/common.json';
import enUSAuth from '../locales/en-US/auth.json';
import enUSOnboarding from '../locales/en-US/onboarding.json';
import enUSTasks from '../locales/en-US/tasks.json';
import enUSTaskDetails from '../locales/en-US/taskDetails.json';
import enUSDates from '../locales/en-US/dates.json';
import enUSChat from '../locales/en-US/chat.json';
import enUSNotes from '../locales/en-US/notes.json';
import enUSAccount from '../locales/en-US/account.json';
import enUSSettings from '../locales/en-US/settings.json';
import enUSSubscription from '../locales/en-US/subscription.json';
import enUSApps from '../locales/en-US/apps.json';
import enUSLayout from '../locales/en-US/layout.json';
import enUSSearch from '../locales/en-US/search.json';
import enUSUi from '../locales/en-US/ui.json';

export const NAMESPACES = [
  'common',
  'auth',
  'onboarding',
  'tasks',
  'taskDetails',
  'dates',
  'chat',
  'notes',
  'account',
  'settings',
  'subscription',
  'apps',
  'layout',
  'search',
  'ui',
] as const;

export type Namespace = (typeof NAMESPACES)[number];

export const DEFAULT_NAMESPACE = 'common' satisfies Namespace;

/** Source catalog. Its shape types every `t()` key (see i18next.d.ts). */
export const ptBR = {
  common: ptBRCommon,
  auth: ptBRAuth,
  onboarding: ptBROnboarding,
  tasks: ptBRTasks,
  taskDetails: ptBRTaskDetails,
  dates: ptBRDates,
  chat: ptBRChat,
  notes: ptBRNotes,
  account: ptBRAccount,
  settings: ptBRSettings,
  subscription: ptBRSubscription,
  apps: ptBRApps,
  layout: ptBRLayout,
  search: ptBRSearch,
  ui: ptBRUi,
} satisfies Record<Namespace, object>;

/**
 * If tsc points here, en-US is missing keys that exist in pt-BR. Add them
 * to the en-US JSON (run `npm run check:locales` for the full list).
 */
export const enUS: typeof ptBR = {
  common: enUSCommon,
  auth: enUSAuth,
  onboarding: enUSOnboarding,
  tasks: enUSTasks,
  taskDetails: enUSTaskDetails,
  dates: enUSDates,
  chat: enUSChat,
  notes: enUSNotes,
  account: enUSAccount,
  settings: enUSSettings,
  subscription: enUSSubscription,
  apps: enUSApps,
  layout: enUSLayout,
  search: enUSSearch,
  ui: enUSUi,
};

export const resources: Record<Locale, typeof ptBR> = {
  'pt-BR': ptBR,
  'en-US': enUS,
};
