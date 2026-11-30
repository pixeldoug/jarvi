/**
 * Type helpers for the server catalogs (src/i18n/locales/<locale>/<ns>.ts).
 *
 * pt-BR is the source of truth. Every other locale must have exactly the same
 * keys: each en-US namespace file ends with
 * `satisfies CatalogShape<typeof ptBR<Namespace>>`, which fails to compile on a
 * missing key or an extra key (excess property check on the object literal),
 * and src/i18n/locales/en-US/index.ts asserts the aggregate shape again.
 */

/** A catalog node: a string leaf or a nested object of nodes. */
export interface CatalogTree {
  [key: string]: string | CatalogTree;
}

/** Same keys as T, every leaf widened to `string`. */
export type CatalogShape<T> = {
  [K in keyof T]: T[K] extends string ? string : CatalogShape<T[K]>;
};

type PluralSuffix = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

/** Every dot path to a string leaf (`errors.notFound`). */
export type LeafPaths<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : LeafPaths<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

/** `tasks.count_one` -> `tasks.count` (plural keys are called by their base). */
type StripPlural<S extends string> = S extends `${infer Base}_${PluralSuffix}` ? Base : S;

export type CatalogKey<T> = LeafPaths<T> | StripPlural<LeafPaths<T>>;

/** Compile-time check that A and B have the same key tree (both directions). */
export type AssertSameShape<A, B> = [CatalogShape<A>] extends [CatalogShape<B>]
  ? [CatalogShape<B>] extends [CatalogShape<A>]
    ? true
    : false
  : false;
