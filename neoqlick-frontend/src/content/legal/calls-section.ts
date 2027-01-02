import type { AppLocale } from '@/i18n/routing';

/**
 * "Video calls": the section Swipe's and Cruising's terms of use and privacy policy carry, in the
 * seven languages, right before the safety section they share (`adult-safety.ts` appends it). One
 * source, so both apps say the same thing about the same calls. The terms say who may call, the
 * limits and what is forbidden; the privacy policy says what the log keeps, for how long, that
 * nothing is recorded, and what the camera and the microphone are used for.
 */
export type CallsSectionKind = 'terms' | 'privacy';

type Texts = Record<CallsSectionKind, string>;

const en: Texts = {
  terms: `## Video calls

From a Swipe match or a Cruising conversation you can call the other person: a private video conversation between two adults, which we never record.

- **Who can call.** Only someone who has already written to you in a shared chat, and only while that match or conversation exists and neither of you has blocked the other. The other person decides: they can accept, decline or not answer, and a call rings for 30 seconds. You can turn calls off in your profile settings. Nobody is told why a call was not answered.
- **How many and how long.** Call as much as you like, for as long as you like: one call at a time. If someone does not answer 3 calls of yours within an hour, you wait before you call them again.
- **No recording.** Neoqlick does not record calls. You must not record, photograph, capture or share a call or anything you see in it: it is illegal and gets your account closed, besides any legal action.
- **The same rules as everywhere.** Only adults, with full consent, and nothing illegal, violent or non-consensual. Do not use a call to ask for money, threaten, blackmail or pressure anyone.
- **Report and block.** During or after a call you can report the other person or block them; a block ends the call at once. A report keeps a copy of the call's facts (when it started, was answered and ended, and how) for the team, which may suspend an account for what happens in a call.`,
  privacy: `## Video calls

When you start or take a call from a Swipe match or a Cruising conversation, this is what we handle:

- **The call log:** the app, who called whom, from which match or conversation, when the call started, was answered and ended, and how it ended. It is kept **30 days and then deleted** (legitimate interest in preventing abuse and limiting repeated calls nobody answers, article 6.1.f GDPR). The team reads it only through a report or a case about you, and each reading is logged. A report about a call keeps a copy of those facts for as long as the report is kept. Your data download lists your calls; it shows the other person's name only while their account exists and neither of you has blocked the other, and it never says why a call you started was not answered.
- **Nothing is recorded.** We never record, store or analyse the video or the audio of a call. They pass through Neoqlick's own media server, encrypted between your device and the server (not end to end), so the other person never sees your IP address and you never see theirs.
- **Camera and microphone.** Your browser asks for them, and they are used only on the call page, after you start or accept a call.
- **Notifications.** An incoming call is announced by a push notification that, like the others, never names the person; it ignores quiet hours and the daily limit. The notification centre keeps an incoming call's entry, and a missed call's, for 30 days at most.
- **Legal basis and your choices.** Providing the call you ask for is article 6.1.b of the GDPR. You can turn calls off in your profile settings, and deleting your account deletes your calls.`,
};

