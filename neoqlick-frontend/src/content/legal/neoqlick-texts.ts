import type { AppLocale } from '@/i18n/routing';

/**
 * Neoqlick's own legal texts: the legal notice, the privacy
 * policy of the account and the terms of use of the account, in the six languages of its portal.
 * A section is [heading, body]; `{owner}` is the operator's details list, `{mail}` the contact
 * address. The apps' own terms and privacy policies (Cruising, Swipe, Videochat) are separate.
 */
export type NeoqlickDoc = {
  title: string;
  description: string;
  sections: [heading: string, body: string][];
};

export type NeoqlickTexts = {
  updated: string;
  owner: { owner: string; taxId: string; address: string; email: string; website: string };
  legal: NeoqlickDoc;
  privacy: NeoqlickDoc;
  terms: NeoqlickDoc;
};

const en: NeoqlickTexts = {
  updated: '19 December 2026',
  owner: {
    owner: 'Owner',
    taxId: 'Tax ID',
    address: 'Address',
    email: 'Email',
    website: 'Website',
  },
  legal: {
    title: 'Legal notice',
    description: 'Who is responsible for Neoqlick and the conditions of use of this website.',
    sections: [
      [
        'Owner',
        'As required by article 10 of Spanish Law 34/2002 on information society services and e-commerce (LSSI-CE), these are the details of the person responsible for this website:\n\n{owner}\n\nNeoqlick is the trade name under which its owner offers Cruising, Swipe and Videochat. It is not a company.',
      ],
      [
        'Purpose',
        'This website presents Neoqlick’s apps, which are for adults only (18+), and the legal texts that apply to them. There is no contact form and no sales: the way to reach us is email.',
      ],
      [
        'Conditions of use',
        'By browsing the website you agree to use it in good faith and in accordance with the law. You may not try to access private areas without authorisation, interfere with how it works or use its contents for unlawful purposes.',
      ],
      [
        'Intellectual property',
        'The texts, design, logo and code of this website belong to its owner or are used under licence. You may quote or link to the contents stating their origin; for any other use, write to us first. Names and brands of third parties belong to their owners.\n\nIP Geolocation by [DB-IP](https://db-ip.com). This product includes IP to Country Lite data created by DB-IP.com, available under the Creative Commons Attribution 4.0 licence.',
      ],
      [
        'Liability',
        'We take care that the information is correct and up to date, but we cannot guarantee that it contains no errors. The website may link to third-party pages over whose contents we have no control.',
      ],
      [
        'Applicable law',
        'These conditions are governed by Spanish law. If you have any question, write to {mail}.',
      ],
    ],
  },
  privacy: {
    title: 'Privacy policy',
    description:
      'How Neoqlick handles the data of your account: what we keep, why, for how long and your rights.',
    sections: [
      [
        'Who is responsible',
        'The controller of the data of your Neoqlick account is:\n\n{owner}\n\nThis policy covers the account and this website. Each app (Cruising, Swipe, Videochat) has its own privacy policy for what you do in it.',
      ],
      [
        'What we keep',
        '- **Account:** your email, your password (only as a hash that cannot be reversed), your username (the same in Cruising, Swipe and Videochat; in Videochat the people you talk to see it unless it is hidden in that app’s privacy settings), your gender and country if you give them, and the version of the terms you accepted and when. An older account may keep an older Cruising name until it changes its username.\n- **Verification photo (optional):** only if you ask for the "Verified" badge: one full-body photo of you without clothes, sent on your explicit consent and kept privately while the account and the verification stand; only team members with the administration role see it and every opening is logged. The details are in the terms and the privacy policy of each 18+ app.\n- **Sessions and security:** the devices that are signed in (browser, approximate time and IP address), sign-in attempts and the security events of your account, so we can protect it and show you where it is open.\n- **Server logs:** every request to our servers is recorded with the IP address, the address requested (the page or content opened), the browser and the time, for security and to stop abuse, and kept 14 days; passwords and what you write or send in forms and messages are never written to them; a search typed on the map is part of the address requested.\n- **Passkeys and two-step verification:** the public part of each passkey and the data the second step needs.\n- **Your age:** you give your date of birth once, when you sign up (and can correct it in your account’s profile); we check that you are 18 or older and **only keep the year**. Each app then asks only for its rules and your consent. Accounts created before this change give it once, on the account’s completion page.\n- **Videochat:** the people you talk to see the country you connect from, deduced from your connection and not stored.',
      ],
      [
        'Why and on what basis',
        'To create and run your account (performance of the terms you accept), to keep it and the apps secure and prevent abuse (our legitimate interest, article 6.1.f GDPR) and to comply with the law when it requires it.',
      ],
      [
        'Push notifications',
        'The notification centre keeps, for each notification, its kind, the app, an internal reference, and, where one person caused it, who, when it arrived and when it was read, **for 30 days, read or not, and then deletes it**. If you turn on push notifications, your device’s subscription is kept until you remove it or the push service reports it gone; your browser’s time zone is stored only to apply quiet hours and the daily limit.\n\nA push notification’s text never names the app, a person or the content: it only says that you have something new. **Your device may still show which site or installed app sent it.** On a shared browser, a push device stays until it is removed or its site is signed out of. You can turn notifications off per kind and per app; a daily limit applies by default, quiet hours can be turned on, and the team’s decisions are always shown in the notification centre.',
      ],
      [
        'Cookies and storage',
        'We only use the cookies the account needs to work: the session cookies (httpOnly, only for the host you are on, never shared between hosts) and a short-lived one while signing in. There are no advertising or tracking cookies on this website; its visit statistics are cookieless and anonymous. The apps with ads (Swipe, Videochat) say what their ad provider does in their own policies.',
      ],
      [
        'How long',
        'Your account data lasts as long as the account does. Sessions end when they expire or when you sign out; security records are kept for a limited time and then deleted. When you delete your account, we delete it together with your data in the apps.',
      ],
      [
        'Who receives the data',
        'We do not sell data. The processors we use are OVHcloud (hosting and email) and Cloudflare (the Turnstile check that tells people from bots when you sign up or in). They act on our instructions.',
      ],
      [
        'Your rights',
        'You can access, correct, download and delete your data from your account settings (data export and account deletion), and you can object to or limit its processing by writing to {mail}. You may also complain to the Spanish data protection agency (aepd.es).',
      ],
      [
        'Linked profiles',
        'The switches of linked profiles are on your account, on the page "Linked profiles", one for Cruising and one for Swipe; both are off until you turn them on. When both are on, anyone who can see your Cruising profile sees a link to your Swipe profile, and anyone who can see your Swipe profile sees a link to your Cruising profile, so they learn that you use both apps. Nothing else crosses: no photo, bio or badge. We store the switch, the date and the version of the text you read, only while it is on; turning it off or deleting your account deletes it, and we keep no history of the choice. Each switch is its own explicit consent (articles 6.1.a and 9.2.a GDPR), separate from the terms, and you can withdraw it at any time.',
      ],
      [
        'Video calls',
        'From a Swipe match or a Cruising conversation you can call the other person. We never record a call. We keep a **call log** (the app, who called whom, from which match or conversation, when the call started, was answered and ended, and how it ended) for **30 days, and then delete it**, to handle reports; it is included in the export of your data and is deleted at once if you delete your account. Details are in the privacy policy of each app.',
      ],
      [
        'Adults only',
        'Neoqlick is for people aged 18 or older. If we find out that an account belongs to a minor, we close it and delete its data.',
      ],
    ],
  },
  terms: {
    title: 'Terms of use',
    description:
      'The conditions of the Neoqlick account that gives access to Cruising, Swipe and Videochat.',
    sections: [
      [
        'Who may use Neoqlick',
        'Neoqlick is only for adults. You must be 18 or older to create an account or use any of its apps, and by signing up you confirm that you are.',
      ],
      [
        'Your account',
        'One person, one account. Give a real email address you can read, choose a strong password (a passkey and two-step verification make it safer) and keep your sign-in details to yourself. You are responsible for what happens with your account. If you think someone else has access to it, change your password and sign out everywhere from your account settings.',
      ],
      [
        'How you behave',
        'Treat people with respect. Do not use Neoqlick for anything illegal, to harass anyone, to impersonate someone, to publish content involving minors or content shared without consent, or to send spam. Each app has its own rules, which you accept the first time you enter it, and they apply on top of these terms.',
      ],
      [
        'Suspension and closing',
        'If you break these terms or the rules of an app, we may limit or suspend your access, in all the apps when the reason is serious. You can delete your account at any time from your account settings.',
      ],
      [
        'The apps',
        'Cruising, Swipe and Videochat are offered as they are, free of charge and without guarantees of availability. We may change or stop them; when a change affects you, we will tell you in advance whenever we can.',
      ],
      [
        'Liability',
        'Within what the law allows, we are not liable for what members do or for losses that were not foreseeable when you accepted these terms. Nothing here limits the rights that the law gives you as a consumer.',
      ],
      [
        'Changes and law',
        'When these terms change in a way that matters, we publish a new version and ask you to accept it. They are governed by Spanish law. Questions: {mail}.',
      ],
    ],
  },
};

