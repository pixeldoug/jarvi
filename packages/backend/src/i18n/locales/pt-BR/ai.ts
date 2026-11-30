/**
 * Other AI features: notes summary, text rewrite, Gmail analysis, voice,
 * chat attachments, web search. pt-BR is the source.
 *
 * Only short, user-visible (or model-visible and possibly repeated to the
 * user) strings live here. The long system prompts stay next to their code,
 * one version per locale, so the pt-BR prompt stays byte-identical (prompt
 * caching) and each language reads naturally.
 */
const ai = {
  onboarding: {
    /** First assistant message after the web onboarding created the tasks. */
    readyAck: 'Tudo pronto, criei suas primeiras tarefas.',
  },
  image: {
    /** Fallback when the vision model returned nothing. */
    unidentified: 'Imagem recebida (conteúdo não identificado).',
  },
  notes: {
    /** Fallback note title written into a task description. */
    untitled: 'Nova nota',
    /** Description of a task created from a note's next step. */
    taskDescription: 'Criada a partir da nota “{{title}}”.',
    /** Heading the server adds when the summary has no next-steps section. */
    nextStepsHeading: 'Próximos passos',
  },
  attachments: {
    fallbackName: 'arquivo',
    unknownMimeType: 'tipo desconhecido',
    tooLarge: '[Arquivo "{{name}}" ignorado: excede o tamanho máximo permitido]',
    image: '[Imagem recebida — "{{name}}"]: {{description}}',
    pdfNoText: '[Documento PDF "{{name}}" recebido, mas não foi possível extrair texto]',
    pdf: '[Documento PDF — "{{name}}"]: {{text}}',
    audio: '[Áudio transcrito — "{{name}}"]: {{text}}',
    document: '[Documento — "{{name}}"]: {{text}}',
    unsupported: '[Arquivo "{{name}}" ({{mimeType}}) recebido — conteúdo não processável automaticamente]',
    failed: '[Arquivo "{{name}}" recebido, mas houve um erro ao processá-lo]',
  },
  webSearch: {
    queryRequired: 'query é obrigatório',
    noResults: 'A busca não retornou resultados.',
    noSummary: 'A busca encontrou fontes, mas nenhum resumo utilizável.',
  },
  /** Placeholders for non-text nodes when a note is turned into Markdown for the model. */
  docPlaceholders: {
    image: '[imagem]',
    attachment: '[anexo]',
  },
};

export default ai;
