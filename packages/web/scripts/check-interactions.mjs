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

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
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