const es: NeoqlickTexts = {
  updated: '19 de diciembre de 2026',
  owner: {
    owner: 'Titular',
    taxId: 'NIF',
    address: 'Dirección',
    email: 'Correo electrónico',
    website: 'Sitio web',
  },
  legal: {
    title: 'Aviso legal',
    description: 'Quién es el responsable de Neoqlick y las condiciones de uso de este sitio web.',
    sections: [
      [
        'Datos del titular',
        'En cumplimiento del artículo 10 de la Ley 34/2002, de servicios de la sociedad de la información y de comercio electrónico (LSSI-CE), estos son los datos del responsable de este sitio web:\n\n{owner}\n\nNeoqlick es el nombre comercial con el que su titular ofrece Cruising, Swipe y Videochat. No es una sociedad mercantil.',
      ],
      [
        'Objeto',
        'Este sitio presenta las apps de Neoqlick, solo para adultos (+18), y los textos legales que les aplican. No hay formulario de contacto ni ventas: la forma de contactar con nosotros es el correo electrónico.',
      ],
      [
        'Condiciones de uso',
        'Al navegar por el sitio aceptas usarlo de buena fe y de acuerdo con la ley. No está permitido intentar acceder a áreas privadas sin autorización, alterar su funcionamiento ni usar sus contenidos con fines ilícitos.',
      ],
      [
        'Propiedad intelectual',
        'Los textos, el diseño, el logotipo y el código de este sitio pertenecen a su titular o se usan con licencia. Puedes citar o enlazar los contenidos indicando su origen; para cualquier otro uso, escríbenos antes. Los nombres y marcas de terceros pertenecen a sus respectivos propietarios.\n\nIP Geolocation by [DB-IP](https://db-ip.com). Este producto incluye datos IP to Country Lite creados por DB-IP.com, disponibles bajo la licencia Creative Commons Atribución 4.0.',
      ],
      [
        'Responsabilidad',
        'Cuidamos que la información publicada sea correcta y esté al día, pero no podemos garantizar que no contenga errores. El sitio puede enlazar a páginas de terceros, sobre cuyos contenidos no tenemos control.',
      ],
      [
        'Legislación aplicable',
        'Estas condiciones se rigen por la legislación española. Si tienes cualquier duda, escríbenos a {mail}.',
      ],
    ],
  },
  privacy: {
    title: 'Política de privacidad',
    description:
      'Cómo trata Neoqlick los datos de tu cuenta: qué guardamos, para qué, durante cuánto tiempo y tus derechos.',
    sections: [
      [
        'Quién es el responsable',
        'El responsable del tratamiento de los datos de tu cuenta de Neoqlick es:\n\n{owner}\n\nEsta política cubre la cuenta y este sitio web. Cada app (Cruising, Swipe, Videochat) tiene su propia política de privacidad para lo que haces en ella.',
      ],
      [
        'Qué guardamos',
        '- **Cuenta:** tu correo electrónico, tu contraseña (solo como un hash que no se puede revertir), tu nombre de usuario (el mismo en Cruising, Swipe y Videochat; en Videochat lo ven las personas con las que hablas, salvo que esté oculto en la privacidad de esa app), tu género y país si los das, y la versión de las condiciones que aceptaste y cuándo. Una cuenta anterior puede conservar un nombre de Cruising más antiguo hasta que cambie su nombre de usuario.\n- **Foto de verificación (opcional):** solo si pides la insignia de «Verificado»: una foto tuya de cuerpo entero y sin ropa, enviada con tu consentimiento explícito y guardada en privado mientras la cuenta y la verificación sigan vigentes; solo la ven miembros del equipo con el rol de administración y cada apertura queda registrada. Los detalles están en las condiciones y en la política de privacidad de cada app +18.\n- **Sesiones y seguridad:** los dispositivos con la sesión iniciada (navegador, hora aproximada y dirección IP), los intentos de inicio de sesión y los eventos de seguridad de tu cuenta, para protegerla y mostrarte dónde está abierta.\n- **Registros de los servidores:** cada petición a nuestros servidores se registra con la dirección IP, la dirección solicitada (la página o el contenido abierto), el navegador y la hora, por seguridad y para evitar abusos, y se conserva 14 días; las contraseñas y lo que escribes o envías en formularios y mensajes nunca se escriben en ellos; una búsqueda escrita en el mapa forma parte de la dirección solicitada.\n- **Passkeys y verificación en dos pasos:** la parte pública de cada passkey y los datos que necesita el segundo paso.\n- **Tu edad:** das tu fecha de nacimiento una sola vez, al registrarte (y puedes corregirla en el perfil de tu cuenta); comprobamos que tienes 18 años o más y **solo guardamos el año**. Después, cada app solo pide sus normas y tu consentimiento. Las cuentas anteriores a este cambio la dan una vez, en la página para completar la cuenta.\n- **Videochat:** las personas con las que hablas ven el país desde el que te conectas, deducido de tu conexión y sin guardarlo.',
      ],
      [
        'Para qué y con qué base',
        'Para crear y mantener tu cuenta (ejecución de las condiciones que aceptas), para mantenerla a ella y a las apps seguras y evitar abusos (nuestro interés legítimo, artículo 6.1.f RGPD) y para cumplir la ley cuando lo exige.',
      ],
      [
        'Notificaciones push',
        'El centro de notificaciones guarda, de cada una, su tipo, la app, una referencia interna y, cuando la causó una persona, quién, cuándo llegó y cuándo se leyó, **durante 30 días, leída o no, y luego la borra**. Si activas las notificaciones push, la suscripción de tu dispositivo se guarda hasta que la quites o el servicio de push informe de que ya no existe; la zona horaria de tu navegador se guarda solo para aplicar las horas de silencio y el límite diario.\n\nEl texto de una notificación push nunca nombra la app, a una persona ni el contenido: solo dice que tienes algo nuevo. **Tu dispositivo puede mostrar igualmente qué sitio o app instalada la envió.** En un navegador compartido, un dispositivo push se queda hasta que se quite o se cierre la sesión de su sitio. Puedes desactivar las notificaciones por tipo y por app; por defecto se aplica un límite diario, se pueden activar horas de silencio y las decisiones del equipo se muestran siempre en el centro de notificaciones.',
      ],
      [
        'Cookies y almacenamiento',
        'Solo usamos las cookies que la cuenta necesita para funcionar: las de sesión (httpOnly, solo para el sitio en el que estás, nunca compartidas entre sitios) y una de corta duración al iniciar sesión. No hay cookies publicitarias ni de seguimiento en este sitio web; sus estadísticas de visitas no usan cookies y son anónimas. Las apps con anuncios (Swipe, Videochat) explican en sus propias políticas lo que hace su proveedor de publicidad.',
      ],
      [
        'Durante cuánto tiempo',
        'Los datos de tu cuenta duran lo que dure la cuenta. Las sesiones terminan cuando caducan o cuando cierras sesión; los registros de seguridad se guardan un tiempo limitado y luego se borran. Cuando eliminas tu cuenta, la borramos junto con tus datos en las apps.',
      ],
      [
        'Quién recibe los datos',
        'No vendemos datos. Los encargados del tratamiento que usamos son OVHcloud (alojamiento y correo) y Cloudflare (la comprobación Turnstile que distingue personas de bots al registrarte o iniciar sesión). Actúan siguiendo nuestras instrucciones.',
      ],
      [
        'Tus derechos',
        'Puedes acceder a tus datos, corregirlos, descargarlos y borrarlos desde los ajustes de tu cuenta (exportación de datos y eliminación de la cuenta), y puedes oponerte a su tratamiento o pedir su limitación escribiendo a {mail}. También puedes reclamar ante la Agencia Española de Protección de Datos (aepd.es).',
      ],
      [
        'Perfiles vinculados',
        'Los interruptores de los perfiles vinculados están en tu cuenta, en la página «Perfiles vinculados», uno para Cruising y otro para Swipe; los dos están apagados hasta que los actives. Cuando los dos están activados, cualquiera que pueda ver tu perfil de Cruising ve un enlace a tu perfil de Swipe, y cualquiera que pueda ver tu perfil de Swipe ve un enlace a tu perfil de Cruising, así que sabe que usas las dos apps. No se cruza nada más: ni foto, ni biografía, ni insignia. Guardamos el interruptor, la fecha y la versión del texto que leíste, solo mientras está activado; al apagarlo o al borrar tu cuenta se borra, y no guardamos ningún historial de la decisión. Cada interruptor es un consentimiento explícito propio (artículos 6.1.a y 9.2.a del RGPD), separado de las condiciones, y puedes retirarlo cuando quieras.',
      ],
      [
        'Videollamadas',
        'Desde un match de Swipe o una conversación de Cruising puedes llamar a la otra persona. Nunca grabamos una llamada. Guardamos un **registro de llamadas** (la app, quién llamó a quién, desde qué match o conversación, cuándo empezó, se contestó y terminó la llamada, y cómo terminó) durante **30 días, y luego lo borramos**, para atender denuncias; se incluye en la exportación de tus datos y se borra al instante si eliminas tu cuenta. Los detalles están en la política de privacidad de cada app.',
      ],
      [
        'Solo para adultos',
        'Neoqlick es para personas de 18 años o más. Si descubrimos que una cuenta pertenece a un menor, la cerramos y borramos sus datos.',
      ],
    ],
  },
  terms: {
    title: 'Condiciones de uso',
    description:
      'Las condiciones de la cuenta de Neoqlick que da acceso a Cruising, Swipe y Videochat.',
    sections: [
      [
        'Quién puede usar Neoqlick',
        'Neoqlick es solo para adultos. Debes tener 18 años o más para crear una cuenta o usar cualquiera de sus apps, y al registrarte confirmas que los tienes.',
      ],
      [
        'Tu cuenta',
        'Una persona, una cuenta. Da un correo real que puedas leer, elige una contraseña fuerte (una passkey y la verificación en dos pasos la hacen más segura) y no compartas tus datos de acceso. Eres responsable de lo que ocurra con tu cuenta. Si crees que otra persona tiene acceso a ella, cambia la contraseña y cierra sesión en todas partes desde los ajustes de tu cuenta.',
      ],
      [
        'Cómo te comportas',
        'Trata a las personas con respeto. No uses Neoqlick para nada ilegal, para acosar a nadie, para suplantar a alguien, para publicar contenido que implique a menores o que se comparta sin consentimiento, ni para enviar spam. Cada app tiene sus propias reglas, que aceptas la primera vez que entras, y se aplican además de estas condiciones.',
      ],
      [
        'Suspensión y cierre',
        'Si incumples estas condiciones o las reglas de una app, podemos limitar o suspender tu acceso, en todas las apps cuando el motivo es grave. Puedes eliminar tu cuenta en cualquier momento desde los ajustes de tu cuenta.',
      ],
      [
        'Las apps',
        'Cruising, Swipe y Videochat se ofrecen tal cual, gratis y sin garantías de disponibilidad. Podemos cambiarlas o dejar de ofrecerlas; cuando un cambio te afecte, te avisaremos con antelación siempre que podamos.',
      ],
      [
        'Responsabilidad',
        'Dentro de lo que permite la ley, no respondemos de lo que hagan los miembros ni de pérdidas que no fueran previsibles cuando aceptaste estas condiciones. Nada de lo aquí escrito limita los derechos que la ley te da como consumidor.',
      ],
      [
        'Cambios y legislación',
        'Cuando estas condiciones cambien de forma relevante, publicaremos una versión nueva y te pediremos que la aceptes. Se rigen por la legislación española. Dudas: {mail}.',
      ],
    ],
  },
};

