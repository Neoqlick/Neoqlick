/**
 * The forms that mark European Portuguese. The Brazilian texts are translated from English, so
 * none of these may appear in them (the style test reads every pt-br text and fails on a match).
 * Each rule is narrow on purpose: it names a form that Brazilians do not write, never a word that
 * both varieties share ("guardar", "a partir de" and "precisa de uma conta" are fine).
 */
const L = '[\\p{L}]';
const word = (alternatives: string): string => `(?<!${L})(?:${alternatives})(?!${L})`;
/** The start of a string or of a sentence, a list item or a heading. */
const START = '(?:^|[.!?:]\\s+|\\n[-*#> ]*)';

export const PT_BR_FORBIDDEN: readonly { name: string; pattern: RegExp }[] = [
  {
    name: 'European word',
    pattern: new RegExp(
      word(
        'ecrãs?|telemóv(?:el|eis)|utilizador(?:es)?|registos?|ficheiros?|equipas?|contactos?|' +
          'factos?|morada|moradas|partilh\\p{L}*|palavras?-passe|subscrição|subscrições|' +
          'género|géneros|ligação|ligações|definições|descarreg\\p{L}*|registar\\p{L}*|' +
          'económic\\p{L}*|Polónia|Roménia|interruptor(?:es)?|contribuidor(?:es)?',
      ),
      'iu',
    ),
  },
  {
    name: 'European "tu" form',
    pattern: new RegExp(
      word('tu|teu|tua|teus|tuas|tens|podes|precisas|queres|sabes|és|vais'),
      'iu',
    ),
  },
  {
    name: 'European sign-in wording',
    pattern: new RegExp(
      word('iniciar|inicia|inicie|iniciou|terminar') + '\\s+(?:a\\s+)?sessão',
      'iu',
    ),
  },
  {
    name: 'possessive article at the start of a sentence',
    pattern: new RegExp(
      `${START}(?:O meu|A minha|Os meus|As minhas|O seu|A sua|Os seus|As suas) `,
      'u',
    ),
  },
  {
    name: '"Porque" opening a question',
    pattern: new RegExp(`${START}Porque(?!${L})[^.!?\\n]*\\?`, 'u'),
  },
  {
    name: '"precisa de" + infinitive',
    pattern: new RegExp(
      `${word('precisa|precisam|precisamos|precisas|preciso')} de ` +
        `(?!lugar|ar\\b|par\\b|mulher|prazer|colher|computador)` +
        `${L}+(?:ar|er|ir)(?!${L})`,
      'iu',
    ),
  },
  {
    name: 'progressive with "estar a" + infinitive',
    pattern: new RegExp(
      `${word('estou|está|estás|estamos|estão|estava|estavam|estar|estando')} a ${L}+(?:ar|er|ir)(?!${L})`,
      'iu',
    ),
  },
  {
    name: 'progressive "a" + infinitive',
    pattern: new RegExp(
      `(?:^|[.!?:]\\s+|\\n[-*#> ]*)A (?:carregar|enviar|guardar|ligar|abrir|publicar|procurar|` +
        `processar|preparar|atualizar|eliminar|apagar|iniciar|encerrar|esperar|aguardar|` +
        `verificar|descarregar|transferir|pesquisar|escrever|gravar|entrar|sair|tentar|` +
        `remover|mover|copiar|validar|reiniciar|fechar|criar|adicionar|editar|salvar|analisar|` +
        `mostrar|ativar|desativar|conectar|reconectar|bloquear|desbloquear)(?!${L})`,
      'u',
    ),
  },
];

/** The rules a text breaks, each with the first match found (empty when the text is Brazilian). */
export function ptBrViolations(text: string): string[] {
  const found: string[] = [];
  for (const { name, pattern } of PT_BR_FORBIDDEN) {
    const match = pattern.exec(text);
    if (match) found.push(`${name}: "${match[0].trim()}"`);
  }
  return found;
}
