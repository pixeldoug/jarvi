# Jarvi mobile

App iOS/Android da Jarvi (Expo SDK 58, React Native 0.88, Expo Router). Mesmo backend e mesmo produto da web: tarefas, calendário, chat com a Jarvi e cadastro.

**Não é um workspace do npm.** O app usa React 19 e a web ainda está no 18; com hoisting as duas versões se misturariam. Por isso `packages/mobile` tem `package-lock.json` próprio e é instalado à parte:

```bash
cd packages/mobile && npm install
```

## Rodar no simulador

1. Backend local: `npm run dev:backend` na raiz (porta 3001).
2. `cp .env.example .env.local` (aponta para `http://localhost:3001`).
3. `npm start` e `i` para abrir no simulador iOS (Expo Go).

Fora de produção o backend devolve o código do WhatsApp na resposta e o app mostra "Código de teste: …". Nenhuma mensagem é enviada.

O Expo Go não tem o módulo nativo do Google Sign-In, então o botão "Continuar com Google" só aparece em build de desenvolvimento ou de loja.

## Qualidade

```bash
npm run check   # typecheck + lint (0 warnings) + testes
npm run doctor  # expo-doctor
```

O CI (`.github/workflows/mobile.yml`) roda os mesmos passos em todo PR que toca `packages/mobile`.

## Onde fica cada coisa

| Pasta | O quê |
|-------|-------|
| `src/app` | Rotas (Expo Router). `(auth)` login, `onboarding`, `(app)` logado: `(tabs)` tem Tarefas, Notas e Apps (sem barra de abas; a troca é pelo menu lateral ☰), o resto são telas empilhadas (chat, busca, ajustes) |
| `src/api` | Cliente HTTP e endpoints tipados do backend |
| `src/auth` | Sessão (token no Keychain/Keystore) e Google |
| `src/features` | Tarefas, chat, cadastro, assinatura, apps e `navigation` (menu lateral, cabeçalho das telas, barra de prompt) |
| `src/lib` | Funções puras (datas, recorrência, lembretes, descrição, telefone), com testes |
| `src/theme` | Tokens copiados do design system da web (`packages/web/src/design-system/tokens`) |
| `src/ui` | Componentes base |
| `src/types` | Modelos da API. `recurrence.ts`/`reminder.ts` espelham `packages/shared` (mantenha em sincronia) |

| `modules/jarvi-watch` | Módulo nativo local que passa a sessão do iPhone para o Apple Watch (WatchConnectivity) |
| `targets/watch` | App do Apple Watch em SwiftUI, embutido no app do iPhone pelo `@bacons/apple-targets` |
| `targets/watch-widget` | Complicação do mostrador e widget do Smart Stack (WidgetKit), embutidos no app do relógio |

Contrato de UI: [compliance.md](compliance.md).

## Apple Watch

O relógio é feito para falar (desenho na página "watch" do Figma). Por ordem de importância:

1. **Criar por voz.** O app abre no microfone (topo de uma lista única): um toque e ele grava. O áudio vai para `POST /api/tasks/voice`, que transcreve (o mesmo Whisper dos áudios do WhatsApp) e separa título, dia e hora ("amanhã às 15h"; sem dia nem hora na frase, pula essa etapa e fica mais rápido). A fala é transcrita no idioma do app no iPhone, que vai junto com a sessão, e não no idioma do relógio. Sem dia dito, a tarefa vai para hoje. A tela de tarefa criada tem "Desfazer". A complicação do mostrador, o widget do Smart Stack (`jarviwatch://speak`) e a Siri ("Nova tarefa no Jarvi", `SpeakTaskIntent.swift`; o botão Ação do Ultra roda pelo app Atalhos) abrem o app já ouvindo.
2. **Ver as tarefas.** Logo abaixo do microfone, girando a coroa: chips **Vencidas**, **Hoje** e **Próximas** (abertas depois de hoje, por dia), na mesma ordem do iPhone; o chip escolhido fica salvo. O relógio busca só essas (`GET /api/tasks/watch?today=`, só os campos que mostra, até 50 próximas) e guarda a última lista da conta, que aparece na hora ao abrir.
3. **Concluir.** Só na tela da tarefa (tocar na linha), para não concluir sem querer.

