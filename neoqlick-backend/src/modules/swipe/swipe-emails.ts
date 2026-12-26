import type { ApiLocale } from '../../common/schemas/common.schemas.js';
import { renderEmail, type TeamEmailUrls } from '../mail/email-layout.js';
import type { MailMessage } from '../mail/mail.service.js';

/** What the team is told first, by kind: a photo reported for a reason that hides it at once, or a removal request. */
export type SwipeAlertKind =
  'minor-report' | 'non-consensual-report' | 'stolen-report' | 'takedown';

const ALERT_COPY: Record<
  SwipeAlertKind,
  {
    title: string;
    preheader: string;
    intro: string[];
    chatIntro?: string[];
    answerIntro?: string[];
  }
> = {
  'minor-report': {
    title: 'Swipe: possible minor reported',
    preheader: 'Review it first: a photo was reported as showing someone who may be under 18.',
    intro: [
      'A photo in Swipe was reported as showing someone who may be under 18. It is hidden already.',
      'Review the report and remove the photo and suspend the account if it is confirmed.',
    ],
    chatIntro: [
      'A chat in Swipe was reported as involving someone who may be under 18. No photo is hidden: the chat is in the report.',
      'Review the report and suspend the account if it is confirmed.',
    ],
    answerIntro: [
      'An answer to a Flash question in Swipe was reported as involving someone who may be under 18. No Flash is hidden: the question and the answer are in the report.',
      'Review the report and suspend the account if it is confirmed.',
    ],
  },
  'non-consensual-report': {
    title: 'Swipe: photo reported as non-consensual',
    preheader: 'Review it first: a photo was reported as shared without consent.',
    intro: [
      'A photo in Swipe was reported as shared without the consent of the person in it. It is hidden already.',
      'Review the report and remove the photo, block its image and suspend the account if it is confirmed.',
    ],
    chatIntro: [
      'A chat in Swipe was reported as involving content shared without consent. No photo is hidden: the chat is in the report.',
      'Review the report and suspend the account if it is confirmed.',
    ],
    answerIntro: [
      'An answer to a Flash question in Swipe was reported as involving content shared without consent. No Flash is hidden: the question and the answer are in the report.',
      'Review the report and suspend the account if it is confirmed.',
    ],
  },
  'stolen-report': {
    title: 'Swipe: photo reported as stolen',
    preheader: 'Review it first: a photo was reported as belonging to someone else.',
    intro: [
      "A photo in Swipe was reported as not being the uploader's own. It is hidden already.",
      'Compare it with the verification photo shown next to the report and act if it is confirmed.',
    ],
    chatIntro: [
      "A chat in Swipe was reported for using someone else's photos. No photo is hidden: the chat is in the report.",
      'Review the report and act if it is confirmed.',
    ],
    answerIntro: [
      "An answer to a Flash question in Swipe was reported for using someone else's photos. No Flash is hidden: the question and the answer are in the report.",
      'Review the report and act if it is confirmed.',
    ],
  },
  takedown: {
    title: 'Swipe: removal request',
    preheader: 'Someone asked to remove a photo. It is hidden until you review it.',
    intro: [
      'Someone asked to remove a photo from Swipe. When the reference matched a photo, it is hidden already.',
      'Answer within 24 hours.',
    ],
  },
};

/** Alert for the team: a report or removal request that needs a look first. No personal data. */
export function swipeAlertEmail(
  to: string,
  kind: SwipeAlertKind,
  id: string,
  urls: TeamEmailUrls,
  about: 'photo' | 'chat' | 'answer' = 'photo',
): MailMessage {
  const copy = ALERT_COPY[kind];
  return {
    to,
    subject: copy.title,
    ...renderEmail(
      {
        locale: 'en',
        preheader: copy.preheader,
        title: copy.title,
        intro:
          (about === 'chat' ? copy.chatIntro : about === 'answer' ? copy.answerIntro : undefined) ??
          copy.intro,
        details: [[kind === 'takedown' ? 'Request id' : 'Report id', id]],
        button: {
          label: 'Open Swipe moderation',
          url: `${urls.adminUrl}/es/swipe?tab=${kind === 'takedown' ? 'takedowns' : 'reports'}`,
        },
        signoff: [],
      },
      urls.siteUrl,
    ),
  };
}

