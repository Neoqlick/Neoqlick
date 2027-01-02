import { describe, expect, it } from 'vitest';
import { swipeLegalDocument } from './swipe';

const OWNER = { name: 'Test Owner' };

describe('Swipe privacy text about Live broadcasts', () => {
  it('says the video goes through the relay, what is recorded is told apart, the transcript is kept only on a report and the export has the metadata', () => {
    const en = swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown;
    expect(en).toContain("pass through Neoqlick's relay server");
    expect(en).toMatch(/never sees a viewer's IP address and a viewer never sees the host's/);
    expect(en).toContain('What is recorded of a Live is described in the next item.');
    expect(en).toContain('transcript of the last comments is kept only if someone reports it');
    expect(en).toContain('(including the metadata of your Live broadcasts, ');

    const es = swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown;
    expect(es).toContain('pasan por el servidor de retransmisión de Neoqlick');
    expect(es).toContain('no ve la dirección IP de quien mira ni al revés');
    expect(es).toContain('Lo que se graba de un Directo está en el punto siguiente.');
    expect(es).toContain(
      'la transcripción de los últimos comentarios solo se conserva si alguien lo denuncia',
    );
    expect(es).toContain('(incluidos los metadatos de tus Directos, ');
  });

  it('tells, in both languages, that an ended Flash is saved to a private archive, what a Destacado is and how long they are kept', () => {
    const terms = {
      en: swipeLegalDocument('swipe-terms', OWNER, 'en').markdown,
      es: swipeLegalDocument('swipe-terms', OWNER, 'es').markdown,
    };
    const privacy = {
      en: swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown,
      es: swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown,
    };
    const archiveEn =
      'A Flash is shown for 24 hours; its picture is then saved to your private archive until you delete it or delete your account, unless you turn the archive off; it is never shown to anyone else unless you put it in a Highlight.';
    const archiveEs =
      'Un Flash se muestra durante 24 horas; después su imagen se guarda en tu archivo privado hasta que la borres o borres tu cuenta, salvo que desactives el archivo; nunca se muestra a nadie más salvo que la pongas en un Destacado.';
    expect(terms.en).toContain(archiveEn);
    expect(privacy.en).toContain(archiveEn);
    expect(terms.es).toContain(archiveEs);
    expect(privacy.es).toContain(archiveEs);
    expect(terms.en).toContain('only stops saving new Flashes');
    expect(terms.es).toContain('solo detiene el guardado de los Flashes nuevos');
    expect(privacy.en).toContain(
      'Your archive and your Highlights are kept until you delete them or delete your account.',
    );
    expect(privacy.es).toContain(
      'Tu archivo y tus Destacados se guardan hasta que los borres o borres tu cuenta.',
    );
    // The old promise that every ended Flash image is deleted is no longer true.
    expect(privacy.en).not.toContain('the expired or deleted Flash image is also deleted');
    expect(privacy.es).not.toContain('la imagen del Flash caducado o borrado también se elimina');
  });

  it('carries the place sentence in the privacy policy, in both languages', () => {
    expect(swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown).toContain(
      'If you add a place to a Flash, we ask your device for its location once to suggest nearby places. The position is rounded to about 100 m, and that position and what you type to look for a place are sent to our server and to the OpenStreetMap search service we use (Photon); neither is stored. Only the place you choose is saved with the Flash, and everyone who can see the Flash can see the place and open its page.',
    );
    expect(swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown).toContain(
      'Si añades un lugar a un Flash, pedimos a tu dispositivo su ubicación una vez para sugerirte lugares cercanos. La posición se redondea a unos 100 m, y esa posición y lo que escribes para buscar un lugar se envían a nuestro servidor y al servicio de búsqueda de OpenStreetMap que usamos (Photon); ninguno de los dos se guarda. Solo se guarda con el Flash el lugar que eliges, y todas las personas que pueden ver el Flash pueden ver el lugar y abrir su página.',
    );
  });

  it('says in the place bullet, in every language, that what you type to look for a place is sent too', () => {
    const typed: Record<string, RegExp> = {
      en: /what you type to look for a place/,
      es: /lo que escribes para buscar un lugar/,
      fr: /ce que tu tapes pour chercher un lieu/,
      de: /das, was du zur Ortssuche tippst/,
      it: /ciò che scrivi per cercare un luogo/,
      pt: /o que escreves para procurar um local/,
      'pt-br': /o que você digita para procurar um lugar/,
    };
    for (const [locale, clause] of Object.entries(typed)) {
      const markdown = swipeLegalDocument('swipe-privacy', OWNER, locale as never).markdown;
      const bullet = markdown
        .split('\n')
        .find((line) => line.includes('Photon') && line.includes('100 m'));
      expect(bullet, locale).toMatch(clause);
    }
  });

  it('says in the place bullet, in every language, that the opened place page is in the logs for 14 days', () => {
    const logged: Record<string, RegExp> = {
      en: /place's page, the server's logs keep the address of the page, the map area it shows and your IP address for 14 days/,
      es: /registros del servidor guardan la dirección de la página, la zona del mapa que muestra y tu IP durante 14 días/,
      fr: /journaux du serveur conservent l’adresse de la page, la zone de carte affichée et ton IP pendant 14 jours/,
      de: /Server-Protokolle die Adresse der Seite, den angezeigten Kartenausschnitt und deine IP-Adresse 14 Tage/,
      it: /log del server conservano l’indirizzo della pagina, l’area della mappa mostrata e il tuo IP per 14 giorni/,
      pt: /página de um local, os registos do servidor guardam o endereço da página, a zona do mapa mostrada e o teu IP durante 14 dias/,
      'pt-br':
        /logs do servidor guardam o endereço da página, a área do mapa mostrada e o seu IP por 14 dias/,
    };
    for (const [locale, clause] of Object.entries(logged)) {
      const markdown = swipeLegalDocument('swipe-privacy', OWNER, locale as never).markdown;
      const bullet = markdown
        .split('\n')
        .find((line) => line.includes('Photon') && line.includes('100 m'));
      expect(bullet, locale).toMatch(clause);
    }
  });

  it('says the team can see the archive if it is reported, and that Photon gets what you type', () => {
    const en = swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown;
    const es = swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown;
    expect(en).toContain(
      'Nobody else sees your archive, except the team if it is reported, and it keeps no views',
    );
    expect(es).toContain(
      'Nadie más ve tu archivo, salvo el equipo si se denuncia, y no guarda vistas',
    );
    expect(en).toContain(
      'When you ask for nearby places for a Flash or search for one, the OpenStreetMap search service we use (Photon) receives the rounded position and what you type.',
    );
    expect(es).toContain(
      'Cuando pides lugares cercanos para un Flash o buscas uno, el servicio de búsqueda de OpenStreetMap que usamos (Photon) recibe la posición redondeada y lo que escribes.',
    );
  });

  it('keeps the Activity list whole: the relay sentence comes after it, never inside it', () => {
    const en = swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown;
    expect(en).toContain(
      'while the stream is active), matches, messages, moderation notices, appeals, reports and removal requests. The video and audio of a Live',
    );
    expect(en).toContain(
      "and a viewer never sees the host's. What is recorded of a Live is described in the next item. People in a Live see the nicknames of those who join. If you go on camera next to the host, your picture and voice are shown live to everyone in the Live, and we keep who was on camera and when for 30 days with the Live (never the picture or the voice). When",
    );

    const es = swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown;
    expect(es).toContain(
      'mientras dura el directo), los matches, los mensajes, los avisos de moderación, las apelaciones, las denuncias y las solicitudes de retirada. El vídeo y el audio de un Directo',
    );
    expect(es).toContain(
      'ni al revés. Lo que se graba de un Directo está en el punto siguiente. Quien está en un Directo ve los nombres de usuario de las personas que entran. Si te pones en cámara junto a quien emite, tu imagen y tu voz se muestran en directo a todas las personas del Directo, y guardamos 30 días, con el Directo, quién estuvo en cámara y cuándo (nunca la imagen ni la voz). Si alguien',
    );
  });

  it('tells, in every language, that people in a Live see the names of those who join', () => {
    const says = {
      en: 'People in a Live see the nicknames of those who join.',
      es: 'Quien está en un Directo ve los nombres de usuario de las personas que entran.',
      fr: 'Les personnes présentes dans un Direct voient les noms d’utilisateur de celles et ceux qui les rejoignent.',
      de: 'Wer in einem Live ist, sieht die Benutzernamen derer, die beitreten.',
      it: 'Chi è in una Diretta vede i nomi utente di chi entra.',
      pt: 'Quem está num direto vê os nomes de utilizador de quem entra.',
      'pt-br': 'Quem está numa Live vê os nomes de usuário de quem entra.',
    } as const;
    for (const [locale, sentence] of Object.entries(says)) {
      const privacy = swipeLegalDocument('swipe-privacy', OWNER, locale as 'en').markdown;
      expect(privacy, locale).toContain(sentence);
      // Once, and only in the policy: the terms say nothing of it.
      expect(privacy.split(sentence), locale).toHaveLength(2);
      expect(
        swipeLegalDocument('swipe-terms', OWNER, locale as 'en').markdown,
        locale,
      ).not.toContain(sentence);
    }
  });
});