const fr: NeoqlickTexts = {
  updated: '19 décembre 2026',
  owner: {
    owner: 'Responsable',
    taxId: 'N° fiscal',
    address: 'Adresse',
    email: 'E-mail',
    website: 'Site web',
  },
  legal: {
    title: 'Mentions légales',
    description: 'Qui est responsable de Neoqlick et les conditions d’utilisation de ce site.',
    sections: [
      [
        'Responsable',
        'Conformément à l’article 10 de la loi espagnole 34/2002 sur les services de la société de l’information et le commerce électronique (LSSI-CE), voici les coordonnées du responsable de ce site :\n\n{owner}\n\nNeoqlick est le nom commercial sous lequel son titulaire propose Cruising, Swipe et Videochat. Ce n’est pas une société.',
      ],
      [
        'Objet',
        'Ce site présente les applications de Neoqlick, réservées aux adultes (18+), et les textes juridiques qui s’y appliquent. Il n’y a ni formulaire de contact ni vente : pour nous joindre, écrivez-nous par e-mail.',
      ],
      [
        'Conditions d’utilisation',
        'En naviguant sur le site, vous acceptez de l’utiliser de bonne foi et dans le respect de la loi. Il est interdit d’essayer d’accéder sans autorisation à des espaces privés, de perturber son fonctionnement ou d’en utiliser les contenus à des fins illicites.',
      ],
      [
        'Propriété intellectuelle',
        'Les textes, le design, le logo et le code de ce site appartiennent à son titulaire ou sont utilisés sous licence. Vous pouvez citer ou lier les contenus en indiquant leur origine ; pour tout autre usage, écrivez-nous d’abord. Les noms et marques de tiers appartiennent à leurs propriétaires.\n\nIP Geolocation by [DB-IP](https://db-ip.com). Ce produit comprend des données IP to Country Lite créées par DB-IP.com, disponibles sous la licence Creative Commons Attribution 4.0.',
      ],
      [
        'Responsabilité',
        'Nous veillons à ce que les informations soient exactes et à jour, mais nous ne pouvons garantir l’absence d’erreurs. Le site peut renvoyer vers des pages de tiers dont nous ne maîtrisons pas le contenu.',
      ],
      [
        'Droit applicable',
        'Ces conditions sont régies par le droit espagnol. Pour toute question, écrivez à {mail}.',
      ],
    ],
  },
  privacy: {
    title: 'Politique de confidentialité',
    description:
      'Comment Neoqlick traite les données de votre compte : ce que nous conservons, pourquoi, combien de temps et vos droits.',
    sections: [
      [
        'Qui est responsable',
        'Le responsable du traitement des données de votre compte Neoqlick est :\n\n{owner}\n\nCette politique couvre le compte et ce site. Chaque application (Cruising, Swipe, Videochat) a sa propre politique de confidentialité pour ce que vous y faites.',
      ],
      [
        'Ce que nous conservons',
        '- **Compte :** votre e-mail, votre mot de passe (uniquement sous forme de hachage irréversible), votre nom d’utilisateur (le même dans Cruising, Swipe et Videochat ; dans Videochat, les personnes avec qui vous parlez le voient, sauf s’il est masqué dans la confidentialité de cette application), votre genre et votre pays si vous les indiquez, et la version des conditions acceptée, avec la date. Un compte antérieur peut garder un ancien nom Cruising jusqu’à ce qu’il change de nom d’utilisateur.\n- **Photo de vérification (facultative) :** uniquement si tu demandes le badge « Vérifié » : une photo de toi en pied et sans vêtements, envoyée avec ton consentement explicite et conservée en privé tant que le compte et la vérification sont valables ; seuls les membres de l’équipe ayant le rôle d’administration la voient et chaque ouverture est enregistrée. Les détails figurent dans les conditions et la politique de confidentialité de chaque application 18+.\n- **Sessions et sécurité :** les appareils connectés (navigateur, heure approximative et adresse IP), les tentatives de connexion et les événements de sécurité de votre compte, pour le protéger et vous montrer où il est ouvert.\n- **Journaux des serveurs :** chaque requête adressée à nos serveurs est enregistrée avec l’adresse IP, l’adresse demandée (la page ou le contenu ouvert), le navigateur et l’heure, pour la sécurité et pour empêcher les abus, et conservée 14 jours ; les mots de passe et ce que vous écrivez ou envoyez dans les formulaires et les messages n’y sont jamais inscrits ; une recherche saisie sur la carte fait partie de l’adresse demandée.\n- **Passkeys et vérification en deux étapes :** la partie publique de chaque passkey et les données nécessaires à la seconde étape.\n- **Votre âge :** vous indiquez votre date de naissance une seule fois, à l’inscription (et pouvez la corriger dans le profil de votre compte) ; nous vérifions que vous avez 18 ans ou plus et **ne conservons que l’année**. Ensuite, chaque application ne demande que ses règles et votre consentement. Les comptes antérieurs à ce changement l’indiquent une fois, sur la page de finalisation du compte.\n- **Videochat :** les personnes avec qui vous parlez voient le pays depuis lequel vous vous connectez, déduit de votre connexion et non conservé.',
      ],
      [
        'Pourquoi et sur quelle base',
        'Pour créer et faire fonctionner votre compte (exécution des conditions que vous acceptez), pour le protéger ainsi que les applications et prévenir les abus (notre intérêt légitime, article 6.1.f du RGPD) et pour respecter la loi lorsqu’elle l’exige.',
      ],
      [
        'Notifications push',
        'Le centre de notifications conserve, pour chacune, son type, l’app, une référence interne et, lorsqu’une personne en est à l’origine, de qui il s’agit, quand elle est arrivée et quand elle a été lue, **pendant 30 jours, lue ou non, puis la supprime**. Si vous activez les notifications push, l’abonnement de votre appareil est conservé jusqu’à ce que vous le retiriez ou que le service push indique qu’il n’existe plus ; le fuseau horaire de votre navigateur n’est conservé que pour appliquer les heures de silence et la limite quotidienne.\n\nLe texte d’une notification push ne nomme jamais l’app, une personne ni le contenu : il dit seulement que vous avez du nouveau. **Votre appareil peut tout de même afficher quel site ou quelle app installée l’a envoyée.** Sur un navigateur partagé, un appareil push reste jusqu’à ce qu’il soit retiré ou que la session de son site soit fermée. Vous pouvez désactiver les notifications par type et par app ; une limite quotidienne s’applique par défaut, des heures de silence peuvent être activées et les décisions de l’équipe s’affichent toujours dans le centre de notifications.',
      ],
      [
        'Cookies et stockage',
        'Nous n’utilisons que les cookies nécessaires au fonctionnement du compte : les cookies de session (httpOnly, propres à l’hôte où vous vous trouvez, jamais partagés entre hôtes) et un cookie de courte durée pendant la connexion. Il n’y a ni cookie publicitaire ni cookie de suivi sur ce site ; ses statistiques de visite n’utilisent pas de cookies et sont anonymes. Les applications avec publicité (Swipe, Videochat) précisent dans leurs propres politiques ce que fait leur fournisseur de publicité.',
      ],
      [
        'Combien de temps',
        'Les données de votre compte durent autant que le compte. Les sessions se terminent à leur expiration ou à votre déconnexion ; les journaux de sécurité sont conservés pour une durée limitée puis supprimés. Lorsque vous supprimez votre compte, nous le supprimons avec vos données dans les applications.',
      ],
      [
        'Qui reçoit les données',
        'Nous ne vendons pas de données. Nos sous-traitants sont OVHcloud (hébergement et e-mail) et Cloudflare (la vérification Turnstile qui distingue les personnes des robots à l’inscription et à la connexion). Ils agissent selon nos instructions.',
      ],
      [
        'Vos droits',
        'Vous pouvez accéder à vos données, les corriger, les télécharger et les supprimer depuis les paramètres de votre compte (export des données et suppression du compte), et vous opposer à leur traitement ou en demander la limitation en écrivant à {mail}. Vous pouvez aussi introduire une réclamation auprès de l’autorité espagnole de protection des données (aepd.es) ou de votre autorité nationale.',
      ],
      [
        'Profils liés',
        'Les interrupteurs des profils liés se trouvent dans votre compte, sur la page « Profils liés » : un pour Cruising et un pour Swipe ; les deux sont désactivés tant que vous ne les activez pas. Lorsque les deux sont activés, toute personne qui peut voir votre profil Cruising voit un lien vers votre profil Swipe, et toute personne qui peut voir votre profil Swipe voit un lien vers votre profil Cruising, et apprend ainsi que vous utilisez les deux applications. Rien d’autre ne passe : ni photo, ni bio, ni badge. Nous conservons l’interrupteur, la date et la version du texte que vous avez lu, seulement tant qu’il est activé ; le désactiver ou supprimer votre compte l’efface, et nous ne gardons aucun historique de ce choix. Chaque interrupteur est un consentement explicite à part entière (articles 6.1.a et 9.2.a du RGPD), distinct des conditions, et vous pouvez le retirer à tout moment.',
      ],
      [
        'Appels vidéo',
        'Depuis un match de Swipe ou une conversation de Cruising, tu peux appeler l’autre personne. Nous n’enregistrons jamais un appel. Nous conservons un **journal des appels** (l’application, qui a appelé qui, depuis quel match ou quelle conversation, quand l’appel a commencé, a été décroché et s’est terminé, et comment il s’est terminé) pendant **30 jours, puis nous le supprimons**, pour traiter les signalements ; il est inclus dans l’export de tes données et supprimé immédiatement si tu supprimes ton compte. Les détails figurent dans la politique de confidentialité de chaque application.',
      ],
      [
        'Réservé aux adultes',
        'Neoqlick est réservé aux personnes de 18 ans ou plus. Si nous découvrons qu’un compte appartient à un mineur, nous le fermons et supprimons ses données.',
      ],
    ],
  },
  terms: {
    title: 'Conditions d’utilisation',
    description:
      'Les conditions du compte Neoqlick qui donne accès à Cruising, Swipe et Videochat.',
    sections: [
      [
        'Qui peut utiliser Neoqlick',
        'Neoqlick est réservé aux adultes. Vous devez avoir 18 ans ou plus pour créer un compte ou utiliser l’une de ses applications, et en vous inscrivant vous confirmez que c’est le cas.',
      ],
      [
        'Votre compte',
        'Une personne, un compte. Indiquez une adresse e-mail réelle que vous pouvez lire, choisissez un mot de passe solide (une passkey et la vérification en deux étapes le renforcent) et gardez vos identifiants pour vous. Vous êtes responsable de ce qui se passe avec votre compte. Si vous pensez que quelqu’un d’autre y a accès, changez votre mot de passe et déconnectez-vous partout depuis les paramètres de votre compte.',
      ],
      [
        'Votre comportement',
        'Respectez les autres. N’utilisez pas Neoqlick pour quoi que ce soit d’illégal, pour harceler quiconque, usurper une identité, publier des contenus impliquant des mineurs ou partagés sans consentement, ni pour envoyer du spam. Chaque application a ses propres règles, que vous acceptez à votre première entrée, et elles s’ajoutent à ces conditions.',
      ],
      [
        'Suspension et fermeture',
        'Si vous ne respectez pas ces conditions ou les règles d’une application, nous pouvons limiter ou suspendre votre accès, dans toutes les applications lorsque le motif est grave. Vous pouvez supprimer votre compte à tout moment depuis ses paramètres.',
      ],
      [
        'Les applications',
        'Cruising, Swipe et Videochat sont proposées en l’état, gratuitement et sans garantie de disponibilité. Nous pouvons les modifier ou les arrêter ; lorsqu’un changement vous concerne, nous vous prévenons à l’avance chaque fois que possible.',
      ],
      [
        'Responsabilité',
        'Dans les limites de la loi, nous ne sommes pas responsables de ce que font les membres ni des pertes qui n’étaient pas prévisibles lorsque vous avez accepté ces conditions. Rien ici ne limite les droits que la loi vous accorde en tant que consommateur.',
      ],
      [
        'Modifications et droit applicable',
        'Lorsque ces conditions changent de façon importante, nous publions une nouvelle version et vous demandons de l’accepter. Elles sont régies par le droit espagnol. Questions : {mail}.',
      ],
    ],
  },
};

