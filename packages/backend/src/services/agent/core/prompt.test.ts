import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Locale } from './locale';
import { buildSystemPrompt, buildTaskFocusedPrompt, buildWebExtras, buildWhatsappExtras } from './prompt';
import { getToolDefinition } from './tools';
import type { AgentContext, ChannelProfile, TaskRow } from './types';

/**
 * The chat writes direct task descriptions (short, whole sentences with the
 * facts and their context: neither a report nor a telegram) and never loses
 * what a description already says. Both are
 * prompt rules: these tests keep them in every prompt and tool text that
 * makes the model write a description.
 */

const LOCALES: Locale[] = ['pt-BR', 'en-US'];
const BREVITY = { 'pt-BR': 'DESCRIÇÃO DIRETA (OBRIGATÓRIO)', 'en-US': 'DIRECT DESCRIPTION (REQUIRED)' };

function profile(id: 'web' | 'whatsapp', reliableExecution: boolean): ChannelProfile {
  return {
    id,
    taskCreationTarget: 'tasks',
    toolsAvailable: ['create_task', 'update_task'],
    outputFormat: id === 'web' ? 'markdown' : 'plain',
    transport: id === 'web' ? 'stream' : 'single',
    enableBriefing: id === 'whatsapp',
    enableMemoryReconciliation: false,
    enableDedup: false,
    enableAntiHallucinationRetry: false,
    supportsTaskMode: id === 'web',
    systemPromptExtras: id === 'web' ? buildWebExtras : buildWhatsappExtras,
    reliableExecution,
  };
}

const TASK: TaskRow = {
  id: 'task-1',
  user_id: 'user-1',
  title: 'Renovar passaporte',
  completed: false,
  priority: null,
  category: null,
  description: null,
  due_date: null,
  time: null,
  created_at: '2026-12-15T12:00:00.000Z',
};

function context(locale: Locale, focusedTask?: TaskRow): AgentContext {
  return {
    userId: 'user-1',
    locale,
    preferredName: 'Doug',
    timezone: 'America/Sao_Paulo',
    memory: '',
    activeTasks: focusedTask ? [focusedTask] : [],
    completedTaskCount: 0,
    categories: [],
    mode: focusedTask ? 'task' : 'general',
    focusedTask,
  };
}

function paramText(tool: 'create_task' | 'update_task', locale: Locale): string {
  const definition = getToolDefinition(tool, profile('web', true), locale);
  const parameters = (definition?.type === 'function' ? definition.function.parameters : undefined) as
    | { properties?: Record<string, { description?: string }> }
    | undefined;
  return parameters?.properties?.description?.description ?? '';
}

describe('task descriptions written by the chat', () => {
  for (const locale of LOCALES) {
    for (const channel of ['web', 'whatsapp'] as const) {
      for (const reliable of [true, false]) {
        it(`asks for a direct description: ${channel}, ${locale}, reliable=${reliable}`, () => {
          const prompt = buildSystemPrompt(context(locale), profile(channel, reliable));
          assert.equal(prompt.split(BREVITY[locale]).length - 1, 1, 'the rule appears once');
        });
      }
    }

    it(`asks for a direct description in a task's own chat: ${locale}`, () => {
      const prompt = buildTaskFocusedPrompt(TASK, context(locale, TASK), profile('web', true));
      assert.equal(prompt.split(BREVITY[locale]).length - 1, 1, 'the rule appears once');
    });

    it(`no longer asks for a long structured description: ${locale}`, () => {
      const general = buildSystemPrompt(context(locale), profile('web', true));
      const focused = buildTaskFocusedPrompt(TASK, context(locale, TASK), profile('web', true));
      for (const prompt of [general, focused]) {
        assert.doesNotMatch(prompt, /DESCRIÇÃO ESTRUTURADA|STRUCTURED DESCRIPTION/);
        assert.doesNotMatch(prompt, /TODO o detalhe|ALL the detail/);
      }
    });

    it(`asks for whole sentences with context, not a telegram: ${locale}`, () => {
      const general = buildSystemPrompt(context(locale), profile('web', true));
      const focused = buildTaskFocusedPrompt(TASK, context(locale, TASK), profile('web', true));
      for (const prompt of [general, focused]) {
        assert.match(prompt, locale === 'pt-BR' ? /FRASES CURTAS E COMPLETAS/ : /SHORT, WHOLE SENTENCES/);
        assert.match(prompt, locale === 'pt-BR' ? /O ESSENCIAL, COM CONTEXTO/ : /THE ESSENTIALS, WITH CONTEXT/);
        assert.match(prompt, locale === 'pt-BR' ? /nem telegrama/ : /not a telegram/);
        assert.match(prompt, locale === 'pt-BR' ? /ficam em algarismos/ : /stay in digits/);
        assert.doesNotMatch(prompt, /telegráfico|telegraphic|ENXUTA|LEAN DESCRIPTION/);
      }
    });

    it(`says it in the tool fields too: ${locale}`, () => {
      const oneIdea = locale === 'pt-BR' ? /uma ideia por tópico, 8 a 20 palavras/ : /one idea per bullet, 8 to 20 words/;
      assert.match(paramText('create_task', locale), oneIdea);
      assert.match(paramText('update_task', locale), oneIdea);
    });
  }

  it('still keeps what a description already says (pt-BR)', () => {
    const general = buildSystemPrompt(context('pt-BR'), profile('web', true));
    const focused = buildTaskFocusedPrompt(TASK, context('pt-BR', TASK), profile('web', true));
    for (const prompt of [general, focused]) {
      assert.match(prompt, /A DESCRIÇÃO É A MEMÓRIA DA TAREFA — ELA SÓ CRESCE/);
      // The rule is about the new text only, and says so before the history rule.
      assert.ok(prompt.indexOf(BREVITY['pt-BR']) < prompt.indexOf('A DESCRIÇÃO É A MEMÓRIA DA TAREFA'));
      assert.match(prompt, /Escrever direto NÃO autoriza mexer no que já está salvo/);
    }
    assert.match(paramText('update_task', 'pt-BR'), /copiadas exatamente como estão/);
  });
});

