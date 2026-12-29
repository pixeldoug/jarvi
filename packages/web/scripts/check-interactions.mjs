// Run after build:web. Serve the compiled app and fixtures entirely inside Playwright.
import assert from 'node:assert/strict';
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
  await page.getByText(/Desconectar original/).waitFor();
  await disconnect.click();
  await page.getByText(email, { exact: true }).waitFor();
  assert.equal(await page.getByText('Google Calendar desconectado.').count(), 0);
  const accounts = calendarAccounts;
  let listedAccounts = accounts;
  await page.route('**/api/google-calendar/status', route =>
    route.fulfill({ json: { configured: true, connected: true, taskExportActive: true, accounts: listedAccounts } }));
  await visit('/apps?app=google-calendar');
  const selector = page.getByRole('combobox', { name: 'Conta do Google' });
  const chooseAccount = async id => {
    await page.getByRole('combobox', { name: 'Conta do Google', disabled: false }).press('Enter');
    await page.getByRole('option', { name: new RegExp(id + '@example') }).click();
  };
  const addAccount = page.getByRole('button', { name: 'Conectar outra conta' });
  await addAccount.waitFor();
  assert.match(await selector.innerText(), /work@example\.test/);

  // Reauthorization moves the initially displayed account to the end.
  // A retry must still target that account, using the refreshed grant.
  const renewed = { ...accounts[0], connectedAt: 'v3' };
  const staleSync = async nextAccounts => {
    await page.route('**/api/google-calendar/sync', route => {
      listedAccounts = nextAccounts;
      return route.fulfill({ status: 409, json: { code: 'GOOGLE_CALENDAR_CONNECTION_CHANGED' } });
    }, { times: 1 });
    await sync.click();
  };
  const reordered = page.waitForResponse('**/api/google-calendar/status');
  await staleSync([accounts[1], renewed]);
  await (await reordered).finished();
  await selector.click();
  assert.match(await page.getByRole('option').first().innerText(), /home@example\.test/);
  await page.getByRole('option', { name: /work@example/ }).click();
  assert.match(await selector.innerText(), /work@example\.test/);
  const retry = page.waitForRequest('**/api/google-calendar/sync');
  await sync.press('Enter');
  assert.deepEqual((await retry).postDataJSON(), {
    connectionId: 'work', connectedAt: 'v3', supportsContinuation: true,
  });

  await page.getByText(/A sincronização continua/).waitFor();
  await chooseAccount('home');
  assert.match(await selector.innerText(), /home@example\.test/);
  const destination = page.getByRole('switch', { name: 'Tarefas na agenda' });
  assert.equal(await destination.isChecked(), false);
  const changeDestination = (id, { loseResponse = false } = {}) => {
    return page.route('**/api/google-calendar/settings', route => {
      listedAccounts = [accounts[1], renewed].map(account => ({ ...account, exportTasks: account.id === id }));
      if (loseResponse) return route.abort();
      return route.fulfill({ json: { success: true } });
    }, { times: 1 });
  };
  await changeDestination('home');
  const change = page.waitForRequest('**/api/google-calendar/settings');
  await destination.press('Space');
  assert.deepEqual((await change).postDataJSON(), { connectionId: 'home', connectedAt: 'v2', exportTasks: true });
  await page.getByRole('switch', { name: 'Tarefas na agenda', checked: true }).waitFor();
  // Another tab moved the destination to work before home was disabled.
  // Neither grant changed, so the PATCH is still accepted.
  await changeDestination('work');
  await destination.press('Space');
  await page.getByRole('switch', { name: 'Tarefas na agenda', checked: false }).waitFor();
  assert.match(await selector.innerText(), /home@example\.test/);
  await selector.click();
  assert.match(await page.getByRole('option', { name: /work@example/ }).innerText(), /recebe tarefas/);
  await page.getByRole('option', { name: /home@example/ }).click();
  // The second write is applied but its response and the first reread fail.
  await changeDestination('home', { loseResponse: true });
  await page.route('**/api/google-calendar/status', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await destination.press('Space');
  await page.getByText('Erro ao verificar a conexão com o Google Calendar').waitFor();
  assert.equal(await destination.count(), 0);
  await page.getByRole('button', { name: 'Tentar de novo' }).click();
  await page.getByRole('switch', { name: 'Tarefas na agenda', checked: true }).waitFor();
  assert.match(await selector.innerText(), /home@example\.test/);
  await chooseAccount('work');
  assert.equal(await destination.isChecked(), false);
  const manual = page.waitForRequest('**/api/google-calendar/sync');
  await sync.click();
  assert.equal((await manual).postDataJSON().connectionId, 'work');
  await chooseAccount('home');
  await disconnect.click();
  await page.getByText(/Desconectar home/).waitFor();
  const remove = page.waitForRequest('**/api/google-calendar/disconnect');
  await disconnect.click();
  assert.deepEqual((await remove).postDataJSON(), { connectionId: 'home', connectedAt: 'v2' });
  await selector.waitFor();

  // Adopt a replacement only if the selected account disappeared. Keep
  // that replacement selected even when the previous account comes back.
  await staleSync([renewed]);
  await page.getByText(renewed.email, { exact: true }).waitFor();
  await staleSync([accounts[1], renewed]);
  await selector.waitFor();
  assert.match(await selector.innerText(), /work@example\.test/);

  // An OAuth return mounts a new page. The validated target of a stale
  // handoff is still the second account after a concurrent reconnection.
  await page.route('**/api/google-calendar/complete', route => route.fulfill({ status: 409, json: {
    code: 'GOOGLE_CALENDAR_CONNECTION_CHANGED', connectionId: 'work', error: 'Conexão alterada',
  } }));
  await visit('/apps?app=google-calendar&gcal=confirm&handoff=stale');
  await page.getByText('Conexão alterada', { exact: true }).waitFor();
  assert.match(await selector.innerText(), /work@example\.test/);
  assert.ok(!page.url().includes('handoff'));
  const afterOAuth = page.waitForRequest('**/api/google-calendar/sync');
  await sync.press('Enter');
  assert.deepEqual((await afterOAuth).postDataJSON(), {
    connectionId: 'work', connectedAt: 'v3', supportsContinuation: true,
  });
  await page.getByText(/A sincronização continua/).waitFor();

  // A failed refetch must not undo a confirmed disconnect, including
  // removal of the last account.
  const count = page.getByText('2 contas conectadas', { exact: true });
  await count.waitFor();
  await page.route('**/api/google-calendar/status', route => route.fulfill({ status: 503, json: {} }));
  await page.route('**/api/google-calendar/disconnect', route => route.fulfill({ json: { success: true } }));
  for (const account of [renewed, accounts[1]]) {
    await disconnect.click();
    await page.getByText(`Desconectar ${account.email}?`, { exact: false }).waitFor();
    const deletion = page.waitForRequest('**/api/google-calendar/disconnect');
    await disconnect.click();
    assert.deepEqual((await deletion).postDataJSON(), { connectionId: account.id, connectedAt: account.connectedAt });
    await page.getByText('Erro ao verificar a conexão com o Google Calendar').waitFor();
    assert.equal(await selector.count(), 0);
    assert.equal(await page.getByText(account.email, { exact: true }).count(), 0);
    if (account.id === 'work') {
      await page.getByText(accounts[1].email, { exact: true }).waitFor();
    } else {
      await page.getByRole('button', { name: 'Conectar com Google' }).waitFor();
      assert.equal(await sync.count(), 0);
      assert.equal(await disconnect.count(), 0);
    }

    const reload = page.waitForResponse('**/api/google-calendar/status');
    await page.keyboard.press('Escape');
    assert.equal((await reload).status(), 503);
    await page.waitForURL('**/apps');
    assert.equal(await count.count(), 0);
    const home = page.getByText(`Conectado em ${accounts[1].email}.`, { exact: true });
    if (account.id === 'work') {
      // Let only the reopened dialog load its remaining account.
      await page.route('**/api/google-calendar/status', route => route.fulfill({ json: {
        configured: true, connected: true, accounts: [accounts[1]], email: accounts[1].email,
      } }), { times: 1 });
      await home.click();
      await disconnect.waitFor();
    } else {
      const calendar = page.getByRole('listitem').filter({
        has: page.getByRole('button', { name: 'Google Calendar', exact: true }),
      });
      await calendar.getByRole('button', { name: 'Conectar', exact: true }).waitFor();
      assert.equal(await home.count(), 0);
    }
  }

  // A second tab refreshed the grant during an attempted reconnect.
  let version = 'stale';
  await page.route('**/api/google-calendar/status', route => route.fulfill({ json: {
    configured: true, connected: true, accounts: [{ ...accounts[0], connectedAt: version,
      needsReconnect: version === 'stale' }],
  } }));
  await page.route('**/api/google-calendar/connect?*', route => {
    assert.equal(new URL(route.request().url()).searchParams.get('connectedAt'), 'stale');
    version = 'fresh';
    return route.fulfill({ status: 409, json: { code: 'GOOGLE_CALENDAR_CONNECTION_CHANGED' } });
  });
  await visit('/apps?app=google-calendar');
  await page.route('**/api/google-calendar/connect?*', route =>
    route.fulfill({ status: 400, json: { error: 'Adicionar conta' } }), { times: 1 });
  const add = page.waitForRequest('**/api/google-calendar/connect*');
  await addAccount.click();
  assert.equal(new URL((await add).url()).search, '?intent=add');
  await page.getByText('Adicionar conta', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Conectar de novo' }).click();
  await sync.waitFor();
  assert.equal(version, 'fresh');

  // An identity-less history requires a decision before a sync can start.
  const attempts = [];
  await page.route('**/api/google-calendar/complete', route => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    return body.recovery
      ? route.fulfill({ json: { success: true, connectionId: 'work' } })
      : route.fulfill({ status: 409, json: { code: 'GOOGLE_CALENDAR_RECOVERY_REQUIRED',
          email: accounts[0].email, handoff: 'sealed-decision', canConnectSeparately: true } });
  });
  await visit('/apps?app=google-calendar&gcal=confirm&handoff=first');
  await page.getByText(/Só recupere o histórico se work@example.test/).waitFor();
  assert.equal(attempts.length, 1);
  assert.ok(!page.url().includes('handoff'));
  await page.getByRole('button', { name: 'Sim, recuperar histórico' }).click();
  await sync.waitFor();
  assert.deepEqual(attempts, [{ handoff: 'first' }, { handoff: 'sealed-decision', recovery: 'recover' }]);

  // Recovery may fail either before commit or after it. Read status before
  // allowing a retry, including when that read itself has to be retried.
  const decisions = [];
  const recover = page.getByRole('button', { name: 'Sim, recuperar histórico' });
  const separate = page.getByRole('button', { name: 'Conectar como outra conta' });
  const currentTime = await page.evaluate(() => Date.now());
  let deadline = currentTime + 60_000;
  let failure = 'before';
  let saved;
  let reads = 0;
  await page.route('**/api/google-calendar/status', route => {
    reads++;
    if (failure === 'after' && saved && reads === 1) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: {
      configured: true, connected: true, accounts: saved ? [renewed, saved] : [renewed],
    } });
  });
  await page.route('**/api/google-calendar/complete', route => {
    const body = route.request().postDataJSON();
    if (!body.recovery) return route.fulfill({ status: 409, json: {
      code: 'GOOGLE_CALENDAR_RECOVERY_REQUIRED', email: accounts[1].email, expiresAt: deadline,
      handoff: 'sealed-retry', canConnectSeparately: true,
    } });
    decisions.push(body);
    reads = 0;
    if (failure === 'before') return route.fulfill({ status: 503, json: {} });
    if (failure === 'terminal') return route.fulfill({ status: 400, json: { error: 'Autorização inválida' } });
    saved = { ...accounts[1], id: body.recovery === 'recover' ? 'legacy' : 'home' };
    if (failure === 'after') return route.abort();
    return route.fulfill({ json: { success: true, connectionId: saved.id } });
  });
  const startRecovery = () => visit('/apps?app=google-calendar&gcal=confirm&handoff=challenge');
  await startRecovery();
  await recover.click();
  await page.getByText('Erro ao conectar o Google Calendar', { exact: true }).waitFor();
  await recover.waitFor({ timeout: 3000 });
  assert.ok(!page.url().includes('handoff'));
  assert.ok(reads > 0);
  failure = null;
  await recover.click();
  await sync.waitFor();
  assert.deepEqual(decisions, Array(2).fill({ handoff: 'sealed-retry', recovery: 'recover' }));
  assert.match(await selector.innerText(), /home@example\.test/);

  failure = 'after';
  saved = undefined;
  await startRecovery();
  await separate.click();
  await page.getByText('Erro ao verificar a conexão com o Google Calendar').waitFor();
  assert.equal(await separate.count(), 0);
  await page.getByRole('button', { name: 'Tentar de novo' }).click();
  await sync.waitFor();
  assert.match(await selector.innerText(), /home@example\.test/);
  assert.deepEqual(decisions.slice(2), [{ handoff: 'sealed-retry', recovery: 'separate' }]);
  assert.equal(reads, 2);

  saved = undefined;
  failure = 'terminal';
  await startRecovery();
  await recover.click();
  await page.getByText('Autorização inválida', { exact: true }).waitFor();
  assert.equal(await recover.count(), 0);
  await startRecovery();
  await recover.waitFor();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await sync.waitFor();
  deadline = currentTime - 1;
  await startRecovery();
  await page.getByText('A conexão expirou. Tente conectar de novo.').waitFor();
  assert.equal(await recover.count(), 0);
  assert.equal(decisions.length, 4);

  await page.unroute('**/api/tasks');
  let taskExportActive = true;
  await page.route('**/api/google-calendar/status', route =>
    route.fulfill({ json: { configured: true, connected: taskExportActive, taskExportActive } }));
  await visit('/tasks');
  // Wait for the task list to mount before switching the composer to task mode.
  await page.getByText(tasks.at(-1).title, { exact: true }).first().waitFor();
  const toggle = page.getByRole('switch', { name: 'Sincronizar com Google Calendar', exact: true });
  const bar = page.locator('[data-control-bar]');
  await bar.locator('button[aria-pressed=false]').click();
  const title = bar.locator('input[type=text]');
  await title.fill('Tarefa privada');
  await bar.getByText('Hoje', { exact: true }).click();
  await page.getByRole('button', { name: 'Definir Horário' }).click();
  await page.locator('[data-time-value="10:00"]').click();
  // Choosing a time leaves the date picker open until the next outside click.
  await page.mouse.click(5, 5);
  assert.equal(await toggle.isChecked(), true);
  await toggle.press('Space');
  assert.equal(await toggle.isChecked(), false);
  // The POST persisted before its response failed. Wait for a new list
  // before allowing another submission of the preserved draft.
  const reread = Promise.withResolvers();
  let submissions = 0;
  const uncertainCreate = async route => {
    if (route.request().method() === 'POST') {
      submissions++;
      return route.fulfill({ status: 500, json: {} });
    }
    await reread.promise;
    return route.fulfill({ json: [{ ...task, id: 'post-lost', title: 'Tarefa privada', calendar_export: false }, ...tasks] });
  };
  await page.route('**/api/tasks', uncertainCreate);
  const reloading = page.waitForRequest(req => req.url().endsWith('/api/tasks') && req.method() === 'GET');
  try {
    await title.press('Enter');
    await reloading;
    assert.equal(await toggle.isEnabled(), false);
    await title.press('Enter');
  } finally {
    reread.resolve();
  }
  await page.getByText('Tarefa privada', { exact: true }).first().waitFor();
  assert.equal(submissions, 1);
  await page.unroute('**/api/tasks', uncertainCreate);
  const unconfirmed = page.getByText('Não foi possível confirmar a criação. Confira a lista antes de tentar de novo.');
  await unconfirmed.waitFor();
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 740 });
  assert.equal(await unconfirmed.evaluate(label => label.offsetWidth <= label.parentElement.clientWidth), true);
  await page.setViewportSize(viewport);
  assert.equal(await title.inputValue(), 'Tarefa privada');
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await toggle.isEnabled(), true);
  assert.equal(await page.getByText('Tarefa criada com sucesso').count(), 0);
  // If even the reread fails, the user must know the list may be stale.
  await title.fill('Outra tarefa privada');
  const offline = route => route.fulfill({ status: 503, json: {} });
  await page.route('**/api/tasks', offline);
  await title.press('Enter');
  await page.getByText('Criação sem confirmação. Atualize a lista antes de tentar de novo.').waitFor();
  await page.unroute('**/api/tasks', offline);
  assert.equal(await toggle.isEnabled(), true);
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await title.inputValue(), 'Outra tarefa privada');

  const created = page.waitForRequest(req => req.url().endsWith('/api/tasks') && req.method() === 'POST');
  const finishCreate = Promise.withResolvers();
  let creations = 0;
  await page.route('**/api/tasks', async route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: tasks });
    creations++;
    await finishCreate.promise;
    return route.fulfill({ json: { ...task, id: 'created', calendar_export: false } });
  });
  try {
    await title.press('Enter');
    const payload = (await created).postDataJSON();
    assert.equal(payload.calendar_export, false);
    assert.equal(payload.time, '10:00');
    assert.equal(await toggle.isEnabled(), false);
    await title.press('Enter');
  } finally {
    finishCreate.resolve();
  }
  await toggle.waitFor({ state: 'detached' });
  assert.equal(creations, 1);
  await page.clock.setFixedTime(new Date(today));
  await visit('/tasks');
  await page.getByText(tasks[1].title, { exact: true }).first().click();
  const edits = [];
  const releaseEnable = Promise.withResolvers();
  let savedExport = true;
  await page.route('**/api/tasks', route => route.fulfill({
    json: tasks.map(row => row.id === '1' ? { ...row, calendar_export: savedExport } : row),
  }));
  await page.route('**/api/tasks/1', async route => {
    const patch = route.request().postDataJSON();
    edits.push(patch);
    if (patch.calendar_export) await releaseEnable.promise;
    savedExport = patch.calendar_export;
    await route.fulfill({ json: { ...tasks[1], calendar_export: savedExport } });
  });
  const edited = page.waitForResponse('**/api/tasks/1');
  await toggle.press('Space');
  await edited;
  await page.getByRole('switch', { name: 'Sincronizar com Google Calendar', checked: false }).waitFor();
  assert.deepEqual(edits, [{ calendar_export: false }]);

  // Hold the enable PUT so a concurrent disable would reach the server first.
  const enabling = page.waitForRequest('**/api/tasks/1');
  const disabled = page.waitForResponse(response => response.url().endsWith('/api/tasks/1') &&
    response.request().postDataJSON().calendar_export === false);
  try {
    await toggle.dblclick();
    await enabling;
    await page.getByRole('switch', { name: 'Sincronizar com Google Calendar', checked: false }).waitFor();
    assert.deepEqual(edits, [{ calendar_export: false }, { calendar_export: true }]);
  } finally {
    releaseEnable.resolve();
  }
  await disabled;
  assert.deepEqual(edits.map(edit => edit.calendar_export), [false, true, false]);
  assert.equal(savedExport, false);
  await visit('/tasks');
  await page.getByText(tasks[1].title, { exact: true }).first().click();
  assert.equal(await toggle.isChecked(), false);
  await page.unroute('**/api/tasks/1');
  await page.unroute('**/api/tasks');

  // An untimed task can become exportable while the opt-out is in flight.
  // If it fails, even a failed reconciliation must not leave the switch off.
  for (const rejected of [false, true]) {
    const row = { ...tasks[1], calendar_export: true };
    const release = Promise.withResolvers();
    const writes = [];
    let failReads = false;
    await page.route('**/api/tasks', route => route.fulfill(failReads
      ? { status: 503, json: {} } : { json: [row] }));
    await page.route('**/api/tasks/1', async route => {
      const patch = route.request().postDataJSON();
      writes.push(patch);
      if ('calendar_export' in patch) {
        await release.promise;
        if (rejected) {
          failReads = true;
          return route.fulfill({ status: 500, json: {} });
        }
      }
      Object.assign(row, patch);
      return route.fulfill({ json: row });
    });
    await visit('/tasks');
    await page.getByText(row.title, { exact: true }).first().click();
    const preference = page.waitForRequest('**/api/tasks/1');
    const settled = rejected
      ? page.getByText('Não foi possível atualizar as tarefas. Mostrando a última lista disponível.').waitFor()
      : page.waitForResponse(res => res.url().endsWith('/api/tasks/1') && res.request().postDataJSON().time === '10:00');
    try {
      await toggle.press('Space');
      await preference;
      await page.locator('[class*="chipsContainer"]').getByText('Hoje', { exact: true }).first().click();
      await page.getByRole('button', { name: 'Definir Horário' }).click();
      await page.locator('[data-time-value="10:00"]').click();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.deepEqual(writes, [{ calendar_export: false }]);
    } finally {
      release.resolve();
    }
    await settled;
    assert.deepEqual(writes, rejected ? [{ calendar_export: false }] : [{ calendar_export: false }, { time: '10:00' }]);
    assert.equal(await toggle.isChecked(), rejected);
    assert.equal(row.calendar_export, rejected);
    await page.unroute('**/api/tasks/1');
    await page.unroute('**/api/tasks');
  }

  // A recurrence and an undo receipt both copy the persisted preference.
  // Delay the first response *after* applying the enable on the server.
  for (const action of ['complete', 'delete']) {
    const row = { ...tasks[1], time: '09:00', calendar_export: false, recurrence_type: 'daily' };
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const writes = [];
    let snapshot;
    await page.route('**/api/tasks', route => route.fulfill({ json: [row] }));
    await page.route('**/api/tasks/1', async route => {
      row.calendar_export = route.request().postDataJSON().calendar_export;
      writes.push(row.calendar_export);
      if (row.calendar_export) {
        started.resolve();
        await release.promise;
      }
      await route.fulfill({ json: row });
    });
    const path = action === 'complete' ? '**/api/tasks/1/toggle' : '**/api/tasks/1?undo=1';
    await page.route(path, route => {
      snapshot = { ...row };
      writes.push(action);
      return route.fulfill({ json: action === 'complete'
        ? { ...row, completed: true, next_occurrence: { ...snapshot, id: 'next' } }
        : { receipt: 'saved' } });
    });
    await visit('/tasks');
    await page.getByText(row.title, { exact: true }).first().click();
    assert.equal(await toggle.isChecked(), false);
    const saved = page.waitForResponse(path);
    try {
      await toggle.dblclick();
      await started.promise;
      if (action === 'complete') {
        await page.getByRole('checkbox', { name: 'Marcar como concluída', exact: true }).last().click();
      } else {
        await page.getByRole('button', { name: 'Excluir tarefa', exact: true }).first().click();
      }
    } finally {
      release.resolve();
    }
    await saved;
    assert.deepEqual(writes, [true, false, action]);
    assert.equal(snapshot.calendar_export, false);
    if (action === 'delete') {
      await page.route('**/api/tasks/1/restore', route => route.fulfill({ json: snapshot }));
      await page.getByRole('button', { name: 'Desfazer', exact: true }).click();
      await page.getByText('Tarefa restaurada', { exact: true }).waitFor();
      await page.getByText(row.title, { exact: true }).first().click();
      assert.equal(await toggle.isChecked(), false);
      await page.unroute('**/api/tasks/1/restore');
    }
    await page.unroute(path);
    await page.unroute('**/api/tasks/1');
    await page.unroute('**/api/tasks');
  }

  taskExportActive = false;
  await visit('/tasks');
  await page.getByText(tasks[1].title, { exact: true }).first().click();
  await page.getByText(/Esta preferência vale quando/).waitFor();
  assert.equal(await toggle.isChecked(), true);

  // Undo must use the original identity even when the active account changed.
  // The details panel also contains this title. Count only list rows and
  // wait for the cache update on each side of the restore request.
  const rowTitle = page.locator('[class*="taskItem_"]').getByText(tasks[1].title, { exact: true });
  const restored = { ...tasks[1], calendar_export: true };
  let legacyUndo = false;
  await page.route('**/api/tasks/1?undo=1', route =>
    route.fulfill(legacyUndo ? { status: 204 } : { json: { receipt: 'single-use' } }));
  await page.route('**/api/tasks/1/restore', route => route.fulfill({ json: restored }));
  const removed = page.waitForRequest('**/api/tasks/1?undo=1');
  await page.getByRole('button', { name: 'Excluir tarefa', exact: true }).first().click();
  assert.equal((await removed).method(), 'DELETE');
  await rowTitle.waitFor({ state: 'detached' });
  const restore = page.waitForRequest('**/api/tasks/1/restore');
  await page.getByRole('button', { name: 'Desfazer', exact: true }).click();
  assert.deepEqual((await restore).postDataJSON(), { receipt: 'single-use' });
  await page.getByText('Tarefa restaurada', { exact: true }).waitFor();
  await rowTitle.waitFor();
  assert.equal(await rowTitle.count(), 1);

  // The HTTP client can emit a global upgrade event before the caller
  // sees the error. Exercise both the receipt and legacy POST paths.
  const limit = { error: 'plan_limit_reached', kind: 'task', limit: 15 };
  for (const { legacy, status, json, active = false } of [
    { legacy: false, status: 201, json: { ...restored, title: 'Previous session only' } },
    { legacy: false, status: 403, json: limit },
    { legacy: true, status: 403, json: limit },
    { legacy: true, status: 403, json: { code: 'SUBSCRIPTION_REQUIRED' } },
    { legacy: false, status: 403, json: limit, active: true },
  ]) {
    legacyUndo = legacy;
    await visit('/tasks');
    await rowTitle.click();
    await page.getByRole('button', { name: 'Excluir tarefa', exact: true }).first().click();
    await rowTitle.waitFor({ state: 'detached' });
    await page.evaluate(() => {
      window.planEvents = [];
      for (const name of ['jarvi:plan_required', 'jarvi:subscription_required']) {
        window.addEventListener(name, () => window.planEvents.push(name));
      }
    });
    const path = legacy ? '/api/tasks' : '/api/tasks/1/restore';
    const reply = async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      if (!active) await page.evaluate(() => localStorage.setItem('jarvi_token', 'another-session'));
      await route.fulfill({ status, json });
    };
    await page.route('**' + path, reply);
    const response = page.waitForResponse(res => res.url().endsWith(path) && res.request().method() === 'POST');
    await page.getByRole('button', { name: 'Desfazer', exact: true }).click();
    await (await response).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await page.evaluate(() => window.planEvents), active ? ['jarvi:plan_required'] : []);
    assert.equal(await page.getByText('Previous session only', { exact: true }).count(), 0);
    assert.equal(await page.getByText('Tarefa restaurada', { exact: true }).count(), 0);
    if (!active) assert.equal(await page.getByText('Não foi possível desfazer.', { exact: true }).count(), 0);
    await page.unroute('**' + path, reply);
  }

  for (const [status, json] of [
    [200, { configured: false }],
    [200, { configured: true, connected: true }], // A server that ignores calendar_export.
    [404, { error: 'Calendar unavailable' }],
    [503, { error: 'Calendar unavailable' }],
  ]) {
    await page.route('**/api/google-calendar/status', route => route.fulfill({ status, json }));
    await visit('/tasks');
    const unavailable = page.waitForResponse('**/api/google-calendar/status');
    await page.getByText(tasks[1].title, { exact: true }).first().click();
    const response = await unavailable;
    assert.equal(response.status(), status);
    assert.deepEqual(await response.json(), json);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await toggle.count(), 0);
  }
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

