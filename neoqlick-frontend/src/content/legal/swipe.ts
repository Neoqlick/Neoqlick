import type { AppLocale, SiteLocale } from '@/i18n/routing';
import { CONTACT_EMAIL } from '@/lib/brand';
import { callsAndSafetySections } from './adult-safety';
import { type LegalDocument, type LegalOwner } from './index';
import { neoqlickOwnerLines } from './neoqlick';
import { de } from './swipe-texts/de';
import { fr } from './swipe-texts/fr';
import { it } from './swipe-texts/it';
import { pt } from './swipe-texts/pt';
import { ptBr } from './swipe-texts/pt-br';

/** Swipe's own terms of use and privacy policy. */
export type SwipeLegalPage = 'swipe-terms' | 'swipe-privacy';

/** What a translated text is written with: the operator's details, the contact link and the page's locale (for the takedown link). */
export type SwipeLegalContext = { ownerLines: string; mail: string; locale: AppLocale };

/** Swipe's terms and privacy policy in one of the four translated languages. */
export type SwipeLegalTexts = {
  /** The terms keep the date of their version; the privacy policy has its own. */
  updated: { terms: string; privacy: string };
  terms: { title: string; description: string; markdown: (c: SwipeLegalContext) => string };
  privacy: { title: string; description: string; markdown: (c: SwipeLegalContext) => string };
};

/** English and Spanish are written below; the other four languages translate the English text. */
const TRANSLATED: Partial<Record<AppLocale, SwipeLegalTexts>> = { fr, de, it, pt, 'pt-br': ptBr };

const UPDATED = { es: '2 de enero de 2027', en: '2 January 2027' } as const;
/** The privacy policy has its own date: it changed (the nicknames of who joins a Live) before the terms did. */
const PRIVACY_UPDATED = { es: '2 de enero de 2027', en: '2 January 2027' } as const;
const MAIL = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;