describe('Swipe privacy text about guests on camera', () => {
  const says = {
    en: 'If you go on camera next to the host, your picture and voice are shown live to everyone in the Live, and we keep who was on camera and when for 30 days with the Live (never the picture or the voice).',
    es: 'Si te pones en cámara junto a quien emite, tu imagen y tu voz se muestran en directo a todas las personas del Directo, y guardamos 30 días, con el Directo, quién estuvo en cámara y cuándo (nunca la imagen ni la voz).',
    fr: 'Si tu passes à la caméra à côté de la personne qui diffuse, ton image et ta voix sont montrées en direct à toutes les personnes du Direct, et nous conservons 30 jours, avec le Direct, qui était à la caméra et quand (jamais l’image ni la voix).',
    de: 'Wenn du neben der Person, die überträgt, ins Bild gehst, werden dein Bild und deine Stimme live allen im Live gezeigt, und wir speichern 30 Tage lang mit dem Live, wer im Bild war und wann (nie das Bild oder die Stimme).',
    it: 'Se vai in video accanto a chi trasmette, la tua immagine e la tua voce sono mostrate in diretta a tutte le persone della Diretta, e conserviamo per 30 giorni, con la Diretta, chi era in video e quando (mai l’immagine né la voce).',
    pt: 'Se fores para a câmara ao lado de quem emite, a tua imagem e a tua voz são mostradas em direto a todas as pessoas do direto, e guardamos durante 30 dias, com o direto, quem esteve em câmara e quando (nunca a imagem nem a voz).',
    'pt-br':
      'Se você entrar na câmera ao lado de quem transmite, sua imagem e sua voz são mostradas ao vivo para todas as pessoas da Live, e guardamos por 30 dias, junto com a Live, quem esteve na câmera e quando (nunca a imagem nem a voz).',
  } as const;

  it.each(Object.entries(says))(
    'says in %s that the picture and voice are shown live and that the turn is kept 30 days',
    (locale, sentence) => {
      const privacy = swipeLegalDocument('swipe-privacy', OWNER, locale as 'en').markdown;
      // Once, in the policy only: the terms say nothing of it, and nothing says "replay".
      expect(privacy.split(sentence)).toHaveLength(2);
      expect(swipeLegalDocument('swipe-terms', OWNER, locale as 'en').markdown).not.toContain(
        sentence,
      );
      expect(sentence).not.toMatch(/replay|rediffus|wiederg|replica|repetição|repetição/i);
    },
  );
});

