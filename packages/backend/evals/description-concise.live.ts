/**
 * Live check — the descriptions the chat writes are balanced: direct and
 * quick to read, without turning into a telegram or losing context and
 * detail, with the real agent model.
 *
 * Four turns through the same `streamChat` the web calls:
 *   1. general chat, a long message with several facts → a new task whose
 *      description is a few short, whole sentences with every fact;
 *   2. general chat, a trivial request → no description that only repeats
 *      the title;
 *   3. a task's own chat, empty description, a long rambling update → short
 *      sentences with every fact;
 *   4. a task's own chat, a description that already has content → nothing
 *      old is lost and what is added is one direct, readable line.
 *
 * Each description is held between two limits: not wordy (total words, the
 * longest line) and not telegraphic (words per line on average, total words).
 *
 * The wording varies from run to run, so it asserts what must hold whatever
 * the model writes and prints each description with its numbers (words,
 * longest line) to eyeball and to compare before/after a prompt change.
 *
 * Run (needs a valid OPENAI_API_KEY in packages/backend/.env; ~10 model calls):
 *   npm run eval:description-concise:live     (from packages/backend)
 *
 * PostHog is switched off for this run.
 */

import 'dotenv/config';

import { makeTask, seedTasksForEval, setupEvalDatabase } from './helpers';
import type { ChatMessage } from '../src/services/agent/core/types';

process.env.POSTHOG_API_KEY = '';
process.env.AGENT_RELIABLE_EXECUTION = process.env.AGENT_RELIABLE_EXECUTION || 'on';

/** A line the model writes is read at a glance... */
const MAX_WORDS_PER_LINE = 26;
/** ...and is a sentence, not loose words: the average over a description. */
const MIN_AVERAGE_WORDS_PER_LINE = 7;

let failures = 0;
function check(condition: unknown, message: string): void {
  if (condition) {
    console.log(`  ✓ ${message}`);
    return;
  }
  failures += 1;
  console.error(`  ✗ ${message}`);
}

const wordsOf = (text: string): string[] => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));

