import { v4 as uuidv4 } from 'uuid';
import { getDatabase, getPool, isPostgreSQL } from '../database';

const fields = {
  utmSource: 'utm_source',
  utmMedium: 'utm_medium',
  utmCampaign: 'utm_campaign',
  utmContent: 'utm_content',
  utmTerm: 'utm_term',
  utmId: 'utm_id',
  referringDomain: 'referring_domain',
} as const;
type Attribution = Partial<Record<keyof typeof fields, string>>;

// Never spread a signup/interview body into analytics or an attribution-only lead.
export function attributionFrom(input: unknown): Attribution {
  const result: Attribution = {};
  if (!input || typeof input !== 'object') return result;
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === 'string' && value.trim()) result[key] = value.trim().slice(0, 200);
  }
  return result;
}

/** Store only the allowed campaign fields, never the full signup body. */
export function signupAttributionJson(input: unknown): string | null {
  const attribution = attributionFrom(input);
  return Object.keys(attribution).length ? JSON.stringify(attribution) : null;
}

// Each observation is a snapshot. A partial campaign never borrows fields
// from another visit, even when the other visit has a more complete payload.
function firstCampaign(...sources: Attribution[]): Attribution {
  return sources.find((source) => Object.keys(source).some((key) => key !== 'referringDomain'))
    ?? sources.find((source) => source.referringDomain)
    ?? {};
}

export function campaignForAccount(saved: string | null | undefined, input?: unknown): Attribution {
  const incoming = attributionFrom(input);
  if (!saved) return incoming;
  try {
    return firstCampaign(attributionFrom(JSON.parse(saved)), incoming);
  } catch {
    return incoming;
  }
}

export function campaignProperties(input: unknown): Record<string, string> {
  const values = attributionFrom(input);
  const properties: Record<string, string> = {};
  for (const key of Object.keys(values) as (keyof Attribution)[]) {
    const value = values[key];
    if (value) properties[fields[key]] = value;
  }
  return properties;
}

/**
 * Keep the original campaign when a lead returns without UTMs. A profile will
 * be saved by the normal wizard upsert. Without one, write only attribution
 * and the account link, never the interview answers or AI memory.
 */
export async function onboardingAttribution(
  user: { id: string; name: string; email: string; signup_attribution_json?: string | null },
  input: unknown,
  hasProfile: boolean,
): Promise<Attribution> {
  const incoming = campaignForAccount(user.signup_attribution_json, input);
  const email = user.email.trim().toLowerCase();
  const row = isPostgreSQL()
    ? (await getPool().query('SELECT raw_payload_json FROM onboarding_leads WHERE email = $1', [email])).rows[0]
    : await getDatabase().get('SELECT raw_payload_json FROM onboarding_leads WHERE email = ?', [email]);
  let previous: Record<string, unknown> = {};
  if (row?.raw_payload_json) {
    try {
      const parsed = JSON.parse(row.raw_payload_json);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return incoming;
      previous = parsed;
    } catch {
      // Do not overwrite an unreadable legacy payload with an empty interview.
      return incoming;
    }
  }
  const attribution = firstCampaign(attributionFrom(previous), incoming);
  if (hasProfile || !Object.keys(incoming).length) return attribution;

  const now = new Date().toISOString();
  for (const key of Object.keys(fields)) delete previous[key];
  const raw = JSON.stringify({ ...previous, ...attribution });
  const args = [uuidv4(), email, user.name, raw, user.id, now, now, now];
  const placeholders = args.map((_, i) => isPostgreSQL() ? '$' + (i + 1) : '?').join(', ');
  const sql = `INSERT INTO onboarding_leads
    (id, email, name, raw_payload_json, converted_user_id, converted_at, created_at, updated_at, source, flow_version)
    VALUES (${placeholders}, 'web-onboarding', 'web-onboarding-v3')
    ON CONFLICT (email) DO UPDATE SET
      raw_payload_json = excluded.raw_payload_json,
      converted_user_id = excluded.converted_user_id,
      converted_at = COALESCE(onboarding_leads.converted_at, excluded.converted_at),
      updated_at = excluded.updated_at`;
  try {
    if (isPostgreSQL()) await getPool().query(sql, args);
    else await getDatabase().run(sql, args);
  } catch {
    // Attribution alone must never prevent entering the app.
    console.warn('Unable to persist onboarding campaign');
  }
  return attribution;
}