describe('Hidden words in Swipe’s texts', () => {
  const rules = {
    en: 'The host can hide comments that contain words they choose: a hidden comment still shows to the person who wrote it.',
    es: 'Quien emite puede ocultar los comentarios que contengan palabras que elija: un comentario oculto lo sigue viendo la persona que lo escribió.',
    fr: 'La personne qui diffuse peut masquer les commentaires qui contiennent des mots qu’elle choisit : un commentaire masqué reste visible pour la personne qui l’a écrit.',
    de: 'Die Person, die überträgt, kann Kommentare ausblenden, die Wörter enthalten, die sie wählt: Ein ausgeblendeter Kommentar bleibt für die Person sichtbar, die ihn geschrieben hat.',
    it: 'Chi trasmette può nascondere i commenti che contengono le parole che sceglie: un commento nascosto resta visibile a chi lo ha scritto.',
    pt: 'O anfitrião pode ocultar os comentários que contenham palavras que escolha: um comentário oculto continua visível para quem o escreveu.',
    'pt-br':
      'Quem transmite pode ocultar comentários que contenham palavras que escolher: um comentário oculto continua visível para quem o escreveu.',
  } as const;
  const privacy = {
    en: '**Hidden words:** the words you choose to hide comments with in your Live broadcasts are private: nobody else sees them. They are kept until you remove them or delete your account, and they are included when you download your data.',
    es: '**Palabras ocultas:** las palabras que eliges para ocultar comentarios en tus Directos son privadas: nadie más las ve. Se guardan hasta que las quites o borres tu cuenta, y se incluyen cuando descargas tus datos.',
    fr: '**Mots masqués :** les mots que tu choisis pour masquer des commentaires dans tes Directs sont privés : personne d’autre ne les voit. Ils sont conservés jusqu’à ce que tu les retires ou que tu supprimes ton compte, et ils sont inclus quand tu télécharges tes données.',
    de: '**Ausgeblendete Wörter:** Die Wörter, mit denen du Kommentare in deinen Live-Übertragungen ausblendest, sind privat: Niemand sonst sieht sie. Sie werden gespeichert, bis du sie entfernst oder dein Konto löschst, und sind in deinem Datenexport enthalten.',
    it: '**Parole nascoste:** le parole che scegli per nascondere i commenti nelle tue Dirette sono private: nessun altro le vede. Restano salvate finché non le rimuovi o non elimini il tuo account, e sono incluse quando scarichi i tuoi dati.',
    pt: '**Palavras ocultas:** as palavras que escolhes para ocultar comentários nas tuas transmissões são privadas: mais ninguém as vê. Ficam guardadas até as removeres ou eliminares a tua conta, e são incluídas quando descarregas os teus dados.',
    'pt-br':
      '**Palavras ocultas:** as palavras que você escolhe para ocultar comentários nas suas transmissões são privadas: ninguém mais as vê. Elas ficam guardadas até você removê-las ou excluir a conta, e são incluídas quando você baixa seus dados.',
  } as const;

  it.each(Object.keys(rules) as (keyof typeof rules)[])(
    'says in %s, once in the rules and once in the privacy text, what belongs to hidden words',
    (locale) => {
      const terms = swipeLegalDocument('swipe-terms', OWNER, locale).markdown;
      const policy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
      expect(terms.split(rules[locale])).toHaveLength(2);
      expect(policy.split(privacy[locale])).toHaveLength(2);
      expect(terms).not.toContain(privacy[locale]);
      expect(policy).not.toContain(rules[locale]);
      // The rules' sentence sits under the heading of the part on Lives.
      const before = terms.slice(0, terms.indexOf(rules[locale]));
      const heading = before.slice(before.lastIndexOf('\n## ') + 1).split('\n')[0];
      expect(heading).toMatch(/Live|Directos|Directs|Dirette|Transmiss/);
    },
  );

  it('dates both texts the day of their last change', () => {
    expect(swipeLegalDocument('swipe-terms', OWNER, 'en').updated).toBe('2 January 2027');
    expect(swipeLegalDocument('swipe-privacy', OWNER, 'en').updated).toBe('2 January 2027');
    expect(swipeLegalDocument('swipe-terms', OWNER, 'es').updated).toBe('2 de enero de 2027');
  });
});

