// Run after build:web. Serve the compiled app and fixtures entirely inside Playwright.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const origin = 'http://jarvi.test';
const today = new Date().toISOString();
const user = {
  id: 'me', name: 'Test', email: 'test@example.test', locale: 'pt-BR', onboardingCompletedAt: today,
};
const tasks = Array.from({ length: 220 }, (_, i) => ({
  id: String(i), user_id: user.id, title: 'Task ' + i, completed: false,
  created_at: today, updated_at: today, due_date: today.slice(0, 10), priority: 'low',
}));
const note = {
  id: 'note', title: 'Short', access_level: 'owner', content: '',
  created_at: today, updated_at: today, segments: [],
};

async function mockApp(route) {
  const request = route.request();
  const url = new URL(request.url());
  // Local builds can include an /api prefix in VITE_API_URL.
  const path = url.pathname.replace(/^\/api\/api\//, '/api/');
  if (path.startsWith('/api/')) {
    if (path === '/api/tasks/1' && request.method() === 'PUT') {
      return route.fulfill({ json: { ...tasks[1], title: request.postDataJSON().title } });
    }
    const data = {
      '/api/auth/profile': user,
      '/api/subscriptions/status': { status: 'active', isActive: true, plan: 'pro' },
      '/api/tasks': tasks,
      '/api/notes/note': note,
    };
    return route.fulfill({ json: data[path] ?? [] });
  }
  if (url.origin !== origin) return route.abort();
  if (request.isNavigationRequest()) return route.fulfill({ path: resolve('dist/index.html') });
  if (url.pathname.startsWith('/assets/')) return route.fulfill({ path: resolve('dist' + url.pathname) });
  return route.abort();
}

async function checkGroupedList(browser) {
  const page = await browser.newPage({
    locale: 'pt-BR', timezoneId: 'Europe/Berlin', reducedMotion: 'reduce', viewport: { width: 1440, height: 1280 },
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Wednesday 00:30 in Berlin, still Tuesday in UTC.
  await page.clock.setFixedTime(new Date('2026-12-16T00:30:00+01:00'));
  await page.route('**/*', mockApp);
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => localStorage.setItem('jarvi_token', 'local-test'));
  const dueDates = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-20', '2026-12-21', '2026-12-27', '2026-12-28', null];
  const items = dueDates.map((due_date, i) => ({ ...tasks[i], due_date }));
  items.push({ ...tasks[items.length], due_date: '2026-12-14', completed: true });
  const suggestion = { id: 'pending', source: 'gmail', suggested_title: 'Enviar o catálogo' };
  await page.route('**/api/tasks', route => route.fulfill({ json: items }));
  await page.route('**/api/pending-tasks', route => route.fulfill({ json: [suggestion] }));
  try {
    await page.goto(origin + '/tasks');
    const button = name => page.getByRole('button', { name, exact: true });
    const section = async label => {
      const id = await button('Recolher ' + label).getAttribute('aria-controls');
      return page.locator(`[id="${id}"]`);
    };
    await button('Recolher Sugestões a confirmar (1)').waitFor();
    await button('Expandir Após a próxima semana').waitFor();
    await button('Expandir Vencidas').press('Enter');
    await button('Recolher Vencidas').waitFor();
    await button('Expandir Restante da semana').press('Space');
    await button('Recolher Restante da semana').waitFor();
    await button('Expandir tudo, exceto Concluídas').click();
    await button('Recolher Após a próxima semana').waitFor();
    await button('Expandir Concluídas').waitFor();
    await button('Recolher tudo').click();
    await button('Expandir Sugestões a confirmar (1)').waitFor();
    await page.getByRole('heading', { name: 'Vencidas (1)', exact: true }).waitFor();

    await button('Expandir tudo, exceto Concluídas').click();
    const nextWeek = await section('Próxima semana');
    const later = await section('Após a próxima semana');
    const sunday = items.find(item => item.due_date === '2026-12-27');
    const monday = items.find(item => item.due_date === '2026-12-28');
    await nextWeek.getByText(sunday.title, { exact: true }).waitFor();
    await later.getByText(monday.title, { exact: true }).waitFor();

    // Dropping into the later group saves its first local day, Monday.
    const current = items.find(item => item.due_date === '2026-12-16');
    const path = '**/api/tasks/' + current.id;
    await page.route(path, route => {
      current.due_date = route.request().postDataJSON().dueDate;
      return route.fulfill({ json: current });
    });
    const handle = (await section('Hoje')).locator('[data-drag-handle]');
    await Promise.all([
      page.waitForResponse(path),
      page.waitForResponse('**/api/tasks/order'),
      handle.dragTo(button('Recolher Após a próxima semana')),
    ]);
    assert.equal(current.due_date, '2026-12-28');
    // Reload to check the saved group after the temporary drag copies are gone.
    await page.reload();
    await button('Expandir Após a próxima semana').click();
    const savedGroup = await section('Após a próxima semana');
    await savedGroup.getByText(current.title, { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log('check:interactions OK grouped list (Europe/Berlin)');
  } finally {
    await page.close();
  }
}

// Exercise the nested weekend and undated columns with a known weekday.
async function checkCalendar(page, visit) {
  await page.clock.setFixedTime(new Date('2026-12-16T12:00:00Z'));
  const task = { ...tasks[2], due_date: '2026-12-16', time: '09:00' };
  await page.route('**/api/tasks', route => route.fulfill({ json: [task] }));
  const moves = [];
  await page.route('**/api/tasks/2', route => {
    const patch = route.request().postDataJSON();
    moves.push(patch);
    return route.fulfill({ json: { ...task, due_date: patch.dueDate } });
  });
  await visit('/tasks');
  await page.getByText(task.title, { exact: true }).first().waitFor();
  await page.getByRole('radio', { name: 'Semana', exact: true }).click();
  const weekend = page.locator('[class*="bottomGrid"] > [class*="weekColumn"]');
  for (const index of [0, 1]) {
    const saved = page.waitForResponse('**/api/tasks/2');
    await weekend.nth(index).evaluate((column, id) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData('text/plain', id);
      column.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
    }, task.id);
    await saved;
  }
  assert.deepEqual(moves, [{ dueDate: '2026-12-19' }, { dueDate: '2026-12-20' }]);

  let email = 'original@example.test';
  await page.route('**/api/google-calendar/status', route =>
    route.fulfill({ json: { configured: true, connected: true, email } }));
  await visit('/apps?app=google-calendar');
  const sync = page.getByRole('button', { name: 'Sincronizar agora' });
  const disconnect = page.getByRole('button', { name: 'Desconectar' });
  await sync.waitFor();
  await page.route('**/api/google-calendar/sync', route => route.fulfill({ json: { status: 'continuing' } }));
  const pending = Promise.withResolvers();
  await page.route('**/api/tasks', async route => {
    await pending.promise;
    await route.fulfill({ json: [task] });
  });
  try {
    const manual = page.waitForRequest('**/api/google-calendar/sync');
    const refetch = page.waitForRequest('**/api/tasks');
    await sync.click();
    assert.equal((await manual).postDataJSON().supportsContinuation, true);
    await refetch;
    await page.getByText(/A sincronização continua/).waitFor();
    assert.ok(await sync.isEnabled());
    assert.ok(await disconnect.isEnabled());
  } finally {
    pending.resolve();
  }
  email = 'replacement@example.test';
  await page.route('**/api/google-calendar/disconnect', route =>
    route.fulfill({ status: 409, json: { code: 'GOOGLE_CALENDAR_CONNECTION_CHANGED' } }));
  await disconnect.click();
  await page.getByText(email, { exact: true }).waitFor();
  assert.equal(await page.getByText('Google Calendar desconectado.').count(), 0);
  await page.unroute('**/api/tasks');
  await page.clock.setFixedTime(new Date(today));
}

async function confirmComposition(field) {
  const value = await field.inputValue();
  await field.focus();
  // Normal composition and the final Enter reported by older WebKit.
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    await field.dispatchEvent('keydown', { key: 'Enter', ...init });
    assert.equal(await field.inputValue(), value);
    assert.ok(await field.evaluate(el => el === document.activeElement));
  }
}

async function checkComposer(field, maxHeight) {
  await field.fill('案');
  await confirmComposition(field);
  const line = await field.evaluate(el => el.clientHeight);
  await field.press('Shift+Enter');
  assert.equal(await field.inputValue(), '案\n');
  assert.ok(await field.evaluate(el => el.clientHeight) > line);
  await field.fill('text\n'.repeat(20));
  assert.equal(await field.evaluate(el => el.clientHeight), maxHeight);
  assert.ok(await field.evaluate(el => el.scrollHeight > el.clientHeight));
  await field.fill('');
  assert.equal(await field.evaluate(el => el.clientHeight), line);
}

async function checkTitleComposition(field) {
  await field.fill('Rascunho');
  await confirmComposition(field);
  await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  assert.equal(await field.inputValue(), 'Rascunho');
  assert.ok(await field.evaluate(el => el === document.activeElement));
}

async function checkOnboarding(browser) {
  const page = await browser.newPage({ locale: 'pt-BR', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const submissions = [];
  // With analytics disabled, the web helper logs each attempted capture.
  const browserEvents = [];
  page.on('console', message => {
    if (/skipped PostHog capture: (onboarding_|user_registered|task_created)/.test(message.text())) {
      browserEvents.push(message.text());
    }
  });
  const actionIds = new Set();
  const steps = [];
  await page.route('**/*', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/api/auth/profile')) {
      return route.fulfill({ json: { ...user, authProvider: 'email', onboardingCompletedAt: null } });
    }
    if (path.endsWith('/api/tasks')) return route.fulfill({ json: [] });
    if (path.endsWith('/api/onboarding/step')) {
      const body = request.postDataJSON();
      assert.match(body.actionId, /^[a-zA-Z0-9_-]{1,96}$/);
      assert.ok(!actionIds.has(body.actionId));
      actionIds.add(body.actionId);
      steps.push(body);
      return route.fulfill({ json: { success: true } });
    }
    if (path.endsWith('/api/onboarding/complete')) {
      const payload = request.postDataJSON();
      submissions.push(payload);
      return route.fulfill({ json: {
        onboardingCompletedAt: today, taskCount: payload.firstTasks.length, hasCreatedTasks: payload.firstTasks.length > 0,
      } });
    }
    return mockApp(route);
  });
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => localStorage.setItem('jarvi_token', 'local-test'));
  const button = name => page.getByRole('button', { name, exact: true });
  const skip = button('Pular');
  const create = button('Criar minhas tarefas');
  const input = page.getByRole('textbox', { name: 'Nova tarefa', exact: true });
  const campaign = {
    utmSource: 'local', utmMedium: 'cpc', utmCampaign: 'mock', utmContent: 'card', utmTerm: 'agenda', utmId: '123',
  };
  const assertCampaign = body => {
    for (const [key, value] of Object.entries(campaign)) assert.equal(body[key], value, key);
  };
  const trail = () => steps.map(({ step, action }) => [step, action]);
  const waitStep = () => page.waitForResponse(res => new URL(res.url()).pathname.endsWith('/api/onboarding/step'));
  // Leave during the interview, then return without query parameters.
  await Promise.all([waitStep(), page.goto(origin + '/criar-conta?utm_source=local&utm_medium=cpc&utm_campaign=mock&utm_content=card&utm_term=agenda&utm_id=123')]);
  await Promise.all([waitStep(), skip.click()]);
  assert.deepEqual(trail(), [['name', 'started'], ['name', 'skipped']]);
  assert.equal(submissions.length, 0);
  steps.forEach(assertCampaign);

  const start = async (continueBlank = false) => {
    steps.length = 0;
    await Promise.all([waitStep(), page.goto(origin + '/criar-conta')]);
    for (let i = 0; i < 4; i++) {
      const action = i === 3 && continueBlank ? button('Continuar') : skip;
      await Promise.all([waitStep(), action.click()]);
    }
    await input.waitFor();
    assert.deepEqual(trail(), [
      ['name', 'started'], ['name', 'skipped'], ['tracking', 'skipped'],
      ['pain', 'skipped'], ['open', continueBlank ? 'completed' : 'skipped'],
    ]);
    steps.forEach(assertCampaign);
  };
  const finish = async (action, titles) => {
    const count = submissions.length;
    await action();
    await page.waitForURL(origin + '/');
    assert.equal(submissions.length, count + 1);
    assert.equal(steps.length, 5); // final step belongs only to /complete
    const body = submissions.at(-1);
    assertCampaign(body);
    assert.deepEqual(body.firstTasks.map(task => task.title), titles);
    assert.equal(body.firstTasksText, titles.join('\n'));
    return body;
  };

  await start(true);
  await input.fill('  Comprar leite  ');
  const single = await finish(() => create.click(), ['Comprar leite']);
  assert.deepEqual(single.skippedSteps, ['name', 'tracking', 'pain']);

  await start();
  await input.fill('Comprar leite');
  await input.press('Enter');
  assert.equal(await input.inputValue(), '');
  await finish(() => create.click(), ['Comprar leite']);

  await start();
  await input.fill('Comprar leite');
  await input.press('Enter');
  await input.fill(' comprar LEITE ');
  await input.press('Enter');
  await input.fill('Ligar para Ana');
  await button('Precisa de ideias?').press('Enter');
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await finish(() => create.press('Enter'), ['Comprar leite', 'Ligar para Ana']);

  await page.setViewportSize({ width: 360, height: 680 });
  await start();
  await input.fill('   ');
  await create.click();
  await page.getByRole('alert').waitFor();
  // Simulate an interrupted handoff in the same tab, under a different account.
  await page.evaluate(() => sessionStorage.setItem('jarvi_onboarding_chat', JSON.stringify({
    userId: 'previous', createdTasks: [], followUpMessage: 'Previous account only',
  })));
  const empty = await finish(() => skip.press('Enter'), []);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jarvi_onboarding_chat')), null);
  assert.equal(await page.getByText('Previous account only').count(), 0);
  assert.deepEqual(empty.skippedSteps, ['name', 'tracking', 'pain', 'open', 'first_tasks']);
  assert.equal(empty.name, '');
  assert.equal(empty.memorySeedText, '');
  assert.deepEqual(empty.trackingMethods, []);
  assert.deepEqual(empty.painPoints, []);
  assert.equal(empty.idealOutcomeText, '');
  await page.getByText('Nenhuma tarefa', { exact: true }).waitFor();
  await page.getByText('Crie sua primeira tarefa.', { exact: true }).waitFor();

  // Written on the site before signing up: out of the address at once, kept while
  // the person leaves and comes back, editable on the last step, then forgotten.
  const written = ['Pagar a luz & água #1', 'Ligar pra vó às 10h', ...Array.from({ length: 9 }, (_, i) => 'Item ' + i)];
  const handedOver = new URLSearchParams([...written, ' ligar pra VÓ às 10h ', '  '].map(task => ['task', task]));
  await Promise.all([waitStep(), page.goto(origin + '/criar-conta#' + handedOver)]);
  assert.ok(!page.url().includes('#'));
  assert.ok(!steps.some(step => /luz|vó/i.test(JSON.stringify(step))));
  await start();
  const rows = page.locator('input[name="draftTask"]');
  assert.deepEqual(await rows.evaluateAll(fields => fields.map(field => field.value)), written);
  assert.equal(await page.locator('.ph-no-capture input[name="draftTask"]').count(), written.length, 'out of session replays');
  await input.fill('Comprar leite');
  await finish(() => create.click(), [...written, 'Comprar leite']);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jarvi:signup-tasks')), null);
  await start();
  assert.equal(await rows.count(), 0);

  // An ad-only redirect must not erase acquisition, even on the following visit.
  await Promise.all([waitStep(), page.goto(origin + '/criar-conta?ad_id=creative')]);
  assertCampaign(steps.at(-1));
  await Promise.all([waitStep(), page.goto(origin + '/criar-conta')]);
  assertCampaign(steps.at(-1));

  // A new partial campaign replaces the old one as a unit.
  await Promise.all([waitStep(), page.goto(origin + '/criar-conta?utm_source=other')]);
  const next = steps.at(-1);
  assert.equal(next.utmSource, 'other');
  for (const key of Object.keys(campaign)) {
    if (key !== 'utmSource') assert.equal(next[key], null, key);
  }
  assert.deepEqual(browserEvents, [], 'Only the backend should emit funnel events');
  await page.close();
  console.log('check:interactions OK onboarding');
}

/** With the interview off, a new account goes straight to the app, with the tasks written on the site. */
async function checkDirectEntry(browser) {
  const page = await browser.newPage({ locale: 'pt-BR', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const submissions = [];
  let steps = 0;
  let down = false;
  await page.route('**/*', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/api/auth/profile')) {
      return route.fulfill({ json: { ...user, authProvider: 'email', onboardingCompletedAt: null } });
    }
    if (path.endsWith('/api/tasks')) return route.fulfill({ json: [] });
    if (path.endsWith('/api/onboarding/step')) steps++;
    if (path.endsWith('/api/onboarding/complete')) {
      submissions.push(request.postDataJSON());
      return down ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: { onboardingCompletedAt: today } });
    }
    return mockApp(route);
  });
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => localStorage.setItem('jarvi_token', 'local-test'));
  const saved = () => page.evaluate(() => sessionStorage.getItem('jarvi:signup-tasks'));

  await page.goto(origin + '/criar-conta?utm_source=local&utm_campaign=mock');
  await page.waitForURL(origin + '/');
  await page.getByText('Nenhuma tarefa', { exact: true }).waitFor();
  assert.equal(submissions.length, 1);
  assert.deepEqual([submissions[0].interviewHidden, submissions[0].firstTasks], [true, []]);
  assert.deepEqual([submissions[0].utmSource, submissions[0].utmCampaign], ['local', 'mock']);

  // The API fails: the tasks wait in this tab, and the button tries again.
  down = true;
  await page.goto(origin + '/criar-conta#' + new URLSearchParams([['task', 'Pagar a luz & água'], ['task', 'Dentista']]));
  await page.getByRole('alert').waitFor();
  assert.ok(!page.url().includes('#'));
  assert.deepEqual(JSON.parse(await saved()), ['Pagar a luz & água', 'Dentista']);
  down = false;
  await page.getByRole('button', { name: 'Tentar de novo' }).click();
  await page.waitForURL(origin + '/');
  assert.equal(submissions.length, 3);
  assert.deepEqual(submissions[2].firstTasks, [{ title: 'Pagar a luz & água' }, { title: 'Dentista' }]);
  assert.equal(await saved(), null);
  assert.equal(steps, 0);
  await page.close();
  console.log('check:interactions OK direct entry');
}

