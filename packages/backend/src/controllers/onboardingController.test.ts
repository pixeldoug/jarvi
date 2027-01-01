import assert from 'node:assert/strict';
import { after, before, describe, it, type TestContext } from 'node:test';
import type { Request, Response } from 'express';
import { getDatabase, initializeDatabase } from '../database';

const interview = ['name', 'tracking', 'pain', 'open', 'first_tasks'];

async function addUser(id: string) {
  await getDatabase().run(
    "INSERT INTO users (id, email, name, preferred_name, password) VALUES (?, ?, 'Ana Souza', 'Ana', 'test')",
    [id, `${id}@jarvi.test`],
  );
}

async function observe(t: TestContext, identities: string[] = []) {
  const telemetry = await import('../services/posthogService');
  const events: { name: string; props: Record<string, unknown> }[] = [];
  t.mock.method(telemetry, 'captureServer', (id: string, name: string, props: Record<string, unknown>) => {
    identities.push(id);
    events.push({ name, props });
  });
  return events;
}

async function complete(id: string, body: Record<string, unknown>, step = false) {
  const { completeOnboarding, trackOnboardingStep } = await import('./onboardingController');
  let status = 200;
  let data: Record<string, unknown> = {};
  const res = {
    status(code: number) { status = code; return this; },
    json(value: Record<string, unknown>) { data = value; },
  };
  const handler = step ? trackOnboardingStep : completeOnboarding;
  await handler(
    { user: { id }, headers: {}, locale: 'pt-BR', body } as Request,
    res as Response,
  );
  return { status, data };
}