describe('The totals of a Live’s summary, in Swipe’s privacy text', () => {
  const totals = {
    en: 'the totals of people, hearts, comments and new matches that the host sees at the end, without saying whose',
    es: 'los totales de personas, corazones, comentarios y matches nuevos que ve el anfitrión al terminar, sin decir de quién',
    fr: 'les totaux de personnes, de cœurs, de commentaires et de nouveaux matchs que l’hôte voit à la fin, sans dire de qui',
    de: 'die Summen der Personen, Herzen, Kommentare und neuen Matches, die der Host am Ende sieht, ohne zu sagen, von wem',
    it: 'i totali di persone, cuori, commenti e nuovi match che l’host vede alla fine, senza dire di chi',
    pt: 'os totais de pessoas, corações, comentários e novos matches que o anfitrião vê no fim, sem dizer de quem',
    'pt-br':
      'os totais de pessoas, corações, comentários e novos matches que o anfitrião vê no final, sem dizer de quem',
  } as const;

  it.each(Object.keys(totals) as (keyof typeof totals)[])('names them once in %s', (locale) => {
    const policy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
    expect(policy.split(totals[locale])).toHaveLength(2);
  });
});

describe('A Live shared in a chat, in Swipe’s privacy text', () => {
  const shared = {
    en: 'A Live you share in a chat is a card kept like any message, and it never shows who is watching.',
    es: 'Un Directo que compartes en un chat es una tarjeta que se guarda como cualquier mensaje y nunca muestra quién lo está viendo.',
    fr: 'Un Direct que tu partages dans une conversation est une carte conservée comme n’importe quel message, et elle n’indique jamais qui regarde.',
    de: 'Eine Live-Übertragung, die du in einem Chat teilst, ist eine Karte, die wie jede Nachricht gespeichert wird; sie zeigt nie, wer zuschaut.',
    it: 'Una Diretta che condividi in una chat è una scheda conservata come qualsiasi messaggio e non mostra mai chi sta guardando.',
    pt: 'Um direto que partilhas numa conversa é um cartão guardado como qualquer mensagem e nunca mostra quem está a ver.',
    'pt-br':
      'Uma Live que você compartilha em uma conversa é um cartão guardado como qualquer mensagem e nunca mostra quem está assistindo.',
  } as const;

  it.each(Object.keys(shared) as (keyof typeof shared)[])(
    'says it once in %s, in the privacy text and not in the rules',
    (locale) => {
      const policy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
      const terms = swipeLegalDocument('swipe-terms', OWNER, locale).markdown;
      expect(policy.split(shared[locale])).toHaveLength(2);
      expect(terms).not.toContain(shared[locale]);
    },
  );
});

