import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { it } from 'node:test';
import { gunzipSync } from 'node:zlib';
import type { AgentContext, ChannelProfile } from './agent/core/types';
import { keepWordsOutOfAiEvents } from './aiEventPrivacy';

// The real OpenAI and PostHog libraries run here, pointed at a local server:
// what it receives is what would leave for PostHog.
const SECRET = 'segredo-abacaxi';

type Sent = { event: string; distinct_id: string; properties: Record<string, unknown> };

it('sends PostHog the cost and speed of AI calls, never what people write or get back', async (t) => {
  const sent: Sent[] = [];
  const asked: string[] = [];
  const raw: string[] = [];
  const usage = { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 };
  const reply = (message: Record<string, unknown>, finish_reason = 'stop') => ({
    id: 'chatcmpl-1', object: 'chat.completion', created: 1, model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason }], usage,
  });
  const toolCall = { id: 'call_1', type: 'function', function: { name: 'search_tasks', arguments: JSON.stringify({ query: SECRET }) } };

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const buffer = Buffer.concat(chunks);
    const body = (req.headers['content-encoding'] === 'gzip' || req.url?.includes('gzip') ? gunzipSync(buffer) : buffer).toString();
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (!req.url?.startsWith('/v1/')) {
      raw.push(body);
      const parsed = JSON.parse(body);
      sent.push(...(parsed.batch ?? [parsed]));
      return json(200, { status: 1 });
    }
    asked.push(body);
    if (req.url.includes('transcriptions')) return json(200, { text: `fala ${SECRET}`, usage: { type: 'duration', seconds: 3 } });
    if (body.includes('provoca-erro')) {
      return json(400, { error: { message: `Invalid message: ${SECRET}`, type: 'invalid_request_error', code: 'invalid_value', param: SECRET } });
    }
    const request = JSON.parse(body);
    const calledTool = request.messages.some((message: { role: string }) => message.role === 'tool');
    if (request.stream) {
      const delta = calledTool ? { content: `achei ${SECRET}` } : { tool_calls: [{ index: 0, ...toolCall }] };
      const base = { id: 'chatcmpl-2', object: 'chat.completion.chunk', created: 1, model: 'mock-model' };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const chunk of [
        { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: calledTool ? 'stop' : 'tool_calls' }] },
        { ...base, choices: [], usage },
      ]) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      return res.end('data: [DONE]\n\n');
    }
    if (request.tools && !calledTool) return json(200, reply({ content: null, tool_calls: [toolCall] }, 'tool_calls'));
    return json(200, reply({ content: JSON.stringify({ text: `resposta ${SECRET}` }) }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  Object.assign(process.env, {
    POSTHOG_API_KEY: 'phc_test', POSTHOG_HOST: origin,
    OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `${origin}/v1`,
    JARVI_EMIT_EXTERNAL_INTEGRATIONS: 'true',
  });
  const { captureServer, shutdownPostHog } = await import('./posthogService');
  const { createTextRewriteCompletion, transcribeAudio } = await import('./openaiService');
  const { runAgent } = await import('./agent/core/runAgent');
  const { extractMemoryPostResponse } = await import('./agent/core/memory');
  t.mock.method(await import('./agent/core/tools'), 'executeToolCall', async () => ({
    success: true, message: SECRET, data: [{ id: 'task', title: SECRET, description: SECRET }],
  }));

  const telemetry = { userId: 'account', email: 'person@example.invalid' };
  await createTextRewriteCompletion({ system: 'Reescreva', user: SECRET }, telemetry, { action: 'improve', input_chars: 15 });
  await transcribeAudio(Buffer.from('audio'), 'audio/webm', { telemetry, prompt: SECRET });
  await assert.rejects(createTextRewriteCompletion({ system: 'provoca-erro', user: SECRET }, telemetry));
  // The memory is only written to the database when the model finds something new; the call is what matters here.
  await extractMemoryPostResponse('account', SECRET, SECRET, 'pt-BR').catch(() => {});

  const ctx: AgentContext = {
    userId: 'account', email: telemetry.email, preferredName: SECRET, timezone: 'UTC',
    activeTasks: [], completedTaskCount: 0, categories: [], mode: 'general', memory: SECRET,
  };
  for (const transport of ['single', 'stream'] as const) {
    const profile = {
      id: transport === 'single' ? 'whatsapp' : 'web', transport, outputFormat: 'plain', taskCreationTarget: 'tasks',
      toolsAvailable: ['search_tasks'], enableBriefing: false, enableMemoryReconciliation: false,
      enableDedup: false, enableAntiHallucinationRetry: false, supportsTaskMode: false,
    } as ChannelProfile;
    await runAgent(profile, ctx, `Sobre a pessoa: ${SECRET}`, [{ role: 'user', content: SECRET }], {});
  }
  captureServer('account', 'task_created', { source: 'web', task_id: 'task' });
  await shutdownPostHog();

  assert.ok(asked.filter((body) => body.includes(SECRET)).length >= 8, 'OpenAI still gets what it needs to answer');
  assert.ok(!raw.join('\n').includes(SECRET), 'no words of the person in anything sent to PostHog');

  const generations = sent.filter(({ event }) => event === '$ai_generation');
  assert.equal(generations.length, 8);
  for (const { distinct_id, properties } of generations) {
    assert.equal(distinct_id, 'account');
    assert.equal(properties.user_id, 'account');
    assert.ok(properties.$ai_model && properties.$ai_trace_id);
    assert.equal(typeof properties.$ai_latency, 'number');
  }
  const chats = generations.filter(({ properties }) => properties.$ai_http_status === 200 && properties.span !== 'note_transcription');
  assert.equal(chats.length, 6);
  for (const { properties } of chats) {
    assert.deepEqual([properties.$ai_input_tokens, properties.$ai_output_tokens], [12, 5]);
  }
  const failed = generations.find(({ properties }) => properties.$ai_is_error)!;
  assert.equal(failed.properties.$ai_http_status, 400);
  assert.deepEqual(JSON.parse(failed.properties.$ai_error as string), {
    name: 'Error', status: 400, code: 'invalid_value', type: 'invalid_request_error',
  });
  const spans = sent.filter(({ event }) => event === '$ai_span');
  assert.deepEqual(spans.map(({ properties }) => [properties.$ai_span_name, properties.$ai_is_error]), [
    ['search_tasks', false], ['search_tasks', false],
  ]);
  // Product events are not AI events: they pass untouched.
  const created = sent.find(({ event }) => event === 'task_created')!;
  assert.deepEqual([created.properties.source, created.properties.task_id], ['web', 'task']);
});

it('leaves out of AI events any field that is not on the list', () => {
  const event = {
    distinctId: 'account',
    event: '$ai_generation',
    properties: {
      $ai_model: 'mock-model', $ai_latency: 1.5, $ai_input_tokens: 12,
      $ai_new_field: SECRET, notes: [SECRET], details: { text: SECRET },
      // A field on the list still has to be a plain value.
      channel: { text: SECRET },
      $ai_model_parameters: { temperature: 0.2, stream: true, new_parameter: SECRET, language: [SECRET] },
      $ai_error: { status: 400, code: SECRET + ' with spaces', message: SECRET, new_detail: SECRET },
    },
  };
  assert.deepEqual(keepWordsOutOfAiEvents(event), {
    distinctId: 'account',
    event: '$ai_generation',
    properties: {
      $ai_model: 'mock-model', $ai_latency: 1.5, $ai_input_tokens: 12,
      $ai_model_parameters: { temperature: 0.2, stream: true },
      $ai_error: JSON.stringify({ status: 400 }),
    },
  });
});