function terms(owner: LegalOwner, locale: SiteLocale): string {
  if (locale === 'es') {
    return `## Quién presta el servicio

Swipe (swipe.neoqlick.com) es un servicio de:

${neoqlickOwnerLines(owner, locale)}

## Solo para mayores de 18 años

Swipe contiene desnudos y contenido sexual explícito. Para entrar declaras que tienes al menos 18 años (y la mayoría de edad de tu país, si es mayor) y que quieres ver este contenido. Si no es así, no entres. La edad la declara cada persona: no la comprobamos antes de que entres. Cerramos cualquier cuenta que creamos de un menor y retiramos sus fotos.

## Tu cuenta

Necesitas una cuenta verificada por correo. Eres responsable de lo que hagas con ella. Verificarte es opcional y no hace falta para usar Swipe. Si quieres la insignia de «Verificado», envías una foto tuya que solo ve el equipo (qué foto, cuánto se guarda y quién la ve lo explican la política de privacidad y la pantalla de verificación). Es una sola verificación para las tres apps +18 de Neoqlick. Un perfil sin la insignia no ha sido comprobado por el equipo.

## Lo que subes

- Solo fotos **tuyas**, en las que apareces **solo tú**, tomadas por ti o con tu permiso, y solo si eres mayor de edad.
- Nada de terceros, menores, violencia, actos no consentidos, contenido ilegal, datos de contacto ni publicidad.
- Las fotos se publican en cuanto las subes: el equipo no mira nada antes. Las fotos nuevas no llevan marca de agua; las subidas antes conservan la suya hasta que las reemplaces o las borres.
- Otros miembros de Swipe ven en tu tarjeta y en tu perfil (swipe.neoqlick.com/tu-usuario) tu nombre de usuario, la insignia, tus fotos, tu edad, género y país, intereses y frase; nunca el año en que naciste ni lo que buscas. Puedes bloquear a cualquier persona desde su perfil.
- Sigues siendo dueño de tus fotos. Nos das permiso, no exclusivo y gratuito, para guardarlas y mostrarlas a otros miembros dentro de Swipe mientras no las borres. Puedes borrarlas cuando quieras.
- Al subir una foto, un vídeo o un Flash confirmas que solo apareces tú, que tienes 18 años o más, que la hiciste tú o aceptaste que te la hicieran, y que quieres que esté aquí. Cualquiera que vea un Flash puede capturarlo, y eso no se puede impedir.

## Flash

- Un Flash es una foto efímera (dura como máximo 24 horas) sujeta a las mismas normas que el resto de fotos: solo mayor de edad, solo tú, y sin terceros ni contenido ilegal o no consentido.
- Al publicarlo eliges quién puede verlo (el mazo o solo tus matches) y cómo se abre (una sola vez por persona o durante su ventana de 24 horas). Mientras esté activo puedes ver quién lo ha abierto, recibir reacciones o respuestas de tus matches y borrarlo en cualquier momento. Puedes añadir una encuesta, una pregunta o un deslizador: quien responde lo sabe antes, y tú ves por su nombre quién ha respondido y qué. Una mención a un match solo la ven esa persona y tú.
- Un Flash se muestra durante 24 horas; después su imagen se guarda en tu archivo privado hasta que la borres o borres tu cuenta, salvo que desactives el archivo; nunca se muestra a nadie más salvo que la pongas en un Destacado. No se guardan los Flashes que borras, los de una sola vista ni los que el equipo oculta o retira. Desactivar el archivo en tu perfil solo detiene el guardado de los Flashes nuevos: lo que ya está en tu archivo sigue ahí hasta que lo borres, uno a uno, varios a la vez o todo el archivo.
- Un Destacado es una colección con nombre de Flashes de tu archivo que decides mostrar en tu perfil. Cada Flash conserva su audiencia: solo lo ve quien habría podido abrirlo, sin bloqueos entre vosotros. Nadie recibe un aviso de quién lo ha visto y tú no ves a nadie; se puede denunciar y bloquear como un Flash. Se muestra solo la imagen, sin pegatinas interactivas. Puedes borrarlo cuando quieras.
- Aunque el visor avisa en modo de una sola vista y bloquea el cacheo en el navegador, técnicamente no podemos impedir capturas de pantalla.
- Un Flash denunciado por menor de edad o falta de consentimiento —o incluido en una solicitud de retirada por esos motivos, robo o contenido ilegal— se oculta al momento para revisión del equipo. Si retiramos un Flash o suspendemos tu cuenta, te avisamos en tus avisos de moderación y por correo, y puedes apelar durante 6 meses.

## Ahora

- «Ahora» te permite indicar que estás disponible en una ciudad concreta durante 60 o 120 minutos con una intención y una nota opcional de hasta 80 caracteres. Nunca pedimos GPS ni la ubicación de tu dispositivo.
- No escribas datos de contacto, lugares concretos ni direcciones en tu nota. Mientras «Ahora» esté activo tus filtros de búsqueda permanecen bloqueados y puedes detener tu disponibilidad en cualquier momento con un solo toque.
- Si dos personas se marcan interés mutuo en «Ahora», se crea un match normal (con un recordatorio de seguridad durante 48 horas) y se aplican las mismas normas de respeto y denuncia del resto de Swipe. El equipo puede finalizar una disponibilidad activa si incumple las normas y te lo comunicará en tus avisos de moderación.

## Directos (Lives)

- Los Directos te permiten emitir vídeo y audio en tiempo real para otros miembros adultos de Swipe (todo el mazo o solo tus matches), con comentarios y reacciones en directo. Un directo se graba durante 30 días en el archivo privado de quien emite, salvo que quien emite desactive la grabación antes de empezar. Solo se graba la cámara y el micrófono de quien emite: nunca a los espectadores, ni a las personas invitadas (salvo una voz que suene por el altavoz de quien emite), ni los comentarios, las preguntas o los corazones. Solo quien emite abre una grabación. El equipo solo abre una mientras está retenida: porque se denunció el Directo, porque el equipo lo terminó o suspendió la cuenta, o porque lo exige una orden. Mientras está retenida, quien emite no puede verla ni borrarla; cuando el equipo la libera, quien emite la tiene al menos 7 días más, salvo que ya la hubiera borrado. Quien emite puede descargarla y no debe compartir lo que muestre a otra persona sin su consentimiento. Si no está retenida, quien emite puede borrarla en cualquier momento.
- Debes ser mayor de edad, aparecer con consentimiento pleno y respetar las mismas normas que en el resto de Swipe: nada de menores, terceros sin permiso, violencia, actos no consentidos ni datos de contacto en el título o los comentarios. No podemos impedir técnicamente que un espectador grabe su pantalla.
- Quien emite puede expulsar o bloquear a cualquier espectador en cualquier momento y terminar el directo con un solo toque. Una denuncia por menor de edad o falta de consentimiento finaliza el directo al instante como precaución automática y genera un aviso de moderación apelable durante 6 meses.
- Quien emite puede ocultar los comentarios que contengan palabras que elija: un comentario oculto lo sigue viendo la persona que lo escribió. Quien emite también puede nombrar moderadores a espectadores durante ese directo: pueden expulsar a espectadores y desactivar los comentarios, pero no terminar el directo.
- Antes de emitir puedes probar tu cámara y tu micrófono en un ensayo: solo estás tú, nadie más puede verlo y no se guarda nada.
- Quien emite puede programar un directo y las personas pueden pedir que se les avise: el título, la hora y quienes lo pidieron se guardan solo hasta que el directo empieza o, como máximo, una hora después de su hora, y a quien emite no se le dice quién lo pidió.

## Cómo te comportas

Un «me gusta» o un «pasar» es sobre la persona, no sobre una foto: vale para todas sus fotos y sigue valiendo aunque la persona añada o borre fotos. A quien pasas puede volver a salirte a los 30 días. Una denuncia, en cambio, es sobre la foto que ves, y esa persona no te vuelve a salir.

Respeta a los demás: nada de acoso, amenazas, insistencia tras un «no», chantaje ni pedir dinero. No guardes, captures ni difundas las fotos de otros: es ilegal y supone el cierre de tu cuenta, además de las acciones legales que procedan. En el chat no se pueden compartir teléfonos, correos, enlaces ni otras apps hasta que cada uno haya enviado unos cuantos mensajes.

## Moderación, denuncias y retirada

Puedes denunciar cualquier foto o chat. Lo que se denuncia lo mira una persona del equipo; una foto denunciada por menor de edad, falta de consentimiento o robo se oculta al momento, hasta que se decide. Cualquiera, aunque no tenga cuenta, puede pedir que retiremos una foto en [swipe.neoqlick.com/${locale}/takedown](/${locale}/swipe/takedown); la ocultamos al momento si da su referencia y respondemos en 24 horas. Si retiramos algo tuyo o suspendemos tu cuenta, te decimos el motivo por correo y puedes contestarnos para pedir que lo revisemos (Reglamento de Servicios Digitales).

## Lo que no garantizamos

Swipe es gratuito y se ofrece tal cual. Hacemos lo posible por que funcione y por actuar sobre lo que se denuncia, pero no podemos garantizar que nadie haga capturas de pantalla ni responder de lo que otros miembros hagan fuera de Swipe. No respondemos de lo que no dependa de nosotros, salvo en lo que la ley no permita excluir.

## Cambios y baja

Podemos cambiar estas condiciones; si es un cambio importante, te pediremos que las aceptes de nuevo al entrar. Puedes darte de baja cuando quieras borrando tu cuenta en «Mi cuenta»: se borra todo, también las fotos.

## Ley aplicable

Estas condiciones se rigen por la legislación española. Para cualquier duda o queja, escríbenos a ${MAIL}.`;
  }
  return `## Who provides the service

Swipe (swipe.neoqlick.com) is a service of:

${neoqlickOwnerLines(owner, locale)}

## Adults only (18+)

Swipe contains nudity and explicit sexual content. By entering you declare that you are at least 18 (and of legal age in your country, if higher) and want to see this content. If not, do not enter. The age is declared by each person: we do not check it before you enter. We close any account we believe belongs to a minor and remove its photos.

## Your account

You need an account with a verified email. You are responsible for what you do with it. Verifying is optional and Swipe does not need it. If you want the "Verified" badge, you send a photo of yourself that only the team sees (which photo, how long it is kept and who sees it are explained in the privacy policy and on the verification screen). It is one verification for all three of Neoqlick's 18+ apps. A profile without the badge has not been checked by the team.

## What you upload

- Only photos **of yourself**, where **only you** appear, taken by you or with your permission, and only if you are an adult.
- No third parties, minors, violence, non-consensual acts, illegal content, contact details or advertising.
- Photos are published as soon as you upload them: the team looks at nothing beforehand. New photos carry no watermark; photos uploaded earlier keep theirs until you replace or delete them.
- Other Swipe members see on your card and on your profile (swipe.neoqlick.com/your-username) your username, the badge, your photos, your age, gender and country, interests and sentence; never the year you were born or whom you look for. You can block anyone from their profile.
- You still own your photos. You give us a free, non-exclusive permission to store and show them to other members inside Swipe until you delete them. You can delete them whenever you like.
- By uploading a photo, video or Flash you confirm that only you appear, that you are 18 or older, that you took it or agreed to it being taken, and that you want it here. Anyone who sees a Flash can capture it, and that cannot be prevented.

## Flash

- A Flash is an ephemeral photo (lasting at most 24 hours) subject to the same rules as profile photos: adults only, only yourself, no third parties, and no illegal or non-consensual content.
- When publishing you choose who can see it (the deck or only your matches) and how it opens (once per person or during its 24-hour window). While active you can see who opened it, receive reactions or replies from matches, and delete it at any time. You can add a poll, a question or a slider: people are told before they answer, and you see by name who answered and what. A mention of a match is seen only by that person and by you.
- A Flash is shown for 24 hours; its picture is then saved to your private archive until you delete it or delete your account, unless you turn the archive off; it is never shown to anyone else unless you put it in a Highlight. Flashes you delete, ones that can be opened once and ones the team hides or removes are not saved. Turning the archive off in your profile only stops saving new Flashes: what is already in your archive stays there until you delete it, one by one, several at once or the whole archive.
- A Highlight is a named collection of Flashes from your archive that you choose to show on your profile. Each Flash keeps its audience: only people who could have opened it can see it, with no block between you. Nobody is told who watched and you see nobody; it can be reported and blocked like a Flash. Only the picture is shown, without interactive stickers. You can delete it whenever you like.
- Although the viewer warns in view-once mode and prevents browser caching, we cannot technically prevent screenshots.
- A Flash reported by a member for a minor or non-consensual content — or covered by a takedown request for those reasons, theft or illegal content — is hidden at once for team review. If we remove a Flash or suspend your account, we inform you in your moderation notices and by email, and you can appeal for 6 months.

## Now

- "Now" lets you show that you are available in a chosen city for 60 or 120 minutes with an intention and an optional note of up to 80 characters. We never ask for GPS or your device location.
- Do not write contact details, specific venues or addresses in your note. While "Now" is active your search filters stay locked, and you can turn off your availability at any time in one tap.
- When two people mark mutual interest in "Now", a regular match chat opens (with a 48-hour safety reminder), subject to the same behaviour and reporting rules as the rest of Swipe. The team may end an active availability that breaks the rules and will notify you in your moderation notices.

## Live broadcasts

- Live broadcasts let you stream real-time video and audio to other adult Swipe members (the deck or only your matches), with live comments and reactions. A Live is recorded to the host's private archive for 30 days, unless the host turns the recording off before starting. Only the host's camera and microphone are recorded: never the viewers, never guests (apart from a voice that the host's speaker plays), and never comments, questions or hearts. Only the host opens a recording. The team opens one only while it is held: because the Live was reported, because the team ended it or suspended the account, or because an order requires it. While it is held, the host can neither see nor delete it; once the team releases it, the host has it for at least 7 more days, unless they had already deleted it. The host may download it and must not share what shows another person without that person's consent. Unless it is held, the host may delete it at any time.
- You must be an adult, appear with full consent and follow the same rules as the rest of Swipe: no minors, no non-consenting third parties, no violence, no illegal content and no contact details in titles or comments. We cannot technically prevent a viewer from recording their screen.
- The host can kick or block any viewer at any time and end the broadcast in one tap. A report for a minor or non-consensual content ends the broadcast immediately as an automatic precaution and creates a moderation notice you can appeal for 6 months.
- The host can hide comments that contain words they choose: a hidden comment still shows to the person who wrote it. The host can also name viewers as moderators for that Live: they can remove viewers and turn comments off, but they cannot end the Live.
- Before going live you can try your camera and microphone in a practice: only you are in it, nobody else can see it, and nothing of it is kept.
- A host may schedule a Live and people may ask to be reminded: the title, the time and the people who asked are kept only until the Live starts or, at the latest, an hour after its time, and the host is not told who asked.

## How you behave

A like or a pass is about the person, not about one photo: it counts for all of their photos and stays whether they add or delete photos. Someone you pass may come up again after 30 days. A report, in contrast, is about the photo you are looking at, and that person does not come up again.

Respect others: no harassment, threats, pushing after a "no", blackmail or asking for money. Do not save, capture or share other people's photos: it is illegal and gets your account closed, besides any legal action. In the chat, phone numbers, emails, links and other apps can't be shared until each of you has sent a few messages.

## Moderation, reports and removal

You can report any photo or chat. What is reported is looked at by a person on the team; a photo reported as a minor, without consent or stolen is hidden at once, until it is decided. Anyone, even without an account, can ask us to remove a photo at [swipe.neoqlick.com/${locale}/takedown](/${locale}/swipe/takedown); we hide it at once when they give its reference and answer within 24 hours. If we remove something of yours or suspend your account, we email you the reason and you can reply to ask us to review it (Digital Services Act).

## What we don't guarantee

Swipe is free and offered as is. We do our best to keep it working and to act on what is reported, but we can't guarantee that nobody takes screenshots, nor answer for what other members do outside Swipe. We are not liable for what is beyond our control, except where the law does not allow it to be excluded.

## Changes and leaving

We may change these terms; for an important change we will ask you to accept them again when you enter. You can leave whenever you like by deleting your account in "My account": everything is deleted, photos included.

## Governing law

These terms are governed by Spanish law. For any question or complaint, write to us at ${MAIL}.`;
}