const es: Texts = {
  terms: `## Videollamadas

Desde un match de Swipe o una conversación de Cruising puedes llamar a la otra persona: una conversación de vídeo privada entre dos adultos, que nunca grabamos.

- **Quién puede llamar.** Solo quien ya te ha escrito en un chat compartido, y solo mientras ese match o esa conversación exista y ninguno de los dos haya bloqueado al otro. La otra persona decide: puede aceptar, rechazar o no contestar, y una llamada suena 30 segundos. Puedes desactivar las llamadas en los ajustes de tu perfil. A nadie se le dice por qué una llamada no fue contestada.
- **Cuántas y cuánto duran.** Llama cuanto quieras y durante el tiempo que quieras: una llamada a la vez. Si alguien no contesta 3 llamadas tuyas en una hora, tendrás que esperar para volver a llamarle.
- **Sin grabación.** Neoqlick no graba las llamadas. No debes grabar, fotografiar, capturar ni difundir una llamada ni nada de lo que veas en ella: es ilegal y supone el cierre de tu cuenta, además de las acciones legales que procedan.
- **Las mismas normas que en todas partes.** Solo adultos, con pleno consentimiento, y nada ilegal, violento ni sin consentimiento. No uses una llamada para pedir dinero, amenazar, chantajear ni presionar a nadie.
- **Denunciar y bloquear.** Durante o después de una llamada puedes denunciar a la otra persona o bloquearla; un bloqueo termina la llamada al instante. Una denuncia guarda para el equipo una copia de los datos de la llamada (cuándo empezó, se contestó y terminó, y cómo), y el equipo puede suspender una cuenta por lo que ocurra en una llamada.`,
  privacy: `## Videollamadas

Cuando inicias o recibes una llamada desde un match de Swipe o una conversación de Cruising, tratamos esto:

- **El registro de llamadas:** la app, quién llamó a quién, desde qué match o conversación, cuándo empezó, se contestó y terminó la llamada, y cómo terminó. Se guarda **30 días y luego se borra** (interés legítimo en evitar abusos y frenar las llamadas repetidas que nadie contesta, artículo 6.1.f del RGPD). El equipo solo lo lee a través de una denuncia o un caso sobre ti, y cada lectura queda registrada. Una denuncia sobre una llamada guarda una copia de esos datos mientras se conserve la denuncia. La descarga de tus datos incluye tus llamadas; muestra el nombre de la otra persona solo mientras su cuenta exista y ninguno de los dos haya bloqueado al otro, y nunca dice por qué no se contestó una llamada que iniciaste.
- **No se graba nada.** Nunca grabamos, guardamos ni analizamos el vídeo ni el audio de una llamada. Pasan por el servidor de medios de Neoqlick, cifrados entre tu dispositivo y el servidor (no de extremo a extremo), así que la otra persona nunca ve tu dirección IP ni tú la suya.
- **Cámara y micrófono.** Tu navegador te los pide, y solo se usan en la página de la llamada, después de que inicies o aceptes una llamada.
- **Notificaciones.** Una llamada entrante se avisa con una notificación push que, como las demás, nunca nombra a la persona; ignora las horas de silencio y el límite diario. El centro de notificaciones guarda la entrada de una llamada entrante, y la de una llamada perdida, 30 días como máximo.
- **Base jurídica y tus opciones.** Dar la llamada que pides es el artículo 6.1.b del RGPD. Puedes desactivar las llamadas en los ajustes de tu perfil, y al borrar tu cuenta se borran tus llamadas.`,
};

const fr: Texts = {
  terms: `## Appels vidéo

Depuis un match de Swipe ou une conversation de Cruising, tu peux appeler l'autre personne : une conversation vidéo privée entre deux adultes, que nous n'enregistrons jamais.

- **Qui peut appeler.** Seulement une personne qui t'a déjà écrit dans une discussion commune, et seulement tant que ce match ou cette conversation existe et que ni l'un ni l'autre n'a bloqué l'autre. L'autre personne décide : elle peut accepter, refuser ou ne pas répondre, et un appel sonne 30 secondes. Tu peux désactiver les appels dans les réglages de ton profil. Personne n'est informé de la raison pour laquelle un appel est resté sans réponse.
- **Combien et combien de temps.** Appelle autant que tu veux et aussi longtemps que tu veux : un appel à la fois. Si quelqu'un ne répond pas à 3 de tes appels en une heure, tu dois attendre avant de le rappeler.
- **Aucun enregistrement.** Neoqlick n'enregistre pas les appels. Tu ne dois pas enregistrer, photographier, capturer ni diffuser un appel ni rien de ce que tu y vois : c'est illégal et cela entraîne la fermeture de ton compte, en plus des poursuites éventuelles.
- **Les mêmes règles qu'ailleurs.** Uniquement des adultes, avec un consentement plein et entier, et rien d'illégal, de violent ou de non consenti. N'utilise pas un appel pour demander de l'argent, menacer, faire chanter ou faire pression sur quelqu'un.
- **Signaler et bloquer.** Pendant ou après un appel, tu peux signaler l'autre personne ou la bloquer ; un blocage met fin à l'appel aussitôt. Un signalement conserve pour l'équipe une copie des données de l'appel (quand il a commencé, a été décroché et s'est terminé, et comment), et l'équipe peut suspendre un compte pour ce qui se passe pendant un appel.`,
  privacy: `## Appels vidéo

Quand tu lances ou reçois un appel depuis un match de Swipe ou une conversation de Cruising, nous traitons ceci :

- **Le journal des appels :** l'application, qui a appelé qui, depuis quel match ou quelle conversation, quand l'appel a commencé, a été décroché et s'est terminé, et comment il s'est terminé. Il est conservé **30 jours puis supprimé** (intérêt légitime à prévenir les abus et à freiner les appels répétés sans réponse, article 6.1.f du RGPD). L'équipe ne le lit qu'à travers un signalement ou un dossier te concernant, et chaque lecture est journalisée. Un signalement sur un appel conserve une copie de ces données aussi longtemps que le signalement est conservé. Le téléchargement de tes données liste tes appels ; il n'y montre le nom de l'autre personne que tant que son compte existe et que ni l'un ni l'autre n'a bloqué l'autre, et il n'indique jamais pourquoi un appel que tu as lancé est resté sans réponse.
- **Rien n'est enregistré.** Nous n'enregistrons, ne conservons ni n'analysons jamais la vidéo ni l'audio d'un appel. Ils passent par le serveur multimédia de Neoqlick, chiffrés entre ton appareil et le serveur (pas de bout en bout), si bien que l'autre personne ne voit jamais ton adresse IP ni toi la sienne.
- **Caméra et micro.** Ton navigateur te les demande, et ils ne servent que sur la page de l'appel, après que tu as lancé ou accepté un appel.
- **Notifications.** Un appel entrant est annoncé par une notification push qui, comme les autres, ne nomme jamais la personne ; elle ignore les heures de silence et la limite quotidienne. Le centre de notifications conserve l'entrée d'un appel entrant, et celle d'un appel manqué, 30 jours au maximum.
- **Base juridique et tes choix.** Fournir l'appel que tu demandes relève de l'article 6.1.b du RGPD. Tu peux désactiver les appels dans les réglages de ton profil, et supprimer ton compte supprime tes appels.`,
};

