# Funil do onboarding

A unidade é a conta Jarvi. Use o primeiro evento de cada marco no período. Só o backend emite os eventos do funil. Para excluir cópias de versões antigas do navegador, filtre cadastro, entrevista e assinatura por `source` igual a `backend` ou `whatsapp`. Para `task_created`, aceite todos os canais com `task_id`, inclusive `web`.

O navegador autenticado e o backend usam o ID estável da conta como `distinct_id`. A consulta agrupa por `user_id` do evento ou, em dados antigos, da pessoa. Na ausência desses dois campos, usa `person_id`. Perfis antigos sem vínculo podem continuar separados. A consulta não mescla perfis no PostHog nem usa o e-mail para unir contas.

| Marco | Evento | Leitura |
| --- | --- | --- |
| Cadastro | `user_registered` | Conta criada. E-mail pode estar pendente de verificação. |
| Início | `onboarding_started` | Entrada na entrevista autenticada. Reabrir pode gerar outro início. |
| Avanço | `onboarding_step_completed` | A pessoa continuou, inclusive se deixou a pergunta opcional em branco. |
| Pulo | `onboarding_step_skipped` | A pessoa escolheu Pular. `step` identifica a etapa. |
| Conclusão | `onboarding_completed` | O servidor confirmou a conclusão, inclusive com zero tarefas. |
| Teste com cartão | `trial_started` | O Stripe confirmou o cartão e os 7 dias começaram. Sai uma vez por conta, pelo webhook, com `plan`, `price`, `currency`, `trial_ends_at` e a campanha do cadastro. |
| Ativação | Primeiro `task_created` | Primeira tarefa persistida, no onboarding ou depois dele. |
| Assinatura paga | Primeiro `subscription_payment_succeeded` | Webhook de fatura de assinatura Stripe em modo real, valor pago positivo e conta vinculada. Renovações não aumentam o número de pessoas. |

**Entrevista desligada desde 01/01/2027.** O app web abre logo depois da conta e do cartão, sem perguntas (`SHOW_INTERVIEW` em `packages/web/src/lib/signupInterview.ts`). Nesse caminho não há `onboarding_started` nem eventos de etapa, e `onboarding_completed` traz `interview_hidden: true` com `skipped_steps` vazio. As tarefas escritas no site são criadas sem confirmação. Para medir o funil atual, use `user_registered`, `trial_started` e `task_created`.

**Avisos do teste com cartão.** Junto com `trial_started`, a API avisa o Slack ("Teste iniciado com cartão") e envia `StartTrial` à Meta e `trial_started` ao ChatGPT Ads, os dois só quando o checkout foi aberto num navegador. Uma falha num destino não impede os outros e fica no log como `[trial_started]`.

Em `onboarding_completed`, `skipped_steps` contém as escolhas finais em ordem. Se alguém voltar e responder, o clique anterior continua no histórico, mas sai da lista. No resgate pelo WhatsApp, a lista vazia indica que o resgate não pulou perguntas da entrevista. `has_created_tasks` informa se a conclusão inseriu tarefas novas. `task_count` pode incluir uma tarefa já existente. O último passo só é registrado por uma conclusão bem-sucedida.

**Abandono provável** significa que decorreram pelo menos 24 horas desde o primeiro início sem conclusão observada até agora. A janela é uma escolha de análise e pode ser ajustada. Se a pessoa voltar e concluir, sai desse grupo. Quem pulou uma etapa e saiu ainda pode abandonar. Quem só se cadastrou sem entrar na entrevista fica fora dos abandonos. Falhas de entrega de eventos podem afetar essa estimativa.