/** The reasons of a report about a Live that email the team at once; the rest wait for the digest. */
const LIVE_ALERT_COPY = {
  MINOR: {
    title: 'Swipe: possible minor in a Live',
    what: 'A Live in Swipe was reported as showing someone who may be under 18.',
  },
  NON_CONSENSUAL: {
    title: 'Swipe: Live reported as non-consensual',
    what: 'A Live in Swipe was reported as showing someone without their consent.',
  },
  STOLEN: {
    title: "Swipe: Live reported as using someone else's images",
    what: "A Live in Swipe was reported as using someone else's images.",
  },
  ILLEGAL: {
    title: 'Swipe: Live reported for illegal content',
    what: 'A Live in Swipe was reported for illegal content.',
  },
} as const;

export type LiveAlertReason = keyof typeof LIVE_ALERT_COPY;

export const isLiveAlertReason = (reason: string): reason is LiveAlertReason =>
  Object.hasOwn(LIVE_ALERT_COPY, reason);

/** The Live once the report is written: this report ended it, it goes on, or it was over already. */
export type LiveAfterReport = 'ended' | 'on-air' | 'over';

const LIVE_STATE_COPY: Record<LiveAfterReport, { now: string; todo: string }> = {
  ended: {
    now: 'The Live was ended automatically.',
    todo: 'Review the report and suspend the account if it is confirmed.',
  },
  'on-air': {
    now: 'The Live was still on air when the report arrived.',
    todo: 'Open the list of Lives and end it if needed. Then review the report and suspend the account if it is confirmed.',
  },
  over: {
    now: 'The Live was already over when the report arrived.',
    todo: 'Review the report and suspend the account if it is confirmed.',
  },
};

const LIVE_COMMENT_ALERT_COPY: Record<LiveAlertReason, { title: string; what: string }> = {
  MINOR: {
    title: 'Swipe: possible minor in the comments of a Live',
    what: 'A comment in a Live of Swipe was reported as involving someone who may be under 18.',
  },
  NON_CONSENSUAL: {
    title: 'Swipe: comment in a Live reported as non-consensual',
    what: 'A comment in a Live of Swipe was reported as involving someone without their consent.',
  },
  STOLEN: {
    title: "Swipe: comment in a Live reported as using someone else's images",
    what: "A comment in a Live of Swipe was reported as using someone else's images.",
  },
  ILLEGAL: {
    title: 'Swipe: comment in a Live reported for illegal content',
    what: 'A comment in a Live of Swipe was reported for illegal content.',
  },
};

/**
 * Alert for the team about a comment a moderator of a Live reported. The person reported is the
 * comment's author, so nothing here asks to end the Live. No personal data.
 */
export function swipeLiveCommentAlertEmail(
  to: string,
  reason: LiveAlertReason,
  id: string,
  urls: { site: string; admin: string },
): MailMessage {
  const copy = LIVE_COMMENT_ALERT_COPY[reason];
  return {
    to,
    subject: copy.title,
    ...renderEmail(
      {
        locale: 'en',
        preheader: 'Review it first. The report is about the comment, not about the Live.',
        title: copy.title,
        intro: [
          `${copy.what} The report is about the person who wrote it, not about the Live or its host.`,
          'Review the report and suspend the account if it is confirmed.',
        ],
        details: [['Report id', id]],
        button: { label: 'Open the reports', url: `${urls.admin}/es/swipe?tab=reports` },
        signoff: [],
      },
      urls.site,
    ),
  };
}

/** Alert for the team about a reported Live, with links to the admin host. No personal data. */
export function swipeLiveAlertEmail(
  to: string,
  reason: LiveAlertReason,
  id: string,
  urls: { site: string; admin: string },
  live: LiveAfterReport,
): MailMessage {
  const copy = LIVE_ALERT_COPY[reason];
  const state = LIVE_STATE_COPY[live];
  return {
    to,
    subject: copy.title,
    ...renderEmail(
      {
        locale: 'en',
        preheader: `Review it first. ${state.now}`,
        title: copy.title,
        intro: [`${copy.what} ${state.now}`, state.todo],
        details: [['Report id', id]],
        button:
          live === 'on-air'
            ? { label: 'Open the list of Lives', url: `${urls.admin}/es/swipe?tab=lives` }
            : { label: 'Open the reports', url: `${urls.admin}/es/swipe?tab=reports` },
        signoff: [],
      },
      urls.site,
    ),
  };
}