describe('Moderators and questions in Swipe’s texts', () => {
  const rules = {
    en: 'The host can also name viewers as moderators for that Live: they can remove viewers and turn comments off, but they cannot end the Live.',
    es: 'Quien emite también puede nombrar moderadores a espectadores durante ese directo: pueden expulsar a espectadores y desactivar los comentarios, pero no terminar el directo.',
    fr: 'La personne qui diffuse peut aussi nommer des spectateurs modérateurs pour ce direct : ils peuvent expulser des spectateurs et désactiver les commentaires, mais ils ne peuvent pas terminer le direct.',
    de: 'Die Person, die überträgt, kann außerdem Zuschauende für dieses Live zu Moderatoren ernennen: Sie können Zuschauende entfernen und Kommentare ausschalten, aber das Live nicht beenden.',
    it: 'Chi trasmette può anche nominare moderatori alcuni spettatori per quella diretta: possono rimuovere spettatori e disattivare i commenti, ma non possono terminare la diretta.',
    pt: 'O anfitrião também pode nomear espectadores como moderadores para esse direto: podem remover espectadores e desligar os comentários, mas não podem terminar o direto.',
    'pt-br':
      'Quem transmite também pode nomear espectadores como moderadores para essa Live: eles podem remover espectadores e desligar os comentários, mas não podem encerrar a Live.',
  } as const;
  const privacy = {
    en: 'The moderators a host names see, like the host, the nicknames of those who are watching. Questions are seen only by the host and kept nowhere unless the host shows one. If a host names you a moderator, we keep in which Live and when, until 30 minutes after it ends; it is in your download without who named you.',
    es: 'Los moderadores que nombra quien emite ven, igual que esa persona, los nombres de usuario de quienes están viendo. Las preguntas solo las ve quien emite y no se guardan en ningún sitio salvo que muestre una. Si quien emite te nombra moderador, guardamos en qué directo y cuándo, hasta 30 minutos después de que termine; está en tu descarga sin quién te nombró.',
    fr: 'Les modérateurs que nomme la personne qui diffuse voient, comme elle, les pseudos de celles et ceux qui regardent. Les questions ne sont vues que par la personne qui diffuse et ne sont conservées nulle part, sauf si elle en affiche une. Si une personne qui diffuse te nomme modérateur, nous conservons dans quel direct et quand, jusqu’à 30 minutes après sa fin ; c’est dans ton téléchargement, sans qui t’a nommé.',
    de: 'Moderatoren, die die übertragende Person ernennt, sehen wie sie die Nicknames der Zuschauenden. Fragen sieht nur die übertragende Person; sie werden nirgends gespeichert, außer sie zeigt eine an. Wenn dich eine übertragende Person zum Moderator ernennt, speichern wir, in welchem Live und wann, bis 30 Minuten nach dessen Ende; es ist in deinem Datenexport enthalten, ohne wer dich ernannt hat.',
    it: 'I moderatori nominati da chi trasmette vedono, come chi trasmette, i nickname di chi sta guardando. Le domande le vede solo chi trasmette e non vengono conservate da nessuna parte, a meno che non ne mostri una. Se chi trasmette ti nomina moderatore, conserviamo in quale diretta e quando, fino a 30 minuti dopo la sua fine; è nel tuo download, senza chi ti ha nominato.',
    pt: 'Os moderadores que o anfitrião nomeia veem, como o anfitrião, os nomes de utilizador de quem está a ver. As perguntas só o anfitrião as vê e não são guardadas em lado nenhum, a não ser que ele mostre uma. Se um anfitrião te nomear moderador, guardamos em que direto e quando, até 30 minutos depois de terminar; está nos dados que descarregas, sem quem te nomeou.',
    'pt-br':
      'Os moderadores que quem transmite nomeia veem, como essa pessoa, os apelidos de quem está assistindo. As perguntas só quem transmite vê e não são guardadas em lugar nenhum, a menos que a pessoa mostre uma. Se quem transmite nomear você moderador, guardamos em qual Live e quando, até 30 minutos depois de ela terminar; isso está no seu download, sem quem nomeou você.',
  } as const;

  it.each(Object.keys(rules) as (keyof typeof rules)[])(
    'says in %s, once in the rules and once in the privacy text, what belongs to moderators and questions',
    (locale) => {
      const terms = swipeLegalDocument('swipe-terms', OWNER, locale).markdown;
      const policy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
      expect(terms.split(rules[locale])).toHaveLength(2);
      expect(policy.split(privacy[locale])).toHaveLength(2);
      expect(terms).not.toContain(privacy[locale]);
      expect(policy).not.toContain(rules[locale]);
      // The rules' sentence sits under the heading of the part on Lives.
      const before = terms.slice(0, terms.indexOf(rules[locale]));
      const heading = before.slice(before.lastIndexOf('\n## ') + 1).split('\n')[0];
      expect(heading).toMatch(/Live|Directos|Directs|Dirette|Transmiss/);
    },
  );
});