/** The lines of a description that carry text (no headings, no blank lines). */
function contentLines(markdown: string): string[] {
  return markdown
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function measure(markdown: string): { words: number; lines: number; average: number; longest: number; headings: number } {
  const lines = contentLines(markdown);
  const words = wordsOf(markdown.replace(/^#+ .*$/gm, '')).length;
  return {
    words,
    lines: lines.length,
    average: lines.length ? Math.round((words / lines.length) * 10) / 10 : 0,
    longest: lines.reduce((max, line) => Math.max(max, wordsOf(line).length), 0),
    headings: (markdown.match(/^#+ /gm) ?? []).length,
  };
}

const EXISTING_MD = [
  '## Contexto',
  'Sua máquina LG lava e seca parou no meio do ciclo e mostra o código de erro OE no display.',
  'Ela foi comprada em 03/2024 e a garantia de fábrica já acabou.',
  '',
  '## Atualizações',
  '- Em 12/10/2026, você tentou limpar o filtro de drenagem e o erro continuou.',
  '',
  '## Próximos passos',
  '- [ ] Ligar para a assistência técnica da LG.',
].join('\n');

async function main(): Promise<void> {
  await setupEvalDatabase();
  const { streamChat } = await import('../src/services/agent');
  const { markdownToTiptapDoc } = await import('../src/utils/markdownToTiptapDoc');
  const { tiptapDocToMarkdown } = await import('../src/utils/tiptapDoc');
  const { getDatabase } = await import('../src/database');

  const run = async (mode: 'task' | 'general', taskId: string | undefined, userText: string): Promise<string> => {
    console.log(`> ${userText}`);
    const history: ChatMessage[] = [{ role: 'user', content: userText }];
    let reply = '';
    const errors: string[] = [];
    await streamChat('eval-user', 'Doug', history, mode, taskId, (event) => {
      if (event.type === 'text') reply += event.content;
      if (event.type === 'error') errors.push(event.message);
    });
    console.log(`< ${reply.trim() || '(sem texto)'}`);
    check(errors.length === 0, `sem erro no chat${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    return reply;
  };

  const descriptionOf = async (where: string, params: unknown[]): Promise<{ title: string; markdown: string } | null> => {
    const row = await getDatabase().get<{ title: string; description: string | null }>(
      `SELECT title, description FROM tasks WHERE user_id = 'eval-user' AND ${where}`,
      params,
    );
    return row ? { title: row.title, markdown: tiptapDocToMarkdown(row.description) } : null;
  };

  /** Neither wordy nor telegraphic. */
  const checkBalance = (numbers: ReturnType<typeof measure>, minWords: number, maxWords: number): void => {
    check(numbers.words <= maxWords, `não é verbosa: até ${maxWords} palavras (tem ${numbers.words})`);
    check(numbers.words >= minWords, `não é seca demais: pelo menos ${minWords} palavras (tem ${numbers.words})`);
    check(numbers.longest <= MAX_WORDS_PER_LINE, `nenhuma linha passa de ${MAX_WORDS_PER_LINE} palavras (maior: ${numbers.longest})`);
    check(
      numbers.average >= MIN_AVERAGE_WORDS_PER_LINE,
      `linhas são frases, não palavras soltas: média de ${MIN_AVERAGE_WORDS_PER_LINE}+ palavras (média: ${numbers.average})`,
    );
  };

  const report = (label: string, markdown: string): ReturnType<typeof measure> => {
    const numbers = measure(markdown);
    console.log(`\n${markdown || '(sem descrição)'}\n`);
    console.log(
      `  [${label}] ${numbers.words} palavras, ${numbers.lines} linhas, média ${numbers.average} por linha, maior linha ${numbers.longest} palavras, ${numbers.headings} títulos`,
    );
    return numbers;
  };

  // 1 ── general chat, a long message with several facts
  console.log('── 1. Tarefa nova com bastante contexto');
  await run(
    'general',
    undefined,
    'preciso levar o carro na revisão dos 30 mil km na concessionária Honda da Av. Brasil. falei com o Marcos do atendimento e ele disse que custa R$ 1.250 e leva o dia todo, tem que levar o manual e a chave reserva, e se eu agendar pelo app tem 10% de desconto. to meio preocupado pq o carro ta fazendo um barulho estranho no freio tbm, quero pedir pra eles olharem',
  );
  const car = await descriptionOf(`lower(title) LIKE '%revis%'`, []);
  check(car, 'a tarefa da revisão foi criada');
  if (car) {
    const numbers = report('revisão', car.markdown);
    const everything = `${car.title}\n${car.markdown}`;
    for (const fact of ['Honda', 'Marcos', '1.250', 'manual', 'chave reserva', '10%', 'freio']) {
      check(everything.toLowerCase().includes(fact.toLowerCase()), `continua na tarefa: ${fact}`);
    }
    checkBalance(numbers, 45, 80);
    check(numbers.headings <= 2, `no máximo 2 títulos de seção (tem ${numbers.headings})`);
    check(!/preocupad/i.test(car.markdown), 'não registra o sentimento, só o fato (barulho no freio)');
    check(!/informou que|mencionou que|disse que você/i.test(car.markdown), 'sem rodeio de narração ("informou que")');
  }

  // 2 ── general chat, a trivial request
  console.log('\n── 2. Pedido trivial');
  await run('general', undefined, 'preciso comprar pão');
  const bread = await descriptionOf(`lower(title) LIKE '%pão%'`, []);
  check(bread, 'a tarefa do pão foi criada');
  if (bread) {
    const numbers = report('pão', bread.markdown);
    check(numbers.words <= 6, `sem descrição que só repete o título (tem ${numbers.words} palavras)`);
  }

  // 3 ── a task's own chat, empty description, a long rambling update
  console.log('\n── 3. Atualização longa numa tarefa sem descrição');
  const passport = makeTask({ title: 'Renovar passaporte', category: 'Pessoal' });
  await seedTasksForEval([passport]);
  await run(
    'task',
    passport.id,
    'então, eu já paguei a taxa de R$ 257,25 ontem pelo site da PF, o protocolo é 1.2026.0004587 e o atendimento ficou agendado no posto do Shopping Eldorado. a moça do telefone falou que tem que levar RG, o passaporte antigo e o comprovante de pagamento impresso. eu tava achando que ia ser muito mais complicado, ainda bem que deu certo',
  );
  const passportNow = await descriptionOf('id = ?', [passport.id]);
  if (passportNow) {
    const numbers = report('passaporte', passportNow.markdown);
    for (const fact of ['257,25', '1.2026.0004587', 'Eldorado', 'RG', 'passaporte antigo', 'comprovante']) {
      check(passportNow.markdown.toLowerCase().includes(fact.toLowerCase()), `continua na descrição: ${fact}`);
    }
    checkBalance(numbers, 40, 80);
    check(!/complicad|ainda bem/i.test(passportNow.markdown), 'não registra o comentário pessoal');
    check(!/você informou|não (foi|foram) informad/i.test(passportNow.markdown), 'sem rodeio de narração nem "não informado"');
  }

  // 4 ── a task's own chat, a description that already has content
  console.log('\n── 4. Atualização numa tarefa que já tem descrição');
  const washer = makeTask({
    title: 'Ver conserto máquina LG lava e seca',
    category: 'Casa',
    description: JSON.stringify(markdownToTiptapDoc(EXISTING_MD)),
  });
  await seedTasksForEval([washer]);
  const before = measure(EXISTING_MD);
  await run(
    'task',
    washer.id,
    'EU entrei em contato hoje com a LG assitencia tecnica e eles me dissearm q em 2 dias uteis uma autoraizada vai entrar em contato cmg pra uma visita, o protocolo é 88231',
  );
  const washerNow = await descriptionOf('id = ?', [washer.id]);
  if (washerNow) {
    const numbers = report('máquina', washerNow.markdown);
    for (const fact of ['erro OE', '03/2024', '12/10/2026', 'filtro de drenagem']) {
      check(washerNow.markdown.includes(fact), `o que já estava continua: ${fact}`);
    }
    check(/2 dias úteis/i.test(washerNow.markdown) && washerNow.markdown.includes('88231'), 'a novidade entrou (2 dias úteis, protocolo 88231)');
    const added = numbers.words - before.words;
    check(added <= 45, `a atualização não é verbosa: até 45 palavras a mais (acrescentou ${added})`);
    check(added >= 15, `a atualização não é seca demais: pelo menos 15 palavras a mais (acrescentou ${added})`);
    const oldLines = new Set(contentLines(EXISTING_MD));
    const newLongest = contentLines(washerNow.markdown)
      .filter((line) => !oldLines.has(line))
      .reduce((max, line) => Math.max(max, wordsOf(line).length), 0);
    check(newLongest <= MAX_WORDS_PER_LINE, `nenhuma linha nova passa de ${MAX_WORDS_PER_LINE} palavras (maior: ${newLongest})`);
  }

  console.log(failures === 0 ? '\nTudo certo.' : `\n${failures} verificação(ões) falharam.`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