const TAKEDOWN_COPY = {
  es: {
    receivedSubject: 'Hemos recibido tu solicitud de retirada',
    receivedTitle: 'Solicitud recibida',
    received:
      'Hemos recibido tu solicitud para retirar una foto de Swipe. Si la referencia coincide con una foto, ya está oculta. La revisamos y te respondemos en 24 horas como máximo.',
    removedSubject: 'Hemos retirado la foto',
    removedTitle: 'Foto retirada',
    removed:
      'Hemos revisado tu solicitud y retirado la foto. Tampoco se podrá volver a subir la misma imagen.',
    closedSubject: 'Hemos revisado tu solicitud de retirada',
    closedTitle: 'Solicitud revisada',
    closed: 'Hemos revisado tu solicitud y no hemos retirado ninguna foto.',
    answer: 'Respuesta del equipo',
    reference: 'Referencia de la solicitud',
  },
  en: {
    receivedSubject: 'We received your removal request',
    receivedTitle: 'Request received',
    received:
      'We received your request to remove a photo from Swipe. If the reference matched a photo, it is hidden already. We review it and answer within 24 hours.',
    removedSubject: 'We removed the photo',
    removedTitle: 'Photo removed',
    removed:
      'We reviewed your request and removed the photo. The same image can no longer be uploaded either.',
    closedSubject: 'We reviewed your removal request',
    closedTitle: 'Request reviewed',
    closed: 'We reviewed your request and did not remove any photo.',
    answer: "The team's answer",
    reference: 'Request reference',
  },
} as const;

/** To whoever asked for a removal: received, removed, or reviewed without removing. */
export function takedownEmail(
  to: string,
  locale: ApiLocale,
  stage: 'received' | 'removed' | 'closed',
  requestId: string,
  response: string | null,
  siteUrl: string,
): MailMessage {
  const copy = TAKEDOWN_COPY[locale];
  const subject = copy[`${stage}Subject`];
  const body = copy[stage];
  return {
    to,
    subject: `${subject} — Swipe`,
    ...renderEmail(
      {
        locale,
        preheader: body,
        title: copy[`${stage}Title`],
        intro: [body],
        quote: response ? { title: copy.answer, body: response } : undefined,
        details: [[copy.reference, requestId.slice(0, 8).toUpperCase()]],
      },
      siteUrl,
    ),
  };
}

/** Things a person is told about. The emails never carry a photo, a nickname or a message. */
export type SwipeNotice = 'match' | 'loved' | 'unread';

const NOTICE_COPY: Record<
  ApiLocale,
  Record<SwipeNotice, { subject: string; body: string; button: string; path: string }> & {
    noteTitle: string;
    settings: string;
  }
> = {
  es: {
    match: {
      subject: 'Tienes un match nuevo',
      body: 'Os habéis gustado el uno al otro: ya podéis hablar.',
      button: 'Ver mis matches',
      path: '/matches',
    },
    loved: {
      subject: 'A alguien le encantas',
      body: 'Alguien te ha marcado «me encanta». Esa persona te saldrá la primera.',
      button: 'Ver quién es',
      path: '/deck',
    },
    unread: {
      subject: 'Tienes un mensaje sin leer',
      body: 'Uno de tus matches te ha escrito y aún no lo has leído.',
      button: 'Leer el mensaje',
      path: '/matches',
    },
    noteTitle: 'Nota del equipo',
    settings: 'Puedes dejar de recibir estos avisos en tu perfil de Swipe.',
  },
  en: {
    match: {
      subject: 'You have a new match',
      body: 'You and someone else liked each other: you can talk now.',
      button: 'See my matches',
      path: '/matches',
    },
    loved: {
      subject: 'Someone loves you',
      body: 'Someone gave you a «love». They will come first for you.',
      button: 'See who it is',
      path: '/deck',
    },
    unread: {
      subject: 'You have an unread message',
      body: "One of your matches wrote to you and you haven't read it yet.",
      button: 'Read the message',
      path: '/matches',
    },
    noteTitle: "The team's note",
    settings: 'You can stop these emails in your Swipe profile.',
  },
};

