# Brazilian Portuguese glossary (pt-br)

How Neoqlick says things in Brazilian Portuguese. The texts are translated from the English source, not adapted from European Portuguese (`pt`). Use these words every time; a test (`pt-br-style.test.ts`) refuses the European forms.

| English                                  | pt-br                     | Not                                |
| ---------------------------------------- | ------------------------- | ---------------------------------- |
| profile                                  | perfil                    |                                    |
| sign up / register                       | cadastrar-se, cadastro    | registo, registar                  |
| sign in / sign out                       | entrar / sair             | iniciar sessão, terminar sessão    |
| password                                 | senha                     | palavra-passe                      |
| settings                                 | configurações             | definições, interruptores          |
| save                                     | salvar                    | guardar                            |
| delete / remove                          | excluir / remover         | apagar (only for "clear a field")  |
| report                                   | denunciar                 |                                    |
| block                                    | bloquear                  |                                    |
| team (staff)                             | equipe                    | equipa, time                       |
| connection                               | conexão                   | ligação                            |
| phone / mobile                           | celular                   | telemóvel                          |
| screen                                   | tela                      | ecrã                               |
| file                                     | arquivo                   | ficheiro                           |
| user / username                          | usuário / nome de usuário | utilizador                         |
| contact                                  | contato                   | contacto                           |
| upload / download                        | enviar / baixar           | carregar / descarregar             |
| link                                     | link                      | ligação                            |
| check-in                                 | check-in                  |                                    |
| match                                    | match                     |                                    |
| wink                                     | piscadinha                | piscar o olho                      |
| Flash, Lives, Videochat, Cruising, Swipe | unchanged                 |                                    |
| Highlight (Flash collection)             | Destaque                  | Destacado                          |
| Now (Swipe)                              | Agora                     |                                    |
| Love (Swipe reaction)                    | amei                      | adorei                             |
| Check on me (Cruising timer)             | “Check on me”, kept as is |                                    |
| GDPR                                     | RGPD                      |                                    |
| data controller                          | controlador               | titular (that is the data subject) |

The text is translated from the English source, never converted from the European Portuguese text. `src/lib/pt-br-style.test.ts` fails when a form that only European Portuguese uses comes back (`registo`, `registar`, `iniciar sessão`, `palavra-passe`, `definições`, `interruptores`, `ecrã`, `ficheiro`, `utilizador`, `contacto`, `equipa`, `ligação`, `descarregar`, `telemóvel`, the `tu` forms and the like). Words that Brazilian Portuguese shares (`guardar`, `apagar`, `carregar`, `time`, `titular`, `adorei`, `Destacado`, `piscar o olho`) are not in the test: the reader of the pull request judges them.

Rules of voice: `você` and its forms (`seu`, `sua`), dropped when the subject is clear; no possessive article at the start of a sentence (`Seu perfil`, not `O seu perfil`); `Por que` for a question, `porque` for a reason; `precisa entrar`, not `precisa de entrar`; the gerund (`está enviando`), never `a enviar`; `Neoqlick` and the tagline are never translated.