Sem internet, a gravação fica guardada no relógio (`VoiceOutbox.swift`) e é enviada quando a conexão volta. Cada gravação tem um id que vira o id da tarefa, então reenviar nunca cria tarefa repetida.

Ele não tem login próprio: o app do iPhone manda o token pelo WatchConnectivity a cada entrada e abertura (`src/features/watch/use-watch-session.ts`), e o relógio guarda no Keychain e fala direto com o backend. Sair no iPhone também desconecta o relógio.

- Só vai junto em build nativo (EAS). No Expo Go e no Android o módulo não existe e nada acontece.
- O `expo prebuild` cria os alvos `JarviWatch` (bundle `com.jarvi.app.watchkitapp`, watchOS 10+) e `JarviWatchWidget` (`com.jarvi.app.watchkitapp.widget`), e gera o ícone em `targets/watch/Assets.xcassets`, que fica fora do git.
- O EAS pede um perfil de assinatura também para o relógio e para o widget no primeiro build (`eas build` cuida disso com a conta Apple).
- Para instalar: TestFlight no iPhone, e o app aparece no relógio pareado (ou pelo app Watch do iPhone).
- Textos em `targets/watch/pt.lproj` e `en.lproj` (as chaves são o texto em português). O relógio mostra o idioma escolhido no app do iPhone, que vai junto com a sessão (`AppLanguage.swift`), e não o idioma do sistema do relógio.

## Builds e publicação (EAS)

Os builds rodam na nuvem da Expo. O SDK 58 exige Xcode 26.4+, então não dependemos do Xcode local.

| Perfil | Backend | Para quê |
|--------|---------|----------|
| `development` | staging | Dev client em aparelho |
| `development-simulator` | staging | Dev client no simulador iOS |
| `preview` | staging | Teste interno (link direto / Play interno) |
| `production` | produção | TestFlight, App Store e Play |

```bash
npx eas-cli@latest login
npx eas-cli@latest build --profile preview --platform ios
npx eas-cli@latest build --profile production --platform all
npx eas-cli@latest submit --platform ios --latest
```

Antes do primeiro build de produção:

- **Conta Expo:** `extra.eas.projectId` em `app.config.ts` aponta para o projeto antigo. Se a conta logada não for dona dele, rode `npx eas-cli@latest init` e troque o id.
- **Apple:** conta Apple Developer ativa. O `bundleIdentifier` é `com.jarvi.app`; se já estiver em uso por outra conta, troque.
- **Google Sign-In no Android:** criar o OAuth client Android no Google Cloud com o SHA-1 da chave do EAS (`eas credentials`). O backend já aceita o client web, que é o que o Android usa como `webClientId`.
- **Google Sign-In no iOS:** produção precisa de `GOOGLE_MOBILE_CLIENT_ID` (client iOS) configurado no backend.
- **Entrar com Apple** (só iPhone, exigido pela regra 4.8 porque há Google): botão oficial da Apple em `src/auth/apple-button.tsx`, rota `POST /api/auth/apple` no backend. O backend aceita tokens cujo público é `com.jarvi.app` (`APPLE_CLIENT_IDS` troca a lista) e guarda o id da Apple em `users.apple_user_id`. Na conta Apple Developer, o App ID `com.jarvi.app` precisa da capacidade "Sign in with Apple" (o EAS liga no próximo build). Não aparece no Expo Go.
- **Cobrança (decidido em 05/12/2026):** o app só tem o plano Grátis e não vende nada, nem mostra link ou aviso para assinar fora. Quem assina o Pro no site usa o Pro no app.