/** An email to a Swipe user about `notice`; `note` is the team's note or reason, if any. */
export function swipeNoticeEmail(
  to: string,
  locale: ApiLocale,
  notice: SwipeNotice,
  note: string | null,
  swipeUrl: string,
  siteUrl: string,
): MailMessage {
  const copy = NOTICE_COPY[locale];
  const text = copy[notice];
  return {
    to,
    subject: `${text.subject} — Swipe`,
    ...renderEmail(
      {
        locale,
        preheader: text.body,
        title: text.subject,
        intro: [text.body],
        quote: note ? { title: copy.noteTitle, body: note } : undefined,
        button: { label: text.button, url: `${swipeUrl}/${locale}${text.path}` },
        note: copy.settings,
        signoff: [],
      },
      siteUrl,
    ),
  };
}

export type ModerationEmailKind =
  | 'flash-hidden'
  | 'flash-restored'
  | 'flash-removed'
  | 'now-hidden'
  | 'live-ended'
  | 'photo-removed'
  | 'suspended'
  | 'appeal-accepted'
  | 'appeal-rejected'
  | 'report-decided';

const DECISION_COPY: Record<
  ApiLocale,
  Record<ModerationEmailKind, { subject: string; title: string; body: string }> & {
    button: string;
    reasonLabel: string;
    refLabel: string;
    appealNote: string;
  }
> = {
  es: {
    'flash-hidden': {
      subject: 'Hemos ocultado un Flash mientras se revisa',
      title: 'Flash oculto provisionalmente',
      body: 'Uno de tus Flashes se ha ocultado de forma provisional para que una persona del equipo lo revise.',
    },
    'flash-restored': {
      subject: 'Hemos restaurado tu Flash',
      title: 'Flash restaurado',
      body: 'Tras revisarlo, hemos vuelto a mostrar tu Flash. Si ya ha caducado, puedes publicar uno nuevo.',
    },
    'flash-removed': {
      subject: 'Hemos retirado uno de tus Flashes',
      title: 'Flash retirado',
      body: 'Tras revisarlo, hemos retirado uno de tus Flashes por incumplir las normas de Swipe.',
    },
    'now-hidden': {
      subject: 'Hemos finalizado tu estado en Ahora',
      title: 'Estado en Ahora finalizado',
      body: 'El equipo de moderación ha finalizado tu disponibilidad en Ahora.',
    },
    'live-ended': {
      subject: 'Hemos finalizado tu directo en Swipe',
      title: 'Directo finalizado',
      body: 'Tu directo en Swipe ha sido finalizado por moderación o precaución automática.',
    },
    'photo-removed': {
      subject: 'Hemos retirado una de tus fotos',
      title: 'Foto retirada',
      body: 'Hemos retirado una de tus fotos por incumplir las normas de Swipe.',
    },
    suspended: {
      subject: 'Tu cuenta en Swipe está suspendida',
      title: 'Cuenta suspendida',
      body: 'Hemos suspendido tu acceso a Swipe por incumplir las normas.',
    },
    'appeal-accepted': {
      subject: 'Hemos aceptado tu apelación',
      title: 'Apelación aceptada',
      body: 'Hemos revisado y aceptado tu apelación.',
    },
    'appeal-rejected': {
      subject: 'Hemos respondido a tu apelación',
      title: 'Apelación rechazada',
      body: 'Hemos revisado tu apelación y mantenemos la decisión original.',
    },
    'report-decided': {
      subject: 'Hemos resuelto tu reporte',
      title: 'Reporte revisado',
      body: 'Gracias por avisarnos. Hemos revisado y resuelto tu reporte.',
    },
    button: 'Ver mis avisos',
    reasonLabel: 'Motivo',
    refLabel: 'Referencia',
    appealNote: 'Puedes revisar los detalles y apelar desde tus avisos de Swipe.',
  },
  en: {
    'flash-hidden': {
      subject: 'A Flash was hidden pending review',
      title: 'Flash hidden provisionally',
      body: 'One of your Flashes has been provisionally hidden while a person on our team reviews it.',
    },
    'flash-restored': {
      subject: 'Your Flash has been restored',
      title: 'Flash restored',
      body: 'After reviewing it, we restored your Flash. If it has already expired, you may publish a new one.',
    },
    'flash-removed': {
      subject: 'We removed one of your Flashes',
      title: 'Flash removed',
      body: 'After reviewing it, we removed one of your Flashes for breaking Swipe rules.',
    },
    'now-hidden': {
      subject: 'Your Now availability was ended',
      title: 'Now availability ended',
      body: 'Our moderation team ended your Now availability.',
    },
    'live-ended': {
      subject: 'Your Swipe Live stream was ended',
      title: 'Live stream ended',
      body: 'Your Swipe Live broadcast was ended by moderation or an automatic precaution.',
    },
    'photo-removed': {
      subject: 'We removed one of your photos',
      title: 'Photo removed',
      body: 'We removed one of your photos for breaking Swipe rules.',
    },
    suspended: {
      subject: 'Your Swipe account is suspended',
      title: 'Account suspended',
      body: 'We suspended your Swipe access for breaking the rules.',
    },
    'appeal-accepted': {
      subject: 'Your appeal was accepted',
      title: 'Appeal accepted',
      body: 'We reviewed and accepted your appeal.',
    },
    'appeal-rejected': {
      subject: 'We answered your appeal',
      title: 'Appeal rejected',
      body: 'We reviewed your appeal and upheld the original decision.',
    },
    'report-decided': {
      subject: 'We resolved your report',
      title: 'Report reviewed',
      body: 'Thank you for letting us know. We reviewed and resolved your report.',
    },
    button: 'View my notices',
    reasonLabel: 'Reason',
    refLabel: 'Reference',
    appealNote: 'You can review the details and appeal from your Swipe notices.',
  },
};

