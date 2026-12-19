import assert from 'node:assert/strict';

export async function checkMcpAccess(browser, origin, mockApp) {
  const page = await browser.newPage({
    locale: 'pt-BR', reducedMotion: 'reduce', viewport: { width: 360, height: 800 },
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/\/api\/api\/(auth|mcp|oauth|subscriptions)\//.test(path)) errors.push(path);
  });
  await page.route('**/*', mockApp);
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => localStorage.setItem('jarvi_token', 'local-test'));
  const button = name => page.getByRole('button', { name, exact: true });
  const notes = page.getByRole('checkbox', { name: /Permitir acesso às minhas notas/ });
  try {
    const host = 'assistant.example.test';
    await page.route('**/api/oauth/client?*', route =>
      route.fulfill({ json: { name: 'Assistente', redirect_host: host } }));
    const consent = scope => origin + '/oauth/consent?' + new URLSearchParams({
      scope, client_id: 'local', redirect_uri: 'https://' + host, code_challenge: 'a'.repeat(43),
      // A query parameter cannot stand in for a user's choice.
      notesApproved: 'true',
    });
    let decisions = 0;
    const decide = async (name, path) => {
      // Keep the browser in the test app, with a different response for each decision.
      const marker = 'Resposta ' + ++decisions;
      await page.route('**/api/oauth/' + path, route =>
        route.fulfill({ status: 400, json: { error_description: marker } }), { times: 1 });
      const request = page.waitForRequest('**/api/oauth/' + path);
      await button(name).click();
      await page.getByText(marker, { exact: true }).waitFor();
      return (await request).postDataJSON();
    };
    await page.goto(consent('tasks'));
    await button('Permitir').waitFor();
    assert.equal(await notes.count(), 0);
    assert.equal((await decide('Permitir', 'approve')).notesApproved, false);

    await page.goto(consent('tasks notes'));
    assert.equal(await notes.isChecked(), false);
    await page.getByText(/desconecte o app em Assistentes de IA/).waitFor();
    await page.getByText(/O app poderá buscar/).click();
    assert.equal(await notes.isChecked(), false, 'Reading the explanation must not grant access');
    assert.equal((await decide('Permitir', 'approve')).notesApproved, false);
    await notes.press('Space');
    assert.equal((await decide('Permitir', 'approve')).notesApproved, true);
    assert.equal((await decide('Recusar', 'deny')).notesApproved, undefined);
    await page.evaluate(() => {
      history.pushState({}, '', location.href + '&state=another');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.locator('input[name=notesApproved]:not(:checked)').waitFor();

    const createdAt = '2026-06-01T10:00:00Z';
    const tokens = [{ id: 'old', name: 'Antiga', createdAt }];
    const submissions = [];
    let failRefresh = false;
    await page.route('**/api/mcp/status', route => {
      if (failRefresh) return route.abort();
      return route.fulfill({ json: { mcpUrl: origin + '/mcp', tokens, clients: [] } });
    });
    await page.route('**/api/mcp/tokens', route => {
      const body = route.request().postDataJSON();
      submissions.push(body);
      if (submissions.length === 2) return route.fulfill({ status: 400, json: {} });
      const id = String(submissions.length);
      tokens.push({ id, name: body.name, createdAt, scopes: body.notesApproved ? ['tasks', 'notes'] : ['tasks'] });
      failRefresh = submissions.length === 1;
      return route.fulfill({ status: 201, json: { id, token: 'test-key-' + id } });
    });
    await page.goto(origin + '/apps?app=ai');
    const keyName = page.getByRole('textbox', { name: 'Nome da chave' });
    await page.getByText('Antiga', { exact: true }).waitFor();
    assert.equal(await notes.isChecked(), false);
    await notes.press('Space');
    await keyName.fill('Primeira');
    await keyName.press('Enter');
    await page.getByRole('alert').filter({ hasText: /Chave criada/ }).waitFor();
    await page.locator('.ph-no-capture').getByText('test-key-1').waitFor();
    await page.getByText(/Copie esta chave antes de fechar ou criar outra/).waitFor();
    assert.equal(await notes.isChecked(), false);
    assert.deepEqual(submissions, [{ name: 'Primeira', notesApproved: true }]);

    await keyName.fill('Segunda');
    await button('Criar').click();
    await page.getByText('Não foi possível criar a chave.').waitFor();
    await page.getByText('Última chave criada · Primeira · Tarefas e notas').waitFor();
    assert.equal(await page.getByText('test-key-1').count(), 1);
    assert.ok(await button('Copiar chave').isEnabled());
    assert.deepEqual(submissions[1], { name: 'Segunda', notesApproved: false });
    await button('Criar').click();
    await page.getByText('test-key-3').waitFor();
    await page.getByText('Última chave criada · Segunda · Só tarefas').waitFor();
    assert.equal(await page.getByText('test-key-1').count(), 0);
    const row = name => page.getByRole('listitem').filter({ hasText: name });
    await row('Primeira').getByText(/Tarefas e notas/).waitFor();
    await row('Segunda').getByText(/Só tarefas/).waitFor();
    for (const [id, name] of [['old', 'Antiga'], ['3', 'Segunda']]) {
      await page.route('**/api/mcp/tokens/' + id, route => {
        tokens.splice(tokens.findIndex(item => item.id === id), 1);
        return route.fulfill({ json: { revoked: true } });
      });
      await row(name).getByRole('button', { name: 'Revogar' }).click();
      await row(name).waitFor({ state: 'detached' });
      assert.equal(await page.getByText('test-key-3').count(), id === 'old' ? 1 : 0);
    }
    assert.deepEqual(errors, []);
    console.log('check:interactions OK MCP consent and keys');
  } finally {
    await page.close();
  }
}