const de: Texts = {
  terms: `## Videoanrufe

Aus einem Swipe-Match oder einer Cruising-Unterhaltung kannst du die andere Person anrufen: ein privates Videogespräch zwischen zwei Erwachsenen, das wir nie aufzeichnen.

- **Wer anrufen darf.** Nur jemand, der dir bereits in einem gemeinsamen Chat geschrieben hat, und nur solange dieses Match oder diese Unterhaltung besteht und keiner von euch den anderen blockiert hat. Die andere Person entscheidet: Sie kann annehmen, ablehnen oder nicht antworten, und ein Anruf klingelt 30 Sekunden. Du kannst Anrufe in den Einstellungen deines Profils ausschalten. Niemand erfährt, warum ein Anruf nicht beantwortet wurde.
- **Wie oft und wie lange.** Ruf an, so oft und so lange du willst: ein Anruf gleichzeitig. Wenn jemand 3 Anrufe von dir innerhalb einer Stunde nicht annimmt, musst du warten, bevor du die Person wieder anrufen kannst.
- **Keine Aufzeichnung.** Neoqlick zeichnet keine Anrufe auf. Du darfst einen Anruf oder etwas, das du darin siehst, nicht aufzeichnen, fotografieren, mitschneiden oder weitergeben: Das ist illegal und führt zur Schließung deines Kontos, zusätzlich zu möglichen rechtlichen Schritten.
- **Dieselben Regeln wie überall.** Nur Erwachsene, mit vollem Einverständnis, und nichts Illegales, Gewalttätiges oder Nicht-Einvernehmliches. Nutze einen Anruf nicht, um Geld zu verlangen, jemanden zu bedrohen, zu erpressen oder unter Druck zu setzen.
- **Melden und blockieren.** Während oder nach einem Anruf kannst du die andere Person melden oder blockieren; eine Blockierung beendet den Anruf sofort. Eine Meldung bewahrt für das Team eine Kopie der Anrufdaten auf (wann er begann, angenommen wurde und endete, und wie), und das Team kann ein Konto wegen dessen sperren, was in einem Anruf geschieht.`,
  privacy: `## Videoanrufe

Wenn du aus einem Swipe-Match oder einer Cruising-Unterhaltung einen Anruf startest oder annimmst, verarbeiten wir Folgendes:

- **Das Anrufprotokoll:** die App, wer wen angerufen hat, aus welchem Match oder welcher Unterhaltung, wann der Anruf begann, angenommen wurde und endete und wie er endete. Es wird **30 Tage aufbewahrt und dann gelöscht** (berechtigtes Interesse, Missbrauch zu verhindern und wiederholte unbeantwortete Anrufe zu bremsen, Artikel 6 Abs. 1 Buchst. f DSGVO). Das Team liest es nur im Zusammenhang mit einer Meldung oder einem Fall zu dir, und jedes Lesen wird protokolliert. Eine Meldung zu einem Anruf bewahrt eine Kopie dieser Daten, solange die Meldung aufbewahrt wird. Der Download deiner Daten listet deine Anrufe auf; er zeigt den Namen der anderen Person nur, solange ihr Konto besteht und keiner von euch den anderen blockiert hat, und er sagt nie, warum ein von dir gestarteter Anruf nicht beantwortet wurde.
- **Es wird nichts aufgezeichnet.** Wir zeichnen das Video und den Ton eines Anrufs nie auf, speichern oder analysieren sie nicht. Sie laufen über den eigenen Medienserver von Neoqlick, zwischen deinem Gerät und dem Server verschlüsselt (nicht Ende-zu-Ende), sodass die andere Person nie deine IP-Adresse sieht und du nie ihre.
- **Kamera und Mikrofon.** Dein Browser fragt danach, und sie werden nur auf der Anrufseite verwendet, nachdem du einen Anruf gestartet oder angenommen hast.
- **Benachrichtigungen.** Ein eingehender Anruf wird durch eine Push-Benachrichtigung angekündigt, die wie die anderen nie die Person nennt; sie ignoriert die Ruhezeiten und das Tageslimit. Das Benachrichtigungscenter bewahrt den Eintrag eines eingehenden Anrufs und den eines verpassten Anrufs höchstens 30 Tage auf.
- **Rechtsgrundlage und deine Wahl.** Den Anruf, den du verlangst, zu erbringen, beruht auf Artikel 6 Abs. 1 Buchst. b DSGVO. Du kannst Anrufe in den Einstellungen deines Profils ausschalten, und das Löschen deines Kontos löscht deine Anrufe.`,
};

