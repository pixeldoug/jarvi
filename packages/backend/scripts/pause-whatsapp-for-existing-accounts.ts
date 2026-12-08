/**
 * One-off: stop the WhatsApp and call sends for the accounts that exist
 * today, leaving the paying subscribers exactly as they are.
 *
 * Why this exists: almost every account with a connected WhatsApp is a test
 * account (subscribed with a coupon, or in the trial), and each one gets the
 * Resumo do Dia, the Planejamento Semanal and its task reminders through
 * Twilio. This turns those off for them without changing the product: any of
 * them can turn the messages back on in Notificações or set new reminders,
 * and accounts created afterwards behave as before.
 *
 * Kept untouched:
 *   - an `active` subscription that Stripe confirms is active with no coupon
 *     on the subscription or on its customer;
 *   - an `active` subscription Stripe could not be asked about (never paused
 *     on a guess);
 *   - every e-mail passed with --keep.
 *
 * Paused (everyone else with a verified WhatsApp): Resumo do Dia and
 * Planejamento Semanal switched off, pending task reminders cancelled.
 *
 *   npm run whatsapp:pause-existing                      # dry run: who is kept, who is paused
 *   npm run whatsapp:pause-existing -- --keep a@b.com    # also keep these (repeatable)
 *   npm run whatsapp:pause-existing -- --apply           # write
 *
 * Run with the production env (DATABASE_URL, STRIPE_SECRET_KEY). Run it
 * once: a second run would switch off again whoever turned the messages back
 * on in between.
 *
 * It can run while the backend is sending reminders, as long as the backend
 * already has the status guards in reminderService (same change as this
 * script): they keep a reminder cancelled here from being sent or scheduled
 * again by a sweep that had already read it. Deploy first, then --apply.
 */
import 'dotenv/config';
import Stripe from 'stripe';
import { getDatabase, getPool, initializeDatabase, isPostgreSQL } from '../src/database';

const TAG = '[whatsapp:pause-existing]';

interface AccountRow {
  id: string;
  email: string;
  subscription_status: string | null;
  stripe_subscription_id: string | null;
  daily_summary_enabled: boolean | number | null;
  weekly_planning_enabled: boolean | number | null;
  active_reminders: number | string;
}

interface Decision {
  keep: boolean;
  reason: string;
}

/** What Stripe says about a subscription, or 'unknown' when it could not be asked. */
type StripeAnswer = { active: boolean; discounted: boolean } | 'unknown';

function readArgs(argv: string[]): { apply: boolean; keep: Set<string> } {
  const keep = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--keep' && argv[i + 1]) {
      keep.add(argv[i + 1].trim().toLowerCase());
      i += 1;
    }
  }
  return { apply: argv.includes('--apply'), keep };
}

async function listAccounts(): Promise<AccountRow[]> {
  const columns = `u.id, u.email, u.subscription_status, u.stripe_subscription_id,
       u.daily_summary_enabled, u.weekly_planning_enabled,
       (SELECT COUNT(*) FROM task_reminders r
         WHERE r.user_id = u.id AND r.status IN ('pending', 'scheduled')) AS active_reminders`;
  if (isPostgreSQL()) {
    const result = await getPool().query<AccountRow>(
      `SELECT ${columns}
       FROM users u
       WHERE u.whatsapp_verified = TRUE AND u.whatsapp_phone IS NOT NULL
       ORDER BY u.email`,
    );
    return result.rows;
  }
  return (await getDatabase().all(
    `SELECT ${columns}
     FROM users u
     WHERE u.whatsapp_verified = 1 AND u.whatsapp_phone IS NOT NULL
     ORDER BY u.email`,
  )) as AccountRow[];
}

async function askStripe(stripe: Stripe | null, subscriptionId: string): Promise<StripeAnswer> {
  if (!stripe) return 'unknown';
  try {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
      expand: ['customer'],
    });
    const customer = subscription.customer;
    const customerDiscount =
      typeof customer !== 'string' && !customer.deleted && Boolean(customer.discount);
    return {
      active: subscription.status === 'active',
      discounted: (subscription.discounts?.length ?? 0) > 0 || customerDiscount,
    };
  } catch (error) {
    console.warn(`${TAG} Stripe não respondeu para ${subscriptionId}:`, (error as Error).message);
    return 'unknown';
  }
}