async function checkChatOwnership(browser) {
  const page = await browser.newPage({ locale: 'pt-BR', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  await page.route('**/*', mockApp);
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => {
    localStorage.setItem('jarvi_token', 'local-test');
    const seed = { userId: 'other', createdTasks: [], followUpMessage: 'Previous account only' };
    sessionStorage.setItem('jarvi_onboarding_chat', JSON.stringify(seed));
    history.replaceState({ usr: { onboardingChat: seed }, key: 'test', idx: 0 }, '', location.href);
  });
  await page.goto(origin + '/');
  await page.waitForFunction(() => sessionStorage.getItem('jarvi_onboarding_chat') === null);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jarvi_onboarding_chat_consumed')), null);
  assert.equal(await page.getByText('Previous account only').count(), 0);
  await page.close();
  console.log('check:interactions OK chat ownership');
}

const interview = /SHOW_INTERVIEW: boolean = true/.test(
  await readFile(new URL('../src/lib/signupInterview.ts', import.meta.url), 'utf8'));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  await (interview ? checkOnboarding : checkDirectEntry)(browser);
  await checkChatOwnership(browser);
  await checkGroupedList(browser);
  for (const fallback of [false, true]) {
    const page = await browser.newPage({ locale: 'pt-BR', timezoneId: 'UTC', reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    await page.clock.setFixedTime(new Date(today));
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', mockApp);
    // Socket.IO tries WebSocket before HTTP polling. Keep both transports local.
    let interceptedSockets = 0;
    await page.routeWebSocket('**/*', socket => {
      interceptedSockets++;
      return socket.close();
    });
    await page.addInitScript(forceFallback => {
      localStorage.setItem('jarvi_token', 'local-test');
      if (forceFallback) {
        const supports = CSS.supports.bind(CSS);
        CSS.supports = (...args) => args[0] === 'field-sizing' ? false : supports(...args);
      }
    }, fallback);
    const visit = async path => {
      await page.goto(origin + path);
      if (fallback) await page.addStyleTag({ content: 'textarea { field-sizing: fixed !important }' });
    };
    // A long list must not be cropped by the old 10,000px cap.
    await visit('/tasks');
    await page.getByText(tasks.at(-1).title, { exact: true }).first().waitFor();
    const toggle = page.getByRole('button', { name: /^(Recolher|Expandir) Hoje$/ });
    const sectionState = () => toggle.evaluate(button => {
      const el = document.getElementById(button.getAttribute('aria-controls'));
      return { height: el.clientHeight, inert: el.inert, focused: el.contains(document.activeElement) };
    });
    assert.ok((await sectionState()).height > 10000);
    await toggle.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(await sectionState(), { height: 0, inert: true, focused: false });
    await page.keyboard.press('Tab');
    assert.equal((await sectionState()).focused, false);
    await toggle.press('Space');
    assert.ok((await sectionState()).height > 10000);
    assert.equal((await sectionState()).inert, false);

    const bar = page.locator('[data-control-bar]');
    await checkComposer(bar.locator('textarea'), 252);
    await bar.locator('button[aria-pressed=false]').click();
    const title = bar.locator('input[type=text]');
    await title.fill('案');
    await confirmComposition(title);
    await checkComposer(bar.locator('textarea'), 240);
    await title.press('Escape');
    await title.waitFor({ state: 'detached' });

    // Composing Escape keeps the draft. Plain Escape cancels without saving.
    const savedTitles = [];
    page.on('request', request => {
      if (request.method() === 'PUT' && request.url().endsWith('/api/tasks/1')) {
        savedTitles.push(request.postDataJSON().title);
      }
    });
    await page.getByText(tasks[1].title, { exact: true }).first().click();
    const taskTitle = page.getByRole('textbox', { name: 'Título da tarefa' });
    const editTitle = page.getByRole('button', { name: 'Editar título da tarefa' });
    await editTitle.click();
    await checkTitleComposition(taskTitle);
    await taskTitle.press('Escape');
    assert.equal(await editTitle.innerText(), tasks[1].title);
    assert.deepEqual(savedTitles, []);
    await editTitle.click();
    await taskTitle.fill('Título lateral');
    const entered = page.waitForResponse('**/api/tasks/1');
    await taskTitle.press('Enter');
    await entered;
    assert.deepEqual(savedTitles, ['Título lateral']);

    await page.getByRole('button', { name: 'Abrir em página inteira' }).click();
    await taskTitle.fill('Cancelar');
    await taskTitle.press('Escape');
    assert.equal(await taskTitle.inputValue(), 'Título lateral');
    await checkTitleComposition(taskTitle);
    await taskTitle.fill('Título final');
    const saved = page.waitForResponse('**/api/tasks/1');
    await taskTitle.blur();
    await saved;
    assert.deepEqual(savedTitles, ['Título lateral', 'Título final']);

    if (!fallback) await checkCalendar(page, visit);
    await visit('/chats');
    assert.ok(await bar.evaluate(el => el.inert));
    await bar.locator('textarea').evaluate(el => el.focus());
    assert.ok(await bar.evaluate(el => !el.contains(document.activeElement)));
    const chat = page.locator('main textarea');
    await checkComposer(chat, 120);
    await chat.fill('Test');
    const sent = page.waitForRequest('**/api/ai/chat');
    await chat.press('Enter');
    assert.equal((await sent).method(), 'POST');
    assert.equal(await chat.inputValue(), '');

    await visit('/notes/note');
    const heading = page.locator('header textarea');
    await heading.fill('word '.repeat(38));
    await confirmComposition(heading);
    assert.equal(await heading.evaluate(el => Boolean(el.style.height)), fallback);
    const wide = await heading.evaluate(el => el.clientHeight);
    await page.setViewportSize({ width: 390, height: 820 });
    await page.waitForFunction(h => {
      const el = document.querySelector('header textarea');
      return el && el.clientHeight > h && el.scrollHeight === el.clientHeight;
    }, wide);
    await heading.press('Enter');
    assert.ok(await heading.evaluate(el => el !== document.activeElement));
    assert.ok(interceptedSockets > 0, 'Expected to intercept Socket.IO connections');
    assert.deepEqual(errors, []);
    await page.close();
    console.log('check:interactions OK', fallback ? 'fallback' : 'native');
  }
} finally {
  await browser.close();
}