const it: Texts = {
  terms: `## Videochiamate

Da un match di Swipe o da una conversazione di Cruising puoi chiamare l'altra persona: una conversazione video privata tra due adulti, che non registriamo mai.

- **Chi può chiamare.** Solo chi ti ha già scritto in una chat condivisa, e solo finché quel match o quella conversazione esiste e nessuno dei due ha bloccato l'altro. L'altra persona decide: può accettare, rifiutare o non rispondere, e una chiamata squilla per 30 secondi. Puoi disattivare le chiamate nelle impostazioni del tuo profilo. A nessuno viene detto perché una chiamata non ha avuto risposta.
- **Quante e quanto durano.** Chiama quanto vuoi e per tutto il tempo che vuoi: una chiamata alla volta. Se qualcuno non risponde a 3 tue chiamate in un'ora, devi aspettare prima di richiamare quella persona.
- **Nessuna registrazione.** Neoqlick non registra le chiamate. Non devi registrare, fotografare, catturare né diffondere una chiamata o qualcosa che vedi in essa: è illegale e comporta la chiusura del tuo account, oltre alle azioni legali del caso.
- **Le stesse regole di sempre.** Solo adulti, con pieno consenso, e nulla di illegale, violento o non consensuale. Non usare una chiamata per chiedere denaro, minacciare, ricattare o fare pressione su qualcuno.
- **Segnalare e bloccare.** Durante o dopo una chiamata puoi segnalare l'altra persona o bloccarla; un blocco termina subito la chiamata. Una segnalazione conserva per il team una copia dei dati della chiamata (quando è iniziata, ha avuto risposta ed è finita, e come), e il team può sospendere un account per ciò che accade in una chiamata.`,
  privacy: `## Videochiamate

Quando avvii o ricevi una chiamata da un match di Swipe o da una conversazione di Cruising, trattiamo questo:

- **Il registro delle chiamate:** l'app, chi ha chiamato chi, da quale match o conversazione, quando la chiamata è iniziata, ha avuto risposta ed è finita, e come è finita. Viene conservato **30 giorni e poi cancellato** (legittimo interesse a prevenire gli abusi e a frenare le chiamate ripetute senza risposta, articolo 6.1.f del GDPR). Il team lo legge solo attraverso una segnalazione o un caso che ti riguarda, e ogni lettura viene registrata. Una segnalazione su una chiamata conserva una copia di quei dati finché la segnalazione viene conservata. Il download dei tuoi dati elenca le tue chiamate; mostra il nome dell'altra persona solo finché il suo account esiste e nessuno dei due ha bloccato l'altro, e non dice mai perché una chiamata che hai avviato non ha avuto risposta.
- **Non si registra nulla.** Non registriamo, conserviamo né analizziamo mai il video o l'audio di una chiamata. Passano dal server multimediale di Neoqlick, cifrati tra il tuo dispositivo e il server (non end-to-end), così l'altra persona non vede mai il tuo indirizzo IP né tu il suo.
- **Fotocamera e microfono.** Il tuo browser te li chiede, e si usano solo nella pagina della chiamata, dopo che hai avviato o accettato una chiamata.
- **Notifiche.** Una chiamata in arrivo viene annunciata da una notifica push che, come le altre, non nomina mai la persona; ignora le ore di silenzio e il limite giornaliero. Il centro notifiche conserva la voce di una chiamata in arrivo, e quella di una chiamata persa, per 30 giorni al massimo.
- **Base giuridica e le tue scelte.** Fornire la chiamata che chiedi si basa sull'articolo 6.1.b del GDPR. Puoi disattivare le chiamate nelle impostazioni del tuo profilo, e cancellando il tuo account si cancellano le tue chiamate.`,
};

