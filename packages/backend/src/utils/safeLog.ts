/**
 * What people write, say and get back never goes to the server's log. Errors
 * are the hidden way in: Postgres shows the row that failed, OpenAI and
 * JSON.parse quote the content, and `console` prints every field of an error.
 * So an error is written as its codes, its message without quotations and the
 * place in the code. Other strings are not checked: log ids and counts, not
 * titles or messages.
 */
const CODES = [
  'status', 'statusCode', 'code', 'type', 'requestID', 'requestId', // HTTP APIs
  'table', 'column', 'constraint', 'routine', // Postgres
  'syscall', 'errno', // Node
];

const isCode = (value: unknown): value is string | number =>
  typeof value === 'number' || (typeof value === 'string' && /^[\w.:/-]{1,80}$/.test(value));

/** From the first quotation mark to the last: what is quoted may have marks of its own. */
const withoutQuotations = (text: string): string =>
  text
    .replace(/["“«].*["”»]/s, '"…"')
    .replace(/`.*`/s, '`…`')
    .replace(/(?<!\w)'.*'(?!\w)/s, "'…'")
    .slice(0, 300);

/** These messages can repeat the content without quotation marks. */
const quotesContent = (error: Error): boolean => error instanceof SyntaxError || 'requestID' in error;

const PLACE = /^\s+at .*(?::\d+:\d+\)?|\(<anonymous>\)|\(native\))$/;

const placesIn = (stack: string): string[] => stack.split('\n').filter((line) => PLACE.test(line)).slice(0, 12);

export function describeErrorForLog(error: Error, { stack = false } = {}): string {
  const fields = error as unknown as Record<string, unknown>;
  const codes = CODES.filter((key) => isCode(fields[key])).map((key) => ` ${key}=${fields[key]}`).join('');
  const message = quotesContent(error) || !error.message ? '' : `: ${withoutQuotations(error.message)}`;
  // The stack opens with the message, so only the part after it is used.
  const places = stack && error.stack ? placesIn(error.message ? error.stack.split(error.message).pop()! : error.stack) : [];
  const cause = fields.cause instanceof Error && fields.cause !== error ? ` <- ${describeErrorForLog(fields.cause)}` : '';
  return [`${error.constructor.name}${codes}${message}${cause}`, ...places].join('\n');
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;

export const keepWordsOutOfLog = (args: unknown[]): unknown[] =>
  args.map((arg) => {
    if (arg instanceof Error) return describeErrorForLog(arg, { stack: true });
    // A loose `error.stack`: its first lines are the message.
    if (typeof arg === 'string' && /\n\s+at /.test(arg)) return placesIn(arg).join('\n');
    if (!isPlainObject(arg)) return arg;
    return Object.fromEntries(Object.entries(arg).map(([key, value]) => {
      if (value instanceof Error) return [key, describeErrorForLog(value)];
      if (key === 'stack' && typeof value === 'string') return [key, placesIn(value).join('\n')];
      // `{ error: error.message }`, as many places log it.
      if ((key === 'error' || key === 'message') && typeof value === 'string') return [key, withoutQuotations(value)];
      return [key, value];
    }));
  });

/** Every `console` call of the server passes through here on its way out. */
export function installSafeConsole(): void {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const write = console[level].bind(console);
    console[level] = (...args: unknown[]) => write(...keepWordsOutOfLog(args));
  }
}
