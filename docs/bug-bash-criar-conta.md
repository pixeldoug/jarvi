<script setup>
import BugBashTracker from './bug-bash/BugBashTracker.vue'
</script>

# Bug bash — Criar conta

Checklist para testar o fluxo de criar conta e onboarding web (`/criar-conta`). Feito contra o código atual (incluindo o complete idempotente e a recuperação do chat no reload).

Em cada item, marque **passed**, **partially passed** ou **failed**. Failed e partially passed abrem um campo de comentário. O progresso fica neste navegador.

**Fora de escopo:** login de quem já terminou o onboarding, settings, billing, WhatsApp no app depois de logado.

**Ambiente:** app web + API. Use um número/e-mail que ninguém mais esteja usando.

**Como reportar:** título curto + passos + esperado vs atual + print/vídeo + device + se era conta nova ou existente.

```
Título: [fluxo] o que quebrou
Passos:
1.
2.
Esperado:
Atual:
Conta: nova WhatsApp / nova Google / existente
Device: desktop / iPhone / Android
Anexo: print ou vídeo
```

Severidade: **P0** não cria conta / não entra / dados de outra pessoa · **P1** onboarding incompleto, tarefas duplicadas ou chat errado · **P2** validação/copy/layout · **P3** polish.

---

## Mapa do fluxo

Três formas de nascer conta, todas em `/criar-conta`:

> Desde 01/01/2027 a entrevista está desligada no app web (`SHOW_INTERVIEW`): depois da conta e do cartão, o app abre direto. Os passos da entrevista abaixo valem quando ela voltar.

1. **Email (caminho principal)** — email + senha → código de 6 dígitos em `/verify-pending` → entrevista → “Preparando…” → home com chat e tarefas.  
   O formulário não pede nome: a conta nasce com o nome provisório e a primeira pergunta da entrevista pede o nome.
2. **Google** — “Criar com Google” (ou “Entrar com Google” em `/login`)  
   Conta nova cai direto na entrevista.
3. **WhatsApp** — link “Criar conta com WhatsApp” abaixo do formulário de email  
   Número → OTP → entrevista. O link “Criar conta com email” volta ao formulário.

Login: `/login` é email + senha (e Google); `/login/whatsapp` é o login por WhatsApp. `/login/email` é o endereço antigo e redireciona para `/login`.

Quem está logado **sem** onboarding concluído é mandado para `/criar-conta`.  
Quem **já concluiu** e ainda tem o seed do chat (ou já consumiu nesta sessão) e abre `/criar-conta` vai para a home.

**Entrevista**

Após a autenticação, as cinco etapas oferecem **Pular** abaixo da ação principal. Pular descarta a resposta da etapa atual e mantém as anteriores. Na web, a entrevista avança sem botão de voltar.

| Etapa | Ao usar a ação principal | Ao pular |
| --- | --- | --- |
| Nome | Informe um nome diferente de “Você”. | Preserva o nome da conta. |
| Hábitos | Escolha ao menos uma opção. “Outros” exige texto. | Ignora a seleção e o texto de “Outros”. |
| Dores | Escolha ao menos uma opção. “Outros” exige texto. | Ignora a seleção e o texto de “Outros”. |
| Jarvi ideal | Aceita uma resposta em branco. | Descarta o texto digitado. |
| Primeiras tarefas | “Criar minhas tarefas” inclui a linha atual mesmo sem Enter. É preciso ao menos um título. | Conclui sem criar tarefas. |

Enter abre uma nova linha. Teste também “Precisa de ideias?” e títulos repetidos. O limite da API é de 16 tarefas. Com tarefas, a home abre o chat com as boas-vindas e a seção **Sem data**. Sem tarefas, a home abre sem o chat de onboarding. Pular tudo não deve criar um perfil de memória nem alterar o nome.

---

## Tracker

<ClientOnly>
  <BugBashTracker id="criar-conta" />
</ClientOnly>