async function decide(account: AccountRow, keep: Set<string>, stripe: Stripe | null): Promise<Decision> {
  if (keep.has(account.email.toLowerCase())) return { keep: true, reason: '--keep' };
  if (account.subscription_status !== 'active') {
    return { keep: false, reason: `sem assinatura ativa (${account.subscription_status || 'none'})` };
  }
  if (!account.stripe_subscription_id) {
    return { keep: false, reason: 'ativa sem assinatura no Stripe (cortesia)' };
  }

  const answer = await askStripe(stripe, account.stripe_subscription_id);
  if (answer === 'unknown') return { keep: true, reason: 'ativa, Stripe não consultado: mantida por segurança' };
  if (!answer.active) return { keep: false, reason: 'assinatura não está ativa no Stripe' };
  if (answer.discounted) return { keep: false, reason: 'assinatura com cupom' };
  return { keep: true, reason: 'pagante, sem cupom' };
}

async function pause(userIds: string[]): Promise<{ users: number; reminders: number }> {
  const now = new Date().toISOString();

  if (isPostgreSQL()) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const users = await client.query(
        `UPDATE users
         SET daily_summary_enabled = FALSE, weekly_planning_enabled = FALSE, updated_at = $1
         WHERE id = ANY($2::text[])`,
        [now, userIds],
      );
      const reminders = await client.query(
        `UPDATE task_reminders
         SET status = 'cancelled', updated_at = $1
         WHERE user_id = ANY($2::text[]) AND status IN ('pending', 'scheduled')`,
        [now, userIds],
      );
      await client.query('COMMIT');
      return { users: users.rowCount ?? 0, reminders: reminders.rowCount ?? 0 };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  const db = getDatabase();
  const marks = userIds.map(() => '?').join(', ');
  await db.exec('BEGIN');
  try {
    const users = await db.run(
      `UPDATE users
       SET daily_summary_enabled = 0, weekly_planning_enabled = 0, updated_at = ?
       WHERE id IN (${marks})`,
      [now, ...userIds],
    );
    const reminders = await db.run(
      `UPDATE task_reminders
       SET status = 'cancelled', updated_at = ?
       WHERE user_id IN (${marks}) AND status IN ('pending', 'scheduled')`,
      [now, ...userIds],
    );
    await db.exec('COMMIT');
    return { users: users.changes ?? 0, reminders: reminders.changes ?? 0 };
  } catch (error) {
    await db.exec('ROLLBACK');
    throw error;
  }
}

const onOff = (value: boolean | number | null): string => (value == null || Boolean(value) ? 'on' : 'off');

async function main(): Promise<void> {
  const { apply, keep } = readArgs(process.argv.slice(2));
  await initializeDatabase();

  const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
  if (!stripe) {
    console.warn(`${TAG} STRIPE_SECRET_KEY ausente: toda assinatura ativa do Stripe será mantida.`);
  }

  const accounts = await listAccounts();
  const kept: AccountRow[] = [];
  const paused: AccountRow[] = [];

  for (const account of accounts) {
    const decision = await decide(account, keep, stripe);
    (decision.keep ? kept : paused).push(account);
    console.log(
      `  ${decision.keep ? 'MANTÉM ' : 'DESLIGA'} ${account.email} — ${decision.reason} ` +
        `(resumo ${onOff(account.daily_summary_enabled)}, semanal ${onOff(account.weekly_planning_enabled)}, ` +
        `lembretes pendentes ${Number(account.active_reminders)})`,
    );
  }

  const missing = [...keep].filter((email) => !accounts.some((a) => a.email.toLowerCase() === email));
  for (const email of missing) {
    console.warn(`${TAG} --keep ${email}: nenhuma conta com WhatsApp verificado tem esse e-mail.`);
  }

  console.log(
    `${TAG} ${accounts.length} conta(s) com WhatsApp verificado: ${kept.length} mantida(s), ${paused.length} a desligar.`,
  );

  if (!apply) {
    console.log(`${TAG} dry run: nada foi gravado. Rode com --apply para gravar.`);
    return;
  }
  if (paused.length === 0) {
    console.log(`${TAG} nada a desligar.`);
    return;
  }
  // The point of the run is to protect the paying account: without one in
  // the kept list something is off (wrong database, missing Stripe key).
  if (kept.length === 0) {
    throw new Error('nenhuma conta seria mantida: confira o banco e o STRIPE_SECRET_KEY, ou passe --keep');
  }

  const result = await pause(paused.map((account) => account.id));
  console.log(
    `${TAG} gravado: ${result.users} conta(s) com Resumo do Dia e Planejamento Semanal desligados, ` +
      `${result.reminders} lembrete(s) cancelado(s).`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`${TAG} fatal:`, err);
    process.exit(1);
  });