const de: NeoqlickTexts = {
  updated: '19. Dezember 2026',
  owner: {
    owner: 'Verantwortlicher',
    taxId: 'Steuernummer',
    address: 'Adresse',
    email: 'E-Mail',
    website: 'Website',
  },
  legal: {
    title: 'Impressum',
    description: 'Wer für Neoqlick verantwortlich ist und die Nutzungsbedingungen dieser Website.',
    sections: [
      [
        'Anbieter',
        'Gemäß Artikel 10 des spanischen Gesetzes 34/2002 über Dienste der Informationsgesellschaft und den elektronischen Geschäftsverkehr (LSSI-CE) sind dies die Angaben zum Verantwortlichen dieser Website:\n\n{owner}\n\nNeoqlick ist der Handelsname, unter dem der Inhaber Cruising, Swipe und Videochat anbietet. Es ist kein Unternehmen.',
      ],
      [
        'Zweck',
        'Diese Website stellt die Apps von Neoqlick vor, die nur für Erwachsene (18+) bestimmt sind, sowie die rechtlichen Texte, die für sie gelten. Es gibt kein Kontaktformular und keinen Verkauf: Du erreichst uns per E-Mail.',
      ],
      [
        'Nutzungsbedingungen',
        'Mit der Nutzung der Website erklärst du dich bereit, sie nach Treu und Glauben und gesetzeskonform zu nutzen. Es ist nicht erlaubt, unbefugt auf private Bereiche zuzugreifen, ihren Betrieb zu stören oder ihre Inhalte für rechtswidrige Zwecke zu verwenden.',
      ],
      [
        'Geistiges Eigentum',
        'Die Texte, das Design, das Logo und der Code dieser Website gehören dem Inhaber oder werden lizenziert genutzt. Du darfst Inhalte unter Angabe der Quelle zitieren oder verlinken; für jede andere Nutzung schreib uns bitte vorher. Namen und Marken Dritter gehören ihren jeweiligen Inhabern.\n\nIP Geolocation by [DB-IP](https://db-ip.com). Dieses Produkt enthält von DB-IP.com erstellte IP-to-Country-Lite-Daten, verfügbar unter der Creative-Commons-Lizenz Namensnennung 4.0.',
      ],
      [
        'Haftung',
        'Wir achten darauf, dass die Informationen richtig und aktuell sind, können aber nicht garantieren, dass sie fehlerfrei sind. Die Website kann auf Seiten Dritter verweisen, auf deren Inhalte wir keinen Einfluss haben.',
      ],
      [
        'Anwendbares Recht',
        'Diese Bedingungen unterliegen spanischem Recht. Bei Fragen schreib an {mail}.',
      ],
    ],
  },
  privacy: {
    title: 'Datenschutzerklärung',
    description:
      'Wie Neoqlick die Daten deines Kontos verarbeitet: was wir speichern, warum, wie lange und deine Rechte.',
    sections: [
      [
        'Wer verantwortlich ist',
        'Verantwortlich für die Verarbeitung der Daten deines Neoqlick-Kontos ist:\n\n{owner}\n\nDiese Erklärung gilt für das Konto und diese Website. Jede App (Cruising, Swipe, Videochat) hat eine eigene Datenschutzerklärung für das, was du darin tust.',
      ],
      [
        'Was wir speichern',
        '- **Konto:** deine E-Mail-Adresse, dein Passwort (nur als nicht umkehrbarer Hash), dein Benutzername (in Cruising, Swipe und Videochat derselbe; in Videochat sehen ihn die Personen, mit denen du sprichst, außer er ist in den Privatsphäre-Einstellungen dieser App verborgen), dein Geschlecht und dein Land, wenn du sie angibst, sowie die Version der akzeptierten Bedingungen und der Zeitpunkt. Ein älteres Konto kann einen älteren Cruising-Namen behalten, bis es seinen Benutzernamen ändert.\n- **Verifizierungsfoto (optional):** nur wenn du das Abzeichen „Verifiziert“ beantragst: ein Ganzkörperfoto von dir ohne Kleidung, gesendet mit deiner ausdrücklichen Einwilligung und privat aufbewahrt, solange Konto und Verifizierung bestehen; nur Teammitglieder mit der Administrationsrolle sehen es und jedes Öffnen wird protokolliert. Die Einzelheiten stehen in den Nutzungsbedingungen und der Datenschutzerklärung jeder 18+-App.\n- **Sitzungen und Sicherheit:** die angemeldeten Geräte (Browser, ungefähre Zeit und IP-Adresse), Anmeldeversuche und Sicherheitsereignisse deines Kontos, damit wir es schützen und dir zeigen können, wo es angemeldet ist.\n- **Server-Protokolle:** Jede Anfrage an unsere Server wird mit der IP-Adresse, der angeforderten Adresse (der geöffneten Seite oder dem geöffneten Inhalt), dem Browser und der Uhrzeit protokolliert, zur Sicherheit und um Missbrauch zu verhindern, und 14 Tage aufbewahrt; Passwörter und das, was du in Formularen und Nachrichten schreibst oder sendest, werden nie darin gespeichert; eine auf der Karte eingegebene Suche gehört zur angeforderten Adresse.\n- **Passkeys und Zwei-Schritt-Bestätigung:** der öffentliche Teil jedes Passkeys und die Daten, die der zweite Schritt braucht.\n- **Dein Alter:** Du gibst dein Geburtsdatum einmal an, bei der Registrierung (und kannst es im Profil deines Kontos korrigieren); wir prüfen, dass du mindestens 18 bist, und **speichern nur das Jahr**. Danach fragt jede App nur noch nach ihren Regeln und deiner Einwilligung. Konten von vor dieser Änderung geben es einmal auf der Seite zum Vervollständigen des Kontos an.\n- **Videochat:** Die Personen, mit denen du sprichst, sehen das Land, aus dem du dich verbindest; es wird aus deiner Verbindung abgeleitet und nicht gespeichert.',
      ],
      [
        'Wozu und auf welcher Grundlage',
        'Um dein Konto anzulegen und zu betreiben (Erfüllung der Bedingungen, denen du zustimmst), um es und die Apps zu schützen und Missbrauch zu verhindern (unser berechtigtes Interesse, Art. 6 Abs. 1 lit. f DSGVO) und um gesetzliche Pflichten zu erfüllen.',
      ],
      [
        'Push-Benachrichtigungen',
        'Das Benachrichtigungscenter speichert zu jeder Benachrichtigung ihre Art, die App, eine interne Referenz und, wenn eine Person sie ausgelöst hat, wer, wann sie eintraf und wann sie gelesen wurde, **30 Tage lang, gelesen oder nicht, und löscht sie dann**. Wenn du Push-Benachrichtigungen einschaltest, wird das Abonnement deines Geräts gespeichert, bis du es entfernst oder der Push-Dienst meldet, dass es nicht mehr existiert; die Zeitzone deines Browsers wird nur gespeichert, um Ruhezeiten und das Tageslimit anzuwenden.\n\nDer Text einer Push-Benachrichtigung nennt nie die App, eine Person oder den Inhalt: Er sagt nur, dass es etwas Neues für dich gibt. **Dein Gerät kann trotzdem anzeigen, welche Website oder installierte App sie gesendet hat.** In einem gemeinsam genutzten Browser bleibt ein Push-Gerät, bis es entfernt wird oder die Sitzung seiner Website beendet wird. Du kannst Benachrichtigungen pro Art und pro App ausschalten; standardmäßig gilt ein Tageslimit, Ruhezeiten lassen sich einschalten, und die Entscheidungen des Teams werden im Benachrichtigungscenter immer angezeigt.',
      ],
      [
        'Cookies und Speicher',
        'Wir verwenden nur die Cookies, die das Konto zum Funktionieren braucht: die Sitzungs-Cookies (httpOnly, nur für den jeweiligen Host, nie zwischen Hosts geteilt) und ein kurzlebiges Cookie während der Anmeldung. Auf dieser Website gibt es keine Werbe- oder Tracking-Cookies; ihre Besucherstatistik arbeitet ohne Cookies und anonym. Die Apps mit Werbung (Swipe, Videochat) erklären in ihren eigenen Erklärungen, was ihr Werbeanbieter tut.',
      ],
      [
        'Wie lange',
        'Die Daten deines Kontos bleiben so lange bestehen wie das Konto. Sitzungen enden, wenn sie ablaufen oder du dich abmeldest; Sicherheitsprotokolle werden begrenzte Zeit aufbewahrt und dann gelöscht. Wenn du dein Konto löschst, löschen wir es zusammen mit deinen Daten in den Apps.',
      ],
      [
        'Wer die Daten erhält',
        'Wir verkaufen keine Daten. Unsere Auftragsverarbeiter sind OVHcloud (Hosting und E-Mail) und Cloudflare (die Turnstile-Prüfung, die bei Registrierung und Anmeldung Menschen von Bots unterscheidet). Sie handeln nach unseren Weisungen.',
      ],
      [
        'Deine Rechte',
        'In den Einstellungen deines Kontos kannst du deine Daten einsehen, berichtigen, herunterladen und löschen (Datenexport und Kontolöschung). Der Verarbeitung kannst du widersprechen oder ihre Einschränkung verlangen, indem du an {mail} schreibst. Du kannst dich auch bei der spanischen Datenschutzbehörde (aepd.es) oder deiner zuständigen Aufsichtsbehörde beschweren.',
      ],
      [
        'Verknüpfte Profile',
        'Die Schalter der verknüpften Profile findest du in deinem Konto auf der Seite „Verknüpfte Profile“, einen für Cruising und einen für Swipe; beide sind aus, bis du sie einschaltest. Sind beide an, sieht jede Person, die dein Cruising-Profil sehen kann, einen Link zu deinem Swipe-Profil, und jede Person, die dein Swipe-Profil sehen kann, einen Link zu deinem Cruising-Profil, und erfährt so, dass du beide Apps nutzt. Sonst wird nichts übertragen: kein Foto, keine Bio, kein Abzeichen. Wir speichern den Schalter, das Datum und die Version des Textes, den du gelesen hast, nur solange er an ist; Ausschalten oder das Löschen deines Kontos löscht sie, und wir führen keinen Verlauf dieser Entscheidung. Jeder Schalter ist eine eigene ausdrückliche Einwilligung (Art. 6 Abs. 1 lit. a und Art. 9 Abs. 2 lit. a DSGVO), getrennt von den Bedingungen, und du kannst sie jederzeit widerrufen.',
      ],
      [
        'Videoanrufe',
        'Aus einem Swipe-Match oder einer Cruising-Unterhaltung kannst du die andere Person anrufen. Wir zeichnen einen Anruf nie auf. Wir führen ein **Anrufprotokoll** (die App, wer wen angerufen hat, aus welchem Match oder welcher Unterhaltung, wann der Anruf begann, angenommen wurde und endete, und wie er endete) und bewahren es **30 Tage auf, danach löschen wir es**, um Meldungen zu bearbeiten; es ist im Export deiner Daten enthalten und wird sofort gelöscht, wenn du dein Konto löschst. Einzelheiten stehen in der Datenschutzerklärung jeder App.',
      ],
      [
        'Nur für Erwachsene',
        'Neoqlick ist für Personen ab 18 Jahren. Wenn wir feststellen, dass ein Konto einer minderjährigen Person gehört, schließen wir es und löschen seine Daten.',
      ],
    ],
  },
  terms: {
    title: 'Nutzungsbedingungen',
    description:
      'Die Bedingungen des Neoqlick-Kontos, das Zugang zu Cruising, Swipe und Videochat gibt.',
    sections: [
      [
        'Wer Neoqlick nutzen darf',
        'Neoqlick ist nur für Erwachsene. Du musst mindestens 18 Jahre alt sein, um ein Konto anzulegen oder eine der Apps zu nutzen, und mit der Registrierung bestätigst du das.',
      ],
      [
        'Dein Konto',
        'Eine Person, ein Konto. Gib eine echte E-Mail-Adresse an, die du lesen kannst, wähle ein starkes Passwort (ein Passkey und die Zwei-Schritt-Bestätigung machen es sicherer) und behalte deine Zugangsdaten für dich. Du bist für das verantwortlich, was mit deinem Konto geschieht. Wenn du glaubst, dass jemand anderes Zugriff hat, ändere dein Passwort und melde dich in den Kontoeinstellungen überall ab.',
      ],
      [
        'Wie du dich verhältst',
        'Behandle andere mit Respekt. Nutze Neoqlick nicht für Rechtswidriges, nicht um jemanden zu belästigen oder sich als jemand anderes auszugeben, nicht für Inhalte mit Minderjährigen oder ohne Einwilligung geteilte Inhalte und nicht für Spam. Jede App hat eigene Regeln, die du beim ersten Betreten akzeptierst und die zusätzlich zu diesen Bedingungen gelten.',
      ],
      [
        'Sperrung und Schließung',
        'Wenn du gegen diese Bedingungen oder die Regeln einer App verstößt, können wir deinen Zugang einschränken oder sperren, bei schwerwiegenden Gründen in allen Apps. Du kannst dein Konto jederzeit in den Kontoeinstellungen löschen.',
      ],
      [
        'Die Apps',
        'Cruising, Swipe und Videochat werden wie besehen, kostenlos und ohne Verfügbarkeitsgarantie angeboten. Wir können sie ändern oder einstellen; wenn dich eine Änderung betrifft, informieren wir dich nach Möglichkeit vorher.',
      ],
      [
        'Haftung',
        'Im Rahmen des gesetzlich Zulässigen haften wir nicht für das Verhalten von Mitgliedern oder für Schäden, die bei deiner Zustimmung zu diesen Bedingungen nicht vorhersehbar waren. Nichts hier schränkt deine gesetzlichen Verbraucherrechte ein.',
      ],
      [
        'Änderungen und Recht',
        'Wenn sich diese Bedingungen wesentlich ändern, veröffentlichen wir eine neue Version und bitten dich, sie zu akzeptieren. Es gilt spanisches Recht. Fragen: {mail}.',
      ],
    ],
  },
};