const pt: Texts = {
  terms: `## Videochamadas

A partir de um match do Swipe ou de uma conversa do Cruising podes ligar à outra pessoa: uma conversa de vídeo privada entre dois adultos, que nunca gravamos.

- **Quem pode ligar.** Só quem já te escreveu num chat partilhado, e só enquanto esse match ou essa conversa existir e nenhum dos dois tiver bloqueado o outro. A outra pessoa decide: pode aceitar, recusar ou não atender, e uma chamada toca durante 30 segundos. Podes desativar as chamadas nas definições do teu perfil. Ninguém é informado de por que razão uma chamada não foi atendida.
- **Quantas e quanto duram.** Liga as vezes que quiseres e durante o tempo que quiseres: uma chamada de cada vez. Se alguém não atender 3 chamadas tuas numa hora, tens de esperar antes de voltar a ligar a essa pessoa.
- **Sem gravação.** A Neoqlick não grava as chamadas. Não deves gravar, fotografar, capturar nem divulgar uma chamada nem nada do que vês nela: é ilegal e leva ao encerramento da tua conta, além das ações legais que couberem.
- **As mesmas regras de sempre.** Só adultos, com pleno consentimento, e nada de ilegal, violento ou sem consentimento. Não uses uma chamada para pedir dinheiro, ameaçar, chantagear ou pressionar ninguém.
- **Denunciar e bloquear.** Durante ou depois de uma chamada podes denunciar a outra pessoa ou bloqueá-la; um bloqueio termina a chamada de imediato. Uma denúncia guarda para a equipa uma cópia dos dados da chamada (quando começou, foi atendida e terminou, e como), e a equipa pode suspender uma conta pelo que acontecer numa chamada.`,
  privacy: `## Videochamadas

Quando inicias ou recebes uma chamada a partir de um match do Swipe ou de uma conversa do Cruising, tratamos isto:

- **O registo de chamadas:** a app, quem ligou a quem, a partir de que match ou conversa, quando a chamada começou, foi atendida e terminou, e como terminou. Guarda-se **30 dias e depois apaga-se** (interesse legítimo em prevenir abusos e travar as chamadas repetidas sem resposta, artigo 6.º, n.º 1, alínea f), do RGPD). A equipa só o lê através de uma denúncia ou de um caso sobre ti, e cada leitura fica registada. Uma denúncia sobre uma chamada guarda uma cópia desses dados enquanto a denúncia for conservada. A descarga dos teus dados lista as tuas chamadas; mostra o nome da outra pessoa só enquanto a conta dela existir e nenhum dos dois tiver bloqueado o outro, e nunca diz por que razão uma chamada que iniciaste não foi atendida.
- **Nada é gravado.** Nunca gravamos, guardamos nem analisamos o vídeo ou o áudio de uma chamada. Passam pelo servidor de multimédia da Neoqlick, cifrados entre o teu dispositivo e o servidor (não de ponta a ponta), pelo que a outra pessoa nunca vê o teu endereço IP nem tu o dela.
- **Câmara e microfone.** O teu navegador pede-os, e só se usam na página da chamada, depois de iniciares ou aceitares uma chamada.
- **Notificações.** Uma chamada recebida é anunciada por uma notificação push que, como as outras, nunca nomeia a pessoa; ignora as horas de silêncio e o limite diário. O centro de notificações guarda a entrada de uma chamada recebida, e a de uma chamada perdida, durante 30 dias no máximo.
- **Base jurídica e as tuas escolhas.** Prestar a chamada que pedes baseia-se no artigo 6.º, n.º 1, alínea b), do RGPD. Podes desativar as chamadas nas definições do teu perfil, e apagar a tua conta apaga as tuas chamadas.`,
};

