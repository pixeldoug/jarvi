/**
 * pt-BR server catalog: the source of truth for keys. Add a key here first,
 * then the same key to src/i18n/locales/en-US/<ns>.ts (the compiler insists).
 * Leaves are strings; plurals use `<key>_one` / `<key>_other` (+ `vars.count`);
 * variables use `{{name}}`.
 */
import common from './common';
import errors from './errors';
import emails from './emails';
import whatsapp from './whatsapp';
import notifications from './notifications';
import agent from './agent';
import ai from './ai';

const ptBR = {
  common,
  errors,
  emails,
  whatsapp,
  notifications,
  agent,
  ai,
};

export type Catalog = typeof ptBR;

export default ptBR;
