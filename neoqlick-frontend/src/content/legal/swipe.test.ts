import { describe, expect, it } from 'vitest';
import { swipeLegalDocument } from './swipe';

const OWNER = { name: 'Test Owner' };

describe('Swipe privacy text about Live broadcasts', () => {
  it('says the video goes through the relay, nothing is recorded, the transcript is kept only on a report and the export has the metadata', () => {
    const en = swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown;
    expect(en).toContain("pass through Neoqlick's relay server");
    expect(en).toMatch(/never sees a viewer's IP address and a viewer never sees the host's/);
    expect(en).toContain('nothing is recorded');
    expect(en).toContain('transcript of the last comments is kept only if someone reports it');
    expect(en).toContain('(including the metadata of your Live broadcasts)');

    const es = swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown;
    expect(es).toContain('pasan por el servidor de retransmisión de Neoqlick');
    expect(es).toContain('no ve la dirección IP de quien mira ni al revés');
    expect(es).toContain('no se graba nada');
    expect(es).toContain(
      'la transcripción de los últimos comentarios solo se conserva si alguien lo denuncia',
    );
    expect(es).toContain('(incluidos los metadatos de tus Directos)');
  });

  it('keeps the Activity list whole: the relay sentence comes after it, never inside it', () => {
    const en = swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown;
    expect(en).toContain(
      'while the stream is active), matches, messages, moderation notices, appeals, reports and removal requests. The video and audio of a Live',
    );
    expect(en).toContain("and a viewer never sees the host's, and nothing is recorded. When");

    const es = swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown;
    expect(es).toContain(
      'mientras dura el directo), los matches, los mensajes, los avisos de moderación, las apelaciones, las denuncias y las solicitudes de retirada. El vídeo y el audio de un Directo',
    );
    expect(es).toContain('ni al revés, y no se graba nada. Si alguien');
  });
});
