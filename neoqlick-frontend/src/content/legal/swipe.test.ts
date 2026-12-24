import { describe, expect, it } from 'vitest';
import { swipeLegalDocument } from './swipe';

const OWNER = { name: 'Test Owner' };

describe('Swipe privacy text about Live broadcasts', () => {
  it('says the video goes through the relay, nothing is recorded, the transcript is kept only on a report and the export has the metadata', () => {
    const en = swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown;
    expect(en).toContain("pass through Neoqlick's relay server");
    expect(en).toMatch(/never sees a viewer's IP address and a viewer never sees the host's/);
    expect(en).toContain('nothing is recorded');
    expect(en).toContain('transcript of the last comments is kept only if someone reports it');
    expect(en).toContain('(including the metadata of your Live broadcasts, ');

    const es = swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown;
    expect(es).toContain('pasan por el servidor de retransmisión de Neoqlick');
    expect(es).toContain('no ve la dirección IP de quien mira ni al revés');
    expect(es).toContain('no se graba nada');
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
      'If you add a place to a Flash, we ask your device for its location once to suggest nearby places. The position is rounded to about 100 m and sent to our server and to the OpenStreetMap search service we use (Photon); it is not stored. Only the place you choose is saved with the Flash, and everyone who can see the Flash can see the place and open its page.',
    );
    expect(swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown).toContain(
      'Si añades un lugar a un Flash, pedimos a tu dispositivo su ubicación una vez para sugerirte lugares cercanos. La posición se redondea a unos 100 m y se envía a nuestro servidor y al servicio de búsqueda de OpenStreetMap que usamos (Photon); no se guarda. Solo se guarda con el Flash el lugar que eliges, y todas las personas que pueden ver el Flash pueden ver el lugar y abrir su página.',
    );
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
      "and a viewer never sees the host's, and nothing is recorded. People in a Live see the nicknames of those who join. If you go on camera next to the host, your picture and voice are shown live to everyone in the Live, and we keep who was on camera and when for 30 days with the Live (never the picture or the voice). When",
    );

    const es = swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown;
    expect(es).toContain(
      'mientras dura el directo), los matches, los mensajes, los avisos de moderación, las apelaciones, las denuncias y las solicitudes de retirada. El vídeo y el audio de un Directo',
    );
    expect(es).toContain(
      'ni al revés, y no se graba nada. Quien está en un Directo ve los nombres de usuario de las personas que entran. Si te pones en cámara junto a quien emite, tu imagen y tu voz se muestran en directo a todas las personas del Directo, y guardamos 30 días, con el Directo, quién estuvo en cámara y cuándo (nunca la imagen ni la voz). Si alguien',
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
