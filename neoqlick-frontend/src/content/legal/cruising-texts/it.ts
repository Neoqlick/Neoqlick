import type { CruisingLegalTexts } from '../cruising';

/** Cruising's terms of use and privacy policy in Italian. */
export const it: CruisingLegalTexts = {
  updated: '19 dicembre 2026',
  owner: {
    owner: 'Titolare',
    taxId: 'Codice fiscale (NIF)',
    address: 'Indirizzo',
    email: 'E-mail',
    website: 'Sito web',
  },
  terms: {
    title: 'Condizioni d’uso di Cruising',
    description: 'Chi può usare Cruising, cosa si può pubblicare, come moderiamo e come andarsene.',
    markdown: (c) => `## Chi fornisce il servizio

Cruising (cruising.neoqlick.com) è un servizio di:

${c.ownerLines}

## Che cos’è

Una guida di luoghi d’incontro tra uomini, con una mappa e recensioni di persone maggiorenni. Non è una guida turistica né un servizio di incontri: raccoglie soltanto ciò che contribuiscono i membri. Esaminiamo ogni luogo proposto prima di pubblicarlo; recensioni, foto e video vengono pubblicati subito.

## Solo per maggiorenni (18+)

Per proporre un luogo, recensirne uno o fare una segnalazione, dichiari di avere almeno 18 anni (e la maggiore età nel tuo paese, se è più alta). Puoi consultare la mappa e le pagine senza un account, ma questo servizio riguarda la sessualità adulta: se non sei maggiorenne, non usarlo. Chiudiamo qualsiasi account che riteniamo appartenga a un minore.

## Il tuo account

Ti serve un account con un’e-mail verificata e, per entrare in Cruising, accettare le regole e dare il tuo consenso. Sei responsabile di ciò che fai con il tuo account.

## Cosa contribuisci

- Luoghi che esistono e che conosci, con dati veritieri: nome, tipo, posizione, descrizione e orari migliori.
- **Mai** vicino a scuole, parchi giochi o luoghi frequentati da bambini. Nel dubbio, lo rifiutiamo.
- Recensioni oneste e rispettose, senza dati di contatto (numeri di telefono, e-mail, link o altre app), senza identificare persone e senza foto di persone senza il loro consenso.
- Il team esamina ogni luogo prima di pubblicarlo e può correggerlo. Le recensioni vengono pubblicate subito e le moderiamo in seguito.
- Ciò che scrivi resta tuo. Ci concedi un permesso gratuito e non esclusivo di conservarlo e mostrarlo in Cruising finché non lo elimini.

## Foto e video

- I membri che sono entrati e sono **verificati** possono caricare sul proprio profilo foto e video **di se stessi**. Sono ammessi contenuti sessuali di se stessi tra adulti, e possono vederli solo i membri che sono entrati.
- **Nessun minore di 18 anni** può comparire, e nulla può essere illegale. Non può comparire nessuno che non abbia dato il consenso, e le immagini devono essere tue. A ogni caricamento spunti una casella di consenso.
- Foto e video vengono **pubblicati prima che il team li esamini**; il team li esamina in seguito e rimuove ciò che viola queste condizioni, bloccando l’immagine in modo che non possa essere caricata di nuovo. Possiamo sospendere l’account.
- La **verifica** è facoltativa e Cruising non ne ha bisogno. Se vuoi il badge «Verificato», invii una tua foto che vede solo il team (quale foto, per quanto tempo viene conservata e chi la vede sono spiegati nell’informativa sulla privacy e nella schermata di verifica). È una sola verifica per tutte e tre le app 18+ di Neoqlick. Il badge «Verificato» significa soltanto che il team ha esaminato quella foto: non che sia stato controllato un documento d’identità.
- Ciò che carichi resta tuo e ci concedi un permesso gratuito e non esclusivo di conservarlo e mostrarlo in Cruising finché non lo elimini.

## Come ti comporti

Rispetta gli altri, il luogo e la legge del posto in cui ti trovi. Niente vendita di sesso o di droghe, molestie, minacce, ricatti o discriminazioni. Se qualcosa è pericoloso o illegale, segnalalo. Le regole complete sono in [Regole](/${c.locale}/cruising/rules).

## Moderazione, segnalazioni e rimozione

Puoi segnalare qualsiasi luogo, recensione, profilo, foto o video. Una segnalazione per un minore, la mancanza di consenso, immagini rubate o contenuti illegali lo nasconde subito finché non lo esaminiamo. Chiunque, anche senza account, può chiederci di rimuovere un luogo su [cruising.neoqlick.com/${c.locale}/takedown](/${c.locale}/cruising/takedown); quando riguarda un minore o qualcosa di illegale e viene indicato il link, lo nascondiamo subito, e rispondiamo sempre entro 24 ore. Un luogo rimosso dalla moderazione non può essere inviato di nuovo. Se rimuoviamo qualcosa di tuo o sospendiamo il tuo account, ti inviamo per e-mail il motivo e puoi rispondere per chiederci di riesaminarlo (regolamento sui servizi digitali, DSA).

## Dati dei locali da OpenStreetMap

Alcuni luoghi provengono da OpenStreetMap, i cui dati sono © contributori di OpenStreetMap e disponibili con la [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/). I dati di quei luoghi sono pubblicati come file aperto, [osm-data.geojson](https://cruising.neoqlick.com/osm-data.geojson), con la stessa licenza. Nulla in questi termini limita ciò che la licenza ti permette di farne. Il file non contiene nulla di scritto dai membri.

## Cosa non garantiamo

Cruising è gratuito e offerto così com’è. Le informazioni provengono dai membri: possono essere errate, non aggiornate o modificate, e un luogo può essere pericoloso o sorvegliato. Andare in un posto è una tua decisione e una tua responsabilità. Non rispondiamo di ciò che sfugge al nostro controllo, salvo nei casi in cui la legge non consente di escluderlo.

## Modifiche e cancellazione

Possiamo modificare queste condizioni; in caso di una modifica importante ti chiederemo di accettarle di nuovo quando entri. Puoi andartene quando vuoi eliminando il tuo account in «Il mio account»: il tuo profilo, le tue recensioni e le tue segnalazioni vengono eliminati, e i luoghi che hai proposto restano pubblicati senza il tuo nome.

## Legge applicabile

Queste condizioni sono regolate dalla legge spagnola. Per qualsiasi domanda o reclamo, scrivici a ${c.mail}.`,
  },
  privacy: {
    title: 'Informativa sulla privacy di Cruising',
    description:
      'Quali dati tratta Cruising, su quale base giuridica, per quanto tempo e come esercitare i tuoi diritti.',
    markdown: (c) => `## Titolare del trattamento

${c.ownerLines}

## Dati particolarmente protetti

L’uso di Cruising può rivelare aspetti della tua **vita sessuale o del tuo orientamento sessuale**, categorie particolari di dati (articolo 9 del GDPR/RGPD). Li trattiamo solo con il tuo **consenso esplicito** (articolo 9.2.a), che dai spuntando una casella separata quando entri in Cruising. Puoi revocarlo quando vuoi eliminando il tuo account. Consultare la mappa e le pagine senza un account non richiede alcun tuo dato.

## Quali dati trattiamo e perché

- **Account:** nome, e-mail, password (cifrata) e lingua, per darti accesso (articolo 6.1.b), e il tuo nome utente, genere e paese, che appartengono al tuo account Neoqlick e sono gli stessi in Cruising, Swipe e Videochat. Un account precedente può conservare un nome Cruising più vecchio finché non cambia nome utente.
- **Età:** indichi la tua data di nascita una sola volta, quando crei il tuo account Neoqlick (e puoi correggerla nel profilo del tuo account), ma **conserviamo solo l’anno**. Gli account precedenti a questa modifica la indicano una volta, nella pagina di completamento dell’account.
- **Ingresso:** la versione delle regole che hai accettato e quando, e se hai attivato gli avvisi via e-mail.
- **Luoghi:** quelli che proponi (nome, tipo, posizione, descrizione, orari) con il tuo account, affinché tu possa vederli e modificarli e noi possiamo moderarli.
- **Recensioni e segnalazioni:** quelle che scrivi e che fai.
- **Foto e video (categorie particolari di dati):** quelli che carichi sul tuo profilo, con il tuo **consenso esplicito** a ogni caricamento (articolo 9.2.a). Ne rimuoviamo i metadati (posizione, fotocamera). Sono conservati su server nell’Unione europea (OVHcloud), **esclusi dai backup**, e possono vederli solo i membri che sono entrati, mai i motori di ricerca.
- **Foto di verifica (facoltativa):** solo se vuoi il badge «Verificato»: una foto di te a figura intera e senza vestiti, inviata con il tuo consenso esplicito, che puoi ritirare quando vuoi. Viene conservata in privato finché hai l’account e la verifica è valida; la vedono solo membri del team con il ruolo di amministrazione e ogni apertura viene registrata. Viene eliminata quando ritiri la verifica, quando il team la ritira o la rifiuta, quando la sostituisci o quando elimini il tuo account (conservata 24 ore, senza che nessuno possa aprirla, se il team l’aveva già aperta). Se il team vede che la persona potrebbe essere minorenne, la foto viene messa da parte, nessuno può aprirla e viene conservata fino a 90 giorni solo per consegnarla alle autorità, in base al nostro obbligo legale di segnalarla, anche se elimini il tuo account. La verifica è condivisa con le altre app 18+ di Neoqlick; il testo completo è in «Sicurezza tra le app 18+ di Neoqlick».
- **Salute sessuale (dati relativi alla salute, categoria particolare):** solo se la attivi, con un **consenso esplicito proprio** (articolo 9.2.a), separato da quello dell’ingresso: se assumi la PrEP, il mese del tuo ultimo test e ogni quanto ricordarti il controllo. Per impostazione predefinita li vedi solo tu; se scegli di mostrarli, li vedono sul tuo profilo i membri che sono entrati. Disattivarla li **elimina** subito. I promemoria dicono soltanto «È ora del tuo controllo».
- **Contatti di fiducia e timer di sicurezza:** l’e-mail di un massimo di 2 persone che scegli, il nome con cui ti presenti a loro, e se hanno accettato (legittimo interesse alla tua sicurezza, articolo 6.1.f; ogni contatto dà il proprio consenso accettando via e-mail e può smettere in qualsiasi momento). Di un timer conserviamo l’ora di fine, il tuo messaggio e, solo se scegli di condividerlo, il luogo. Se non lo termini in tempo, i tuoi contatti che hanno accettato ricevono un’unica e-mail con quel nome, il tuo messaggio, l’ora e il luogo condiviso; mai il tuo nome utente né che cos’è Cruising.
- **Notifiche:** il centro notifiche conserva, per ognuna, il tipo, l’app, un riferimento interno e, quando l’ha causata una persona, chi, quando è arrivata e quando è stata letta, **per 30 giorni, letta o no, e poi la elimina**. Se attivi le notifiche push, l’iscrizione del tuo dispositivo viene conservata finché non la rimuovi o il servizio push segnala che non esiste più; il fuso orario del tuo browser viene conservato solo per applicare le ore di silenzio e il limite giornaliero.
- **Sicurezza:** l’indirizzo IP e il browser di ogni sessione (legittimo interesse, articolo 6.1.f).
- **La tua posizione:** se premi «Localizzami», il tuo browser centra la mappa sulla tua posizione. **Quella posizione non lascia mai il tuo dispositivo: non viene né inviata né conservata.**

## Notifiche push

Il testo di una notifica push non nomina mai l’app, una persona o il contenuto: dice solo che hai qualcosa di nuovo. **Il tuo dispositivo può comunque mostrare quale sito o app installata l’ha inviata.** Su un browser condiviso, un dispositivo push resta finché non viene rimosso o finché non si esce dal suo sito. Puoi disattivare le notifiche per tipo e per app; per impostazione predefinita vale un limite giornaliero, si possono attivare le ore di silenzio e le decisioni del team sono sempre mostrate nel centro notifiche.

## E-mail

Ti scriviamo quando il team pubblica o rifiuta un tuo luogo, o sospende il tuo account. Le e-mail non includono mai il nome o il contenuto del luogo. Puoi disattivare l’avviso «luogo pubblicato» nel tuo profilo; le decisioni del team vengono sempre inviate.

## La mappa

Le immagini della mappa vengono caricate dal tuo browser direttamente dai server della **OpenStreetMap Foundation**, che ricevono il tuo indirizzo IP e la zona che stai guardando. Sono regolate dalla loro [informativa sulla privacy](https://wiki.osmfoundation.org/wiki/Privacy_Policy). La mappa è © contributori di OpenStreetMap.

## Chi vede i tuoi dati

I luoghi pubblicati li vede chiunque, senza il tuo nome. Le recensioni le vedono solo i membri che sono entrati, come «Membro». Il tuo nome e la tua e-mail non vengono mai mostrati. Non vendiamo né cediamo dati a nessuno, salvo quando la legge lo impone (per esempio un ordine di un tribunale, o per denunciare contenuti che coinvolgono minori). L’unico responsabile del trattamento è **OVHcloud**, che ospita il servizio, il database e la posta elettronica su server nell’Unione europea.

## Per quanto tempo li conserviamo

Finché hai l’account. Le tue foto e i tuoi video, finché non li elimini tu o l’account; i file spariscono dal server entro 6 ore. La foto di verifica viene conservata finché hai l’account e la verifica è valida; viene eliminata quando la ritiri, quando è rifiutata o persa, quando la sostituisci o quando elimini il tuo account (24 ore in più se il team l’aveva già aperta; la foto di una persona possibilmente minorenne viene messa da parte fino a 90 giorni per consegnarla alle autorità). I timer, 7 giorni dopo la loro fine. Quando elimini l’account, vengono eliminati il tuo profilo, le recensioni, le segnalazioni, i dati sulla salute, i contatti di fiducia e i timer; i luoghi che hai proposto restano pubblicati senza il tuo nome. I backup vengono cancellati dopo 14 giorni.

## I tuoi diritti

Puoi scaricare i tuoi dati ed eliminare il tuo account da «Il mio account». Puoi anche chiederci di accedere ai tuoi dati, rettificarli o cancellarli, di limitarne il trattamento o di opporti a esso, oppure di riceverli in un formato portabile scrivendo a ${c.mail}. Se ritieni che non li abbiamo trattati correttamente, puoi presentare un reclamo all’Agenzia spagnola per la protezione dei dati (AEPD, [aepd.es](https://www.aepd.es)).

## Cookie

Solo cookie tecnici: \`NEXT_LOCALE\` (lingua) e \`cq_at\` / \`cq_rt\` (sessione avviata). Nessuna pubblicità. Per riaprire la mappa dove l’hai lasciata, la memoria di sessione del tuo browser conserva una voce, \`neoqlick.cruising.map-view\`: l’ultima vista della mappa (centro e zoom), solo per questa scheda. Non è mai la posizione del tuo dispositivo, non ci viene mai inviata e sparisce quando chiudi la scheda.`,
  },
};