/**
 * "quais são minhas tarefas?" gets the list, not a scope question back
 * ("Quer ver as de hoje, da semana, ou todas?"). The behavior is the model's,
 * so these tests pin the prompt and tool texts that steer it.
 */
describe('listing tasks without a period', () => {
  // The old rule told the model to ask this instead of listing.
  const ASK_SCOPE = {
    'pt-BR': /Faça UMA pergunta curta para clarificar/,
    'en-US': /Ask ONE short clarifying question/,
  };
  // The example question may only appear as what not to send.
  const SCOPE_QUESTION = {
    'pt-BR': /"Quer ver as de hoje, da semana, ou todas\?"/g,
    'en-US': /"Want to see today's, this week's, or all of them\?"/g,
  };
  const FORBIDDEN_SCOPE_QUESTION = {
    'pt-BR': /PROIBIDO devolver uma pergunta de escopo \("Quer ver as de hoje, da semana, ou todas\?"\) no lugar da lista/,
    'en-US': /NEVER send back a scope question \("Want to see today's, this week's, or all of them\?"\) instead of the list/,
  };
  const ANSWER_WITH_LIST = {
    'pt-BR': 'LISTAGEM SEM ESCOPO DEFINIDO (RESPONDA COM A LISTA)',
    'en-US': 'LISTING WITHOUT A CLEAR SCOPE (ANSWER WITH THE LIST)',
  };
  // Tomorrow's section is otherwise reserved for an explicit "amanhã": the
  // live eval left tomorrow's task out until the listing named it.
  const LISTING_INCLUDES_TOMORROW = {
    'pt-BR': /depois TAREFAS DE AMANHÃ e PRÓXIMAS TAREFAS[^']*inclua as de amanhã/,
    'en-US': /then TOMORROW'S TASKS and UPCOMING[^']*include tomorrow's/,
  };
  const TOMORROW_HEADER_POINTS_TO_LISTING = {
    'pt-BR': /TAREFAS DE AMANHÃ \(use SOMENTE quando o usuário pedir explicitamente amanhã, ou numa listagem sem período/,
    'en-US': /TOMORROW'S TASKS \(use ONLY when the user explicitly asks about tomorrow, or in a listing without a period/,
  };

  for (const locale of LOCALES) {
    for (const channel of ['web', 'whatsapp'] as const) {
      for (const reliable of [true, false]) {
        it(`answers with the list: ${channel}, ${locale}, reliable=${reliable}`, () => {
          const prompt = buildSystemPrompt(context(locale), profile(channel, reliable));
          assert.equal(prompt.split(ANSWER_WITH_LIST[locale]).length - 1, 1, 'the rule appears once');
          assert.doesNotMatch(prompt, ASK_SCOPE[locale]);
          assert.match(prompt, FORBIDDEN_SCOPE_QUESTION[locale]);
          assert.equal((prompt.match(SCOPE_QUESTION[locale]) ?? []).length, 1, 'only as the forbidden example');
          assert.doesNotMatch(prompt, /hoje\/semana\/todas|today\/this week\/all/);
          assert.match(prompt, LISTING_INCLUDES_TOMORROW[locale]);
          assert.match(prompt, TOMORROW_HEADER_POINTS_TO_LISTING[locale]);
        });
      }
    }

    it(`offer_choices does not suggest scope chips: ${locale}`, () => {
      for (const reliable of [true, false]) {
        const definition = getToolDefinition('offer_choices', profile('web', reliable), locale);
        const text = definition?.type === 'function' ? definition.function.description ?? '' : '';
        assert.ok(text.length > 0, 'offer_choices exists');
        assert.doesNotMatch(text, /hoje\/semana\/todas|today\/this week\/all/);
      }
    });
  }
});