function privacy(owner: LegalOwner, locale: SiteLocale): string {
  if (locale === 'es') {
    return `## Responsable del tratamiento

${neoqlickOwnerLines(owner, locale)}

## Datos especialmente protegidos

Las fotos íntimas y lo que indicas sobre a quién quieres ver revelan aspectos de tu **vida sexual u orientación sexual**, datos de categoría especial (artículo 9 del RGPD). Solo los tratamos con tu **consentimiento explícito** (artículo 9.2.a), que das al entrar en Swipe y al rellenar tu perfil. Puedes retirarlo cuando quieras borrando la foto, el dato o tu cuenta.

## Qué datos tratamos y para qué

- **Cuenta:** nombre, correo, contraseña (con hash) e idioma, para darte acceso (artículo 6.1.b).
- **Edad:** das tu fecha de nacimiento una sola vez, al crear tu cuenta de Neoqlick (y puedes corregirla en el perfil de tu cuenta), pero **solo guardamos el año**, para el filtro de edad y para mostrar tu edad (nunca el año) a otros miembros de Swipe, en tu tarjeta y en tu perfil. Las cuentas anteriores a este cambio la dan una vez, en la página para completar la cuenta.
- **Perfil:** nombre de usuario, género y país (opcional), que pertenecen a tu cuenta de Neoqlick y son los mismos en Cruising, Swipe y Videochat (otros miembros de Swipe ven tu país, género y edad en tu tarjeta y en tu perfil); y, en Swipe, a quién quieres ver, intereses, una frase y tus filtros y preferencias.
- **Foto de verificación (opcional):** solo si quieres la insignia de «Verificado»: una foto tuya de cuerpo entero y sin ropa, enviada con tu consentimiento explícito, que puedes retirar cuando quieras. Se guarda en privado mientras tengas la cuenta y la verificación siga vigente; solo la ven miembros del equipo con el rol de administración y cada vez que la abren queda registrado. El equipo puede compararla con fotos denunciadas como robadas, con la misma apertura registrada. Se borra cuando retiras la verificación, cuando la retira o la rechaza el equipo, cuando la sustituyes o cuando borras tu cuenta (se conserva 24 horas, sin que nadie pueda abrirla, si el equipo ya la había abierto). Si el equipo ve que la persona puede ser menor de edad, la foto se aparta, nadie puede abrirla y se guarda hasta 90 días solo para entregarla a las autoridades, por nuestra obligación legal de comunicarlo, aunque borres tu cuenta. La verificación se comparte con las otras apps +18 de Neoqlick; el texto completo está en «Seguridad entre las apps +18 de Neoqlick».
- **Fotos y Flashes:** las guardamos sin metadatos (sin datos de la cámara ni ubicación) y con una huella para impedir que una imagen retirada se vuelva a subir. En un Flash también guardamos quién lo ha abierto, sus reacciones y, si tiene una encuesta, una pregunta o un deslizador, cada respuesta con el nombre de quien la dio (el autor la ve con su nombre; una mención solo la ven la persona mencionada y el autor) mientras esté activo; esas vistas, reacciones y respuestas se borran siempre al terminar el Flash (aunque la imagen del Flash quede retenida para revisión por una denuncia o solicitud de retirada abierta). La única excepción es cuando el autor denuncia a alguien que ha respondido: la denuncia conserva cada pregunta que esa persona respondió en ese Flash, y sus textos, durante el mismo tiempo que cualquier otra denuncia.
- **Archivo y Destacados:** Un Flash se muestra durante 24 horas; después su imagen se guarda en tu archivo privado hasta que la borres o borres tu cuenta, salvo que desactives el archivo; nunca se muestra a nadie más salvo que la pongas en un Destacado. Nadie más ve tu archivo, salvo el equipo si se denuncia, y no guarda vistas, reacciones ni respuestas. Un Destacado (su nombre, su portada y los Flashes que contiene) se guarda hasta que lo borres o borres tu cuenta; lo ven las personas que habrían podido abrir cada Flash, y no se registra quién lo ha visto. Puedes borrar un Flash del archivo, varios a la vez o todo el archivo en cualquier momento.
- **Lugar de un Flash:** Si añades un lugar a un Flash, pedimos a tu dispositivo su ubicación una vez para sugerirte lugares cercanos. La posición se redondea a unos 100 m, y esa posición y lo que escribes para buscar un lugar se envían a nuestro servidor y al servicio de búsqueda de OpenStreetMap que usamos (Photon); ninguno de los dos se guarda. Solo se guarda con el Flash el lugar que eliges, y todas las personas que pueden ver el Flash pueden ver el lugar y abrir su página. Cuando abres la página de un lugar, los registros del servidor guardan la dirección de la página, la zona del mapa que muestra y tu IP durante 14 días, como en cualquier otra página.
- **Actividad:** a qué personas das «me gusta» o «me encanta» y a cuáles pasas, tu disponibilidad temporal en «Ahora» (solo la ciudad elegida, la intención, la nota opcional y tus elecciones mientras dure la sesión, que se eliminan al terminar o detenerla), los metadatos básicos de un Directo (título, audiencia, recuento de espectadores, horas de inicio y fin y los totales de personas, corazones, comentarios y matches nuevos que ve el anfitrión al terminar, sin decir de quién; los últimos 30 comentarios solo viven en memoria mientras dura el directo), los matches, los mensajes, los avisos de moderación, las apelaciones, las denuncias y las solicitudes de retirada. El vídeo y el audio de un Directo pasan por el servidor de retransmisión de Neoqlick, así que quien emite no ve la dirección IP de quien mira ni al revés. Lo que se graba de un Directo está en el punto siguiente. Quien está en un Directo ve los nombres de usuario de las personas que entran. Si te pones en cámara junto a quien emite, tu imagen y tu voz se muestran en directo a todas las personas del Directo, y guardamos 30 días, con el Directo, quién estuvo en cámara y cuándo (nunca la imagen ni la voz). Si alguien denuncia una tarjeta de «Ahora» o un Directo, guardamos una captura de texto en la denuncia y la borramos a los 30 días de decidirse; en el caso de un Directo, la transcripción de los últimos comentarios solo se conserva si alguien lo denuncia. Un Directo que compartes en un chat es una tarjeta que se guarda como cualquier mensaje y nunca muestra quién lo está viendo. Los moderadores que nombra quien emite ven, igual que esa persona, los nombres de usuario de quienes están viendo. Las preguntas solo las ve quien emite y no se guardan en ningún sitio salvo que muestre una. Si quien emite te nombra moderador, guardamos en qué directo y cuándo, hasta 30 minutos después de que termine; está en tu descarga sin quién te nombró.
- **Grabaciones de Directos:** salvo que quien emite la desactive antes de empezar, un Directo se graba en el archivo privado de quien emite: solo su cámara y su micrófono, nunca a los espectadores, ni a las personas invitadas (salvo una voz que suene por el altavoz de quien emite), ni los comentarios, las preguntas o los corazones. La finalidad es el archivo propio de quien emite y la seguridad. Solo quien emite abre la grabación. El equipo solo la abre mientras está retenida: porque se denunció el Directo, porque el equipo lo terminó o suspendió la cuenta, o porque lo exige una orden; cada apertura queda registrada antes del primer byte. Mientras está retenida, quien emite no puede verla ni borrarla y se guarda hasta que el equipo la libera; una vez liberada, quien emite la tiene al menos 7 días más, salvo que ya la hubiera borrado. Si no, se guarda 30 días. No la escaneamos ni la analizamos. Está en nuestro propio servidor y no en las copias de seguridad. Si no está retenida, quien emite puede borrarla en cualquier momento, y al borrar tu cuenta se borra; una grabación que borras se oculta al instante y se elimina del servidor en pocos minutos, y nunca antes de que hayan pasado 30 minutos desde que terminó el Directo, que es el tiempo durante el que aún se puede denunciar. La base legal es el consentimiento de quien emite, dado en cada inicio (artículo 6.1.a). Una grabación también puede revelar la vida sexual o la orientación sexual de quien emite, datos de categoría especial, que solo tratamos con su consentimiento explícito, dado en ese mismo momento (artículo 9.2.a).
- **Palabras ocultas:** las palabras que eliges para ocultar comentarios en tus Directos son privadas: nadie más las ve. Se guardan hasta que las quites o borres tu cuenta, y se incluyen cuando descargas tus datos.
- **Ensayo:** un ensayo solo lo ve quien emite y no se guarda: no está en tu descarga.
- **Directos programados:** el título, la hora y las personas que pidieron aviso se guardan solo hasta que el directo empieza o, como máximo, una hora después de su hora; a quien emite no se le dice quién lo pidió. Una vez pasado, no está en tu descarga.
- **Notificaciones:** el centro de notificaciones guarda, de cada una, su tipo, la app, una referencia interna y, cuando la causó una persona, quién, cuándo llegó y cuándo se leyó, **durante 30 días, leída o no, y luego la borra**. Si activas las notificaciones push, la suscripción de tu dispositivo se guarda hasta que la quites o el servicio de push informe de que ya no existe; la zona horaria de tu navegador se guarda solo para aplicar las horas de silencio y el límite diario.
- **Seguridad:** la dirección IP y el navegador de cada sesión (interés legítimo, artículo 6.1.f).

## Notificaciones push

El texto de una notificación push nunca nombra la app, a una persona ni el contenido: solo dice que tienes algo nuevo. **Tu dispositivo puede mostrar igualmente qué sitio o app instalada la envió.** En un navegador compartido, un dispositivo push se queda hasta que se quite o se cierre la sesión de su sitio. Puedes desactivar las notificaciones por tipo y por app; por defecto se aplica un límite diario, se pueden activar horas de silencio y las decisiones del equipo se muestran siempre en el centro de notificaciones.

## Correos y notificaciones

Te escribimos cuando el equipo decide sobre tu verificación o retira una foto tuya, cuando tienes un match, un «me encanta» o mensajes sin leer. Los correos nunca incluyen fotos, nombres de usuario ni mensajes. Puedes desactivar los de matches, «me encanta» y mensajes en tu perfil; las decisiones del equipo te las enviamos siempre.

## Quién ve tus datos

Tus fotos publicadas las ven otros miembros adultos de Swipe, con tu nombre de usuario, género, intereses y frase; nunca tu nombre ni tu correo. La foto de verificación solo la ve el equipo, y las fotos ocultas solo el equipo y quien las subió. El equipo también ve lo que se denuncia. No vendemos ni cedemos datos a nadie, salvo obligación legal (por ejemplo, ante una orden judicial o para denunciar contenido de menores). El único encargado del tratamiento es **OVHcloud**, que aloja el servicio, la base de datos y el correo en servidores de la Unión Europea. Cuando pides lugares cercanos para un Flash o buscas uno, el servicio de búsqueda de OpenStreetMap que usamos (Photon) recibe la posición redondeada y lo que escribes.

## Cuánto tiempo los guardamos

Mientras tengas la cuenta. Las fotos que borras y las rechazadas se eliminan del servidor en menos de 6 horas, salvo una foto oculta o con una denuncia o solicitud de retirada abierta: solo la ve el equipo hasta que se decide, y 30 días como máximo tras la decisión; si se decide retirarla, queda su huella (no la foto) para que no vuelva a subirse. Las vistas, reacciones y respuestas de un Flash se eliminan siempre cuando el Flash termina (el texto de una respuesta denunciada queda en su denuncia); la imagen de un Flash borrado, o de uno que termina y no se guarda en tu archivo, también se elimina automáticamente, salvo si está oculto o tiene una denuncia o solicitud de retirada abierta, caso en el que el equipo retiene la imagen en privado hasta 30 días tras la decisión (o mientras exista una retención legal en casos graves, incluso si borras tu cuenta). Tu archivo y tus Destacados se guardan hasta que los borres o borres tu cuenta. La foto de verificación se guarda mientras tengas la cuenta y la verificación siga vigente; se borra cuando la retiras, cuando se rechaza o se pierde, cuando la sustituyes o cuando borras tu cuenta (24 horas más si el equipo ya la había abierto; la foto de una posible persona menor de edad se aparta hasta 90 días para entregarla a las autoridades). Al terminar un match se borra su chat. Al borrar tu cuenta se borra todo (los archivos, en menos de 6 horas), salvo la huella de las imágenes retiradas por infringir las normas y la evidencia retenida en casos graves pendientes o bajo orden legal. Las copias de seguridad se eliminan a los 14 días (las vistas, reacciones y respuestas de Flash, y quién vio un Directo, no se incluyen en copias de seguridad).

## Tus derechos

Puedes descargar tus datos (incluidos los metadatos de tus Directos, la lista de tus Flashes archivados, tus Destacados y los lugares que elegiste) y borrar tu cuenta desde «Mi cuenta». También puedes pedirnos acceder a tus datos, rectificarlos, suprimirlos, limitar u oponerte a su tratamiento o recibirlos en un formato portable escribiendo a ${MAIL}. Si crees que no los hemos tratado bien, puedes reclamar ante la Agencia Española de Protección de Datos ([aepd.es](https://www.aepd.es)).

## Cookies

Solo cookies técnicas: \`NEXT_LOCALE\` (idioma) y \`cq_at\` / \`cq_rt\` (sesión iniciada). Sin publicidad ni análisis.`;
  }
  return `## Data controller

${neoqlickOwnerLines(owner, locale)}

## Specially protected data

Intimate photos and what you say about whom you want to see reveal your **sex life or sexual orientation**, special category data (article 9 GDPR). We only process them with your **explicit consent** (article 9.2.a), which you give when you enter Swipe and by filling in your profile. You can withdraw it at any time by deleting the photo, the detail or your account.

## What data we process and why

- **Account:** name, email, password (hashed) and language, to give you access (article 6.1.b).
- **Age:** you give your date of birth once, when you create your Neoqlick account (and can correct it in your account’s profile), but **we only keep the year**, for the age filter and to show your age (never the year) to other Swipe members, on your card and on your profile. Accounts created before this change give it once, on the account’s completion page.
- **Profile:** username, gender and country (optional), which belong to your Neoqlick account and are the same in Cruising, Swipe and Videochat (other Swipe members see your country, gender and age on your card and on your profile); and, in Swipe, whom you want to see, interests, a sentence and your filters and preferences.
- **Verification photo (optional):** only if you want the "Verified" badge: one full-body photo of you without clothes, sent on your explicit consent, which you can withdraw at any time. It is kept privately while you have the account and the verification stands; only team members with the administration role see it and every time they open it is logged. The team may compare it with photos reported as stolen, through the same logged opening. It is deleted when you withdraw the verification, when the team withdraws or rejects it, when you replace it or when you delete your account (kept 24 hours, with nobody able to open it, if the team had already opened it). If the team sees that the person may be under 18, the photo is set apart, nobody can open it and it is kept for up to 90 days only to hand over to the authorities, on our legal duty to report it, even if you delete your account. The verification is shared with Neoqlick's other 18+ apps; the full text is in "Safety across Neoqlick's 18+ apps".
- **Photos and Flashes:** stored without metadata (no camera data or location) and with a fingerprint so a removed image can't be uploaded again. For a Flash we also keep who opened it, its reactions and, if it has a poll, a question or a slider, each answer with the name of the person who gave it (the author sees it by name; a mention is seen only by the person mentioned and the author) while it is active; those views, reactions and answers are always deleted when the Flash ends (even if the Flash image itself is held by the team under an open report or removal request). The one exception is when the author reports someone who answered: the report keeps every question that person answered on that Flash, and their texts, for the same time as any other report.
- **Archive and Highlights:** A Flash is shown for 24 hours; its picture is then saved to your private archive until you delete it or delete your account, unless you turn the archive off; it is never shown to anyone else unless you put it in a Highlight. Nobody else sees your archive, except the team if it is reported, and it keeps no views, reactions or answers. A Highlight (its name, its cover and the Flashes in it) is kept until you delete it or delete your account; the people who could have opened each Flash can watch it, and nobody is recorded as having watched. You can delete a Flash from the archive, several at once or the whole archive at any time.
- **Place on a Flash:** If you add a place to a Flash, we ask your device for its location once to suggest nearby places. The position is rounded to about 100 m, and that position and what you type to look for a place are sent to our server and to the OpenStreetMap search service we use (Photon); neither is stored. Only the place you choose is saved with the Flash, and everyone who can see the Flash can see the place and open its page. When you open a place's page, the server's logs keep the address of the page, the map area it shows and your IP address for 14 days, like any other page.
- **Activity:** the people you like, love or pass, your temporary "Now" availability (only the chosen city, intention, optional note and your choices while active, all deleted when it expires or you stop it), basic Live broadcast metadata (title, audience, viewer count, start/end times and the totals of people, hearts, comments and new matches that the host sees at the end, without saying whose; the last 30 live comments stay only in memory while the stream is active), matches, messages, moderation notices, appeals, reports and removal requests. The video and audio of a Live pass through Neoqlick's relay server, so the host never sees a viewer's IP address and a viewer never sees the host's. What is recorded of a Live is described in the next item. People in a Live see the nicknames of those who join. If you go on camera next to the host, your picture and voice are shown live to everyone in the Live, and we keep who was on camera and when for 30 days with the Live (never the picture or the voice). When a "Now" card or Live broadcast is reported, a text snapshot is kept on the report and deleted 30 days after the decision; for a Live, the transcript of the last comments is kept only if someone reports it. A Live you share in a chat is a card kept like any message, and it never shows who is watching. The moderators a host names see, like the host, the nicknames of those who are watching. Questions are seen only by the host and kept nowhere unless the host shows one. If a host names you a moderator, we keep in which Live and when, until 30 minutes after it ends; it is in your download without who named you.
- **Live recordings:** unless the host turns it off before starting, a Live is recorded to the host's private archive: only the host's camera and microphone, never the viewers, never guests (apart from a voice that the host's speaker plays), and never comments, questions or hearts. The purpose is the host's own archive and safety. Only the host opens the recording. The team opens it only while it is held: because the Live was reported, because the team ended it or suspended the account, or because an order requires it; each opening is logged before the first byte. While it is held the host can neither see nor delete it, and it is kept until the team releases it; once released, the host has it for at least 7 more days, unless they had already deleted it. Otherwise it is kept for 30 days. We do not scan or analyse it. It stays on our own server and is not in the backups. Unless it is held, the host can delete it at any time, and deleting your account deletes it; a recording you delete is hidden at once and removed from the server within minutes, and never before 30 minutes have passed since the Live ended, which is how long the Live can still be reported. The lawful basis is the host's consent, given at each start (article 6.1.a). A recording can also reveal the host's sex life or sexual orientation, special category data, which we process only on the host's explicit consent, given at the same moment (article 9.2.a).
- **Hidden words:** the words you choose to hide comments with in your Live broadcasts are private: nobody else sees them. They are kept until you remove them or delete your account, and they are included when you download your data.
- **Practice:** a practice is seen only by the host and is not kept: it is not in your download.
- **Scheduled Lives:** the title, the time and the people who asked to be reminded are kept only until the Live starts or, at the latest, an hour after its time; the host is not told who asked. They are not in your download once gone.
- **Notifications:** the notification centre keeps, for each notification, its kind, the app, an internal reference, and, where one person caused it, who, when it arrived and when it was read, **for 30 days, read or not, and then deletes it**. If you turn on push notifications, your device's subscription is kept until you remove it or the push service reports it gone; your browser's time zone is stored only to apply quiet hours and the daily limit.
- **Security:** the IP address and browser of each session (legitimate interest, article 6.1.f).

## Push notifications

A push notification's text never names the app, a person or the content: it only says that you have something new. **Your device may still show which site or installed app sent it.** On a shared browser, a push device stays until it is removed or its site is signed out of. You can turn notifications off per kind and per app; a daily limit applies by default, quiet hours can be turned on, and the team's decisions are always shown in the notification centre.

## Emails and notifications

We write when the team decides on your verification or removes a photo of yours, and when you have a match, a love or unread messages. Emails never include photos, usernames or messages. You can turn off the match, love and message emails in your profile; the team's decisions are always sent.

## Who sees your data

Your published photos are seen by other adult Swipe members, with your username, gender, interests and sentence; never your name or email. The verification photo is only seen by the team, and hidden photos only by the team and whoever uploaded them. The team also sees what is reported. We don't sell or hand over data to anyone, unless the law requires it (for example, a court order or reporting content involving minors). The only data processor is **OVHcloud**, which hosts the service, the database and the email on servers in the European Union. When you ask for nearby places for a Flash or search for one, the OpenStreetMap search service we use (Photon) receives the rounded position and what you type.

## How long we keep it

While you have the account. Photos you delete and rejected ones are erased from the server within 6 hours, except a photo that is hidden or has an open report or removal request: only the team sees it until that is decided, and for 30 days at most after the decision; if it is decided to remove it, its fingerprint (not the photo) stays so it can't be uploaded again. A Flash's views, reactions and answers are always deleted when the Flash ends (the text of an answer that was reported stays in its report); the image of a Flash you delete, or of one that ends and is not saved to your archive, is also deleted automatically, except when it is hidden or has an open report or removal request, in which case the team holds the image privately for up to 30 days after the decision (or while an active legal hold applies in serious cases, even if you delete your account). Your archive and your Highlights are kept until you delete them or delete your account. The verification photo is kept while you have the account and the verification stands; it is deleted when you withdraw it, when it is rejected or lost, when you replace it or when you delete your account (24 more hours if the team had already opened it; a photo of a possible minor is set apart for up to 90 days to hand over to the authorities). Ending a match deletes its chat. Deleting your account deletes everything (files within 6 hours), except the fingerprint of images removed for breaking the rules and held evidence for open serious cases or legal holds. Backups are deleted after 14 days (Flash views, reactions and answers, and who watched a Live, are excluded from backups).

## Your rights

You can download your data (including the metadata of your Live broadcasts, the list of your archived Flashes, your Highlights and the places you chose) and delete your account from "My account". You can also ask to access, correct or delete your data, restrict or object to its processing, or receive it in a portable format by writing to ${MAIL}. If you think we have mishandled it, you can complain to the Spanish Data Protection Agency ([aepd.es](https://www.aepd.es)).

## Cookies

Technical cookies only: \`NEXT_LOCALE\` (language) and \`cq_at\` / \`cq_rt\` (signed in). No advertising or analytics.`;
}