**Atribuição** usa `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `utm_id` e, quando disponível, `referring_domain`. Uma URL com UTMs ou `campaign_id` substitui o conjunto anterior no cookie. Um `ad_id` isolado preserva a campanha. Uma visita sem esses parâmetros mantém o conjunto. O cadastro salva a campanha em `users.signup_attribution_json` para as próximas etapas, inclusive em outro dispositivo. Na conclusão, a primeira campanha disponível tem prioridade na ordem lead, cadastro e visita atual. Uma campanha incompleta não recebe campos de outra visita. Com atribuição e entrevista vazia, o servidor vincula os dados de campanha à conta sem semear memória. Sem atribuição nem respostas, não cria lead. Os eventos de tarefa e pagamento herdam a segmentação pela pessoa na consulta.

**Reenvios de etapas** mantêm o mesmo `actionId`. O servidor aceita uma vez cada combinação de conta e ação. Voltar e clicar de novo gera uma nova ação. Clientes antigos sem esse campo continuam funcionando sem essa proteção.

**Reenvios da conclusão** usam a lista de IDs salva em `users.onboarding_task_ids_json` na mesma transação da conclusão. A lista vazia impede que uma tarefa criada depois reabra a conversa. Só contas antigas com a coluna nula usam a janela anterior de 120 segundos. Os dois campos são opcionais e a inicialização do banco cria as colunas ausentes.

## Consulta de referência para o PostHog

Use um período coberto pela nova instrumentação. A consulta considera cadastros dos últimos 30 dias até agora. O grupo que usou Pular e concluiu inclui quem voltou e respondeu. A consulta também usa a lista final de pulos caso uma requisição intermediária se perca. Cada conta entra no grupo uma única vez. Para segmentar pelo resultado final de uma pergunta, filtre `skipped_steps` na conclusão. A criação das tarefas pode chegar antes da conclusão, então a consulta aceita as duas ordens.

```sql
WITH per_person AS (
    SELECT coalesce(
            nullIf(toString(properties.user_id), ''),
            nullIf(toString(person.properties.user_id), ''),
            toString(person_id)
        ) AS account_key,
        min(CASE WHEN event = 'user_registered' THEN timestamp END) AS registered_at,
        min(CASE WHEN event = 'onboarding_started' THEN timestamp END) AS started_at,
        min(CASE WHEN event = 'onboarding_completed' THEN timestamp END) AS finished_at,
        min(CASE WHEN event = 'task_created' THEN timestamp END) AS activated_at,
        min(CASE WHEN event = 'subscription_payment_succeeded' THEN timestamp END) AS paid_at,
        max(CASE WHEN event = 'onboarding_step_skipped'
                   OR (event = 'onboarding_completed'
                       AND coalesce(toString(properties.skipped_steps), '') NOT IN ('', '[]', 'null'))
                 THEN 1 ELSE 0 END) AS used_skip,
        coalesce(
            max(CASE WHEN event = 'user_registered' THEN properties.utm_campaign END),
            max(CASE WHEN event = 'onboarding_completed' THEN properties.utm_campaign END),
            max(CASE WHEN event = 'onboarding_started' THEN properties.utm_campaign END),
            '(sem campanha)'
        ) AS campaign
    FROM events
    WHERE toUnixTimestamp(timestamp) >= toUnixTimestamp(now()) - 30 * 86400
      AND (
          (event IN ('user_registered', 'onboarding_started', 'onboarding_step_skipped',
                     'onboarding_completed', 'subscription_payment_succeeded')
           AND properties.source IN ('backend', 'whatsapp'))
          OR (event = 'task_created' AND properties.task_id IS NOT NULL)
      )
    GROUP BY account_key
)
SELECT campaign,
    count(*) AS cadastros,
    count(started_at) AS iniciaram,
    count(finished_at) AS concluiram,
    sum(CASE WHEN finished_at IS NOT NULL THEN used_skip ELSE 0 END) AS pularam_e_concluiram,
    sum(CASE WHEN finished_at IS NULL AND started_at IS NOT NULL
              AND toUnixTimestamp(started_at) + 86400 <= toUnixTimestamp(now())
             THEN 1 ELSE 0 END) AS abandonos_provaveis,
    count(activated_at) AS ativaram,
    sum(CASE WHEN finished_at IS NOT NULL AND activated_at IS NOT NULL
             THEN 1 ELSE 0 END) AS concluiram_e_ativaram,
    count(paid_at) AS pagaram,
    sum(CASE WHEN finished_at IS NOT NULL AND activated_at <= paid_at
             THEN 1 ELSE 0 END) AS pagaram_apos_ativacao
FROM per_person
WHERE registered_at IS NOT NULL
GROUP BY campaign
```

Para a taxa de ativação do cadastro, divida `ativaram` por `cadastros`. Para a ativação entre quem terminou a entrevista, divida `concluiram_e_ativaram` por `concluiram`. Compare coortes com o mesmo tempo de observação. A consulta não recompõe eventos que nunca foram coletados.