describe('A practice in Swipe’s texts', () => {
  const rules = {
    en: 'Before going live you can try your camera and microphone in a practice: only you are in it, nobody else can see it, and nothing of it is kept.',
    es: 'Antes de emitir puedes probar tu cámara y tu micrófono en un ensayo: solo estás tú, nadie más puede verlo y no se guarda nada.',
    fr: 'Avant de passer en direct, tu peux essayer ta caméra et ton micro dans une répétition : il n’y a que toi, personne d’autre ne peut la voir et rien n’est conservé.',
    de: 'Bevor du live gehst, kannst du Kamera und Mikrofon in einer Probe testen: Nur du bist dabei, niemand sonst kann sie sehen und nichts davon wird gespeichert.',
    it: 'Prima di andare in diretta puoi provare fotocamera e microfono in una prova: ci sei solo tu, nessun altro può vederla e non viene conservato nulla.',
    pt: 'Antes de emitir em direto, podes experimentar a câmara e o microfone num ensaio: só tu estás lá, mais ninguém o pode ver e nada fica guardado.',
    'pt-br':
      'Antes de entrar ao vivo, você pode testar a câmera e o microfone em um ensaio: só você está nele, ninguém mais pode ver e nada fica guardado.',
  } as const;
  const privacy = {
    en: '- **Practice:** a practice is seen only by the host and is not kept: it is not in your download.',
    es: '- **Ensayo:** un ensayo solo lo ve quien emite y no se guarda: no está en tu descarga.',
    fr: '- **Répétition :** une répétition n’est vue que par la personne qui diffuse et n’est pas conservée : elle n’est pas dans ton téléchargement.',
    de: '- **Probe:** Eine Probe sieht nur die übertragende Person, und sie wird nicht gespeichert: Sie ist nicht in deinem Datenexport enthalten.',
    it: '- **Prova:** una prova la vede solo chi trasmette e non viene conservata: non è nel tuo download.',
    pt: '- **Ensaio:** um ensaio só o anfitrião o vê e não fica guardado: não consta dos dados que descarregas.',
    'pt-br':
      '- **Ensaio:** um ensaio só quem transmite vê e nada fica guardado: ele não está no seu download.',
  } as const;

  it.each(Object.keys(rules) as (keyof typeof rules)[])(
    'says in %s, once in the rules (under Lives) and once in the privacy text, that a practice is seen by nobody else and kept nowhere',
    (locale) => {
      const terms = swipeLegalDocument('swipe-terms', OWNER, locale).markdown;
      const policy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
      expect(terms.split(rules[locale])).toHaveLength(2);
      expect(policy.split(privacy[locale])).toHaveLength(2);
      expect(terms).not.toContain(privacy[locale]);
      expect(policy).not.toContain(rules[locale]);
      const before = terms.slice(0, terms.indexOf(rules[locale]));
      const heading = before.slice(before.lastIndexOf('\n## ') + 1).split('\n')[0];
      expect(heading).toMatch(/Live|Directos|Directs|Dirette|Transmiss/);
    },
  );
});