const it: NeoqlickTexts = {
  updated: '19 dicembre 2026',
  owner: {
    owner: 'Titolare',
    taxId: 'Codice fiscale',
    address: 'Indirizzo',
    email: 'Email',
    website: 'Sito web',
  },
  legal: {
    title: 'Note legali',
    description: 'Chi è responsabile di Neoqlick e le condizioni d’uso di questo sito.',
    sections: [
      [
        'Titolare',
        'Ai sensi dell’articolo 10 della legge spagnola 34/2002 sui servizi della società dell’informazione e il commercio elettronico (LSSI-CE), questi sono i dati del responsabile di questo sito:\n\n{owner}\n\nNeoqlick è il nome commerciale con cui il titolare offre Cruising, Swipe e Videochat. Non è una società.',
      ],
      [
        'Oggetto',
        'Questo sito presenta le app di Neoqlick, riservate agli adulti (18+), e i testi legali che le riguardano. Non ci sono moduli di contatto né vendite: per contattarci basta scrivere un’email.',
      ],
      [
        'Condizioni d’uso',
        'Navigando sul sito accetti di usarlo in buona fede e nel rispetto della legge. Non è consentito cercare di accedere ad aree private senza autorizzazione, alterarne il funzionamento o usarne i contenuti per scopi illeciti.',
      ],
      [
        'Proprietà intellettuale',
        'I testi, il design, il logo e il codice di questo sito appartengono al titolare o sono usati su licenza. Puoi citare o collegare i contenuti indicandone la fonte; per qualsiasi altro uso, scrivici prima. I nomi e i marchi di terzi appartengono ai rispettivi proprietari.\n\nIP Geolocation by [DB-IP](https://db-ip.com). Questo prodotto include dati IP to Country Lite creati da DB-IP.com, disponibili con licenza Creative Commons Attribuzione 4.0.',
      ],
      [
        'Responsabilità',
        'Ci impegniamo a mantenere le informazioni corrette e aggiornate, ma non possiamo garantire che siano prive di errori. Il sito può rimandare a pagine di terzi sui cui contenuti non abbiamo alcun controllo.',
      ],
      [
        'Legge applicabile',
        'Queste condizioni sono regolate dalla legge spagnola. Per qualsiasi dubbio scrivi a {mail}.',
      ],
    ],
  },
  privacy: {
    title: 'Informativa sulla privacy',
    description:
      'Come Neoqlick tratta i dati del tuo account: cosa conserviamo, perché, per quanto tempo e i tuoi diritti.',
    sections: [
      [
        'Chi è il responsabile',
        'Il titolare del trattamento dei dati del tuo account Neoqlick è:\n\n{owner}\n\nQuesta informativa riguarda l’account e questo sito. Ogni app (Cruising, Swipe, Videochat) ha una propria informativa per ciò che fai al suo interno.',
      ],
      [
        'Cosa conserviamo',
        '- **Account:** la tua email, la tua password (solo come hash non reversibile), il tuo nome utente (lo stesso in Cruising, Swipe e Videochat; in Videochat lo vedono le persone con cui parli, a meno che non sia nascosto nella privacy di quell’app), il tuo genere e il tuo paese se li indichi, e la versione delle condizioni accettate con la data. Un account precedente può conservare un nome Cruising più vecchio finché non cambia nome utente.\n- **Foto di verifica (facoltativa):** solo se chiedi il badge «Verificato»: una foto di te a figura intera e senza vestiti, inviata con il tuo consenso esplicito e conservata in privato finché l’account e la verifica sono validi; la vedono solo membri del team con il ruolo di amministrazione e ogni apertura viene registrata. I dettagli sono nelle condizioni e nell’informativa sulla privacy di ogni app 18+.\n- **Sessioni e sicurezza:** i dispositivi con la sessione aperta (browser, orario approssimativo e indirizzo IP), i tentativi di accesso e gli eventi di sicurezza del tuo account, per proteggerlo e mostrarti dove è aperto.\n- **Registri dei server:** ogni richiesta ai nostri server viene registrata con l’indirizzo IP, l’indirizzo richiesto (la pagina o il contenuto aperto), il browser e l’ora, per sicurezza e per prevenire gli abusi, e conservata per 14 giorni; le password e ciò che scrivi o invii nei moduli e nei messaggi non vi vengono mai scritti; una ricerca digitata sulla mappa fa parte dell’indirizzo richiesto.\n- **Passkey e verifica in due passaggi:** la parte pubblica di ogni passkey e i dati necessari al secondo passaggio.\n- **La tua età:** indichi la tua data di nascita una sola volta, al momento della registrazione (e puoi correggerla nel profilo del tuo account); controlliamo che tu abbia almeno 18 anni e **conserviamo solo l’anno**. In seguito ogni app chiede solo le sue regole e il tuo consenso. Gli account precedenti a questa modifica la indicano una volta, nella pagina di completamento dell’account.\n- **Videochat:** le persone con cui parli vedono il paese da cui ti connetti, dedotto dalla tua connessione e non conservato.',
      ],
      [
        'Perché e su quale base',
        'Per creare e gestire il tuo account (esecuzione delle condizioni che accetti), per proteggere l’account e le app e prevenire abusi (nostro legittimo interesse, articolo 6.1.f GDPR) e per rispettare la legge quando lo richiede.',
      ],
      [
        'Notifiche push',
        'Il centro notifiche conserva, per ognuna, il tipo, l’app, un riferimento interno e, quando l’ha causata una persona, chi, quando è arrivata e quando è stata letta, **per 30 giorni, letta o no, e poi la elimina**. Se attivi le notifiche push, l’iscrizione del tuo dispositivo viene conservata finché non la rimuovi o il servizio push segnala che non esiste più; il fuso orario del tuo browser viene conservato solo per applicare le ore di silenzio e il limite giornaliero.\n\nIl testo di una notifica push non nomina mai l’app, una persona o il contenuto: dice solo che hai qualcosa di nuovo. **Il tuo dispositivo può comunque mostrare quale sito o app installata l’ha inviata.** Su un browser condiviso, un dispositivo push resta finché non viene rimosso o finché non si esce dal suo sito. Puoi disattivare le notifiche per tipo e per app; per impostazione predefinita vale un limite giornaliero, si possono attivare le ore di silenzio e le decisioni del team sono sempre mostrate nel centro notifiche.',
      ],
      [
        'Cookie e archiviazione',
        'Usiamo solo i cookie necessari al funzionamento dell’account: quelli di sessione (httpOnly, solo per l’host in cui ti trovi, mai condivisi tra host) e uno di breve durata durante l’accesso. Su questo sito non ci sono cookie pubblicitari né di tracciamento; le sue statistiche di visita non usano cookie e sono anonime. Le app con pubblicità (Swipe, Videochat) spiegano nelle proprie informative cosa fa il loro fornitore pubblicitario.',
      ],
      [
        'Per quanto tempo',
        'I dati del tuo account durano quanto l’account. Le sessioni terminano alla scadenza o quando esci; i registri di sicurezza si conservano per un tempo limitato e poi si eliminano. Quando elimini l’account, lo cancelliamo insieme ai tuoi dati nelle app.',
      ],
      [
        'Chi riceve i dati',
        'Non vendiamo dati. I responsabili del trattamento che usiamo sono OVHcloud (hosting ed email) e Cloudflare (il controllo Turnstile che distingue le persone dai bot in registrazione e accesso). Agiscono secondo le nostre istruzioni.',
      ],
      [
        'I tuoi diritti',
        'Dalle impostazioni dell’account puoi accedere ai tuoi dati, correggerli, scaricarli ed eliminarli (esportazione dei dati ed eliminazione dell’account), e puoi opporti al trattamento o chiederne la limitazione scrivendo a {mail}. Puoi anche presentare reclamo all’autorità spagnola per la protezione dei dati (aepd.es) o al Garante italiano.',
      ],
      [
        'Profili collegati',
        'Gli interruttori dei profili collegati si trovano nel tuo account, nella pagina «Profili collegati», uno per Cruising e uno per Swipe; entrambi sono spenti finché non li attivi. Quando entrambi sono attivi, chiunque possa vedere il tuo profilo Cruising vede un link al tuo profilo Swipe, e chiunque possa vedere il tuo profilo Swipe vede un link al tuo profilo Cruising, e quindi sa che usi entrambe le app. Non passa nient’altro: né foto, né bio, né badge. Conserviamo l’interruttore, la data e la versione del testo che hai letto, solo finché è attivo; spegnerlo o eliminare il tuo account lo cancella, e non conserviamo alcuna cronologia della scelta. Ogni interruttore è un consenso esplicito a sé (articoli 6.1.a e 9.2.a del GDPR), separato dai termini, e puoi ritirarlo in qualsiasi momento.',
      ],
      [
        'Videochiamate',
        'Da un match di Swipe o da una conversazione di Cruising puoi chiamare l’altra persona. Non registriamo mai una chiamata. Conserviamo un **registro delle chiamate** (l’app, chi ha chiamato chi, da quale match o conversazione, quando la chiamata è iniziata, ha avuto risposta ed è finita, e come è finita) per **30 giorni, poi lo eliminiamo**, per gestire le segnalazioni; è incluso nell’esportazione dei tuoi dati e viene eliminato subito se elimini il tuo account. I dettagli sono nell’informativa sulla privacy di ogni app.',
      ],
      [
        'Solo per adulti',
        'Neoqlick è per persone di almeno 18 anni. Se scopriamo che un account appartiene a un minore, lo chiudiamo ed eliminiamo i suoi dati.',
      ],
    ],
  },
  terms: {
    title: 'Condizioni d’uso',
    description:
      'Le condizioni dell’account Neoqlick che dà accesso a Cruising, Swipe e Videochat.',
    sections: [
      [
        'Chi può usare Neoqlick',
        'Neoqlick è solo per adulti. Devi avere almeno 18 anni per creare un account o usare una delle sue app, e registrandoti confermi di averli.',
      ],
      [
        'Il tuo account',
        'Una persona, un account. Indica un’email reale che puoi leggere, scegli una password robusta (una passkey e la verifica in due passaggi la rendono più sicura) e non condividere le tue credenziali. Sei responsabile di ciò che accade con il tuo account. Se pensi che qualcun altro vi abbia accesso, cambia la password ed esci ovunque dalle impostazioni dell’account.',
      ],
      [
        'Come ti comporti',
        'Tratta le persone con rispetto. Non usare Neoqlick per attività illegali, per molestare qualcuno, per fingerti un’altra persona, per pubblicare contenuti che riguardano minori o condivisi senza consenso, né per inviare spam. Ogni app ha regole proprie, che accetti la prima volta che entri e che si applicano in aggiunta a queste condizioni.',
      ],
      [
        'Sospensione e chiusura',
        'Se violi queste condizioni o le regole di un’app, possiamo limitare o sospendere il tuo accesso, in tutte le app quando il motivo è grave. Puoi eliminare l’account in qualsiasi momento dalle sue impostazioni.',
      ],
      [
        'Le app',
        'Cruising, Swipe e Videochat sono offerte così come sono, gratuitamente e senza garanzie di disponibilità. Possiamo modificarle o interromperle; quando una modifica ti riguarda, ti avvisiamo in anticipo ogni volta che possibile.',
      ],
      [
        'Responsabilità',
        'Nei limiti consentiti dalla legge, non rispondiamo di ciò che fanno i membri né di perdite non prevedibili quando hai accettato queste condizioni. Nulla qui limita i diritti che la legge ti riconosce come consumatore.',
      ],
      [
        'Modifiche e legge',
        'Quando queste condizioni cambiano in modo rilevante, pubblichiamo una nuova versione e ti chiediamo di accettarla. Sono regolate dalla legge spagnola. Domande: {mail}.',
      ],
    ],
  },
};

