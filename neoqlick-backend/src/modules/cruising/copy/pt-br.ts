import type { CruisingCopy } from './types.js';

/** Cruising's emails and push texts in Brazilian Portuguese. */
export const ptBr: CruisingCopy = {
  takedown: {
    receivedSubject: 'Recebemos seu pedido de remoção',
    receivedTitle: 'Pedido recebido',
    received:
      'Recebemos seu pedido de remoção para o Cruising. Se envolver um menor ou algo ilegal (ou, no caso de uma foto ou um vídeo, falta de consentimento ou uma imagem roubada) e corresponder a algo publicado, o conteúdo já está oculto. Vamos analisar o pedido e responder em até 24 horas.',
    removedSubject: 'Removemos o conteúdo',
    removedTitle: 'Conteúdo removido',
    removed: 'Analisamos seu pedido e removemos o que você indicou.',
    closedSubject: 'Analisamos seu pedido de remoção',
    closedTitle: 'Pedido analisado',
    closed: 'Analisamos seu pedido e não removemos nada.',
    answer: 'A resposta da equipe',
    reference: 'Referência do pedido',
  },
  notice: {
    'spot-live': {
      subject: 'Seu local está no ar',
      body: 'Analisamos um dos locais que você sugeriu e ele já está no ar no mapa.',
      button: 'Ver meus locais',
    },
    'spot-rejected': {
      subject: 'Não publicamos um dos seus locais',
      body: 'Analisamos um dos locais que você sugeriu e não o publicamos. Este é o motivo:',
      button: 'Ver meus locais',
    },
    'spot-removed': {
      subject: 'Removemos um dos seus locais',
      body: 'Depois de uma denúncia, removemos um dos locais que você sugeriu. A remoção é definitiva. Este é o motivo:',
      button: 'Ver meus locais',
    },
    suspended: {
      subject: 'Sua conta do Cruising foi suspensa',
      body: 'Suspendemos sua conta do Cruising. Você ainda pode ver o mapa, mas não pode sugerir locais, escrever avaliações, enviar denúncias, fazer check-in nem enviar mensagens.',
      button: 'Ler as regras',
    },
    unread: {
      subject: 'Você tem uma mensagem não lida',
      body: 'Alguém escreveu para você no Cruising e você ainda não leu.',
      button: 'Ler a mensagem',
    },
    'verification-approved': {
      subject: 'Seu perfil foi verificado',
      body: 'Analisamos sua foto de verificação: seu perfil agora tem o selo de "Verificado" e você pode enviar fotos e vídeos.',
      button: 'Ir para meu perfil',
    },
    'verification-rejected': {
      subject: 'Não conseguimos verificar seu perfil',
      body: 'Analisamos sua foto de verificação e não a aprovamos. Excluímos a foto. Você pode enviar outra. Este é o motivo:',
      button: 'Ir para meu perfil',
    },
    'verification-withdrawn': {
      subject: 'Seu perfil não está mais verificado',
      body: 'A equipe retirou a verificação do seu perfil: ele não tem mais o selo de "Verificado" e você não pode mais enviar fotos nem vídeos.',
      button: 'Ler as regras',
    },
    'media-removed': {
      subject: 'Removemos uma das suas fotos ou um dos seus vídeos',
      body: 'Depois de analisar, removemos uma foto ou um vídeo do seu perfil, que não pode ser enviado de novo. Este é o motivo:',
      button: 'Ir para meu perfil',
    },
    favorites: {
      subject: 'Há movimento nos seus locais favoritos',
      body: 'Há movimento nos seus locais favoritos.',
      button: 'Ver meus favoritos',
    },
    'meetup-cancelled': {
      subject: 'Um encontro foi cancelado',
      body: 'Um encontro do Cruising a que você disse que ia foi cancelado.',
      button: 'Ver os encontros',
    },
    reasonTitle: 'Motivo',
    until: 'Até',
    permanent: 'Até a equipe levantar a suspensão',
    settings: 'Você pode parar de receber este e-mail no seu perfil do Cruising.',
  },
  invite: {
    subject: (name) => `${name} pediu que você receba os alertas de segurança da Neoqlick`,
    title: 'Alertas de segurança da Neoqlick',
    intro: (name) => [
      `${name} gostaria que você fosse um dos contatos de confiança para os alertas de segurança da Neoqlick.`,
      `Quando ${name} sai para encontrar alguém, pode iniciar um temporizador de segurança. Se não o encerrar a tempo, enviamos a você por e-mail a mensagem, o horário e, se a pessoa quiser compartilhar, o lugar, para que você confira se está tudo bem.`,
      'Você não vai receber mais nada de nós, e pode parar de receber a qualquer momento.',
    ],
    button: 'Aceitar ou recusar',
    outro: (stopUrl) => [`Pare de receber estes alertas quando quiser: ${stopUrl}`],
    note: (name) =>
      `Se você não conhece ${name} ou não quer isso, recuse ou ignore este e-mail: nada será enviado a você.`,
  },
  alert: {
    subject: (name) => `Alerta de segurança da Neoqlick: ${name} não deu sinal`,
    title: 'Alerta de segurança da Neoqlick',
    intro: (name) => [
      `${name} iniciou um temporizador de segurança e não o encerrou a tempo. A pessoa pediu que avisássemos você, para que confira se está tudo bem.`,
      'Tente entrar em contato. Se achar que ela está em perigo, ligue para os serviços de emergência (112 na Europa).',
    ],
    message: 'Mensagem da pessoa',
    time: 'Acabou às',
    place: 'Lugar',
    map: 'Mapa',
    button: 'Ver o lugar no mapa',
    outro: (stopUrl) => [`Parar de receber estes alertas: ${stopUrl}`],
    note: 'Você recebe isto porque aceitou ser contato de confiança. Este é o único e-mail que este temporizador envia.',
  },
  member: {
    timer: {
      subject: 'Seu temporizador de segurança termina em 10 minutos',
      body: 'Prorrogue ou encerre se estiver tudo bem. Se ele acabar, seus contatos de confiança recebem um e-mail.',
      button: 'Abrir meu temporizador',
    },
    health: {
      subject: 'Hora do seu check-up',
      body: 'Hora do seu check-up.',
      button: 'Encontrar um centro de testagem',
    },
    settings: 'Você pode mudar isto no seu perfil do Cruising.',
  },
};
