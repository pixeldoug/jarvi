import type { Catalog } from '../pt-BR';
import type { AssertSameShape, CatalogShape } from '../../types';
import common from './common';
import errors from './errors';
import emails from './emails';
import whatsapp from './whatsapp';
import notifications from './notifications';
import agent from './agent';
import ai from './ai';

const enUS = {
  common,
  errors,
  emails,
  whatsapp,
  notifications,
  agent,
  ai,
} satisfies CatalogShape<Catalog>;

// Fails to compile when en-US gains or loses a key relative to pt-BR.
const sameShape: AssertSameShape<typeof enUS, Catalog> = true;
void sameShape;

export default enUS;