export function swipeLegalDocument(
  page: SwipeLegalPage,
  owner: LegalOwner,
  locale: AppLocale,
): LegalDocument {
  const translated = TRANSLATED[locale];
  if (translated) {
    const text = page === 'swipe-terms' ? translated.terms : translated.privacy;
    const safety = callsAndSafetySections(
      page === 'swipe-terms' ? 'terms' : 'privacy',
      locale,
      MAIL,
    );
    const ownerLines = neoqlickOwnerLines(owner, locale);
    return {
      title: text.title,
      description: text.description,
      updated: page === 'swipe-terms' ? translated.updated.terms : translated.updated.privacy,
      markdown: `${text.markdown({ ownerLines, mail: MAIL, locale })}\n\n${safety}`,
    };
  }
  return writtenDocument(page, owner, locale === 'es' ? 'es' : 'en');
}

function writtenDocument(
  page: SwipeLegalPage,
  owner: LegalOwner,
  locale: SiteLocale,
): LegalDocument {
  const es = locale === 'es';
  return page === 'swipe-terms'
    ? {
        title: es ? 'Condiciones de uso de Swipe' : 'Swipe terms of use',
        description: es
          ? 'Quién puede usar Swipe, qué se puede subir, cómo moderamos y cómo darte de baja.'
          : 'Who can use Swipe, what can be uploaded, how we moderate and how to leave.',
        updated: UPDATED[locale],
        markdown: `${terms(owner, locale)}\n\n${callsAndSafetySections('terms', locale, MAIL)}`,
      }
    : {
        title: es ? 'Política de privacidad de Swipe' : 'Swipe privacy policy',
        description: es
          ? 'Qué datos trata Swipe, con qué base legal, cuánto tiempo y cómo ejercer tus derechos.'
          : 'What data Swipe handles, on what legal basis, for how long and how to use your rights.',
        updated: PRIVACY_UPDATED[locale],
        markdown: `${privacy(owner, locale)}\n\n${callsAndSafetySections('privacy', locale, MAIL)}`,
      };
}