describe('completeOnboarding', () => {
  before(async () => {
    process.env.DATABASE_URL = 'sqlite::memory:';
    process.env.GOOGLE_CLIENT_ID = 'local-test';
    process.env.JWT_SECRET = 'onboarding-test';
    process.env.RESEND_API_KEY = 're_test';
    process.env.JARVI_EMIT_EXTERNAL_INTEGRATIONS = 'false';
    delete process.env.OPENAI_API_KEY;
    await initializeDatabase();
  });
  after(async () => { await getDatabase().close(); });

  it('attributes registration before the user has entered the interview', async (t) => {
    const ids: string[] = [];
    const events = await observe(t, ids);
    t.mock.method(await import('../services/emailService'), 'sendVerificationEmail', async () => {});
    t.mock.method(await import('../services/metaCapiService'), 'sendMetaEvent', async () => {});
    t.mock.method(await import('./earlyAccessController'), 'notifyNewAccountCreated', async () => {});
    const { register } = await import('./authController');
    let status = 0;
    const res = { status(code: number) { status = code; return this; }, json() {} };
    const body = {
      email: 'registration@jarvi.test', password: 'Isolated-Signup-342!z', utmSource: 'local',
      utmCampaign: 'a'.repeat(220), utmTerm: 'agenda', utmContent: 'card', utmId: 'id',
    };
    await register({ body, headers: {}, locale: 'pt-BR' } as Request, res as Response);
    assert.equal(status, 201);
    assert.deepEqual([...events], [{
      name: 'user_registered',
      props: {
        method: 'email', source: 'backend', platform: 'Unknown', pending_verification: true,
        utm_source: 'local', utm_campaign: 'a'.repeat(200), utm_term: 'agenda', utm_content: 'card', utm_id: 'id',
      },
    }]);
    const db = getDatabase();
    const user = await db.get('SELECT id, signup_attribution_json FROM users WHERE email = ?', [body.email]);
    assert.deepEqual(JSON.parse(user.signup_attribution_json), {
      utmCampaign: 'a'.repeat(200), utmSource: 'local', utmTerm: 'agenda', utmContent: 'card', utmId: 'id',
    });
    // Another device, no cookie, email changed. Keep the acquisition and ID.
    await db.run("UPDATE users SET email = 'changed@jarvi.test' WHERE id = ?", [user.id]);
    await complete(user.id, { action: 'started', step: 'name', utmSource: 'other', utmMedium: 'later' }, true);
    const result = await complete(user.id, { skippedSteps: interview });
    assert.equal(result.status, 200);
    assert.deepEqual(ids, [user.id, user.id, user.id, user.id]);
    for (const event of events) {
      assert.equal(event.props.utm_source, 'local');
      assert.equal(event.props.utm_medium, undefined);
      assert.equal(event.props.utm_id, 'id');
    }
    const lead = await db.get('SELECT raw_payload_json FROM onboarding_leads WHERE converted_user_id = ?', [user.id]);
    assert.deepEqual(JSON.parse(lead.raw_payload_json), JSON.parse(user.signup_attribution_json));
  });

  for (const method of ['google', 'apple', 'whatsapp'] as const) {
    it(`keeps the ${method} account ID and campaign through activation without a cookie`, async (t) => {
      const ids: string[] = [];
      const events = await observe(t, ids);
      const identify = t.mock.method(await import('../services/posthogService'), 'identifyServer', () => {});
      t.mock.method(await import('../services/metaCapiService'), 'sendMetaEvent', async () => {});
      t.mock.method(await import('../services/openaiCapiService'), 'sendOpenAiRegistrationCompleted', async () => {});
      t.mock.method(await import('./earlyAccessController'), 'notifyNewAccountCreated', async () => {});
      t.mock.method(await import('../services/whatsappService'), 'sendOnboardingWelcomeTemplate', async () => {});
      t.mock.method(await import('../services/agent/core/memory'), 'triggerMemoryReconciliation', () => {});
      const { googleAuth, appleAuth, linkGoogleAccount } = await import('./authController');
      const { verifyOnboardingWhatsapp } = await import('./onboardingController');
      const db = getDatabase();
      const email = method + '@jarvi.test';
      const { OAuth2Client } = await import('google-auth-library');
      t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({
        getPayload: () => ({ email, email_verified: true, name: 'Teste' }),
      }));
      const phone = '+15550109999';
      const code = '123456';
      const body = { utmSource: method, utmId: 'acquisition', context: 'onboarding' };
      let id = '';
      const res = {
        status(status: number) { assert.equal(status, 200); return this; },
        json(data: { user: { id: string } }) { id = data.user.id; },
      } as Response;
      if (method === 'whatsapp') {
        const now = new Date().toISOString();
        await db.run(`INSERT INTO onboarding_whatsapp_otps
          (phone, code, expires_at, attempt_count, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)`,
        [phone, code, new Date(Date.now() + 60000).toISOString(), now, now]);
        await verifyOnboardingWhatsapp({ body: { ...body, phone, code }, headers: {} } as Request, res);
      } else if (method === 'google') {
        await googleAuth({ body: { ...body, idToken: 'local' }, headers: {} } as Request, res);
      } else {
        t.mock.method(await import('../services/appleAuth'), 'verifyAppleIdentityToken', async () => ({
          sub: 'local', email, emailVerified: true,
        }));
        await appleAuth({ body: { ...body, identityToken: 'local' }, headers: {} } as Request, res);
      }
      assert.ok(id);
      assert.equal(identify.mock.calls[0].arguments[0], id);
      const row = await db.get('SELECT signup_attribution_json FROM users WHERE id = ?', [id]);
      assert.deepEqual(JSON.parse(row.signup_attribution_json), { utmSource: method, utmId: 'acquisition' });
      if (method === 'whatsapp') {
        const originalId = id;
        await linkGoogleAccount({
          user: { id }, body: { idToken: 'local' }, headers: {}, locale: 'pt-BR',
        } as Request, res);
        assert.equal(id, originalId);
        assert.equal((await db.get('SELECT email FROM users WHERE id = ?', [id])).email, email);
      }
      const result = await complete(id, {
        skippedSteps: interview.slice(0, 4), firstTasks: [{ title: 'Ler' }], firstTasksText: 'Ler',
      });
      assert.equal(result.status, 200);
      assert.deepEqual(events.map(e => e.name), [
        'user_registered', ...(method === 'whatsapp' ? ['onboarding_step_completed'] : []),
        'task_created', 'onboarding_step_completed', 'onboarding_completed',
      ]);
      assert.ok(ids.every(value => value === id));
      assert.equal(events.at(-1)?.props.utm_id, 'acquisition');
    });
  }

  it('records progress immediately, including skips before someone leaves', async (t) => {
    await addUser('left');
    const events = await observe(t);
    const send = (body: Record<string, unknown>) => complete('left', body, true);
    await send({ step: 'name', action: 'started', utmSource: ' local ', password: 'never-log' });
    await send({ step: 'name' }); // legacy client
    await send({ step: 'tracking', action: 'skipped' });
    for (const [step, action] of [['pain', 'other'], ['whatsapp', 'skipped'], ['first_tasks', 'completed']]) {
      assert.equal((await send({ step, action })).status, 400);
    }
    assert.deepEqual(events.map(({ name, props }) => [name, props.step, props.step_index]), [
      ['onboarding_started', 'name', 1], ['onboarding_step_completed', 'name', 1],
      ['onboarding_step_skipped', 'tracking', 2],
    ]);
    assert.equal(events[0].props.utm_source, 'local');
    assert.equal(events[0].props.password, undefined);
    assert.equal((await getDatabase().get("SELECT onboarding_completed_at FROM users WHERE id = 'left'")).onboarding_completed_at, null);
  });

  it('claims a step once per account and action, including concurrent retries and later clicks', async (t) => {
    await addUser('actions');
    await addUser('other-actions');
    const ids: string[] = [];
    const events = await observe(t, ids);
    const skip = { step: 'tracking', action: 'skipped', actionId: 'click-1' };
    const replies = await Promise.all([complete('actions', skip, true), complete('actions', skip, true)]);
    assert.deepEqual(replies.map(r => r.status), [200, 200]);
    await complete('actions', skip, true);
    assert.equal(events.length, 1);
    await complete('actions', { ...skip, actionId: 'click-2' }, true);
    await complete('other-actions', skip, true);
    assert.deepEqual(ids, ['actions', 'actions', 'other-actions']);
    for (const actionId of ['', 'x'.repeat(97), 44, 'bad id']) {
      assert.equal((await complete('actions', { ...skip, actionId }, true)).status, 400);
    }
    assert.equal(events.length, 3);
    assert.ok(events.every(e => e.name === 'onboarding_step_skipped' && !('actionId' in e.props)));
  });

  it('keeps campaign data alone without creating a memory, task or second completion', async (t) => {
    await addUser('campaign');
    const events = await observe(t);
    const campaign = {
      utmSource: 'local', utmMedium: 'cpc', utmCampaign: 'test', utmTerm: 'agenda',
      utmContent: 'card', utmId: '123', referringDomain: 'example.test',
    };
    const result = await complete('campaign', {
      ...campaign, skippedSteps: [...interview, 'open', 'whatsapp', 'discard'],
      name: 'Discard', memorySeedText: 'Discard', firstTasksText: 'Discard',
    });
    assert.equal(result.status, 200);
    assert.equal(result.data.hasCreatedTasks, false);
    const db = getDatabase();
    const lead = await db.get("SELECT * FROM onboarding_leads WHERE converted_user_id = 'campaign'");
    assert.deepEqual(JSON.parse(lead.raw_payload_json), campaign);
    assert.equal(lead.memory_seed_text, null);
    assert.equal(await db.get("SELECT id FROM user_memory_profiles WHERE user_id = 'campaign'"), undefined);
    await complete('campaign', { skippedSteps: interview });
    assert.deepEqual(events.map(event => event.name), ['onboarding_step_skipped', 'onboarding_completed']);
    assert.equal(events[0].props.step, 'first_tasks');
    assert.deepEqual(events[1].props, {
      skipped_steps: interview, has_created_tasks: false, task_count: 0, d1_reminder_scheduled: false,
      source: 'backend', platform: 'Unknown', utm_source: 'local', utm_medium: 'cpc', utm_campaign: 'test',
      utm_term: 'agenda', utm_content: 'card', utm_id: '123', referring_domain: 'example.test',
    });
  });

  it('retains the first campaign and previous answers without re-seeding memory on skip', async (t) => {
    await addUser('returning');
    const db = getDatabase();
    await db.run(
      "INSERT INTO onboarding_leads (id, email, name, raw_payload_json, memory_seed_text) VALUES ('l', 'returning@jarvi.test', 'Ana', ?, 'prior')",
      [JSON.stringify({ utmSource: 'original', idealOutcomeText: 'prior' })],
    );
    const events = await observe(t);
    const result = await complete('returning', { skippedSteps: interview, utmSource: 'new', utmId: 'abc' });
    assert.equal(result.status, 200);
    const lead = await db.get("SELECT * FROM onboarding_leads WHERE id = 'l'");
    assert.equal(lead.memory_seed_text, 'prior');
    assert.deepEqual(JSON.parse(lead.raw_payload_json), { utmSource: 'original', idealOutcomeText: 'prior' });
    assert.equal(events.at(-1)?.props.utm_id, undefined);
    assert.equal(events.at(-1)?.props.utm_source, 'original');
    assert.equal(await db.get("SELECT id FROM user_memory_profiles WHERE user_id = 'returning'"), undefined);
  });

  it('keeps attribution on a complete profile when the cookie is missing', async (t) => {
    await addUser('profile');
    const db = getDatabase();
    await db.run(
      "INSERT INTO onboarding_leads (id, email, name, raw_payload_json) VALUES ('p', 'profile@jarvi.test', 'Ana', ?)",
      [JSON.stringify({ utmSource: 'original', utmContent: 'card' })],
    );
    const events = await observe(t);
    const { status } = await complete('profile', {
      name: 'Ana', trackingMethods: ['mobile-notes'], painPoints: ['dont-know-start'], idealOutcomeText: 'Organizar',
      firstTasksText: 'Ler\nCaminhar', firstTasks: [{ title: 'Ler' }, { title: 'Caminhar' }], utmSource: null,
    });
    assert.equal(status, 200);
    const lead = await db.get("SELECT * FROM onboarding_leads WHERE id = 'p'");
    assert.equal(JSON.parse(lead.raw_payload_json).utmSource, 'original');
    assert.equal(events.filter(event => event.name === 'task_created').length, 2);
    const final = events.at(-1)?.props;
    assert.deepEqual(final?.skipped_steps, []);
    assert.equal(final?.has_created_tasks, true);
    assert.equal(final?.utm_content, 'card');
    assert.equal(final?.task_count, 2);
  });

  it('does not claim activation for a task already present before the interview', async (t) => {
    await addUser('reuse');
    await getDatabase().run("INSERT INTO tasks (id, user_id, title) VALUES ('old', 'reuse', 'Ler')");
    const events = await observe(t);
    const result = await complete('reuse', {
      skippedSteps: interview.slice(0, 4), firstTasksText: 'Ler', firstTasks: [{ title: 'Ler' }],
    });
    assert.equal(result.status, 200);
    assert.equal(result.data.taskCount, 1);
    assert.equal(result.data.hasCreatedTasks, false);
    assert.deepEqual(events.map(event => event.name), ['onboarding_step_completed', 'onboarding_completed']);
    assert.equal(events[1].props.has_created_tasks, false);
  });

  it('counts a real task created after an empty onboarding independently', async (t) => {
    await addUser('later');
    const events = await observe(t);
    await complete('later', { skippedSteps: interview });
    const { createTask } = await import('./taskController');
    const res = { status(code: number) { assert.equal(code, 201); return this; }, json() {} };
    await createTask({
      user: { id: 'later', email: 'later@jarvi.test' }, body: { title: 'Ler' }, locale: 'pt-BR',
    } as Request, res as Response);
    assert.deepEqual(events.map(event => event.name), ['onboarding_step_skipped', 'onboarding_completed', 'task_created']);
    assert.equal(events[1].props.has_created_tasks, false);
    const row = await getDatabase().get("SELECT id FROM tasks WHERE user_id = 'later'");
    assert.equal(events[2].props.task_id, row.id);
    const replay = await complete('later', {});
    assert.equal(replay.data.alreadyCompleted, true);
    assert.equal(replay.data.taskCount, 0);
    assert.equal(replay.data.followUp, undefined);
    const { fetchOnboardingJourneyTasks } = await import('../services/agent/core/onboardingJourney');
    assert.deepEqual(await fetchOnboardingJourneyTasks('later'), []);
    assert.equal(events.length, 3);
  });

  it('reads the PostgreSQL completion clock as UTC in the public profile', async () => {
    const { toPublicUser } = await import('./authController');
    const pgTimestamp = new Date(2026, 11, 17, 23, 40, 12, 345);
    const user = { id: 'clock', email: 'clock@jarvi.test', name: 'Ana' };
    const expected = '2026-12-17T23:40:12.345Z';
    assert.equal(toPublicUser({ ...user, onboarding_completed_at: pgTimestamp }).onboardingCompletedAt, expected);
    assert.equal(toPublicUser({ ...user, onboarding_completed_at: expected }).onboardingCompletedAt, expected);
    assert.equal(toPublicUser(user).onboardingCompletedAt, null);
  });

  it('supports replay of accounts created before task snapshots', async () => {
    await addUser('legacy');
    const db = getDatabase();
    const now = new Date().toISOString();
    await db.run("UPDATE users SET onboarding_completed_at = ? WHERE id = 'legacy'", [now]);
    await db.run("INSERT INTO tasks (id, user_id, title, created_at) VALUES ('before','legacy','Ler', ?)", [now]);
    const later = new Date(Date.parse(now) + 180_000).toISOString();
    await db.run("INSERT INTO tasks (id, user_id, title, created_at) VALUES ('after','legacy','Depois', ?)", [later]);
    const { data } = await complete('legacy', {});
    assert.equal(data.onboardingCompletedAt, now);
    assert.deepEqual(data.taskTitles, ['Ler']);
    const { fetchOnboardingJourneyTasks } = await import('../services/agent/core/onboardingJourney');
    assert.deepEqual((await fetchOnboardingJourneyTasks('legacy')).map(task => task.title), ['Ler']);
  });

  it('records WhatsApp rescue once with no implied interview skips', async (t) => {
    await addUser('rescued');
    const events = await observe(t);
    const { markOnboardingCompletedViaWhatsapp } = await import('../services/onboardingCompletionService');
    const db = getDatabase();
    await db.run("UPDATE users SET signup_attribution_json = ? WHERE id = 'rescued'",
      [JSON.stringify({ utmCampaign: 'original' })]);
    const input = { userId: 'rescued', taskId: 'rescue-task' };
    assert.equal(await markOnboardingCompletedViaWhatsapp(input), true);
    assert.equal(await markOnboardingCompletedViaWhatsapp(input), false);
    assert.deepEqual(events.map(event => event.name), ['onboarding_step_completed', 'onboarding_completed']);
    assert.equal(events[1].props.source, 'whatsapp');
    assert.ok(events.every(e => e.props.utm_campaign === 'original'));
    const row = await db.get("SELECT onboarding_task_ids_json FROM users WHERE id = 'rescued'");
    assert.deepEqual(JSON.parse(row.onboarding_task_ids_json), ['rescue-task']);
    assert.deepEqual(events[1].props.skipped_steps, []);
    assert.equal(events[1].props.has_created_tasks, true);
  });

  it('requires an explicit skip and keeps the public lead form strict', async () => {
    await addUser('required');
    const result = await complete('required', {});
    assert.equal(result.status, 400);
    assert.equal(result.data.code, 'NAME_REQUIRED');
    const { persistOnboardingLead } = await import('./earlyAccessController');
    const lead = await persistOnboardingLead({
      flowVersion: 'web-onboarding-v3', name: 'Ana', email: 'required@jarvi.test',
      skippedSteps: interview, memorySeedText: 'Ana',
    });
    assert.equal(lead.errorKey, 'errors.earlyAccess.trackingMethodRequired');
  });

  it('opens the app with no interview, keeping only the tasks written on the site', async (t) => {
    const events = await observe(t);
    const followUp = t.mock.method(await import('../services/openaiService'), 'composeOnboardingFollowUp', async () => { throw new Error('no first message'); });
    const db = getDatabase();
    for (const [id, titles] of [['hidden-empty', []], ['hidden-tasks', ['Comprar ração', 'Dentista']]] as const) {
      await addUser(id);
      events.length = 0;
      const body = { interviewHidden: true, firstTasks: titles.map((title) => ({ title })) };
      const { status, data } = await complete(id, body);
      assert.equal(status, 200);
      assert.equal(data.followUp, undefined);
      const done = events.find((event) => event.name === 'onboarding_completed');
      assert.deepEqual([done?.props.interview_hidden, done?.props.skipped_steps, done?.props.task_count], [true, [], titles.length]);
      assert.equal(events.some((event) => event.name.startsWith('onboarding_step_')), false);
      const user = await db.get('SELECT * FROM users WHERE id = ?', [id]);
      assert.ok(user.onboarding_completed_at && user.onboarding_journey_completed_at);
      assert.equal(user.name, 'Ana Souza');
      // Sent again after a lost answer: same account, same tasks.
      assert.equal((await complete(id, body)).data.followUp, undefined);
      const rows = await db.all('SELECT title FROM tasks WHERE user_id = ? ORDER BY title', [id]);
      assert.deepEqual(rows.map((row: { title: string }) => row.title), [...titles]);
    }
    assert.equal(followUp.mock.callCount(), 0);
  });

  it('finishes an empty interview once without changing the profile or opening a task journey', async () => {
    await addUser('empty');
    const db = getDatabase();
    const { status, data } = await complete('empty', {
      skippedSteps: interview, name: 'Discard', trackingMethods: ['other'], idealOutcomeText: 'Discard',
      firstTasks: [{ title: 'Discard' }], firstTasksText: 'Discard', memorySeedText: 'Discard',
    });
    assert.equal(status, 200);
    assert.equal(data.taskCount, 0);
    assert.deepEqual(data.createdTasks, []);
    assert.equal(data.followUp, undefined);
    const user = await db.get("SELECT * FROM users WHERE id = 'empty'");
    assert.equal(user.name, 'Ana Souza');
    assert.equal(user.preferred_name, 'Ana');
    assert.ok(user.onboarding_completed_at);
    assert.ok(user.onboarding_journey_completed_at);
    assert.equal(await db.get("SELECT id FROM tasks WHERE user_id = 'empty'"), undefined);
    assert.equal(await db.get("SELECT id FROM onboarding_leads WHERE email = 'empty@jarvi.test'"), undefined);
    assert.equal(await db.get("SELECT id FROM user_memory_profiles WHERE user_id = 'empty'"), undefined);
    const replay = await complete('empty', {});
    assert.equal(replay.data.alreadyCompleted, true);
    assert.equal(replay.data.onboardingCompletedAt, data.onboardingCompletedAt);
    assert.equal(replay.data.followUp, undefined);
  });

  it('patches only answered fields on an existing lead and preserves memory and consent', async () => {
    await addUser('prior');
    const db = getDatabase();
    const raw = {
      name: 'Ana', trackingMethods: ['other'], otherDetails: { trackingMethods: 'Agenda' },
      painPoints: ['overwhelmed-many-tasks'], idealOutcomeText: 'Manter o foco', utmCampaign: 'old',
      memorySeedText: 'Original',
    };
    await db.run(`INSERT INTO onboarding_leads (
        id, email, name, raw_payload_json, tracking_methods_json, tracking_methods_other, pain_points_json,
        ideal_outcome_text, memory_seed_text, wants_broadcast_updates)
      VALUES ('lead-prior', 'prior@jarvi.test', 'Ana', ?, ?, 'Agenda', ?, 'Manter o foco', 'Original', 1)`,
      [JSON.stringify(raw), JSON.stringify(raw.trackingMethods), JSON.stringify(raw.painPoints)]);
    await db.run(`INSERT INTO user_memory_profiles (id, user_id, memory_text, consent_ai_memory)
      VALUES ('memory-prior', 'prior', 'Minha memória editada', 0)`);
    const result = await complete('prior', {
      skippedSteps: ['tracking', 'pain', 'open', 'first_tasks'], name: 'Beatriz', memorySeedText: 'Bia',
      trackingMethods: ['discard'], utmCampaign: 'new', utmId: 'new-id',
    });
    assert.equal(result.status, 200);
    const lead = await db.get("SELECT * FROM onboarding_leads WHERE id = 'lead-prior'");
    assert.equal(lead.name, 'Beatriz');
    assert.deepEqual(JSON.parse(lead.raw_payload_json), { ...raw, name: 'Beatriz' });
    assert.deepEqual(JSON.parse(lead.tracking_methods_json), ['other']);
    assert.equal(lead.tracking_methods_other, 'Agenda');
    assert.deepEqual(JSON.parse(lead.pain_points_json), raw.painPoints);
    assert.equal(lead.ideal_outcome_text, 'Manter o foco');
    assert.equal(lead.wants_broadcast_updates, 1);
    assert.equal(lead.memory_seed_text, 'Original');
    const memory = await db.get("SELECT * FROM user_memory_profiles WHERE user_id = 'prior'");
    assert.equal(memory.memory_text, 'Minha memória editada');
    assert.equal(memory.consent_ai_memory, 0);
  });

  it('saves only the answers provided when the last step is skipped', async () => {
    await addUser('partial');
    const { status, data } = await complete('partial', {
      skippedSteps: ['name', 'tracking', 'first_tasks'],
      painPoints: ['dont-know-start'], memorySeedText: 'Não sei por onde começar.',
    });
    assert.equal(status, 200);
    assert.equal(data.taskCount, 0);
    const db = getDatabase();
    const lead = await db.get("SELECT * FROM onboarding_leads WHERE converted_user_id = 'partial'");
    assert.deepEqual(JSON.parse(lead.tracking_methods_json), []);
    assert.deepEqual(JSON.parse(lead.pain_points_json), ['dont-know-start']);
    const memory = await db.get("SELECT memory_text FROM user_memory_profiles WHERE user_id = 'partial'");
    assert.equal(memory.memory_text, 'Não sei por onde começar.');
  });

  it('accepts tasks alone, returns each title once and remains idempotent', async (t) => {
    const events = await observe(t);
    await addUser('tasks');
    const payload = {
      skippedSteps: ['name', 'tracking', 'pain', 'open'],
      firstTasksText: 'Comprar leite', firstTasks: [{ title: 'Comprar leite' }, { title: ' comprar LEITE ' }],
    };
    const { status, data } = await complete('tasks', payload);
    assert.equal(status, 200);
    assert.deepEqual(data.taskTitles, ['Comprar leite']);
    assert.ok(data.followUp);
    await getDatabase().run("INSERT INTO tasks (id, user_id, title) VALUES ('later-task','tasks','Caminhar')");
    const { fetchOnboardingJourneyTasks } = await import('../services/agent/core/onboardingJourney');
    assert.deepEqual((await fetchOnboardingJourneyTasks('tasks')).map(row => row.title), ['Comprar leite']);
    const replay = await complete('tasks', payload);
    assert.equal(replay.data.alreadyCompleted, true);
    assert.deepEqual(replay.data.createdTasks, data.createdTasks);
    assert.equal(data.hasCreatedTasks, true);
    assert.deepEqual(events.map(event => event.name), ['task_created', 'onboarding_step_completed', 'onboarding_completed']);
    assert.equal(events[2].props.has_created_tasks, true);
    assert.equal(events[2].props.task_count, 1);
    assert.deepEqual(events[2].props.skipped_steps, payload.skippedSteps);
    assert.equal(await getDatabase().get("SELECT id FROM user_memory_profiles WHERE user_id = 'tasks'"), undefined);
  });
});
