import type { CruisingLegalTexts } from '../cruising';

/** Cruising's terms of use and privacy policy in Spanish. */
export const es: CruisingLegalTexts = {
  updated: '19 de diciembre de 2026',
  owner: {
    owner: 'Titular',
    taxId: 'NIF',
    address: 'Dirección',
    email: 'Correo electrónico',
    website: 'Sitio web',
  },
  terms: {
    title: 'Condiciones de uso de Cruising',
    description:
      'Quién puede usar Cruising, qué se puede aportar, cómo moderamos y cómo darte de baja.',
    markdown: (c) => `## Quién presta el servicio

Cruising (cruising.neoqlick.com) es un servicio de:

${c.ownerLines}

## Qué es

Un directorio de lugares de encuentro entre hombres, con mapa y opiniones de personas adultas. No es una guía de turismo ni un servicio de citas: solo recoge información que aportan los miembros. Revisamos cada lugar propuesto antes de publicarlo; las opiniones, fotos y vídeos se publican al momento.

## Solo para mayores de 18 años

Para proponer un lugar, opinar o denunciar declaras que tienes al menos 18 años (y la mayoría de edad de tu país, si es mayor). Puedes mirar el mapa y las fichas sin cuenta, pero este servicio habla de sexualidad adulta: si no eres adulto, no lo uses. Cerramos cualquier cuenta que creamos de un menor.

## Tu cuenta

Necesitas una cuenta verificada por correo y entrar en Cruising con las normas y tu consentimiento. Eres responsable de lo que hagas con ella.

## Lo que aportas

- Lugares que existan y que conozcas, con datos ciertos: nombre, tipo, ubicación, descripción y mejores horas.
- **Nunca** cerca de colegios, parques infantiles ni lugares frecuentados por menores. Si dudamos, lo rechazamos.
- Opiniones sinceras y respetuosas, sin datos de contacto (teléfonos, correos, enlaces ni otras apps), sin identificar a personas y sin fotos de personas sin su consentimiento.
- Cada lugar lo revisa el equipo antes de publicarse y puede corregirlo. Las opiniones se publican al momento y las moderamos después.
- Sigues siendo autor de tus textos. Nos das permiso, no exclusivo y gratuito, para guardarlos y mostrarlos en Cruising mientras no los borres.

## Fotos y vídeos

- Los miembros que han entrado y están **verificados** pueden subir a su perfil fotos y vídeos **de sí mismos**. Se permite el contenido sexual propio entre personas adultas, que solo ven los miembros que han entrado.
- **Nadie menor de 18 años** puede aparecer, y nada que sea ilegal. No puede aparecer nadie que no haya dado su consentimiento ni imágenes que no sean tuyas. Marcas una casilla de consentimiento en cada subida.
- Las fotos y los vídeos se **publican antes de que el equipo los revise**; el equipo los revisa después y retira lo que incumpla estas condiciones, bloqueando la imagen para que no vuelva a subirse. Podemos suspender la cuenta.
- La **verificación** es opcional y Cruising no la necesita. Si quieres la insignia de «Verificado», envías una foto tuya que solo ve el equipo (qué foto, cuánto se guarda y quién la ve lo explican la política de privacidad y la pantalla de verificación). Es una sola verificación para las tres apps +18 de Neoqlick. La insignia «Verificado» solo significa que el equipo revisó esa foto: no que se haya comprobado un documento de identidad.
- Sigues siendo autor de lo que subes y nos das permiso, no exclusivo y gratuito, para guardarlo y mostrarlo en Cruising mientras no lo borres.

## Cómo te comportas

Respeta a los demás, el lugar y la ley del sitio donde estás. Nada de venta de sexo o drogas, acoso, amenazas, chantaje ni discriminación. Si algo es peligroso o ilegal, denúncialo. Puedes ver las normas completas en [Normas](/${c.locale}/cruising/rules).

## Moderación, denuncias y retirada

Puedes denunciar cualquier lugar, opinión, perfil, foto o vídeo. Una denuncia por un menor, por falta de consentimiento, por imágenes robadas o por contenido ilegal oculta el contenido al momento hasta que lo revisemos. Cualquiera, aunque no tenga cuenta, puede pedir que retiremos un lugar en [cruising.neoqlick.com/${c.locale}/takedown](/${c.locale}/cruising/takedown); si se trata de un menor o de algo ilegal y da el enlace, lo ocultamos al momento, y siempre respondemos en 24 horas. Un lugar retirado por moderación no se puede volver a enviar. Si retiramos algo tuyo o suspendemos tu cuenta, te decimos el motivo por correo y puedes contestarnos para pedir que lo revisemos (Reglamento de Servicios Digitales).

## Datos de locales de OpenStreetMap

Algunos lugares proceden de OpenStreetMap, cuyos datos son © colaboradores de OpenStreetMap y están disponibles bajo la [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/). Los datos de esos lugares se publican como un archivo abierto, [osm-data.geojson](https://cruising.neoqlick.com/osm-data.geojson), con la misma licencia. Nada de estas condiciones limita lo que la licencia te permite hacer con él. El archivo no contiene nada escrito por los miembros.

## Lo que no garantizamos

Cruising es gratuito y se ofrece tal cual. La información la aportan los miembros: puede ser errónea, estar desactualizada o haber cambiado, y un lugar puede ser peligroso o estar vigilado. Ir a un lugar es decisión y responsabilidad tuya. No respondemos de lo que no dependa de nosotros, salvo en lo que la ley no permita excluir.

## Cambios y baja

Podemos cambiar estas condiciones; si es un cambio importante, te pediremos que las aceptes de nuevo al entrar. Puedes darte de baja cuando quieras borrando tu cuenta en «Mi cuenta»: se borran tu perfil, tus opiniones y tus denuncias, y los lugares que propusiste siguen publicados sin tu nombre.

## Ley aplicable

Estas condiciones se rigen por la legislación española. Para cualquier duda o queja, escríbenos a ${c.mail}.`,
  },
  privacy: {
    title: 'Política de privacidad de Cruising',
    description:
      'Qué datos trata Cruising, con qué base legal, cuánto tiempo y cómo ejercer tus derechos.',
    markdown: (c) => `## Responsable del tratamiento

${c.ownerLines}

## Datos especialmente protegidos

Usar Cruising puede revelar aspectos de tu **vida sexual u orientación sexual**, datos de categoría especial (artículo 9 del RGPD). Solo los tratamos con tu **consentimiento explícito** (artículo 9.2.a), que das al marcar una casilla propia cuando entras en Cruising. Puedes retirarlo cuando quieras borrando tu cuenta. Mirar el mapa y las fichas sin cuenta no requiere ningún dato tuyo.

## Qué datos tratamos y para qué

- **Cuenta:** nombre, correo, contraseña (cifrada) e idioma, para darte acceso (artículo 6.1.b), y tu nombre de usuario, género y país, que pertenecen a tu cuenta de Neoqlick y son los mismos en Cruising, Swipe y Videochat. Una cuenta anterior puede conservar un nombre de Cruising más antiguo hasta que cambie su nombre de usuario.
- **Edad:** das tu fecha de nacimiento una sola vez, al crear tu cuenta de Neoqlick (y puedes corregirla en el perfil de tu cuenta), pero **solo guardamos el año**. Las cuentas anteriores a este cambio la dan una vez, en la página para completar la cuenta.
- **Entrada:** la versión de las normas que aceptaste y cuándo, y si has activado los avisos por correo.
- **Lugares:** los que propones (nombre, tipo, ubicación, descripción, horas) con tu cuenta, para que puedas verlos y editarlos y para moderarlos.
- **Opiniones y denuncias:** las que escribes y las que haces.
- **Fotos y vídeos (datos de categoría especial):** los que subes a tu perfil, con tu **consentimiento explícito** en cada subida (artículo 9.2.a). Les quitamos los metadatos (ubicación, cámara). Se guardan en servidores de la Unión Europea (OVHcloud), **fuera de las copias de seguridad**, y los ven solo los miembros que han entrado, nunca los buscadores.
- **Foto de verificación (opcional):** solo si quieres la insignia de «Verificado»: una foto tuya de cuerpo entero y sin ropa, enviada con tu consentimiento explícito, que puedes retirar cuando quieras. Se guarda en privado mientras tengas la cuenta y la verificación siga vigente; solo la ven miembros del equipo con el rol de administración y cada vez que la abren queda registrado. Se borra cuando retiras la verificación, cuando la retira o la rechaza el equipo, cuando la sustituyes o cuando borras tu cuenta (se conserva 24 horas, sin que nadie pueda abrirla, si el equipo ya la había abierto). Si el equipo ve que la persona puede ser menor de edad, la foto se aparta, nadie puede abrirla y se guarda hasta 90 días solo para entregarla a las autoridades, por nuestra obligación legal de comunicarlo, aunque borres tu cuenta. La verificación se comparte con las otras apps +18 de Neoqlick; el texto completo está en «Seguridad entre las apps +18 de Neoqlick».
- **Salud sexual (datos de salud, categoría especial):** solo si la activas, con su **propio consentimiento explícito** (artículo 9.2.a), distinto del de la entrada: si tomas PrEP, el mes de tu última prueba y cada cuánto quieres que te recordemos la revisión. Por defecto solo los ves tú; si eliges mostrarlos, los ven los miembros que han entrado en tu perfil. Al desactivarla se **borran** en el momento. Los recordatorios solo dicen «Es hora de tu revisión».
- **Contactos de confianza y temporizador de seguridad:** el correo y el nombre con el que te presentas a hasta 2 personas que eliges, y si han aceptado (interés legítimo en tu seguridad, artículo 6.1.f; cada contacto da su propio consentimiento al aceptar por correo y puede dejarlo cuando quiera). Del temporizador guardamos la hora de fin, tu mensaje y, solo si eliges compartirlo, el lugar. Si no lo terminas a tiempo, enviamos a tus contactos que aceptaron un único correo con ese nombre, tu mensaje, la hora y el lugar compartido; nunca tu nombre de usuario ni qué es Cruising.
- **Notificaciones:** el centro de notificaciones guarda, de cada una, su tipo, la app, una referencia interna y, cuando la causó una persona, quién, cuándo llegó y cuándo se leyó, **durante 30 días, leída o no, y luego la borra**. Si activas las notificaciones push, la suscripción de tu dispositivo se guarda hasta que la quites o el servicio de push informe de que ya no existe; la zona horaria de tu navegador se guarda solo para aplicar las horas de silencio y el límite diario.
- **Seguridad:** la dirección IP y el navegador de cada sesión (interés legítimo, artículo 6.1.f).
- **Tu posición:** si pulsas «Localizarme», el navegador centra el mapa en tu posición. **Esa posición nunca sale de tu dispositivo: no se envía ni se guarda.**

## Notificaciones push

El texto de una notificación push nunca nombra la app, a una persona ni el contenido: solo dice que tienes algo nuevo. **Tu dispositivo puede mostrar igualmente qué sitio o app instalada la envió.** En un navegador compartido, un dispositivo push se queda hasta que se quite o se cierre la sesión de su sitio. Puedes desactivar las notificaciones por tipo y por app; por defecto se aplica un límite diario, se pueden activar horas de silencio y las decisiones del equipo se muestran siempre en el centro de notificaciones.

## Correos

Te escribimos cuando el equipo publica o rechaza un lugar tuyo, o suspende tu cuenta. Los correos nunca incluyen el nombre del lugar ni su contenido. Puedes desactivar el aviso de «lugar publicado» en tu perfil; las decisiones del equipo te las enviamos siempre.

## El mapa

Las imágenes del mapa las carga tu navegador directamente de los servidores de la **Fundación OpenStreetMap**, que reciben tu dirección IP y la zona que miras. Se rigen por su [política de privacidad](https://wiki.osmfoundation.org/wiki/Privacy_Policy). El mapa es © colaboradores de OpenStreetMap.

## Quién ve tus datos

Los lugares publicados los ve cualquiera, sin tu nombre. Las opiniones solo las ven los miembros que han entrado, como «Miembro». Tu nombre y tu correo nunca se muestran. No vendemos ni cedemos datos a nadie, salvo obligación legal (por ejemplo, ante una orden judicial o para denunciar contenido de menores). El único encargado del tratamiento es **OVHcloud**, que aloja el servicio, la base de datos y el correo en servidores de la Unión Europea.

## Cuánto tiempo los guardamos

Mientras tengas la cuenta. Tus fotos y vídeos, hasta que los borres tú o borres la cuenta; los archivos desaparecen del servidor en un máximo de 6 horas. La foto de verificación se guarda mientras tengas la cuenta y la verificación siga vigente; se borra cuando la retiras, cuando se rechaza o se pierde, cuando la sustituyes o cuando borras tu cuenta (24 horas más si el equipo ya la había abierto; la foto de una posible persona menor de edad se aparta hasta 90 días para entregarla a las autoridades). Los temporizadores, 7 días después de terminar. Al borrar la cuenta se borran tu perfil, tus opiniones, tus denuncias, tus datos de salud, tus contactos de confianza y tus temporizadores; los lugares que propusiste siguen publicados sin tu nombre. Las copias de seguridad se eliminan a los 14 días.

## Tus derechos

Puedes descargar tus datos y borrar tu cuenta desde «Mi cuenta». También puedes pedirnos acceder a tus datos, rectificarlos, suprimirlos, limitar u oponerte a su tratamiento o recibirlos en un formato portable escribiendo a ${c.mail}. Si crees que no los hemos tratado bien, puedes reclamar ante la Agencia Española de Protección de Datos ([aepd.es](https://www.aepd.es)).

## Cookies

Solo cookies técnicas: \`NEXT_LOCALE\` (idioma) y \`cq_at\` / \`cq_rt\` (sesión iniciada). Sin publicidad. Para abrir el mapa donde lo dejaste, el almacenamiento de sesión de tu navegador guarda una entrada, \`neoqlick.cruising.map-view\`: la última vista del mapa (centro y zoom), solo para esta pestaña. Nunca es la posición de tu dispositivo, nunca se envía a nosotros y desaparece al cerrar la pestaña.`,
  },
};