const pt: NeoqlickTexts = {
  updated: '19 de dezembro de 2026',
  owner: {
    owner: 'Titular',
    taxId: 'NIF',
    address: 'Morada',
    email: 'E-mail',
    website: 'Sítio web',
  },
  legal: {
    title: 'Aviso legal',
    description: 'Quem é responsável pela Neoqlick e as condições de utilização deste sítio.',
    sections: [
      [
        'Titular',
        'Em cumprimento do artigo 10.º da Lei espanhola 34/2002, relativa aos serviços da sociedade da informação e ao comércio eletrónico (LSSI-CE), estes são os dados do responsável por este sítio:\n\n{owner}\n\nNeoqlick é o nome comercial com que o seu titular oferece o Cruising, o Swipe e o Videochat. Não é uma sociedade.',
      ],
      [
        'Objeto',
        'Este sítio apresenta as aplicações da Neoqlick, só para adultos (18+), e os textos legais que lhes são aplicáveis. Não há formulário de contacto nem vendas: a forma de nos contactar é o e-mail.',
      ],
      [
        'Condições de utilização',
        'Ao navegares no sítio aceitas usá-lo de boa-fé e de acordo com a lei. Não é permitido tentar aceder a áreas privadas sem autorização, alterar o seu funcionamento nem usar os seus conteúdos para fins ilícitos.',
      ],
      [
        'Propriedade intelectual',
        'Os textos, o design, o logótipo e o código deste sítio pertencem ao seu titular ou são usados com licença. Podes citar ou ligar os conteúdos indicando a origem; para qualquer outro uso, escreve-nos antes. Os nomes e marcas de terceiros pertencem aos respetivos proprietários.\n\nIP Geolocation by [DB-IP](https://db-ip.com). Este produto inclui dados IP to Country Lite criados por DB-IP.com, disponíveis ao abrigo da licença Creative Commons Atribuição 4.0.',
      ],
      [
        'Responsabilidade',
        'Cuidamos para que a informação seja correta e esteja atualizada, mas não podemos garantir que não tenha erros. O sítio pode ligar a páginas de terceiros, sobre cujos conteúdos não temos controlo.',
      ],
      [
        'Legislação aplicável',
        'Estas condições regem-se pela legislação espanhola. Se tiveres qualquer dúvida, escreve para {mail}.',
      ],
    ],
  },
  privacy: {
    title: 'Política de privacidade',
    description:
      'Como a Neoqlick trata os dados da tua conta: o que guardamos, para quê, durante quanto tempo e os teus direitos.',
    sections: [
      [
        'Quem é o responsável',
        'O responsável pelo tratamento dos dados da tua conta Neoqlick é:\n\n{owner}\n\nEsta política abrange a conta e este sítio. Cada aplicação (Cruising, Swipe, Videochat) tem a sua própria política de privacidade para o que fazes nela.',
      ],
      [
        'O que guardamos',
        '- **Conta:** o teu e-mail, a tua palavra-passe (apenas como um hash irreversível), o teu nome de utilizador (o mesmo no Cruising, no Swipe e no Videochat; no Videochat, as pessoas com quem falas veem-no, a não ser que esteja oculto na privacidade dessa aplicação), o teu género e país se os indicares, e a versão dos termos que aceitaste e quando. Uma conta anterior pode manter um nome do Cruising mais antigo até mudar de nome de utilizador.\n- **Foto de verificação (opcional):** só se pedires o selo de «Verificado»: uma foto tua de corpo inteiro e sem roupa, enviada com o teu consentimento explícito e guardada em privado enquanto a conta e a verificação se mantiverem; só a veem membros da equipa com a função de administração e cada abertura fica registada. Os detalhes estão nas condições e na política de privacidade de cada app 18+.\n- **Sessões e segurança:** os dispositivos com sessão iniciada (navegador, hora aproximada e endereço IP), as tentativas de início de sessão e os eventos de segurança da tua conta, para a proteger e te mostrar onde está aberta.\n- **Registos dos servidores:** cada pedido aos nossos servidores é registado com o endereço IP, o endereço pedido (a página ou o conteúdo aberto), o navegador e a hora, por segurança e para evitar abusos, e conservado durante 14 dias; as palavras-passe e o que escreves ou envias em formulários e mensagens nunca são escritos neles; uma pesquisa escrita no mapa faz parte do endereço pedido.\n- **Passkeys e verificação em dois passos:** a parte pública de cada passkey e os dados de que o segundo passo precisa.\n- **A tua idade:** indicas a tua data de nascimento uma só vez, ao registares-te (e podes corrigi-la no perfil da tua conta); verificamos que tens 18 anos ou mais e **só guardamos o ano**. Depois, cada aplicação só pede as suas regras e o teu consentimento. As contas anteriores a esta alteração indicam-na uma vez, na página de conclusão da conta.\n- **Videochat:** as pessoas com quem falas veem o país a partir do qual te ligas, deduzido da tua ligação e não guardado.',
      ],
      [
        'Para quê e com que base',
        'Para criar e manter a tua conta (execução dos termos que aceitas), para a manter, e às aplicações, seguras e evitar abusos (o nosso interesse legítimo, artigo 6.º, n.º 1, alínea f, do RGPD) e para cumprir a lei quando o exige.',
      ],
      [
        'Notificações push',
        'O centro de notificações guarda, de cada uma, o tipo, a app, uma referência interna e, quando foi causada por uma pessoa, quem, quando chegou e quando foi lida, **durante 30 dias, lida ou não, e depois apaga-a**. Se ativares as notificações push, a subscrição do teu dispositivo é guardada até a removeres ou o serviço push indicar que já não existe; o fuso horário do teu navegador só é guardado para aplicar as horas de silêncio e o limite diário.\n\nO texto de uma notificação push nunca nomeia a app, uma pessoa nem o conteúdo: só diz que tens algo novo. **O teu dispositivo pode mostrar na mesma qual o site ou a app instalada que a enviou.** Num navegador partilhado, um dispositivo push fica até ser removido ou até terminares a sessão do seu site. Podes desativar as notificações por tipo e por app; por defeito aplica-se um limite diário, podem ativar-se horas de silêncio e as decisões da equipa aparecem sempre no centro de notificações.',
      ],
      [
        'Cookies e armazenamento',
        'Só usamos os cookies de que a conta precisa para funcionar: os de sessão (httpOnly, apenas para o sítio em que estás, nunca partilhados entre sítios) e um de curta duração durante o início de sessão. Neste sítio não há cookies publicitários nem de seguimento; as suas estatísticas de visitas não usam cookies e são anónimas. As aplicações com anúncios (Swipe, Videochat) explicam nas suas próprias políticas o que faz o seu fornecedor de publicidade.',
      ],
      [
        'Durante quanto tempo',
        'Os dados da tua conta duram enquanto a conta existir. As sessões terminam quando expiram ou quando sais; os registos de segurança guardam-se durante um tempo limitado e depois são apagados. Quando eliminas a conta, apagamo-la juntamente com os teus dados nas aplicações.',
      ],
      [
        'Quem recebe os dados',
        'Não vendemos dados. Os subcontratantes que usamos são a OVHcloud (alojamento e e-mail) e a Cloudflare (a verificação Turnstile que distingue pessoas de bots ao registares-te ou iniciares sessão). Atuam segundo as nossas instruções.',
      ],
      [
        'Os teus direitos',
        'Podes aceder aos teus dados, corrigi-los, descarregá-los e apagá-los nas definições da tua conta (exportação de dados e eliminação da conta), e podes opor-te ao tratamento ou pedir a sua limitação escrevendo para {mail}. Podes também apresentar queixa à Agência Espanhola de Proteção de Dados (aepd.es) ou à CNPD.',
      ],
      [
        'Perfis ligados',
        'Os interruptores dos perfis ligados estão na tua conta, na página «Perfis ligados», um para o Cruising e outro para o Swipe; os dois estão desligados até os ativares. Quando os dois estão ativados, qualquer pessoa que consiga ver o teu perfil do Cruising vê uma ligação para o teu perfil do Swipe, e qualquer pessoa que consiga ver o teu perfil do Swipe vê uma ligação para o teu perfil do Cruising, e fica a saber que usas as duas apps. Não passa mais nada: nem foto, nem bio, nem distintivo. Guardamos o interruptor, a data e a versão do texto que leste, só enquanto estiver ativado; desligá-lo ou apagar a tua conta apaga-os, e não guardamos nenhum histórico da escolha. Cada interruptor é um consentimento explícito próprio (artigo 6.º, n.º 1, alínea a), e artigo 9.º, n.º 2, alínea a), do RGPD), separado dos termos, e podes retirá-lo a qualquer momento.',
      ],
      [
        'Videochamadas',
        'A partir de um match do Swipe ou de uma conversa do Cruising podes ligar à outra pessoa. Nunca gravamos uma chamada. Guardamos um **registo de chamadas** (a app, quem ligou a quem, a partir de que match ou conversa, quando a chamada começou, foi atendida e terminou, e como terminou) durante **30 dias, e depois eliminamo-lo**, para tratar denúncias; está incluído na exportação dos teus dados e é eliminado de imediato se eliminares a tua conta. Os detalhes estão na política de privacidade de cada app.',
      ],
      [
        'Só para adultos',
        'A Neoqlick é para pessoas com 18 anos ou mais. Se descobrirmos que uma conta pertence a um menor, fechamo-la e apagamos os seus dados.',
      ],
    ],
  },
  terms: {
    title: 'Termos de utilização',
    description:
      'As condições da conta Neoqlick que dá acesso ao Cruising, ao Swipe e ao Videochat.',
    sections: [
      [
        'Quem pode usar a Neoqlick',
        'A Neoqlick é só para adultos. Tens de ter 18 anos ou mais para criar uma conta ou usar qualquer uma das suas aplicações, e ao registares-te confirmas que os tens.',
      ],
      [
        'A tua conta',
        'Uma pessoa, uma conta. Indica um e-mail real que possas ler, escolhe uma palavra-passe forte (uma passkey e a verificação em dois passos tornam-na mais segura) e não partilhes os teus dados de acesso. És responsável pelo que acontece com a tua conta. Se achas que outra pessoa tem acesso a ela, muda a palavra-passe e termina a sessão em todo o lado nas definições da conta.',
      ],
      [
        'Como te comportas',
        'Trata as pessoas com respeito. Não uses a Neoqlick para nada ilegal, para assediar ninguém, para te fazeres passar por outra pessoa, para publicar conteúdo que envolva menores ou partilhado sem consentimento, nem para enviar spam. Cada aplicação tem as suas regras, que aceitas na primeira vez que entras e que se aplicam além destes termos.',
      ],
      [
        'Suspensão e encerramento',
        'Se incumprires estes termos ou as regras de uma aplicação, podemos limitar ou suspender o teu acesso, em todas as aplicações quando o motivo é grave. Podes eliminar a tua conta a qualquer momento nas definições.',
      ],
      [
        'As aplicações',
        'O Cruising, o Swipe e o Videochat são oferecidos tal como estão, gratuitamente e sem garantias de disponibilidade. Podemos alterá-los ou deixar de os oferecer; quando uma alteração te afetar, avisamos com antecedência sempre que pudermos.',
      ],
      [
        'Responsabilidade',
        'Dentro do que a lei permite, não respondemos pelo que os membros fazem nem por perdas que não eram previsíveis quando aceitaste estes termos. Nada aqui limita os direitos que a lei te dá como consumidor.',
      ],
      [
        'Alterações e legislação',
        'Quando estes termos mudarem de forma relevante, publicamos uma nova versão e pedimos-te que a aceites. Regem-se pela legislação espanhola. Dúvidas: {mail}.',
      ],
    ],
  },
};

