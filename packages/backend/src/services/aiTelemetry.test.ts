import assert from 'node:assert/strict';
import { it } from 'node:test';
import type OpenAI from 'openai';
import type { AgentContext, ChannelProfile } from './agent/core/types';

it('uses the account ID for turns, tool spans and generations across email changes', async (t) => {
  delete process.env.POSTHOG_API_KEY;
  process.env.JARVI_EMIT_EXTERNAL_INTEGRATIONS = 'false';
  const analytics = await import('./posthogService');
  const capture = t.mock.method(analytics, 'captureServer', () => {});
  t.mock.method(analytics, 'getPostHogClient', () => ({}));
  const { recordAgentTurnUsage } = await import('./agent/core/telemetry');
  const { runAgent, __setOpenAIClientForTesting } = await import('./agent/core/runAgent');
  t.mock.method(await import('./agent/core/tools'), 'executeToolCall', async () => ({ success: true, data: {} }));
  const calls: Record<string, unknown>[] = [];
  const client = { chat: { completions: { create: async (params: Record<string, unknown>) => {
    calls.push(params);
    const message = calls.length === 1
      ? { role: 'assistant', tool_calls: [{ id: '1', type: 'function', function: {
          name: 'search_tasks', arguments: JSON.stringify({ query: 'local' }),
        } }] }
      : { role: 'assistant', content: 'OK' };
    return { choices: [{ message, finish_reason: calls.length === 1 ? 'tool_calls' : 'stop' }] };
  } } } };
  __setOpenAIClientForTesting(client as unknown as OpenAI);
  t.after(() => __setOpenAIClientForTesting(null));

  const ctx: AgentContext = {
    userId: 'account', email: 'first@example.invalid', preferredName: 'Ana', timezone: 'UTC',
    activeTasks: [], completedTaskCount: 0, categories: [], mode: 'general', memory: '',
  };
  const profile: ChannelProfile = {
    id: 'whatsapp', transport: 'single', outputFormat: 'plain', taskCreationTarget: 'tasks',
    toolsAvailable: ['search_tasks'], enableBriefing: false, enableMemoryReconciliation: false,
    enableDedup: false, enableAntiHallucinationRetry: false, supportsTaskMode: false,
  };
  const result = await runAgent(profile, ctx, 'Test', [{ role: 'user', content: 'local' }], {});
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.posthogDistinctId, ctx.userId);
    assert.equal((call.posthogProperties as Record<string, unknown>).user_id, ctx.userId);
  }
  for (const channel of ['whatsapp', 'web'] as const) {
    recordAgentTurnUsage({
      userId: ctx.userId, email: channel === 'web' ? 'changed@example.invalid' : ctx.email!,
      channel, model: 'mock', subscriptionStatus: 'trialing', usage: result.usage, retried: false,
    });
  }
  assert.deepEqual(capture.mock.calls.map(({ arguments: [id, event] }) => [id, event]), [
    ['account', '$ai_span'], ['account', 'ai_turn_completed'], ['account', 'ai_turn_completed'],
  ]);
  assert.equal(capture.mock.calls[2].arguments[3], 'changed@example.invalid');
});