describe('A scheduled Live in Swipe’s texts', () => {
  const rules = {
    en: '- A host may schedule a Live and people may ask to be reminded: the title, the time and the people who asked are kept only until the Live starts or, at the latest, an hour after its time, and the host is not told who asked.',
    es: '- Quien emite puede programar un directo y las personas pueden pedir que se les avise: el título, la hora y quienes lo pidieron se guardan solo hasta que el directo empieza o, como máximo, una hora después de su hora, y a quien emite no se le dice quién lo pidió.',
    fr: '- Une personne qui diffuse peut programmer un direct et les gens peuvent demander à être prévenus : le titre, l’heure et les personnes qui l’ont demandé ne sont conservés que jusqu’au début du direct ou, au plus tard, une heure après son heure, et la personne qui diffuse ne sait pas qui l’a demandé.',
    de: '- Wer überträgt, kann ein Live planen, und andere können sich erinnern lassen: Titel, Zeit und die Personen, die es wollten, werden nur bis zum Beginn des Lives oder spätestens eine Stunde nach seiner Zeit gespeichert, und die übertragende Person erfährt nicht, wer es wollte.',
    it: '- Chi trasmette può programmare una diretta e le persone possono chiedere di essere avvisate: il titolo, l’orario e le persone che lo hanno chiesto vengono conservati solo fino all’inizio della diretta o, al massimo, un’ora dopo il suo orario, e chi trasmette non sa chi lo ha chiesto.',
    pt: '- Quem emite pode agendar um direto e as pessoas podem pedir para ser avisadas: o título, a hora e as pessoas que o pediram ficam guardados só até o direto começar ou, no máximo, uma hora depois da sua hora, e quem emite não sabe quem o pediu.',
    'pt-br':
      '- Quem transmite pode agendar uma Live e as pessoas podem pedir para ser avisadas: o título, o horário e as pessoas que pediram ficam guardados só até a Live começar ou, no máximo, uma hora depois do seu horário, e quem transmite não sabe quem pediu.',
  } as const;
  const privacy = {
    en: '- **Scheduled Lives:** the title, the time and the people who asked to be reminded are kept only until the Live starts or, at the latest, an hour after its time; the host is not told who asked. They are not in your download once gone.',
    es: '- **Directos programados:** el título, la hora y las personas que pidieron aviso se guardan solo hasta que el directo empieza o, como máximo, una hora después de su hora; a quien emite no se le dice quién lo pidió. Una vez pasado, no está en tu descarga.',
    fr: '- **Directs programmés :** le titre, l’heure et les personnes qui ont demandé un rappel ne sont conservés que jusqu’au début du direct ou, au plus tard, une heure après son heure ; la personne qui diffuse ne sait pas qui l’a demandé. Une fois passé, il n’est plus dans ton téléchargement.',
    de: '- **Geplante Lives:** Titel, Zeit und die Personen, die eine Erinnerung wollten, werden nur bis zum Beginn des Lives oder spätestens eine Stunde nach seiner Zeit gespeichert; die übertragende Person erfährt nicht, wer es wollte. Danach sind sie nicht mehr in deinem Datenexport.',
    it: '- **Dirette programmate:** il titolo, l’orario e le persone che hanno chiesto un promemoria vengono conservati solo fino all’inizio della diretta o, al massimo, un’ora dopo il suo orario; chi trasmette non sa chi lo ha chiesto. Una volta passata, non è più nel tuo download.',
    pt: '- **Diretos agendados:** o título, a hora e as pessoas que pediram lembrete ficam guardados só até o direto começar ou, no máximo, uma hora depois da sua hora; quem emite não sabe quem o pediu. Depois disso, já não constam dos dados que descarregas.',
    'pt-br':
      '- **Lives agendadas:** o título, o horário e as pessoas que pediram lembrete ficam guardados só até a Live começar ou, no máximo, uma hora depois do seu horário; quem transmite não sabe quem pediu. Depois disso, não estão mais no seu download.',
  } as const;

  it.each(Object.keys(rules) as (keyof typeof rules)[])(
    'says in %s, once in the rules (under Lives) and once in the privacy text, that a scheduled Live and its reminders are kept only until it starts, and the host is not told who asked',
    (locale) => {
      const terms = swipeLegalDocument('swipe-terms', OWNER, locale).markdown;
      const policy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
      expect(terms.split(rules[locale])).toHaveLength(2);
      expect(policy.split(privacy[locale])).toHaveLength(2);
      expect(terms).not.toContain(privacy[locale]);
      expect(policy).not.toContain(rules[locale]);
      const before = terms.slice(0, terms.indexOf(rules[locale]));
      const heading = before.slice(before.lastIndexOf('\n## ') + 1).split('\n')[0];
      expect(heading).toMatch(/Live|Directos|Directs|Dirette|Transmiss/);
    },
  );
});

