import type { CruisingCopy } from './types.js';

/** Cruising's emails and push texts in Brazilian Portuguese. */
export const ptBr: CruisingCopy = {
  takedown: {
    receivedSubject: 'Recebemos o seu pedido de remoção',
    receivedTitle: 'Pedido recebido',
    received:
      'Recebemos o seu pedido de remoção para o Cruising. Se se tratar de um menor ou de algo ilegal (ou, no caso de uma foto ou vídeo, de falta de consentimento ou de uma imagem roubada) e corresponder a algo publicado, já está oculto. Vamos revê-lo e responder no prazo de 24 horas.',
    removedSubject: 'Removemos o conteúdo',
    removedTitle: 'Conteúdo removido',
    removed: 'Revimos o seu pedido e removemos o que você nos indicou.',
    closedSubject: 'Revimos o seu pedido de remoção',
    closedTitle: 'Pedido revisto',
    closed: 'Revimos o seu pedido e não removemos nada.',
    answer: 'A resposta da equipe',
    reference: 'Referência do pedido',
  },
  notice: {
    'spot-live': {
      subject: 'O seu local já está publicado',
      body: 'Revimos um dos locais que você propôs e já está publicado no mapa.',
      button: 'Ver os meus locais',
    },
    'spot-rejected': {
      subject: 'Não publicamos um dos seus locais',
      body: 'Revimos um dos locais que você propôs e não o publicamos. Este é o motivo:',
      button: 'Ver os meus locais',
    },
    'spot-removed': {
      subject: 'Removemos um dos seus locais',
      body: 'Após uma denúncia, removemos um dos locais que você propôs. A remoção é definitiva. Este é o motivo:',
      button: 'Ver os meus locais',
    },
    suspended: {
      subject: 'A sua conta do Cruising está suspensa',
      body: 'Suspendemos a sua conta do Cruising. Você continua a poder explorar o mapa, mas você não pode propor locais, escrever avaliações, fazer denúncias, fazer check-in nem enviar mensagens.',
      button: 'Ler as regras',
    },
    unread: {
      subject: 'Você tem uma mensagem não lidas',
      body: 'Alguém te escreveu no Cruising e você ainda não a leu.',
      button: 'Ler a mensagem',
    },
    'verification-approved': {
      subject: 'O seu perfil está verificado',
      body: 'Revimos a sua foto de verificação: o seu perfil tem o selo «Verificado» e você pode enviar fotos e vídeos.',
      button: 'Ir para o meu perfil',
    },
    'verification-rejected': {
      subject: 'Não conseguimos verificar o seu perfil',
      body: 'Revimos a sua foto de verificação e não a aprovamos. Excluímos a foto. Você pode enviar outra. Este é o motivo:',
      button: 'Ir para o meu perfil',
    },
    'verification-withdrawn': {
      subject: 'O seu perfil já não está verificado',
      body: 'A equipe retirou a verificação do seu perfil: já não tem o selo «Verificado» e você já não pode enviar fotos nem vídeos.',
      button: 'Ler as regras',
    },
    'media-removed': {
      subject: 'Removemos uma das suas fotos ou vídeos',
      body: 'Depois de a revermos, removemos uma foto ou um vídeo do seu perfil, que não pode ser enviado novamente. Este é o motivo:',
      button: 'Ir para o meu perfil',
    },
    favorites: {
      subject: 'Há atividade nos seus locais favoritos',
      body: 'Há atividade nos seus locais favoritos.',
      button: 'Ver os meus favoritos',
    },
    'meetup-cancelled': {
      subject: 'Um encontro foi cancelado',
      body: 'Um encontro do Cruising ao qual você disse que ias foi cancelado.',
      button: 'Ver os encontros',
    },
    reasonTitle: 'Motivo',
    until: 'Até',
    permanent: 'Até a equipe a levantar',
    settings: 'Você pode desativar este e-mail no seu perfil do Cruising.',
  },
  invite: {
    subject: (name) => `${name} te pediu para receber os seus alertas de segurança da Neoqlick`,
    title: 'Alertas de segurança da Neoqlick',
    intro: (name) => [
      `${name} gostaria que fosse um dos seus contatos de confiança para os alertas de segurança da Neoqlick.`,
      `Quando ${name} sai para se encontrar com alguém, pode iniciar um temporizador de segurança. Se não o terminar a tempo, te enviamos por e-mail a sua mensagem, a hora e, se escolher partilhá-lo, o local, para que possa confirmar que está bem.`,
      'Você não vai receber mais nada da nossa parte e você pode deixar de receber estes alertas a qualquer momento.',
    ],
    button: 'Aceitar ou recusar',
    outro: (stopUrl) => [`Deixe de receber estes alertas a qualquer momento: ${stopUrl}`],
    note: (name) =>
      `Se você não conhece ${name} ou você não quer isto, recusa ou ignora este e-mail: não te será enviado nada.`,
  },
  alert: {
    subject: (name) => `Alerta de segurança da Neoqlick: ${name} não deu sinal`,
    title: 'Alerta de segurança da Neoqlick',
    intro: (name) => [
      `${name} iniciou um temporizador de segurança e não o terminou a tempo. Pediu-nos que te avisássemos, para que possa confirmar que está bem.`,
      'Tente contactá-lo. Se achar que está em perigo, ligue para os serviços de emergência (112 na Europa).',
    ],
    message: 'A sua mensagem',
    time: 'Terminou às',
    place: 'Local',
    map: 'Mapa',
    button: 'Ver o local num mapa',
    outro: (stopUrl) => [`Deixar de receber estes alertas: ${stopUrl}`],
    note: 'Você recebe isto porque você aceitou ser um contato de confiança. Este é o único e-mail que este temporizador envia.',
  },
  member: {
    timer: {
      subject: 'O seu temporizador de segurança termina daqui a 10 minutos',
      body: 'Prolongue-o ou o termina se estiver bem. Se o tempo acabar, os seus contatos de confiança recebem um e-mail.',
      button: 'Abrir o meu temporizador',
    },
    health: {
      subject: 'Está na hora do seu check-up',
      body: 'Está na hora do seu check-up.',
      button: 'Encontrar um centro de testes',
    },
    settings: 'Você pode alterar isto no seu perfil do Cruising.',
  },
};