/**
 * Moderation decision email (DSA art. 17 & 20): always sent regardless of
 * suspension or `emailAlerts`. Never includes files, nicknames or reporter identities.
 */
export function swipeDecisionEmail(
  to: string,
  locale: ApiLocale,
  kind: ModerationEmailKind,
  options: {
    reason?: string | null;
    ref?: string | null;
    swipeUrl: string;
    siteUrl: string;
  },
): MailMessage {
  const copy = DECISION_COPY[locale];
  const text = copy[kind];
  const details: [string, string][] = [];
  if (options.ref) details.push([copy.refLabel, options.ref]);
  return {
    to,
    subject: `${text.subject} — Swipe`,
    ...renderEmail(
      {
        locale,
        preheader: text.body,
        title: text.title,
        intro: [text.body],
        quote: options.reason ? { title: copy.reasonLabel, body: options.reason } : undefined,
        details: details.length > 0 ? details : undefined,
        button:
          kind === 'report-decided'
            ? undefined
            : { label: copy.button, url: `${options.swipeUrl}/${locale}/notices` },
        note: kind === 'report-decided' ? undefined : copy.appealNote,
        signoff: [],
      },
      options.siteUrl,
    ),
  };
}

/** Watchdog alert to TEAM_NOTIFY_TO for overdue hidden Flashes, overdue files, or serious cases. */
export function swipeWatchdogEmail(to: string, lines: string[], urls: TeamEmailUrls): MailMessage {
  return {
    to,
    subject: 'Swipe social watchdog: items need attention',
    ...renderEmail(
      {
        locale: 'en',
        preheader: 'Overdue hidden Flashes, overdue files or unresolved serious cases waiting.',
        title: 'Swipe social watchdog',
        intro: lines,
        button: { label: 'Open Swipe moderation', url: `${urls.adminUrl}/es/swipe` },
        signoff: [],
      },
      urls.siteUrl,
    ),
  };
}

/** The team's daily warning that the disk of the recordings of Lives is filling up. */
export function swipeRecordingsDiskEmail(
  to: string,
  facts: { freeGb: number; folderGb: number; recording: number; held: number },
  urls: TeamEmailUrls,
): MailMessage {
  return {
    to,
    subject: 'Swipe Live recordings: the disk is filling up',
    ...renderEmail(
      {
        locale: 'en',
        preheader: 'The free space is under the alert level.',
        title: 'The disk of the Live recordings',
        intro: [
          'The free space is under the alert level. Recordings stop being made under 30 GB and are stopped under 20 GB.',
        ],
        details: [
          ['Free space', `${facts.freeGb.toFixed(1)} GB`],
          ['Size of the recordings', `${facts.folderGb.toFixed(1)} GB`],
          ['Recordings on air', String(facts.recording)],
          ['Held recordings still pending', String(facts.held)],
        ],
        button: { label: 'Open Swipe moderation', url: `${urls.adminUrl}/es/swipe` },
        signoff: [],
      },
      urls.siteUrl,
    ),
  };
}
