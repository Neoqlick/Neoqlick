import type { CruisingLegalTexts } from '../cruising';

/** Cruising's terms of use and privacy policy in Brazilian Portuguese. */
export const ptBr: CruisingLegalTexts = {
  updated: '19 de dezembro de 2026',
  owner: {
    owner: 'Titular',
    taxId: 'Número fiscal (NIF)',
    address: 'Morada',
    email: 'E-mail',
    website: 'Site',
  },
  terms: {
    title: 'Termos de uso do Cruising',
    description: 'Quem pode usar o Cruising, o que se pode contribuir, como moderamos e como sair.',
    markdown: (c) => `## Quem presta o serviço

O Cruising (cruising.neoqlick.com) é um serviço de:

${c.ownerLines}

## O que é

Um diretório de locais de encontro entre homens, com mapa e avaliações de adultos. Não é um guia turístico nem um serviço de encontros: apenas reúne o que os membros contribuem. Revemos cada local proposto antes de o publicar; as avaliações, fotos e vídeos são publicados de imediato.

## Só para adultos (18+)

Para propor um local, avaliar um local ou fazer uma denúncia, você declara que você tem pelo menos 18 anos (e a maioridade no seu país, se for superior). Você pode ver o mapa e as páginas sem conta, mas este serviço trata de sexualidade adulta: se você não é adulto, não o use. Encerramos qualquer conta que acreditemos pertencer a um menor.

## A sua conta

Você precisa de uma conta com um e-mail verificado e de entrar no Cruising com as regras e o seu consentimento. Você é responsável pelo que você faz com ela.

## O que você contribui

- Locais que existem e que você conhece, com dados verdadeiros: nome, tipo, localização, descrição e melhores horários.
- **Nunca** perto de escolas, parques infantis ou locais frequentados por crianças. Em caso de dúvida, rejeitamos.
- Avaliações honestas e respeitosas, sem dados de contato (números de telefone, e-mails, links ou outras apps), sem identificar pessoas e sem fotos de pessoas sem o seu consentimento.
- A equipe revê cada local antes de ser publicado e pode corrigi-lo. As avaliações são publicadas de imediato e as moderamos depois.
- O que você escreve continua a ser seu. Concede-nos uma autorização gratuita e não exclusiva para o guardar e mostrar no Cruising até o eliminar.

## Fotos e vídeos

- Os membros que entraram no Cruising e estão **verificados** podem enviar fotos e vídeos **de si próprios** no seu perfil. É permitido conteúdo sexual de si próprio entre adultos, e só os membros que entraram no Cruising o podem ver.
- **Ninguém com menos de 18 anos** pode aparecer, e nada pode ser ilegal. Não pode aparecer ninguém que não tenha dado o seu consentimento, e as imagens têm que ser suas. Você marca uma caixa de consentimento em cada envio.
- As fotos e os vídeos são **publicados antes de a equipe os rever**; a equipe revê-os depois e remove o que viola estes termos, bloqueando a imagem para que não possa ser carregada novamente. Podemos suspender a conta.
- A **verificação** é opcional e o Cruising não precisa dela. Se quiser o selo de «Verificado», você envia uma foto sua que só a equipe vê (que foto, quanto tempo é guardada e quem a vê são explicados na política de privacidade e na tela de verificação). É uma única verificação para as três apps 18+ da Neoqlick. O selo «Verificado» significa apenas que a equipe reviu essa foto: não que tenha sido verificado um documento de identidade.
- O que você carrega continua a ser seu e concede-nos uma autorização gratuita e não exclusiva para o guardar e mostrar no Cruising até o eliminar.

## Como você se comporta

Respeite os outros, o local e a lei do site onde você está. Nada de venda de sexo ou de drogas, assédio, ameaças, chantagem ou discriminação. Se algo for perigoso ou ilegal, denuncie-o. As regras completas estão em [Regras](/${c.locale}/cruising/rules).

## Moderação, denúncias e remoção

Você pode denunciar qualquer local, avaliação, perfil, foto ou vídeo. Uma denúncia por menor, falta de consentimento, imagens roubadas ou conteúdo ilegal o oculta de imediato até o revermos. Qualquer pessoa, mesmo sem conta, pode pedir-nos que removamos um local em [cruising.neoqlick.com/${c.locale}/takedown](/${c.locale}/cruising/takedown); quando se trata de um menor ou de algo ilegal e indica o link, o ocultamos de imediato, e respondemos sempre no prazo de 24 horas. Um local removido pela moderação não pode ser enviado novamente. Se removermos algo seu ou suspendermos a sua conta, te enviamos o motivo por e-mail e você pode responder a pedir-nos que o revejamos (Regulamento dos Serviços Digitais).

## O que não garantimos

O Cruising é gratuito e oferecido tal como está. A informação vem dos membros: pode estar errada, desatualizada ou ter mudado, e um local pode ser perigoso ou vigiado. Ir a algum site é decisão e responsabilidade sua. Não somos responsáveis pelo que está fora do nosso controlo, exceto quando a lei não permita excluir essa responsabilidade.

## Alterações e saída

Podemos alterar estes termos; em caso de alteração importante, pedir-te-emos que os aceite novamente quando entrar. Você pode sair quando quiser excluindo a sua conta em «A minha conta»: o seu perfil, as suas avaliações e as suas denúncias são excluídos, e os locais que você propôs continuam publicados sem o seu nome.

## Lei aplicável

Estes termos se regem pela lei espanhola. Para qualquer dúvida ou reclamação, escreva-nos para ${c.mail}.`,
  },
  privacy: {
    title: 'Política de privacidade do Cruising',
    description:
      'Que dados o Cruising trata, com que fundamento jurídico, durante quanto tempo e como exercer os seus direitos.',
    markdown: (c) => `## Responsável pelo tratamento

${c.ownerLines}

## Dados especialmente protegidos

Usar o Cruising pode revelar aspectos da sua **vida sexual ou orientação sexual**, dados de categoria especial (artigo 9.º do GDPR). Só os tratamos com o seu **consentimento explícito** (artigo 9.º, n.º 2, alínea a)), que você dá marcando uma caixa separada quando você entra no Cruising. Você pode retirá-lo quando quiser excluindo a sua conta. Ver o mapa e as páginas sem conta não exige nenhum dado seu.

## Que dados tratamos e por

- **Conta:** nome, e-mail, senha (encriptada) e idioma, para te dar acesso (artigo 6.º, n.º 1, alínea b)), e o seu nome de usuário, gênero e país, que pertencem à sua conta Neoqlick e são os mesmos no Cruising, no Swipe e no Videochat. Uma conta anterior pode manter um nome do Cruising mais antigo até mudar de nome de usuário.
- **Idade:** você indica a sua data de nascimento uma só vez, ao criar a sua conta Neoqlick (e você pode corrigi-la no perfil da sua conta), mas **só guardamos o ano**. As contas anteriores a esta alteração a indicam uma vez, na página de conclusão da conta.
- **Entrada:** a versão das regras que você aceitou e quando, e se você ativou os alertas por e-mail.
- **Locais:** os que propões (nome, tipo, localização, descrição, horários) associados à sua conta, para que os possa ver e editar e para que os possamos moderar.
- **Avaliações e denúncias:** as que você escreve e você faz.
- **Fotos e vídeos (dados de categoria especial):** os que você carrega no seu perfil, com o seu **consentimento explícito** em cada envio (artigo 9.º, n.º 2, alínea a)). Removemos os seus metadados (localização, câmera). São guardados em servidores na União Europeia (OVHcloud), **fora das cópias de segurança**, e só os membros que entraram no Cruising os podem ver, nunca os motores de pesquisa.
- **Foto de verificação (opcional):** só se quiser o selo de «Verificado»: uma foto sua de corpo inteiro e sem roupa, enviada com o seu consentimento explícito, que você pode retirar quando quiser. É guardada em privado enquanto tiver a conta e a verificação se mantiver; só a veem membros da equipe com a função de administração e cada vez que a abrem fica registrado. É excluída quando você retira a verificação, quando a equipe a retira ou rejeita, quando você a substitui ou quando você exclui a sua conta (guardada 24 horas, sem que ninguém a possa abrir, se a equipe já a tinha aberto). Se a equipe vir que a pessoa pode ser menor de idade, a foto é posta de parte, ninguém a pode abrir e é guardada até 90 dias apenas para a entregar às autoridades, por força da nossa obrigação legal de a comunicar, mesmo que exclua a sua conta. A verificação é compartilhada com as outras apps 18+ da Neoqlick; o texto completo está em «Segurança entre as apps 18+ da Neoqlick».
- **Saúde sexual (dados de saúde, categoria especial):** só se a ativar, com o seu **próprio consentimento explícito** (artigo 9.º, n.º 2, alínea a)), separado do da entrada: se você toma PrEP, o mês do seu último teste e com que frequência te lembramos do seu rastreio. Por defeito só você os vê; se escolher mostrá-los, os membros que entraram no Cruising veem-nos no seu perfil. Desativá-la **exclua-os** de imediato. Os lembretes dizem apenas «Está na hora do seu check-up».
- **Contatos de confiança e temporizador de segurança:** o e-mail de até 2 pessoas que você escolhe, o nome com que você se identifica perante elas e se aceitaram (interesse legítimo na sua segurança, artigo 6.º, n.º 1, alínea f); cada contato dá o seu próprio consentimento ao aceitar por e-mail e pode deixar de o ser a qualquer momento). De um temporizador guardamos a hora de fim, a sua mensagem e, só se escolher partilhá-lo, o local. Se não o terminar a tempo, os seus contatos que aceitaram recebem um único e-mail com esse nome, a sua mensagem, a hora e o local compartilhado; nunca o seu nome de usuário nem o que é o Cruising.
- **Notificações:** o centro de notificações guarda, de cada uma, o tipo, a app, uma referência interna e, quando foi causada por uma pessoa, quem, quando chegou e quando foi lida, **durante 30 dias, lida ou não, e depois a apaga**. Se ativar as notificações push, a assinatura do seu dispositivo é guardada até a remover ou o serviço push indicar que já não existe; o fuso horário do seu navegador só é guardado para aplicar as horas de silêncio e o limite diário.
- **Segurança:** o endereço IP e o navegador de cada sessão (interesse legítimo, artigo 6.º, n.º 1, alínea f)).
- **A sua posição:** se carregar em «Localizar-me», o seu navegador centra o mapa na sua posição. **Essa posição nunca sai do seu dispositivo: não é enviada nem guardada.**

## Notificações push

O texto de uma notificação push nunca nomeia a app, uma pessoa nem o conteúdo: só diz que você tem algo novo. **O seu dispositivo pode mostrar na mesma qual o site ou a app instalada que a enviou.** Num navegador compartilhado, um dispositivo push fica até ser removido ou até terminar a sessão do seu site. Você pode desativar as notificações por tipo e por app; por defeito se aplica um limite diário, podem ativar-se horas de silêncio e as decisões da equipe aparecem sempre no centro de notificações.

## E-mails

Escrevemos você quando a equipe publica ou rejeita um local seu, ou suspende a sua conta. Os e-mails nunca incluem o nome nem o conteúdo do local. Você pode desativar o alerta de «local publicado» no seu perfil; as decisões da equipe são sempre enviadas.

## O mapa

As imagens do mapa são carregadas pelo seu navegador diretamente dos servidores da **OpenStreetMap Foundation**, que recebem o seu endereço IP e a zona que você está vendo. Regem-se pela sua [política de privacidade](https://wiki.osmfoundation.org/wiki/Privacy_Policy). O mapa é © colaboradores do OpenStreetMap.

## Quem vê os seus dados

Os locais publicados são vistos por qualquer pessoa, sem o seu nome. As avaliações só são vistas pelos membros que entraram no Cruising, como «Membro». O seu nome e o seu e-mail nunca são mostrados. Não vendemos nem cedemos dados a ninguém, salvo se a lei o exigir (por exemplo, uma ordem judicial, ou para comunicar conteúdo que envolva menores). O único subcontratante é a **OVHcloud**, que aloja o serviço, a base de dados e o e-mail em servidores na União Europeia.

## Durante quanto tempo os guardamos

Enquanto tiver a conta. As suas fotos e vídeos, até os eliminar a eles ou à conta; os arquivos desaparecem do servidor no prazo de 6 horas. A foto de verificação é guardada enquanto tiver a conta e a verificação se mantiver; é excluída quando a retiras, quando é rejeitada ou perdida, quando você a substitui ou quando você exclui a sua conta (mais 24 horas se a equipe já a tinha aberto; a foto de uma pessoa possivelmente menor de idade é posta de parte até 90 dias para a entregar às autoridades). Os temporizadores, 7 dias depois de terminarem. Quando você exclui a conta, o seu perfil, as suas avaliações, as suas denúncias, os dados de saúde, os contatos de confiança e os temporizadores são excluídos; os locais que você propôs continuam publicados sem o seu nome. As cópias de segurança são excluídas ao fim de 14 dias.

## Os seus direitos

Você pode baixar os seus dados e excluir a sua conta em «A minha conta». Você também nos pode pedir o acesso, a retificação ou o apagamento dos seus dados, a limitação do seu tratamento ou se opor a ele, ou recebê-los num formato notebook, escrevendo para ${c.mail}. Se achar que não os tratamos devidamente, você pode apresentar uma reclamação à Agência Espanhola de Proteção de Dados ([aepd.es](https://www.aepd.es)).

## Cookies

Apenas cookies técnicos: \`NEXT_LOCALE\` (idioma) e \`cq_at\` / \`cq_rt\` (sessão iniciada). Sem publicidade. Para abrir o mapa onde você o deixou, o armazenamento de sessão do seu navegador guarda uma entrada, \`neoqlick.cruising.map-view\`: a última vista do mapa (centro e zoom), só para esta aba. Nunca é a posição do seu dispositivo, nunca nos é enviada e desaparece quando você fecha a aba.`,
  },
};