const calendarAccounts = [
  { id: 'work', email: 'work@example.test', connectedAt: 'v1', importEvents: true, exportTasks: true },
  { id: 'home', email: 'home@example.test', connectedAt: 'v2', importEvents: true, exportTasks: false },
];

async function checkAccountSelector(browser) {
  const page = await browser.newPage({ locale: 'pt-BR', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  await page.route('**/*', mockApp);
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => localStorage.setItem('jarvi_token', 'local-test'));
  await page.route('**/api/google-calendar/status', route =>
    route.fulfill({ json: { configured: true, connected: true, taskExportActive: true, accounts: calendarAccounts } }));
  const selector = page.getByRole('combobox', { name: 'Conta do Google' });
  const option = page.getByRole('option', { name: /home@example/ });
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 750 });
    await page.goto(origin + '/apps?app=google-calendar');
    await selector.press('Enter');
    await option.waitFor();
    if (width === 375) await option.focus();
    await page.keyboard.press('Escape');
    await option.waitFor({ state: 'hidden' });
    assert.equal(await selector.getAttribute('aria-expanded'), 'false');
    assert.ok(await selector.evaluate(el => el === document.activeElement));
    assert.match(await selector.innerText(), /work@example\.test/);
    // A pointer can open a list without giving its trigger keyboard focus.
    await selector.click();
    await option.waitFor();
    await selector.blur();
    await page.keyboard.press('Escape');
    await option.waitFor({ state: 'hidden' });
    assert.ok(await selector.evaluate(el => el === document.activeElement));
    await page.keyboard.press('Escape');
    await selector.waitFor({ state: 'hidden' });
    await page.waitForURL('**/apps');
  }
  await page.close();
  console.log('check:interactions OK Calendar selector Escape (dialog and bottom sheet)');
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

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  await checkAccountSelector(browser);
  await checkOnboarding(browser);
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
