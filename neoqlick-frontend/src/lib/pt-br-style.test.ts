import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ptBr from '@/messages/pt-br.json';
import { adultSafetySection, callsAndSafetySections } from '@/content/legal/adult-safety';
import { callsSection } from '@/content/legal/calls-section';
import { cityContent } from '@/content/cities';
import { cruisingLegalDocument } from '@/content/legal/cruising';
import { NEOQLICK_TEXTS } from '@/content/legal/neoqlick-texts';
import { swipeLegalDocument } from '@/content/legal/swipe';
import { ptBrViolations } from './pt-br-style';

const OWNER = { name: 'Test Owner' };

/** Every string of a JSON tree. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

function fileText(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), 'utf8');
}

/** The strings of a `.ts` source (its quoted and template literals), unescaped enough to scan. */
function literalsOf(source: string): string[] {
  return source.split('\n');
}

/**
 * The object literal that starts at `marker` (its braces matched, quoted text skipped), so a
 * block that grows is read whole and one that shrinks never swallows its neighbour.
 */
function blockAt(source: string, marker: string): string {
  const start = source.indexOf(marker);
  if (start < 0) return '';
  let depth = 0;
  let quote = '';
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    const c = source[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  return '';
}

describe('blockAt', () => {
  it('reads the whole block, nested braces and quoted braces included', () => {
    const source = "a: { 'pt-br': { x: '}', y: { z: 1 } }, 'es': { w: 2 } }";
    expect(blockAt(source, "'pt-br': {")).toBe("'pt-br': { x: '}', y: { z: 1 } }");
    expect(blockAt(source, 'missing')).toBe('');
  });
});

describe('the rules that spot European Portuguese', () => {
  it.each([
    ['O meu perfil', 'possessive'],
    ['Veja. A minha conta', 'possessive'],
    ['O seu nome', 'possessive'],
    ['Porque preciso de uma conta?', 'Porque'],
    ['Diga. Porque você está denunciando?', 'Porque'],
    ['O ecrã do telemóvel', 'European word'],
    ['O utilizador e o registo', 'European word'],
    ['O ficheiro da equipa', 'European word'],
    ['Os contactos', 'European word'],
    ['Partilhar o link', 'European word'],
    ['Você precisa de entrar', 'precisa de'],
    ['Ele precisa de enviar a foto', 'precisa de'],
    ['A carregar…', 'progressive'],
    ['Está a enviar a foto', 'progressive'],
    ['Tu podes entrar', 'tu'],
    ['Se tens uma conta', 'tu'],
    ['A tua conta', 'tu'],
    ['O teu perfil', 'tu'],
    ['Tu precisas de uma conta', 'tu'],
    ['O género e a ligação', 'European word'],
    ['As definições', 'European word'],
    ['Descarregar a foto', 'European word'],
    ['Registar uma conta', 'European word'],
    ['© contribuidores do OpenStreetMap', 'European word'],
    ['Iniciar sessão', 'sign-in'],
    ['Para terminar a sessão', 'sign-in'],
    ['Uma crise económica na Polónia e na Roménia', 'European word'],
    ['Ela precisa de ver a foto', 'precisa de'],
    ['Ele precisa de saber isso', 'precisa de'],
    ['Ele precisa de seguir as regras', 'precisa de'],
    ['Estamos a processar o pedido', 'progressive'],
  ])('flags %j', (text, rule) => {
    expect(ptBrViolations(text).join(' ')).toContain(rule);
  });

  it.each([
    'Meu perfil',
    'Sua data de nascimento',
    'Por que você está denunciando?',
    'Por que preciso de uma conta?',
    'Você precisa entrar',
    'Você precisa de uma conta',
    'Ele precisa de ajuda e de lugar',
    'O país de onde você se conecta',
    'A partir de agora',
    'Carregando…',
    'Enviando a foto',
    'Não foi possível salvar. A equipe vai analisar.',
    'A equipe analisa o conteúdo',
    'Guarde uma cópia',
    'Ela explicou o fato em um contato',
    'Você pode entrar e o tutorial ajuda',
    'Ele precisa de ajuda e de um computador',
    'Porque é assim, dizemos. Isso não é uma pergunta.',
    'Escolha um país a seguir',
    'Está atualizando a foto',
  ])('lets %j through', (text) => {
    expect(ptBrViolations(text)).toEqual([]);
  });
});

describe('the Brazilian Portuguese text is Brazilian', () => {
  it('has no European form in the messages', () => {
    const flagged = strings(ptBr).flatMap((text) =>
      ptBrViolations(text).map((rule) => `${rule} in "${text.slice(0, 80)}"`),
    );
    expect(flagged).toEqual([]);
  });

  it('has none in the legal texts, shared sections included', () => {
    const documents: string[] = [];
    for (const page of ['legal', 'privacy', 'terms'] as const) {
      const doc = NEOQLICK_TEXTS['pt-br'][page];
      documents.push(doc.title, doc.description, ...doc.sections.flat());
    }
    for (const kind of ['terms', 'privacy'] as const) {
      documents.push(
        adultSafetySection(kind, 'pt-br', 'x'),
        callsSection(kind, 'pt-br'),
        callsAndSafetySections(kind, 'pt-br', 'x'),
      );
    }
    for (const page of ['cruising-terms', 'cruising-privacy'] as const) {
      const doc = cruisingLegalDocument(page, OWNER, 'pt-br');
      documents.push(doc.title, doc.description, doc.markdown);
    }
    for (const page of ['swipe-terms', 'swipe-privacy'] as const) {
      const doc = swipeLegalDocument(page, OWNER, 'pt-br');
      documents.push(doc.title, doc.description, doc.markdown);
    }
    const flagged = documents.flatMap((text) =>
      ptBrViolations(text).map((rule) => `${rule} in "${text.slice(0, 80)}"`),
    );
    expect(flagged).toEqual([]);
    expect(documents.join('').length).toBeGreaterThan(30_000);
  });

  it('has none in the city pages', () => {
    const texts = ['madrid', 'barcelona'].flatMap((slug) => {
      const text = cityContent('ES', slug)?.text['pt-br'];
      if (!text) throw new Error(`missing ${slug}`);
      return strings(text);
    });
    expect(texts.length).toBeGreaterThan(20);
    const flagged = texts.flatMap((text) =>
      ptBrViolations(text).map((rule) => `${rule} in "${text.slice(0, 80)}"`),
    );
    expect(flagged).toEqual([]);
  });

  it.each(['cruising', 'swipe', 'videochat'])('has none in the %s offline page', (app) => {
    const html = fileText(`../../public/${app}-offline.html`);
    const section = /<section lang="pt-BR">([\s\S]*?)<\/section>/.exec(html)?.[1];
    expect(section).toBeDefined();
    expect(ptBrViolations(section ?? '')).toEqual([]);
  });

  it.each([
    '../../../neoqlick-backend/src/modules/cruising/copy/pt-br.ts',
    '../../../neoqlick-backend/src/modules/notifications/notification-copy.ts',
  ])('has none in the backend copy %s', (path) => {
    const source = fileText(path);
    const lines = path.endsWith('notification-copy.ts')
      ? literalsOf(source).filter((line) => line.includes("'pt-br'"))
      : literalsOf(source);
    expect(lines.length).toBeGreaterThan(0);
    const flagged = lines.flatMap((line) =>
      ptBrViolations(line).map((rule) => `${rule} in ${line.trim()}`),
    );
    expect(flagged).toEqual([]);
  });

  it('has none in the Brazilian blocks of the backend emails', () => {
    for (const path of [
      '../../../neoqlick-backend/src/modules/adult/adult-emails.ts',
      '../../../neoqlick-backend/src/modules/mail/email-layout.ts',
    ]) {
      const source = fileText(path);
      const block = blockAt(source, "'pt-br': {");
      expect(block.length, path).toBeGreaterThan(200);
      expect(ptBrViolations(block), path).toEqual([]);
    }
  });
});