const ptBr: Texts = {
  terms: `## Chamadas de vídeo

A partir de um match do Swipe ou de uma conversa do Cruising, você pode ligar para a outra pessoa: uma conversa de vídeo privada entre dois adultos, que nunca gravamos.

- **Quem pode ligar.** Só quem já escreveu para você em um chat em comum, e só enquanto esse match ou essa conversa existir e nenhum dos dois tiver bloqueado o outro. Quem recebe decide: pode aceitar, recusar ou não atender, e a chamada toca por 30 segundos. Você pode desativar as chamadas nas configurações do seu perfil. Ninguém é avisado do motivo de uma chamada não ter sido atendida.
- **Quantas e quanto duram.** Ligue quantas vezes quiser e pelo tempo que quiser: uma chamada por vez. Se alguém não atender 3 chamadas suas em uma hora, você precisa esperar antes de ligar de novo para essa pessoa.
- **Sem gravação.** A Neoqlick não grava chamadas. Você não pode gravar, fotografar, capturar nem compartilhar uma chamada ou qualquer coisa que veja nela: é ilegal e faz com que sua conta seja encerrada, além de eventuais ações judiciais.
- **As mesmas regras de sempre.** Só adultos, com consentimento total, e nada ilegal, violento ou sem consentimento. Não use uma chamada para pedir dinheiro, ameaçar, chantagear nem pressionar ninguém.
- **Denunciar e bloquear.** Durante ou depois de uma chamada, você pode denunciar a outra pessoa ou bloqueá-la; um bloqueio encerra a chamada na hora. Uma denúncia guarda uma cópia dos fatos da chamada (quando começou, foi atendida e terminou, e como) para a equipe, que pode suspender uma conta pelo que acontece em uma chamada.`,
  privacy: `## Chamadas de vídeo

Quando você inicia ou atende uma chamada a partir de um match do Swipe ou de uma conversa do Cruising, isto é o que tratamos:

- **O registro de chamadas:** o app, quem ligou para quem, de qual match ou conversa, quando a chamada começou, foi atendida e terminou, e como terminou. Ele é guardado por **30 dias e depois excluído** (interesse legítimo em prevenir abusos e frear as chamadas repetidas sem resposta, artigo 6.1.f do RGPD). A equipe só o lê por meio de uma denúncia ou de um caso sobre você, e cada leitura é registrada. Uma denúncia sobre uma chamada guarda uma cópia desses fatos enquanto a denúncia for guardada. O download dos seus dados lista suas chamadas; ele mostra o nome da outra pessoa só enquanto a conta dela existir e nenhum dos dois tiver bloqueado o outro, e nunca diz por que uma chamada que você iniciou não foi atendida.
- **Nada é gravado.** Nunca gravamos, armazenamos nem analisamos o vídeo ou o áudio de uma chamada. Eles passam pelo servidor de mídia da própria Neoqlick, criptografados entre seu dispositivo e o servidor (não de ponta a ponta), de modo que a outra pessoa nunca vê seu endereço IP e você nunca vê o dela.
- **Câmera e microfone.** Seu navegador pede acesso a eles, que são usados só na página da chamada, depois que você inicia ou aceita uma chamada.
- **Notificações.** Uma chamada recebida é anunciada por uma notificação push que, como as outras, nunca cita a pessoa; ela ignora o horário silencioso e o limite diário. A central de notificações guarda o registro de uma chamada recebida, e de uma perdida, por no máximo 30 dias.
- **Base legal e suas escolhas.** Oferecer a chamada que você pede é o artigo 6.1.b do RGPD. Você pode desativar as chamadas nas configurações do seu perfil, e excluir sua conta exclui suas chamadas.`,
};

const TEXTS: Record<AppLocale, Texts> = { en, es, fr, de, it, pt, 'pt-br': ptBr };

/** The section for one page, in the page's language, ready to put before the safety section. */
export function callsSection(kind: CallsSectionKind, locale: AppLocale): string {
  return TEXTS[locale][kind];
}