describe('What Swipe’s texts say about the answers of a Flash', () => {
  const words = {
    en: {
      poll: 'poll, a question or a slider',
      name: 'by name',
      end: [
        'those views, reactions and answers are always deleted',
        'views, reactions and answers are always deleted when the Flash ends (',
      ],
      report:
        'the report keeps every question that person answered on that Flash, and their texts, for the same time as any other report',
      backup: 'reactions and answers, and who watched a Live, are excluded from backups',
    },
    es: {
      poll: 'encuesta, una pregunta o un deslizador',
      name: 'con su nombre',
      end: [
        'esas vistas, reacciones y respuestas se borran siempre',
        'reacciones y respuestas de un Flash se eliminan siempre',
      ],
      report:
        'la denuncia conserva cada pregunta que esa persona respondió en ese Flash, y sus textos, durante el mismo tiempo que cualquier otra denuncia',
      backup: 'respuestas de Flash, y quién vio un Directo, no se incluyen en copias de seguridad',
    },
    fr: {
      poll: 'sondage, une question ou un curseur',
      name: 'avec son nom',
      end: [
        'ces vues, réactions et réponses sont toujours supprimées',
        'réactions et réponses d’un Flash sont toujours supprimées',
      ],
      report:
        'le signalement conserve chaque question à laquelle cette personne a répondu sur ce Flash, et ses textes, pendant la même durée que tout autre signalement',
      backup: 'réponses des Flashes, et qui a regardé un Direct, ne sont pas incluses',
    },
    de: {
      poll: 'Umfrage, eine Frage oder einen Schieberegler',
      name: 'mit Namen',
      end: [
        'diese Aufrufe, Reaktionen und Antworten werden immer gelöscht',
        'Reaktionen und Antworten eines Flashs werden immer gelöscht',
      ],
      report:
        'Die Meldung bewahrt jede Frage, die diese Person bei diesem Flash beantwortet hat, und ihre Texte genauso lange auf wie jede andere Meldung',
      backup:
        'Antworten von Flashes sowie wer eine Live-Übertragung gesehen hat, sind von Backups ausgenommen',
    },
    it: {
      poll: 'sondaggio, una domanda o un cursore',
      name: 'con il nome',
      end: [
        'queste visualizzazioni, reazioni e risposte vengono sempre eliminate',
        'reazioni e le risposte di un Flash vengono sempre eliminate',
      ],
      report:
        'la segnalazione conserva ogni domanda a cui quella persona ha risposto su quel Flash, e i suoi testi, per lo stesso tempo di qualsiasi altra segnalazione',
      backup: 'risposte dei Flash, e chi ha guardato una Diretta, sono escluse dai backup',
    },
    pt: {
      poll: 'sondagem, uma pergunta ou um cursor',
      name: 'com o nome',
      end: [
        'essas visualizações, reações e respostas são sempre eliminadas',
        'reações e respostas de um Flash são sempre eliminadas',
      ],
      report:
        'a denúncia guarda cada pergunta que essa pessoa respondeu nesse Flash, e os seus textos, durante o mesmo tempo que qualquer outra denúncia',
      backup: 'respostas de Flash, e quem viu uma transmissão em direto, não estão incluídas',
    },
    'pt-br': {
      poll: 'enquete, uma pergunta ou um slider',
      name: 'com o nome',
      end: [
        'essas visualizações, reações e respostas são sempre excluídas',
        'reações e respostas de um Flash são sempre excluídas',
      ],
      report:
        'a denúncia guarda cada pergunta que essa pessoa respondeu nesse Flash, e os textos dela, pelo mesmo tempo que qualquer outra denúncia',
      backup: 'respostas de Flashes, e quem assistiu a uma transmissão ao vivo, ficam fora',
    },
  } as const;

  it.each(Object.keys(words) as (keyof typeof words)[])(
    'tells in %s who sees the answers, when they go, the one exception and what the backups leave out',
    (locale) => {
      const terms = swipeLegalDocument('swipe-terms', OWNER, locale).markdown;
      const policy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
      const say = words[locale];
      expect(terms).toContain(say.poll);
      expect(policy).toContain(say.poll);
      expect(policy).toContain(say.name);
      for (const phrase of say.end) expect(policy).toContain(phrase);
      expect(policy).toContain(say.report);
      expect(policy).toContain(say.backup);
    },
  );

  it('moves no terms version for it: the information changes, nobody accepts again', async () => {
    const { SWIPE_TERMS_VERSION } = await import('@/lib/swipe-terms');
    expect(SWIPE_TERMS_VERSION).toBe('2026-12-27.1');
  });
});
