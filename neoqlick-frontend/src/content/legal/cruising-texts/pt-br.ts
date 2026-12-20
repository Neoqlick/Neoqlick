import type { CruisingLegalTexts } from '../cruising';

/** Cruising's terms of use and privacy policy in Brazilian Portuguese. */
export const ptBr: CruisingLegalTexts = {
  updated: '19 de dezembro de 2026',
  owner: {
    owner: 'Proprietário',
    taxId: 'Identificação fiscal',
    address: 'Endereço',
    email: 'E-mail',
    website: 'Site',
  },
  terms: {
    title: 'Termos de uso do Cruising',
    description: 'Quem pode usar o Cruising, o que pode ser enviado, como moderamos e como sair.',
    markdown: (c) => `## Quem presta o serviço

O Cruising (cruising.neoqlick.com) é um serviço de:

${c.ownerLines}

## O que é

Um diretório de lugares de encontro entre homens, com mapa e avaliações feitas por adultos. Não é um guia de viagem nem um serviço de relacionamento: só reúne o que os membros enviam. Analisamos cada lugar sugerido antes de publicá-lo; as avaliações, fotos e vídeos são publicados na hora.

## Somente adultos (18+)

Para sugerir um lugar, avaliar um ou denunciar, você declara que tem pelo menos 18 anos (e a maioridade legal do seu país, se for maior). Você pode ver o mapa e as páginas sem conta, mas este serviço trata de sexualidade adulta: se você não é adulto, não o use. Encerramos qualquer conta que acreditemos ser de um menor.

## Sua conta

Você precisa de uma conta com e-mail verificado e de entrar no Cruising aceitando as regras e dando seu consentimento. Você é responsável pelo que faz com ela.

## O que você envia

- Lugares que existem e que você conhece, com dados verdadeiros: nome, tipo, localização, descrição e melhores horários.
- **Nunca** perto de escolas, playgrounds ou lugares aonde crianças vão. Na dúvida, rejeitamos.
- Avaliações sinceras e respeitosas, sem dados de contato (telefones, e-mails, links ou outros apps), sem identificar pessoas e sem fotos de pessoas sem o consentimento delas.
- A equipe analisa cada lugar antes de ele ser publicado e pode corrigi-lo. As avaliações são publicadas na hora e as moderamos depois.
- O que você escreve continua sendo seu. Você nos dá uma permissão gratuita e não exclusiva para guardá-lo e mostrá-lo no Cruising até você excluí-lo.

## Fotos e vídeos

- Os membros que entraram e estão **verificados** podem enviar para o perfil fotos e vídeos **de si mesmos**. Conteúdo sexual de si mesmo entre adultos é permitido, e só os membros que entraram podem vê-lo.
- **Ninguém com menos de 18 anos** pode aparecer, e nada pode ser ilegal. Ninguém que não tenha consentido pode aparecer, e as imagens têm que ser suas. Você marca uma caixa de consentimento a cada envio.
- As fotos e os vídeos são **publicados antes de a equipe analisá-los**; a equipe os analisa depois e remove o que descumprir estes termos, bloqueando a imagem para que não possa ser enviada de novo. Podemos suspender a conta.
- A **verificação** é opcional e o Cruising não precisa dela. Se você quiser o selo de "Verificado", envia uma foto sua que só a equipe vê (qual foto, por quanto tempo é guardada e quem a vê estão explicados na política de privacidade e na tela de verificação). É uma só verificação para os três apps 18+ da Neoqlick. O selo de "Verificado" só significa que a equipe analisou essa foto: não que um documento de identidade foi conferido.
- O que você envia continua sendo seu e você nos dá uma permissão gratuita e não exclusiva para guardá-lo e mostrá-lo no Cruising até você excluí-lo.

## Como se comportar

Respeite as pessoas, o lugar e a lei de onde você está. Nada de vender sexo ou drogas, assédio, ameaças, chantagem nem discriminação. Se algo for perigoso ou ilegal, denuncie. As regras completas estão em [Regras](/${c.locale}/cruising/rules).

## Moderação, denúncias e remoção

Você pode denunciar qualquer lugar, avaliação, perfil, foto ou vídeo. Uma denúncia por menor, falta de consentimento, fotos roubadas ou conteúdo ilegal oculta o conteúdo na hora, até analisarmos. Qualquer pessoa, mesmo sem conta, pode pedir que removamos um lugar em [cruising.neoqlick.com/${c.locale}/takedown](/${c.locale}/cruising/takedown); quando se trata de um menor ou de algo ilegal e a pessoa informa o link, ocultamos na hora, e sempre respondemos em até 24 horas. Um lugar removido pela moderação não pode ser enviado de novo. Se removermos algo seu ou suspendermos sua conta, enviamos o motivo por e-mail e você pode responder para pedir que revisemos (Lei de Serviços Digitais).

## Dados de locais do OpenStreetMap

Alguns lugares vêm do OpenStreetMap, cujos dados são © colaboradores do OpenStreetMap e estão disponíveis sob a [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/). Os dados desses lugares são publicados como um arquivo aberto, [osm-data.geojson](https://cruising.neoqlick.com/osm-data.geojson), sob a mesma licença. Nada nestes termos limita o que a licença permite que você faça com ele. O arquivo não contém nada escrito por membros.

## O que não garantimos

O Cruising é gratuito e oferecido como está. As informações vêm dos membros: podem estar erradas, desatualizadas ou ter mudado, e um lugar pode ser perigoso ou vigiado. Ir a algum lugar é decisão e responsabilidade suas. Não nos responsabilizamos pelo que foge ao nosso controle, exceto quando a lei não permite excluir essa responsabilidade.

## Mudanças e saída

Podemos alterar estes termos; em caso de mudança importante, pediremos que você os aceite de novo quando entrar. Você pode sair quando quiser excluindo sua conta em "Minha conta": seu perfil, suas avaliações e suas denúncias são excluídos, e os lugares que você sugeriu continuam publicados sem o seu nome.

## Lei aplicável

Estes termos são regidos pela lei espanhola. Para qualquer dúvida ou reclamação, escreva para ${c.mail}.`,
  },
  privacy: {
    title: 'Política de privacidade do Cruising',
    description:
      'Quais dados o Cruising trata, com que base legal, por quanto tempo e como exercer seus direitos.',
    markdown: (c) => `## Controlador dos dados

${c.ownerLines}

## Dados com proteção especial

Usar o Cruising pode revelar aspectos da sua **vida sexual ou orientação sexual**, dados de categoria especial (artigo 9 do RGPD). Só os tratamos com o seu **consentimento explícito** (artigo 9.2.a), que você dá marcando uma caixa à parte ao entrar no Cruising. Você pode retirá-lo quando quiser excluindo sua conta. Ver o mapa e as páginas sem conta não exige nenhum dado seu.

## Quais dados tratamos e por quê

- **Conta:** nome, e-mail, senha (criptografada) e idioma, para dar acesso a você (artigo 6.1.b), e seu nome de usuário, gênero e país, que pertencem à sua conta Neoqlick e são os mesmos no Cruising, no Swipe e no Videochat. Uma conta mais antiga pode manter um nome antigo do Cruising até trocar de nome de usuário.
- **Idade:** você informa sua data de nascimento uma vez, ao criar sua conta Neoqlick (e pode corrigi-la no perfil da sua conta), mas **guardamos só o ano**. As contas criadas antes desta mudança informam a data uma vez, na página de conclusão da conta.
- **Entrada:** a versão das regras que você aceitou e quando, e se você ativou os alertas por e-mail.
- **Lugares:** os que você sugere (nome, tipo, localização, descrição, horários) com a sua conta, para que você possa vê-los e editá-los e para que possamos moderá-los.
- **Avaliações e denúncias:** as que você escreve e faz.
- **Fotos e vídeos (dados de categoria especial):** os que você envia para o seu perfil, com o seu **consentimento explícito** a cada envio (artigo 9.2.a). Removemos os metadados deles (localização, câmera). Ficam armazenados em servidores na União Europeia (OVHcloud), **fora dos backups**, e só os membros que entraram podem vê-los, nunca os mecanismos de busca.
- **Foto de verificação (opcional):** só se você quiser o selo de "Verificado": uma foto sua de corpo inteiro, sem roupa, enviada com seu consentimento explícito, que você pode retirar a qualquer momento. É guardada de forma privada enquanto você tiver a conta e a verificação valer; só os membros da equipe com a função de administração a veem, e cada vez que a abrem isso é registrado. É excluída quando você retira a verificação, quando a equipe a retira ou rejeita, quando você a substitui ou quando você exclui sua conta (guardada por 24 horas, sem que ninguém possa abri-la, se a equipe já a tinha aberto). Se a equipe vir que a pessoa pode ter menos de 18 anos, a foto é separada, ninguém pode abri-la e ela é guardada por até 90 dias só para ser entregue às autoridades, com base no nosso dever legal de denunciá-la, mesmo que você exclua sua conta. A verificação é compartilhada com os outros apps 18+ da Neoqlick; o texto completo está em "Segurança nos apps 18+ da Neoqlick".
- **Saúde sexual (dados de saúde, categoria especial):** só se você ativar, com um **consentimento explícito próprio** (artigo 9.2.a), separado do da entrada: se você usa PrEP, o mês do seu último exame e de quanto em quanto tempo lembrar você do check-up. Por padrão só você os vê; se você escolher mostrá-los, os membros que entraram os veem no seu perfil. Desativar **exclui** esses dados na hora. Os lembretes só dizem "Hora do seu check-up".
- **Contatos de confiança e temporizador de segurança:** o e-mail de até 2 pessoas que você escolhe, o nome que você dá a si mesmo para elas e se elas aceitaram (interesse legítimo na sua segurança, artigo 6.1.f; cada contato dá o próprio consentimento ao aceitar por e-mail e pode parar a qualquer momento). De um temporizador guardamos a hora de término, sua mensagem e, só se você escolher compartilhá-lo, o lugar. Se você não o encerrar a tempo, seus contatos que aceitaram recebem um único e-mail com esse nome, sua mensagem, o horário e o lugar compartilhado; nunca seu nome de usuário nem o que é o Cruising.
- **Notificações:** a central de notificações guarda, para cada notificação, o tipo, o app, uma referência interna e, quando uma pessoa a causou, quem foi, quando chegou e quando foi lida, **por 30 dias, lida ou não, e depois a exclui**. Se você ativar as notificações push, a assinatura do seu dispositivo é guardada até você removê-la ou o serviço de push informar que ela não existe mais; o fuso horário do seu navegador é guardado só para aplicar o horário silencioso e o limite diário.
- **Segurança:** o endereço IP e o navegador de cada sessão (interesse legítimo, artigo 6.1.f).
- **Sua posição:** se você tocar em "Me localizar", seu navegador centraliza o mapa na sua posição. **Essa posição nunca sai do seu dispositivo: não é enviada nem guardada.**

## Notificações push

O texto de uma notificação push nunca cita o app, uma pessoa nem o conteúdo: só diz que você tem uma novidade. **Seu dispositivo ainda pode mostrar qual site ou app instalado a enviou.** Em um navegador compartilhado, um dispositivo de push permanece até ser removido ou até o login do site ser encerrado. Você pode desativar as notificações por tipo e por app; um limite diário se aplica por padrão, o horário silencioso pode ser ativado, e as decisões da equipe sempre aparecem na central de notificações.

## E-mails

Escrevemos para você quando a equipe publica ou rejeita um lugar seu, ou suspende sua conta. Os e-mails nunca trazem o nome nem o conteúdo do lugar. Você pode desativar o alerta de "lugar publicado" no seu perfil; as decisões da equipe são sempre enviadas.

## O mapa

As imagens do mapa são carregadas pelo seu navegador diretamente dos servidores da **OpenStreetMap Foundation**, que recebem seu endereço IP e a área que você está vendo. Eles são regidos pela [política de privacidade](https://wiki.osmfoundation.org/wiki/Privacy_Policy) deles. O mapa é © contribuidores do OpenStreetMap.

## Quem vê seus dados

Os lugares publicados são vistos por qualquer pessoa, sem o seu nome. As avaliações só são vistas por membros que entraram, como "Membro". Seu nome e seu e-mail nunca são exibidos. Não vendemos nem entregamos dados a ninguém, a menos que a lei exija (por exemplo, uma ordem judicial, ou para denunciar conteúdo que envolva menores). O único operador de dados é a **OVHcloud**, que hospeda o serviço, o banco de dados e o e-mail em servidores na União Europeia.

## Por quanto tempo guardamos

Enquanto você tiver a conta. Suas fotos e seus vídeos, até você excluí-los ou excluir a conta; os arquivos somem do servidor em até 6 horas. A foto de verificação é guardada enquanto você tiver a conta e a verificação valer; é excluída quando você a retira, quando é rejeitada ou perdida, quando você a substitui ou quando você exclui sua conta (mais 24 horas se a equipe já a tinha aberto; a foto de um possível menor é separada por até 90 dias para ser entregue às autoridades). Os temporizadores, 7 dias depois de terminarem. Quando você exclui a conta, seu perfil, suas avaliações, suas denúncias, seus dados de saúde, seus contatos de confiança e seus temporizadores são excluídos; os lugares que você sugeriu continuam publicados sem o seu nome. Os backups são removidos depois de 14 dias.

## Seus direitos

Você pode baixar seus dados e excluir sua conta em "Minha conta". Também pode pedir acesso, correção ou exclusão dos seus dados, a restrição ou a oposição ao tratamento deles, ou recebê-los em formato portátil, escrevendo para ${c.mail}. Se achar que não os tratamos corretamente, você pode reclamar à Agência Espanhola de Proteção de Dados ([aepd.es](https://www.aepd.es)).

## Cookies

Só cookies técnicos: \`NEXT_LOCALE\` (idioma) e \`cq_at\` / \`cq_rt\` (sessão iniciada). Sem publicidade. Para abrir o mapa onde você o deixou, o armazenamento de sessão do seu navegador guarda uma entrada, \`neoqlick.cruising.map-view\`: a última visualização do mapa (centro e zoom), só para esta aba. Nunca é a posição do seu dispositivo, nunca é enviada para nós e some quando você fecha a aba.`,
  },
};
