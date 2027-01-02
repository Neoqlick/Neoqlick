import type { SwipeLegalTexts } from '../swipe';

/** Swipe's terms of use and privacy policy in French (a translation of the English text). */
export const fr: SwipeLegalTexts = {
  updated: { terms: '2 janvier 2027', privacy: '2 janvier 2027' },
  terms: {
    title: 'Conditions d’utilisation de Swipe',
    description:
      'Qui peut utiliser Swipe, ce qu’on peut y publier, comment nous modérons et comment partir.',
    markdown: (
      c,
    ) => `Ce texte est une traduction de l’anglais : en cas de différence, le texte anglais fait foi.

## Qui fournit le service

Swipe (swipe.neoqlick.com) est un service de :

${c.ownerLines}

## Réservé aux adultes (18 ans et plus)

Swipe contient des nus et du contenu sexuel explicite. En entrant, tu déclares avoir au moins 18 ans (et l’âge de la majorité dans ton pays, s’il est plus élevé) et vouloir voir ce contenu. Si ce n’est pas le cas, n’entre pas. L’âge est déclaré par chaque personne : nous ne le vérifions pas avant que tu n’entres. Nous fermons tout compte dont nous pensons qu’il appartient à un mineur et nous retirons ses photos.

## Ton compte

Tu as besoin d’un compte avec une adresse e-mail vérifiée. Tu es responsable de ce que tu en fais. La vérification est facultative et n’est pas nécessaire pour utiliser Swipe. Si tu veux le badge « Vérifié », tu envoies une photo de toi que seule l’équipe voit (quelle photo, combien de temps elle est conservée et qui la voit sont expliqués dans la politique de confidentialité et sur l’écran de vérification). C’est une seule vérification pour les trois applications 18+ de Neoqlick. Un profil sans le badge n’a pas été contrôlé par l’équipe.

## Ce que tu publies

- Uniquement des photos **de toi**, où **toi seul** apparais, prises par toi ou avec ta permission, et seulement si tu es majeur.
- Pas de tiers, de mineurs, de violence, d’actes non consentis, de contenu illégal, de coordonnées ni de publicité.
- Les photos sont publiées dès que tu les envoies : l’équipe ne regarde rien avant. Les nouvelles photos ne portent pas de filigrane ; celles envoyées auparavant gardent le leur jusqu’à ce que tu les remplaces ou les supprimes.
- Les autres membres de Swipe voient sur ta carte et sur ton profil (swipe.neoqlick.com/ton-nom-d’utilisateur) ton nom d’utilisateur, le badge, tes photos, ton âge, ton genre et ton pays, tes centres d’intérêt et ta phrase ; jamais l’année où tu es né ni qui tu cherches. Tu peux bloquer n’importe qui depuis son profil.
- Tu restes propriétaire de tes photos. Tu nous accordes une autorisation gratuite et non exclusive de les conserver et de les montrer aux autres membres dans Swipe tant que tu ne les as pas supprimées. Tu peux les supprimer quand tu veux.
- En publiant une photo, une vidéo ou un Flash, tu confirmes que toi seul apparais, que tu as 18 ans ou plus, que tu l’as prise toi-même ou que tu as accepté qu’on la prenne, et que tu veux qu’elle soit ici. Toute personne qui voit un Flash peut le capturer, et on ne peut pas l’empêcher.

## Flash

- Un Flash est une photo éphémère (qui dure au maximum 24 heures) soumise aux mêmes règles que les photos de profil : adultes uniquement, uniquement toi, pas de tiers, et aucun contenu illégal ou non consenti.
- En le publiant, tu choisis qui peut le voir (le paquet de cartes ou seulement tes matchs) et comment il s’ouvre (une seule fois par personne ou pendant sa fenêtre de 24 heures). Tant qu’il est actif, tu peux voir qui l’a ouvert, recevoir des réactions ou des réponses de tes matchs et le supprimer à tout moment. Tu peux ajouter un sondage, une question ou un curseur : la personne est prévenue avant de répondre, et tu vois par son nom qui a répondu et quoi. Une mention d’un match n’est vue que par cette personne et par toi.
- Un Flash est affiché pendant 24 heures ; ensuite son image est enregistrée dans ton archive privée jusqu’à ce que tu la supprimes ou que tu supprimes ton compte, sauf si tu désactives l’archive ; elle n’est jamais montrée à personne d’autre, sauf si tu la mets dans une sélection à la une. Les Flashes que tu supprimes, ceux qui ne peuvent être ouverts qu’une fois et ceux que l’équipe masque ou retire ne sont pas enregistrés. Désactiver l’archive dans ton profil arrête seulement l’enregistrement des nouveaux Flashes : ce qui est déjà dans ton archive y reste jusqu’à ce que tu le supprimes, un par un, plusieurs à la fois ou toute l’archive.
- Une sélection à la une est une collection nommée de Flashes de ton archive que tu choisis d’afficher sur ton profil. Chaque Flash garde son public : seules les personnes qui auraient pu l’ouvrir peuvent le voir, sans blocage entre vous. Personne n’est informé de qui l’a regardée et tu ne vois personne ; elle peut être signalée et bloquée comme un Flash. Seule l’image est affichée, sans autocollants interactifs. Tu peux la supprimer quand tu veux.
- Même si le lecteur avertit en mode vue unique et empêche la mise en cache dans le navigateur, nous ne pouvons pas techniquement empêcher les captures d’écran.
- Un Flash signalé par un membre pour un mineur ou un contenu non consenti, ou visé par une demande de retrait pour ces motifs, pour vol ou pour contenu illégal, est masqué immédiatement pour examen par l’équipe. Si nous retirons un Flash ou suspendons ton compte, nous t’en informons dans tes avis de modération et par e-mail, et tu peux faire appel pendant 6 mois.

## Maintenant

- « Maintenant » te permet d’indiquer que tu es disponible dans une ville choisie pendant 60 ou 120 minutes, avec une intention et une note facultative de 80 caractères au maximum. Nous ne demandons jamais le GPS ni la position de ton appareil.
- N’écris pas de coordonnées, de lieux précis ni d’adresses dans ta note. Tant que « Maintenant » est actif, tes filtres de recherche restent verrouillés, et tu peux arrêter ta disponibilité à tout moment d’une seule touche.
- Quand deux personnes marquent un intérêt mutuel dans « Maintenant », une conversation de match normale s’ouvre (avec un rappel de sécurité de 48 heures), soumise aux mêmes règles de comportement et de signalement que le reste de Swipe. L’équipe peut mettre fin à une disponibilité active qui enfreint les règles et t’en informera dans tes avis de modération.

## Directs

- Les Directs te permettent de diffuser de la vidéo et du son en temps réel à d’autres membres adultes de Swipe (le paquet de cartes ou seulement tes matchs), avec des commentaires et des réactions en direct. Un direct est enregistré pendant 30 jours dans l’archive privée de la personne qui diffuse, sauf si elle désactive l’enregistrement avant de commencer. Seuls la caméra et le micro de la personne qui diffuse sont enregistrés : jamais les spectateurs, jamais les personnes invitées (sauf une voix que le haut-parleur de la personne qui diffuse restitue), et jamais les commentaires, les questions ni les cœurs. Seule la personne qui diffuse ouvre un enregistrement. L’équipe n’en ouvre un que tant qu’il est retenu : parce que le Direct a été signalé, parce que l’équipe l’a terminé ou a suspendu le compte, ou parce qu’une décision l’exige. Tant qu’il est retenu, la personne qui diffuse ne peut ni le voir ni le supprimer ; une fois libéré par l’équipe, elle l’a encore au moins 7 jours, sauf si elle l’avait déjà supprimé. La personne qui diffuse peut le télécharger et ne doit pas partager ce qui montre quelqu’un d’autre sans son consentement. Tant qu’il n’est pas retenu, elle peut le supprimer à tout moment.
- Tu dois être majeur, apparaître avec un consentement total et respecter les mêmes règles que le reste de Swipe : pas de mineurs, pas de tiers n’ayant pas donné leur consentement, pas de violence, pas de contenu illégal et pas de coordonnées dans les titres ou les commentaires. Nous ne pouvons pas techniquement empêcher un spectateur d’enregistrer son écran.
- La personne qui diffuse peut expulser ou bloquer n’importe quel spectateur à tout moment et terminer le direct d’une seule touche. Un signalement pour un mineur ou un contenu non consenti met fin au direct immédiatement, par précaution automatique, et crée un avis de modération que tu peux contester pendant 6 mois.
- La personne qui diffuse peut masquer les commentaires qui contiennent des mots qu’elle choisit : un commentaire masqué reste visible pour la personne qui l’a écrit. La personne qui diffuse peut aussi nommer des spectateurs modérateurs pour ce direct : ils peuvent expulser des spectateurs et désactiver les commentaires, mais ils ne peuvent pas terminer le direct.
- Avant de passer en direct, tu peux essayer ta caméra et ton micro dans une répétition : il n’y a que toi, personne d’autre ne peut la voir et rien n’est conservé.
- Une personne qui diffuse peut programmer un direct et les gens peuvent demander à être prévenus : le titre, l’heure et les personnes qui l’ont demandé ne sont conservés que jusqu’au début du direct ou, au plus tard, une heure après son heure, et la personne qui diffuse ne sait pas qui l’a demandé.

## Ton comportement

Un like ou un « passer » concerne la personne, pas une photo : il compte pour toutes ses photos et reste valable qu’elle en ajoute ou en supprime. Une personne que tu passes peut réapparaître après 30 jours. Un signalement, en revanche, concerne la photo que tu regardes, et cette personne ne réapparaît plus.

Respecte les autres : pas de harcèlement, de menaces, d’insistance après un « non », de chantage ni de demande d’argent. N’enregistre, ne capture et ne diffuse pas les photos des autres : c’est illégal et cela entraîne la fermeture de ton compte, sans préjudice des poursuites éventuelles. Dans la conversation, les numéros de téléphone, les e-mails, les liens et les autres applis ne peuvent pas être partagés tant que chacun n’a pas envoyé quelques messages.

## Modération, signalements et retrait

Tu peux signaler n’importe quelle photo ou conversation. Ce qui est signalé est examiné par une personne de l’équipe ; une photo signalée comme mineur, sans consentement ou volée est masquée immédiatement, jusqu’à ce qu’une décision soit prise. N’importe qui, même sans compte, peut nous demander de retirer une photo sur [swipe.neoqlick.com/${c.locale}/takedown](/${c.locale}/swipe/takedown) ; nous la masquons immédiatement si la référence est fournie et nous répondons dans les 24 heures. Si nous retirons quelque chose qui t’appartient ou suspendons ton compte, nous t’envoyons le motif par e-mail et tu peux y répondre pour nous demander de réexaminer la décision (règlement sur les services numériques).

## Ce que nous ne garantissons pas

Swipe est gratuit et proposé en l’état. Nous faisons de notre mieux pour qu’il fonctionne et pour agir sur ce qui est signalé, mais nous ne pouvons pas garantir que personne ne fasse de captures d’écran, ni répondre de ce que les autres membres font en dehors de Swipe. Nous ne sommes pas responsables de ce qui échappe à notre contrôle, sauf lorsque la loi ne permet pas d’exclure cette responsabilité.

## Modifications et départ

Nous pouvons modifier ces conditions ; en cas de changement important, nous te demanderons de les accepter à nouveau lorsque tu entreras. Tu peux partir quand tu veux en supprimant ton compte dans « Mon compte » : tout est supprimé, photos comprises.

## Droit applicable

Ces conditions sont régies par le droit espagnol. Pour toute question ou réclamation, écris-nous à ${c.mail}.`,
  },
  privacy: {
    title: 'Politique de confidentialité de Swipe',
    description:
      'Quelles données Swipe traite, sur quelle base juridique, pendant combien de temps et comment exercer tes droits.',
    markdown: (
      c,
    ) => `Ce texte est une traduction de l’anglais : en cas de différence, le texte anglais fait foi.

## Responsable du traitement

${c.ownerLines}

## Données particulièrement protégées

Les photos intimes et ce que tu indiques sur les personnes que tu veux voir révèlent des aspects de ta **vie sexuelle ou de ton orientation sexuelle**, des catégories particulières de données (article 9 du RGPD). Nous ne les traitons qu’avec ton **consentement explicite** (article 9.2.a), que tu donnes en entrant dans Swipe et en remplissant ton profil. Tu peux le retirer quand tu veux en supprimant la photo, l’information ou ton compte.

## Quelles données nous traitons et pourquoi

- **Compte :** nom, adresse e-mail, mot de passe (haché) et langue, pour te donner accès (article 6.1.b).
- **Âge :** tu indiques ta date de naissance une seule fois, en créant ton compte Neoqlick (et tu peux la corriger dans le profil de ton compte), mais **nous ne conservons que l’année**, pour le filtre d’âge et pour montrer ton âge (jamais l’année) aux autres membres de Swipe, sur ta carte et sur ton profil. Les comptes créés avant ce changement l’indiquent une fois, sur la page de finalisation du compte.
- **Profil :** nom d’utilisateur, genre et pays (facultatif), qui appartiennent à ton compte Neoqlick et sont les mêmes dans Cruising, Swipe et Videochat (les autres membres de Swipe voient ton pays, ton genre et ton âge sur ta carte et sur ton profil) ; et, dans Swipe, les personnes que tu veux voir, tes centres d’intérêt, une phrase, ainsi que tes filtres et préférences.
- **Photo de vérification (facultative) :** uniquement si tu veux le badge « Vérifié » : une photo de toi en pied et sans vêtements, envoyée avec ton consentement explicite, que tu peux retirer à tout moment. Elle est conservée en privé tant que tu as ton compte et que la vérification est valable ; seuls les membres de l’équipe ayant le rôle d’administration la voient et chaque ouverture est enregistrée. L’équipe peut la comparer à des photos signalées comme volées, avec la même ouverture enregistrée. Elle est supprimée quand tu retires la vérification, quand l’équipe la retire ou la refuse, quand tu la remplaces ou quand tu supprimes ton compte (conservée 24 heures, sans que personne puisse l’ouvrir, si l’équipe l’avait déjà ouverte). Si l’équipe constate que la personne peut avoir moins de 18 ans, la photo est mise à part, personne ne peut l’ouvrir et elle est conservée jusqu’à 90 jours uniquement pour être remise aux autorités, en raison de notre obligation légale de la signaler, même si tu supprimes ton compte. La vérification est partagée avec les autres applications 18+ de Neoqlick ; le texte complet se trouve dans « Sécurité entre les applications 18+ de Neoqlick ».
- **Photos et Flashes :** conservés sans métadonnées (sans données d’appareil photo ni localisation) et avec une empreinte pour qu’une image retirée ne puisse pas être renvoyée. Pour un Flash, nous conservons aussi qui l’a ouvert, ses réactions et, s’il a un sondage, une question ou un curseur, chaque réponse avec le nom de la personne qui l’a donnée (l’auteur la voit avec son nom ; une mention n’est vue que par la personne mentionnée et l’auteur) tant qu’il est actif ; ces vues, réactions et réponses sont toujours supprimées à la fin du Flash (même si l’image du Flash est retenue par l’équipe à cause d’un signalement ou d’une demande de retrait en cours). La seule exception est lorsque l’auteur signale une personne qui a répondu : le signalement conserve chaque question à laquelle cette personne a répondu sur ce Flash, et ses textes, pendant la même durée que tout autre signalement.
- **Archive et sélections à la une :** un Flash est affiché pendant 24 heures ; ensuite son image est enregistrée dans ton archive privée jusqu’à ce que tu la supprimes ou que tu supprimes ton compte, sauf si tu désactives l’archive ; elle n’est jamais montrée à personne d’autre, sauf si tu la mets dans une sélection à la une. Personne d’autre ne voit ton archive, sauf l’équipe en cas de signalement, et elle ne conserve ni vues, ni réactions, ni réponses. Une sélection à la une (son nom, sa couverture et les Flashes qu’elle contient) est conservée jusqu’à ce que tu la supprimes ou que tu supprimes ton compte ; les personnes qui auraient pu ouvrir chaque Flash peuvent la regarder, et on n’enregistre pas qui l’a regardée. Tu peux supprimer un Flash de l’archive, plusieurs à la fois ou toute l’archive à tout moment.
- **Lieu d’un Flash :** si tu ajoutes un lieu à un Flash, nous demandons une fois la position à ton appareil pour te suggérer des lieux proches. La position est arrondie à environ 100 m, et cette position ainsi que ce que tu tapes pour chercher un lieu sont envoyés à notre serveur et au service de recherche d’OpenStreetMap que nous utilisons (Photon) ; rien de cela n’est conservé. Seul le lieu que tu choisis est enregistré avec le Flash, et toutes les personnes qui peuvent voir le Flash peuvent voir le lieu et ouvrir sa page. Quand tu ouvres la page d’un lieu, les journaux du serveur conservent l’adresse de la page, la zone de carte affichée et ton IP pendant 14 jours, comme pour toute autre page.
- **Activité :** les personnes que tu likes, à qui tu envoies un « j’adore » ou que tu passes, ta disponibilité temporaire dans « Maintenant » (uniquement la ville choisie, l’intention, la note facultative et tes choix tant qu’elle est active, le tout supprimé à son expiration ou quand tu l’arrêtes), les métadonnées de base d’un Direct (titre, public, nombre de spectateurs, heures de début et de fin, et les totaux de personnes, de cœurs, de commentaires et de nouveaux matchs que l’hôte voit à la fin, sans dire de qui ; les 30 derniers commentaires en direct ne restent qu’en mémoire tant que la diffusion est active), les matchs, les messages, les avis de modération, les appels, les signalements et les demandes de retrait. La vidéo et le son d’un Direct passent par le serveur relais de Neoqlick : la personne qui diffuse ne voit donc jamais l’adresse IP d’un spectateur ni l’inverse. Ce qui est enregistré d’un Direct est décrit au point suivant. Les personnes présentes dans un Direct voient les noms d’utilisateur de celles et ceux qui les rejoignent. Si tu passes à la caméra à côté de la personne qui diffuse, ton image et ta voix sont montrées en direct à toutes les personnes du Direct, et nous conservons 30 jours, avec le Direct, qui était à la caméra et quand (jamais l’image ni la voix). Quand une carte « Maintenant » ou un Direct est signalé, une capture de texte est conservée avec le signalement et supprimée 30 jours après la décision ; pour un Direct, la transcription des derniers commentaires n’est conservée que si quelqu’un le signale. Un Direct que tu partages dans une conversation est une carte conservée comme n’importe quel message, et elle n’indique jamais qui regarde. Les modérateurs que nomme la personne qui diffuse voient, comme elle, les pseudos de celles et ceux qui regardent. Les questions ne sont vues que par la personne qui diffuse et ne sont conservées nulle part, sauf si elle en affiche une. Si une personne qui diffuse te nomme modérateur, nous conservons dans quel direct et quand, jusqu’à 30 minutes après sa fin ; c’est dans ton téléchargement, sans qui t’a nommé.
- **Enregistrements de Directs :** sauf si la personne qui diffuse le désactive avant de commencer, un Direct est enregistré dans son archive privée : seulement sa caméra et son micro, jamais les spectateurs, jamais les personnes invitées (sauf une voix que le haut-parleur de la personne qui diffuse restitue), et jamais les commentaires, les questions ni les cœurs. La finalité est l’archive de la personne qui diffuse et la sécurité. Seule la personne qui diffuse ouvre l’enregistrement. L’équipe ne l’ouvre que tant qu’il est retenu : parce que le Direct a été signalé, parce que l’équipe l’a terminé ou a suspendu le compte, ou parce qu’une décision l’exige ; chaque ouverture est journalisée avant le premier octet. Tant qu’il est retenu, la personne qui diffuse ne peut ni le voir ni le supprimer, et il est gardé jusqu’à ce que l’équipe le libère ; une fois libéré, elle l’a encore au moins 7 jours, sauf si elle l’avait déjà supprimé. Sinon, il est conservé 30 jours. Nous ne le scannons pas et ne l’analysons pas. Il reste sur notre propre serveur et n’est pas dans les sauvegardes. Tant qu’il n’est pas retenu, la personne qui diffuse peut le supprimer à tout moment, et supprimer ton compte le supprime ; un enregistrement que tu supprimes est masqué aussitôt et retiré du serveur en quelques minutes, et jamais avant que 30 minutes se soient écoulées depuis la fin du Direct, durée pendant laquelle le Direct peut encore être signalé. La base légale est le consentement de la personne qui diffuse, donné à chaque démarrage (article 6.1.a). Un enregistrement peut aussi révéler la vie sexuelle ou l’orientation sexuelle de la personne qui diffuse, des données de catégorie particulière, que nous ne traitons que sur son consentement explicite, donné au même moment (article 9.2.a).
- **Mots masqués :** les mots que tu choisis pour masquer des commentaires dans tes Directs sont privés : personne d’autre ne les voit. Ils sont conservés jusqu’à ce que tu les retires ou que tu supprimes ton compte, et ils sont inclus quand tu télécharges tes données.
- **Répétition :** une répétition n’est vue que par la personne qui diffuse et n’est pas conservée : elle n’est pas dans ton téléchargement.
- **Directs programmés :** le titre, l’heure et les personnes qui ont demandé un rappel ne sont conservés que jusqu’au début du direct ou, au plus tard, une heure après son heure ; la personne qui diffuse ne sait pas qui l’a demandé. Une fois passé, il n’est plus dans ton téléchargement.
- **Notifications :** le centre de notifications conserve, pour chacune, son type, l’app, une référence interne et, lorsqu’une personne en est à l’origine, de qui il s’agit, quand elle est arrivée et quand elle a été lue, **pendant 30 jours, lue ou non, puis la supprime**. Si tu actives les notifications push, l’abonnement de ton appareil est conservé jusqu’à ce que tu le retires ou que le service push indique qu’il n’existe plus ; le fuseau horaire de ton navigateur n’est conservé que pour appliquer les heures de silence et la limite quotidienne.
- **Sécurité :** l’adresse IP et le navigateur de chaque session (intérêt légitime, article 6.1.f).

## Notifications push

Le texte d’une notification push ne nomme jamais l’app, une personne ni le contenu : il dit seulement que tu as du nouveau. **Ton appareil peut tout de même afficher quel site ou quelle app installée l’a envoyée.** Sur un navigateur partagé, un appareil push reste jusqu’à ce qu’il soit retiré ou que la session de son site soit fermée. Tu peux désactiver les notifications par type et par app ; une limite quotidienne s’applique par défaut, des heures de silence peuvent être activées et les décisions de l’équipe s’affichent toujours dans le centre de notifications.

## E-mails et notifications

Nous t’écrivons quand l’équipe décide de ta vérification ou retire une de tes photos, et quand tu as un match, un « j’adore » ou des messages non lus. Les e-mails n’incluent jamais de photos, de noms d’utilisateur ni de messages. Tu peux désactiver les e-mails de matchs, de « j’adore » et de messages dans ton profil ; les décisions de l’équipe te sont toujours envoyées.

## Qui voit tes données

Tes photos publiées sont vues par les autres membres adultes de Swipe, avec ton nom d’utilisateur, ton genre, tes centres d’intérêt et ta phrase ; jamais ton nom ni ton adresse e-mail. La photo de vérification n’est vue que par l’équipe, et les photos masquées seulement par l’équipe et par la personne qui les a envoyées. L’équipe voit aussi ce qui est signalé. Nous ne vendons ni ne cédons de données à qui que ce soit, sauf si la loi l’exige (par exemple une décision de justice, ou pour signaler un contenu impliquant des mineurs). Le seul sous-traitant est **OVHcloud**, qui héberge le service, la base de données et l’e-mail sur des serveurs situés dans l’Union européenne. Quand tu demandes des lieux proches pour un Flash ou que tu en cherches un, le service de recherche d’OpenStreetMap que nous utilisons (Photon) reçoit la position arrondie et ce que tu écris.

## Combien de temps nous les conservons

Tant que tu as ton compte. Les photos que tu supprimes et les photos refusées sont effacées du serveur dans les 6 heures, sauf une photo masquée ou visée par un signalement ou une demande de retrait en cours : seule l’équipe la voit jusqu’à la décision, et 30 jours au maximum après la décision ; si elle est retirée, son empreinte (pas la photo) reste pour qu’elle ne puisse pas être renvoyée. Les vues, réactions et réponses d’un Flash sont toujours supprimées à la fin du Flash (le texte d’une réponse signalée reste dans son signalement) ; l’image d’un Flash que tu supprimes, ou d’un Flash qui se termine sans être enregistré dans ton archive, est aussi supprimée automatiquement, sauf s’il est masqué ou visé par un signalement ou une demande de retrait en cours : dans ce cas, l’équipe conserve l’image en privé jusqu’à 30 jours après la décision (ou tant qu’une conservation légale est en vigueur dans des cas graves, même si tu supprimes ton compte). Ton archive et tes sélections à la une sont conservées jusqu’à ce que tu les supprimes ou que tu supprimes ton compte. La photo de vérification est conservée tant que tu as ton compte et que la vérification est valable ; elle est supprimée quand tu la retires, quand elle est refusée ou perdue, quand tu la remplaces ou quand tu supprimes ton compte (24 heures de plus si l’équipe l’avait déjà ouverte ; la photo d’une personne possiblement mineure est mise à part jusqu’à 90 jours pour être remise aux autorités). Mettre fin à un match supprime sa conversation. Supprimer ton compte supprime tout (les fichiers dans les 6 heures), sauf l’empreinte des images retirées pour infraction aux règles et les preuves conservées pour des cas graves en cours ou une obligation légale. Les sauvegardes sont effacées au bout de 14 jours (les vues, réactions et réponses des Flashes, et qui a regardé un Direct, ne sont pas incluses dans les sauvegardes).

## Tes droits

Tu peux télécharger tes données (y compris les métadonnées de tes Directs, la liste de tes Flashes archivés, tes sélections à la une et les lieux que tu as choisis) et supprimer ton compte depuis « Mon compte ». Tu peux aussi demander l’accès à tes données, leur rectification ou leur effacement, la limitation de leur traitement, t’y opposer ou les recevoir dans un format portable en écrivant à ${c.mail}. Si tu estimes que nous ne les avons pas traitées correctement, tu peux introduire une réclamation auprès de l’Agence espagnole de protection des données ([aepd.es](https://www.aepd.es)).

## Cookies

Uniquement des cookies techniques : \`NEXT_LOCALE\` (langue) et \`cq_at\` / \`cq_rt\` (connexion). Aucune publicité ni analyse.`,
  },
};