const ptBr: NeoqlickTexts = {
  updated: '19 de dezembro de 2026',
  owner: {
    owner: 'Titular',
    taxId: 'NIF',
    address: 'Morada',
    email: 'E-mail',
    website: 'Site web',
  },
  legal: {
    title: 'Aviso legal',
    description: 'Quem é responsável pela Neoqlick e as condições de uso deste site.',
    sections: [
      [
        'Titular',
        'Em cumprimento do artigo 10.º da Lei espanhola 34/2002, relativa aos serviços da sociedade da informação e ao comércio eletrônico (LSSI-CE), estes são os dados do responsável por este site:\n\n{owner}\n\nNeoqlick é o nome comercial com que o seu titular oferece o Cruising, o Swipe e o Videochat. Não é uma sociedade.',
      ],
      [
        'Objeto',
        'Este site apresenta os aplicativos da Neoqlick, só para adultos (18+), e os textos legais que lhes são aplicáveis. Não há formulário de contato nem vendas: a forma de nos contatar é o e-mail.',
      ],
      [
        'Condições de uso',
        'Ao navegar no site você aceita usá-lo de boa-fé e de acordo com a lei. Não é permitido tentar você acessar a áreas privadas sem autorização, alterar o seu funcionamento nem usar os seus conteúdos para fins ilícitos.',
      ],
      [
        'Propriedade intelectual',
        'Os textos, o design, o logotipo e o código deste site pertencem ao seu titular ou são usados com licença. Você pode citar ou ligar os conteúdos indicando a origem; para qualquer outro uso, escreva-nos antes. Os nomes e você marca de terceiros pertencem aos respectivos proprietários.\n\nIP Geolocation by [DB-IP](https://db-ip.com). Este produto inclui dados IP to Country Lite criados por DB-IP.com, disponíveis ao abrigo da licença Creative Commons Atribuição 4.0.',
      ],
      [
        'Responsabilidade',
        'Cuidamos para que a informação seja correta e esteja atualizada, mas não podemos garantir que não tenha erros. O site pode ligar a páginas de terceiros, sobre cujos conteúdos não temos controlo.',
      ],
      [
        'Legislação aplicável',
        'Estas condições se regem pela legislação espanhola. Se tiver qualquer dúvida, escreva para {mail}.',
      ],
    ],
  },
  privacy: {
    title: 'Política de privacidade',
    description:
      'Como a Neoqlick trata os dados da sua conta: o que guardamos, para quê, durante quanto tempo e os seus direitos.',
    sections: [
      [
        'Quem é o responsável',
        'O responsável pelo tratamento dos dados da sua conta Neoqlick é:\n\n{owner}\n\nEsta política abrange a conta e este site. Cada aplicativo (Cruising, Swipe, Videochat) tem a sua própria política de privacidade para o que você faz nela.',
      ],
      [
        'O que guardamos',
        '- **Conta:** o seu e-mail, a sua senha (apenas como um hash irreversível), o seu nome de usuário (o mesmo no Cruising, no Swipe e no Videochat; no Videochat, as pessoas com quem fala o veem, a não ser que esteja oculto na privacidade desse aplicativo), o seu gênero e país se os indicar, e a versão dos termos que você aceitou e quando. Uma conta anterior pode manter um nome do Cruising mais antigo até mudar de nome de usuário.\n- **Foto de verificação (opcional):** só se pedir o selo de «Verificado»: uma foto sua de corpo inteiro e sem roupa, enviada com o seu consentimento explícito e guardada em privado enquanto a conta e a verificação se mantiverem; só a veem membros da equipe com a função de administração e cada abertura fica registrada. Os detalhes estão nas condições e na política de privacidade de cada app 18+.\n- **Sessões e segurança:** os dispositivos com sessão iniciada (navegador, hora aproximada e endereço IP), as tentativas de início de sessão e os eventos de segurança da sua conta, para a proteger e te mostrar onde está aberta.\n- **Registros dos servidores:** cada pedido aos nossos servidores é registrado com o endereço IP, o endereço pedido (a página ou o conteúdo aberto), o navegador e a hora, por segurança e para evitar abusos, e conservado durante 14 dias; as senhas e o que você escreve ou você envia em formulários e mensagens nunca são escritos neles; uma pesquisa escrita no mapa faz parte do endereço pedido.\n- **Passkeys e verificação em dois passos:** a parte pública de cada passkey e os dados de que o segundo passo precisa.\n- **A sua idade:** você indica a sua data de nascimento uma só vez, ao registar você (e você pode corrigi-la no perfil da sua conta); verificamos que você tem 18 anos ou mais e **só guardamos o ano**. Depois, cada aplicativo só pede as suas regras e o seu consentimento. As contas anteriores a esta alteração a indicam uma vez, na página de conclusão da conta.\n- **Videochat:** as pessoas com quem fala veem o país a partir do qual você se liga, deduzido do seu link e não guardado.',
      ],
      [
        'Para quê e com que base',
        'Para criar e manter a sua conta (execução dos termos que você aceita), para a manter, e aos aplicativos, seguras e evitar abusos (o nosso interesse legítimo, artigo 6.º, n.º 1, alínea f, do GDPR) e para cumprir a lei quando o exige.',
      ],
      [
        'Notificações push',
        'O centro de notificações guarda, de cada uma, o tipo, a app, uma referência interna e, quando foi causada por uma pessoa, quem, quando chegou e quando foi lida, **durante 30 dias, lida ou não, e depois a apaga**. Se ativar as notificações push, a assinatura do seu dispositivo é guardada até a remover ou o serviço push indicar que já não existe; o fuso horário do seu navegador só é guardado para aplicar as horas de silêncio e o limite diário.\n\nO texto de uma notificação push nunca nomeia a app, uma pessoa nem o conteúdo: só diz que você tem algo novo. **O seu dispositivo pode mostrar na mesma qual o site ou a app instalada que a enviou.** Num navegador compartilhado, um dispositivo push fica até ser removido ou até terminar a sessão do seu site. Você pode desativar as notificações por tipo e por app; por defeito se aplica um limite diário, podem ativar-se horas de silêncio e as decisões da equipe aparecem sempre no centro de notificações.',
      ],
      [
        'Cookies e armazenamento',
        'Só usamos os cookies de que a conta precisa para funcionar: os de sessão (httpOnly, apenas para o site em que você está, nunca compartilhados entre sites) e um de curta duração durante o início de sessão. Neste site não há cookies publicitários nem de seguimento; as suas estatísticas de visitas não usam cookies e são anônimas. Os aplicativos com anúncios (Swipe, Videochat) explicam nas suas próprias políticas o que faz o seu fornecedor de publicidade.',
      ],
      [
        'Durante quanto tempo',
        'Os dados da sua conta duram enquanto a conta existir. As sessões terminam quando expiram ou quando sais; os registros de segurança se guardam durante um tempo limitado e depois são apagados. Quando você exclui a conta, a apagamos juntamente com os seus dados nos aplicativos.',
      ],
      [
        'Quem recebe os dados',
        'Não vendemos dados. Os subcontratantes que usamos são a OVHcloud (alojamento e e-mail) e a Cloudflare (a verificação Turnstile que distingue pessoas de bots ao registar você ou iniciar sessão). Atuam segundo as nossas instruções.',
      ],
      [
        'Os seus direitos',
        'Você pode você acessar aos seus dados, corrigi-los, descarregá-los e apagá-los nas configurações da sua conta (exportação de dados e exclusão da conta), e você pode se opor ao tratamento ou pedir a sua limitação escrevendo para {mail}. Você pode também apresentar queixa à Agência Espanhola de Proteção de Dados (aepd.es) ou à CNPD.',
      ],
      [
        'Perfis vinculados',
        'Os interruptores dos perfis vinculados estão na sua conta, na página «Perfis vinculados», um para o Cruising e outro para o Swipe; os dois estão desligados até os ativar. Quando os dois estão ativados, qualquer pessoa que consiga ver o seu perfil do Cruising vê um link para o seu perfil do Swipe, e qualquer pessoa que consiga ver o seu perfil do Swipe vê um link para o seu perfil do Cruising, e fica a saber que você usa as duas apps. Não passa mais nada: nem foto, nem bio, nem distintivo. Guardamos o interruptor, a data e a versão do texto que você leu, só enquanto estiver ativado; desligá-lo ou apagar a sua conta os apaga, e não guardamos nenhum histórico da escolha. Cada interruptor é um consentimento explícito próprio (artigo 6.º, n.º 1, alínea a), e artigo 9.º, n.º 2, alínea a), do GDPR), separado dos termos, e você pode retirá-lo a qualquer momento.',
      ],
      [
        'Videochamadas',
        'A partir de um match do Swipe ou de uma conversa do Cruising você pode ligar à outra pessoa. Nunca gravamos uma chamada. Guardamos um **registro de chamadas** (a app, quem ligou a quem, a partir de que match ou conversa, quando a chamada começou, foi atendida e terminou, e como terminou) durante **30 dias, e depois o eliminamos**, para tratar denúncias; está incluído na exportação dos seus dados e é excluído de imediato se eliminar a sua conta. Os detalhes estão na política de privacidade de cada app.',
      ],
      [
        'Só para adultos',
        'A Neoqlick é para pessoas com 18 anos ou mais. Se descobrirmos que uma conta pertence a um menor, a fechamos e apagamos os seus dados.',
      ],
    ],
  },
  terms: {
    title: 'Termos de uso',
    description:
      'As condições da conta Neoqlick que dá acesso ao Cruising, ao Swipe e ao Videochat.',
    sections: [
      [
        'Quem pode usar a Neoqlick',
        'A Neoqlick é só para adultos. Você tem que ter 18 anos ou mais para criar uma conta ou usar qualquer um dos seus aplicativos, e ao registar você confirmas que você os tem.',
      ],
      [
        'A sua conta',
        'Uma pessoa, uma conta. Indique um e-mail real que possa ler, escolha uma senha forte (uma passkey e a verificação em dois passos a tornam mais segura) e não compartilhe os seus dados de acesso. Você é responsável pelo que acontece com a sua conta. Se você acha que outra pessoa tem acesso a ela, mude a senha e saia em todo lugar nas configurações da conta.',
      ],
      [
        'Como você se comporta',
        'Trate as pessoas com respeito. Não use a Neoqlick para nada ilegal, para assediar ninguém, para te fazer passar por outra pessoa, para publicar conteúdo que envolva menores ou compartilhado sem consentimento, nem para enviar spam. Cada aplicativo tem as suas regras, que você aceita na primeira vez que você entra e que se aplicam além destes termos.',
      ],
      [
        'Suspensão e encerramento',
        'Se incumprir estes termos ou as regras de um aplicativo, podemos limitar ou suspender o seu acesso, em todos os aplicativos quando o motivo é grave. Você pode excluir a sua conta a qualquer momento nas configurações.',
      ],
      [
        'Os aplicativos',
        'O Cruising, o Swipe e o Videochat são oferecidos tal como estão, gratuitamente e sem garantias de disponibilidade. Podemos alterá-los ou deixar de os oferecer; quando uma alteração te afetar, avisamos com antecedência sempre que pudermos.',
      ],
      [
        'Responsabilidade',
        'Dentro do que a lei permite, não respondemos pelo que os membros fazem nem por perdas que não eram previsíveis quando você aceitou estes termos. Nada aqui limita os direitos que a lei te dá como consumidor.',
      ],
      [
        'Alterações e legislação',
        'Quando estes termos mudarem de forma relevante, publicamos uma nova versão e te pedimos que a aceite. Regem-se pela legislação espanhola. Dúvidas: {mail}.',
      ],
    ],
  },
};

export const NEOQLICK_TEXTS: Record<AppLocale, NeoqlickTexts> = {
  en,
  es,
  fr,
  de,
  it,
  pt,
  'pt-br': ptBr,
};
