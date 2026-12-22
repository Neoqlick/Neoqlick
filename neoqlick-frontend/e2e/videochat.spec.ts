import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  adminUrl,
  asAdmin,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
} from './helpers';
import { sendVerificationPhoto } from './verification';

/*
 * The video chat on its own host (videochat.neoqlick.localhost: browsers send *.localhost to this machine)
 * with two real browsers and a fake camera: sign in there, accept the rules (the username is shown from the start), get
 * paired, see each other's video, chat, and move on with Esc.
 */
test.use({
  launchOptions: {
    // Another Chromium than Playwright's own, when given (e.g. a sandbox with one preinstalled).
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      // A drawing of a person in place of the browser's green test card, to look at the design.
      ...(process.env.E2E_FAKE_VIDEO
        ? [`--use-file-for-fake-video-capture=${process.env.E2E_FAKE_VIDEO}`]
        : []),
    ],
  },
});

function videochatUrl(baseURL: string | undefined): string {
  return neoqlickUrl('videochat', baseURL);
}

/** The people's browsers of the running test, closed before their accounts are deleted. */
const open: BrowserContext[] = [];

/**
 * Closes the people's browsers. Left open, they would stay in the queue after their accounts are
 * gone, and the next test's people would be paired with them.
 */
async function leave() {
  await Promise.all(open.splice(0).map((context) => context.close()));
}

async function person(browser: Browser, base: string, user: { email: string; password: string }) {
  const context = await browser.newContext({
    baseURL: base,
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  const page = await context.newPage();
  await signIn(page, user, '/es/videochat/room');
  await expect(page).toHaveURL(`${base}/es/room`);
  // The entry has no date of birth: the account has it from sign-up.
  await expect(page.getByLabel('Fecha de nacimiento')).toHaveCount(0);
  // Before accepting: strangers see the username, and where to hide it.
  await expect(page.getByText('ven tu nombre de usuario', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Privacidad' }).first()).toBeVisible();
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('button', { name: 'Activar cámara y empezar' })).toBeVisible();
  return page;
}

/** A new member shows the username: this hides it in Privacy, so partners see no name. */
async function hideName(page: Page) {
  await page.goto('/es/me/privacy');
  const box = page.getByLabel('Mostrar mi nombre de usuario');
  await expect(box).toBeChecked();
  await box.uncheck();
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Guardado.', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Volver a la sala' }).click();
  await expect(page.getByRole('button', { name: 'Activar cámara y empezar' })).toBeVisible();
}

/** In a call: the partner's video plays and the chat is open. */
async function inCall(page: Page) {
  await expect(page.getByPlaceholder('Escribe un mensaje…')).toBeEnabled({ timeout: 20_000 });
  await expect
    .poll(() =>
      page
        .locator('video')
        .first()
        .evaluate((video: HTMLVideoElement) => video.videoWidth),
    )
    .toBeGreaterThan(0);
}

test('two people meet in the video chat, talk and move on', async ({
  browser,
  request,
  baseURL,
}) => {
  const tag = runTag();
  const base = videochatUrl(baseURL);
  const users = ['ana', 'ben'].map((name) => ({
    name,
    username: `${name}_${tag}`,
    email: `e2e-vc-${name}-${tag}@neoqlick.test`,
    password: `videochat-pass-${tag}-0`,
  }));
  for (const user of users) await createNeoqlickUser(request, user);

  try {
    const [ana, ben] = [
      await person(browser, base, users[0]!),
      await person(browser, base, users[1]!),
    ];

    // The old address leads to My profile (HTTP 307), whose card shows the account's username (set at
    // sign-up), not a real name: it is what Ben sees.
    await ana.goto('/es/settings');
    await expect(ana).toHaveURL(new RegExp('/es/me$'));
    await expect(ana.getByRole('heading', { level: 1, name: 'Mi perfil' })).toBeVisible();
    await expect(ana.getByRole('article').getByText(`ana_${tag}`)).toBeVisible();
    // The name, the gender and the country are the account's: shown, not asked.
    await ana.goto('/es/me/profile');
    await expect(ana.getByLabel('Nombre de usuario', { exact: true })).toHaveCount(0);
    await expect(ana.getByRole('combobox', { name: 'Género' })).toHaveCount(0);
    await ana.getByRole('combobox', { name: 'Idioma' }).selectOption('es');
    await ana.getByLabel('Música').check();
    await ana.getByLabel('Viajar').check();
    await ana.getByLabel('Charla picante').check();
    // The select keeps what was saved after each save (the form reset used to blank it) and after a
    // reload.
    for (let save = 0; save < 2; save++) {
      await ana.getByRole('button', { name: 'Guardar' }).click();
      await ana.waitForLoadState('networkidle');
      await expect(ana.getByText('Guardado.', { exact: false })).toBeVisible();
      await expect(ana.getByRole('combobox', { name: 'Idioma' })).toHaveValue('es');
    }
    await ana.reload();
    await expect(ana.getByRole('combobox', { name: 'Idioma' })).toHaveValue('es');
    await expect(ana.getByLabel('Charla picante')).toBeChecked();
    await ana.goto('/es/room');

    // Before the camera is on only the start panel shows: no controls, reactions, chat or video.
    await expect(ana.getByRole('button', { name: 'Activar cámara y empezar' })).toBeVisible();
    for (const control of ['Parar', 'Silenciar', 'Pantalla completa', 'Bloquear', 'Reportar']) {
      await expect(ana.getByRole('button', { name: control, exact: true })).toHaveCount(0);
    }
    await expect(ana.getByRole('button', { name: 'Reaccionar con 🔥' })).toHaveCount(0);
    await expect(ana.getByPlaceholder('Escribe un mensaje…')).toHaveCount(0);
    await expect(ana.locator('video:visible')).toHaveCount(0);

    await ana.getByRole('button', { name: 'Activar cámara y empezar' }).click();
    await expect(ana.getByText('Buscando a alguien…')).toBeVisible();
    // They come with the camera, and keyboard focus moves to the call (the start button is gone).
    await expect(ana.getByRole('button', { name: 'Parar' })).toBeVisible();
    await expect(ana.getByPlaceholder('Escribe un mensaje…')).toBeVisible();
    await expect(ana.getByRole('group', { name: 'Videollamada' })).toBeFocused();
    await ben.getByRole('button', { name: 'Activar cámara y empezar' }).click();
    await inCall(ana);
    await inCall(ben);
    // The sound and camera toggles are named after what they do and are pressed when it is on:
    // "Silenciar" pressed means muted, so a screen reader never says the mic is on when it is off.
    for (const name of ['Silenciar', 'Apagar cámara']) {
      const toggle = ana.getByRole('button', { name, exact: true });
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    }
    // Full screen is a dark surface: a button reached with the keyboard has a white ring there.
    const mute = ana.getByRole('button', { name: 'Silenciar', exact: true });
    await ana.getByRole('button', { name: 'Pantalla completa' }).click();
    await mute.focus();
    await ana.keyboard.press('Shift+Tab');
    await ana.keyboard.press('Tab');
    await expect(mute).toBeFocused();
    const ring = await mute.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        focusVisible: element.matches(':focus-visible'),
        color: style.outlineColor,
        width: style.outlineWidth,
      };
    });
    expect(ring).toEqual({ focusVisible: true, color: 'rgb(255, 255, 255)', width: '3px' });
    await ana.getByRole('button', { name: 'Pantalla completa' }).click();
    // Her name is on the tag over the video, and the chat opens with one system line. On CI the
    // connection is a private or loopback address, so there is no country: the line has no ", de".
    await expect(
      ben.locator('span[class*="_tag"]').filter({ hasText: `ana_${tag}` }),
    ).toBeVisible();
    await expect(
      ben.getByRole('region', { name: 'Chat' }).getByText(/^Te has conectado con /),
    ).toHaveText(`Te has conectado con ana_${tag}`);
    // Ben sees the interests Ana picked.
    await expect(ben.getByRole('list', { name: 'Sus intereses' })).toContainText('Música');
    await expect(ben.getByRole('list', { name: 'Sus intereses' })).toContainText('Viajar');
    await expect(ben.getByRole('list', { name: 'Sus intereses' })).toContainText('Charla picante');

    await ana.getByPlaceholder('Escribe un mensaje…').fill('¡Hola!');
    // Ben sees she is typing until the message arrives.
    await expect(ben.getByText('Escribiendo…')).toBeVisible();
    await ana.getByRole('button', { name: 'Enviar' }).click();
    await expect(ben.getByText('¡Hola!')).toBeVisible();
    await expect(ben.getByText('Escribiendo…')).toBeHidden();
    // A quick reaction lands in Ana's chat.
    await ben.getByRole('button', { name: 'Reaccionar con 🔥' }).click();
    await expect(ana.getByText('Otra persona🔥')).toBeVisible();

    // Esc is "next": Ana is told and both look for someone else.
    await ben.keyboard.press('Escape');
    await expect(ana.getByText('La otra persona se ha ido. Buscando a otra…')).toBeVisible();
    // They just talked, so they can't meet again for a minute: Ana is told why she waits.
    await expect(ana.getByText('Hay 1 persona más esperando', { exact: false })).toBeVisible();
  } finally {
    await leave();
    for (const user of users) await deleteNeoqlickUser(request, user);
  }
});

/** The screens a call is checked on: phones upright and on their side, tablets, a computer. */
const CALL_SCREENS = [
  [320, 568],
  [360, 640],
  [360, 800],
  [375, 667],
  [390, 844],
  [402, 874],
  [412, 915],
  [440, 956],
  [568, 320],
  [667, 375],
  [874, 402],
  [956, 440],
  [768, 1024],
  [1024, 768],
  [1440, 900],
] as const;

test('two people who like each other become contacts and call each other', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const tag = runTag();
  const base = videochatUrl(baseURL);
  const users = ['cai', 'dan'].map((name) => ({
    name,
    username: `${name}_${tag}`,
    email: `e2e-vc-${name}-${tag}@neoqlick.test`,
    password: `videochat-pass-${tag}-0`,
  }));
  for (const user of users) await createNeoqlickUser(request, user);

  try {
    const [cai, dan] = [
      await person(browser, base, users[0]!),
      await person(browser, base, users[1]!),
    ];
    // Cai hides her name: Dan is never shown one.
    await hideName(cai);
    await cai.getByRole('button', { name: 'Activar cámara y empezar' }).click();
    await dan.getByRole('button', { name: 'Activar cámara y empezar' }).click();
    await inCall(cai);
    await inCall(dan);

    // Both press "Like": they are contacts now, and both are told.
    await cai.getByRole('button', { name: /Me gusta/ }).click();
    await expect(
      cai.getByText('Si también te lo da, seréis contactos', { exact: false }),
    ).toBeVisible();
    await dan.getByRole('button', { name: /Me gusta/ }).click();
    await expect(cai.getByText(`¡Os gustáis! dan_${tag} y tú ya sois contactos.`)).toBeVisible();
    await expect(dan.getByText('¡Os gustáis! Ya sois contactos.')).toBeVisible();

    // Dan stops; Cai sees him on her contacts, free, and calls him.
    await dan.getByRole('button', { name: 'Parar' }).click();
    await cai.getByRole('button', { name: 'Parar' }).click();
    await cai.goto('/es/contacts');
    await expect(cai.getByText(`dan_${tag}`)).toBeVisible();
    await expect(cai.getByText(/^En el videochat · Contactos desde/)).toBeVisible();
    // Dan answers on a phone held sideways: the short screen is the hard case for the stage.
    await dan.setViewportSize({ width: 640, height: 360 });
    await cai.getByRole('link', { name: 'Llamar' }).click();
    await cai.getByRole('button', { name: 'Activar cámara y empezar' }).click();
    await expect(cai.getByText(`Llamando a dan_${tag}…`)).toBeVisible();
    await expect(dan.getByText('Un contacto te está llamando')).toBeVisible();
    // The call's panel and its buttons are whole and clear of the self view.
    const panel = await dan.getByRole('alertdialog').boundingBox();
    // The self view is found through its visible "Tú" tag (the box that holds the preview), never a
    // zero-size hidden box and never the device test's preview.
    const selfTag = dan.getByText('Tú', { exact: true });
    await expect(selfTag).toBeVisible();
    const own = await selfTag.locator('xpath=..').boundingBox();
    expect(own && own.width > 0 && own.height > 0).toBe(true);
    expect(panel).toBeTruthy();
    expect(
      panel!.x + panel!.width <= own!.x ||
        own!.x + own!.width <= panel!.x ||
        panel!.y + panel!.height <= own!.y ||
        own!.y + own!.height <= panel!.y,
    ).toBe(true);
    await dan.getByRole('button', { name: 'Aceptar' }).click();
    await inCall(cai);
    await inCall(dan);

    const full = cai.getByRole('button', { name: 'Pantalla completa' });
    // On every screen: each button whole, inside the screen's edges, and in the call's own full
    // screen none over the picture. A phone has it from the start, with no button for it.
    const before = cai.viewportSize()!;
    const cdp = await cai.context().newCDPSession(cai);
    for (const [width, height] of CALL_SCREENS) {
      const at = `${width}x${height}`;
      const sideways = width > height && height <= 480;
      const phone = width <= 640 || sideways;
      const none = { top: 0, bottom: 0, left: 0, right: 0 };
      const edge = !phone
        ? none
        : sideways
          ? { top: 0, bottom: 21, left: 59, right: 59 }
          : { top: 59, bottom: 34, left: 0, right: 0 };
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: edge });
      await cai.setViewportSize({ width, height });
      await expect(full, at).toHaveCount(phone ? 0 : 1);
      await expect(cai.locator('[class*="_immersive"]'), at).toHaveCount(phone ? 1 : 0);
      if (process.env.SHOTS) {
        await cai.waitForTimeout(400);
        await cai.screenshot({ path: `${process.env.SHOTS}/call-${at}.png` });
      }
      const problems = await cai.evaluate(
        ({ phone, edge }) => {
          const found: string[] = [];
          const name = (el: Element) => el.getAttribute('aria-label') ?? el.textContent!.trim();
          const rect = (el: Element) => el.getBoundingClientRect();
          const over = (a: DOMRect, b: DOMRect) =>
            a.left < b.right - 0.5 &&
            b.left < a.right - 0.5 &&
            a.top < b.bottom - 0.5 &&
            b.top < a.bottom - 0.5;
          const own = [...document.querySelectorAll('[class*="_controls"] > button')];
          const top = [...document.querySelectorAll('[class*="_top"] button')];
          if (own.length !== 4) found.push(`${own.length} buttons under the picture`);
          if (top.length < 2) found.push(`${top.length} buttons at the top`);
          const self = rect(document.querySelector('[class*="_local"]')!);
          const picture = rect(document.querySelector('[class*="_stage"]')!);
          const tag = rect(document.querySelector('[class*="_top"] > [class*="_tag"]')!);
          const buttons = [...own, ...top];
          for (const [i, button] of buttons.entries()) {
            const box = rect(button);
            const say = (what: string) => found.push(`${name(button)}: ${what}`);
            if (box.width < 43.5 || box.height < 43.5) say('under 44 px');
            if (box.left < edge.left || box.right > innerWidth - edge.right) say('cut at the side');
            if (phone && (box.top < edge.top || box.bottom > innerHeight - edge.bottom))
              say('cut at the top or bottom');
            if (own.includes(button) && over(box, picture)) say('over the picture');
            if (over(box, self)) say('over the self view');
            if (over(box, tag)) say('over the name');
            for (const other of buttons.slice(i + 1))
              if (over(box, rect(other))) say(`over ${name(other)}`);
          }
          if (over(self, tag)) found.push('the self view is over the name');
          if (self.right > innerWidth - edge.right || self.bottom > picture.bottom + 0.5)
            found.push('the self view is cut');
          if (phone && picture.width * picture.height < innerWidth * innerHeight * 0.68)
            found.push('the picture is small');
          return found;
        },
        { phone, edge },
      );
      expect(problems.join('; '), at).toBe('');
    }

    // On a phone the chat is behind its button, which counts what came while it was shut.
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    await cai.setViewportSize({ width: 390, height: 844 });
    const field = cai.getByPlaceholder('Escribe un mensaje…');
    await expect(field).toBeHidden();
    await dan.setViewportSize({ width: 1280, height: 720 });
    await dan.getByPlaceholder('Escribe un mensaje…').fill('¿Me ves?');
    await dan.getByRole('button', { name: 'Enviar' }).click();
    await cai.getByRole('button', { name: 'Chat, 1 sin leer' }).click();
    await expect(field).toBeVisible();
    await expect(cai.getByText('¿Me ves?')).toBeVisible();
    if (process.env.SHOTS) await cai.screenshot({ path: `${process.env.SHOTS}/call-chat.png` });
    // Escape shuts the panel and nothing else: the call goes on.
    await cai.keyboard.press('Escape');
    await expect(field).toBeHidden();
    await expect(cai.getByRole('button', { name: 'Chat', exact: true })).toBeFocused();
    await inCall(dan);
    // "More" has the report and the block; Escape shuts it too.
    await cai.getByRole('button', { name: 'Más', exact: true }).click();
    const menu = cai.getByRole('dialog', { name: 'Más' });
    await expect(menu.getByRole('button', { name: 'Reportar' })).toBeEnabled();
    await expect(menu.getByRole('button', { name: 'Bloquear' })).toBeEnabled();
    if (process.env.SHOTS) await cai.screenshot({ path: `${process.env.SHOTS}/call-menu.png` });
    await cai.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await inCall(dan);
    await cai.setViewportSize(before);

    // Full screen and back.
    await full.click();
    await expect(full).toHaveAttribute('aria-pressed', 'true');
    await full.click();
    await expect(full).toHaveAttribute('aria-pressed', 'false');

    // The X ends the call and pauses; paused, it leaves the room and turns the camera off.
    await cai.getByRole('button', { name: 'Parar' }).click();
    await expect(cai.getByRole('button', { name: 'Empezar', exact: true })).toBeVisible();
    await cai.getByRole('button', { name: 'Salir', exact: true }).click();
    await expect(cai.getByRole('button', { name: 'Activar cámara y empezar' })).toBeFocused();
    await expect(cai.locator('video:visible')).toHaveCount(0);
    // And starting again looks for someone at once.
    await cai.getByRole('button', { name: 'Activar cámara y empezar' }).click();
    await expect(cai.getByText('Buscando a alguien…')).toBeVisible();
  } finally {
    await leave();
    for (const user of users) await deleteNeoqlickUser(request, user);
  }
});

test('three contacts meet in a group call', async ({ browser, request, baseURL }) => {
  test.setTimeout(180_000);
  const tag = runTag();
  const base = videochatUrl(baseURL);
  const users = ['eva', 'fay', 'gus'].map((name) => ({
    name,
    username: `${name}_${tag}`,
    email: `e2e-vc-${name}-${tag}@neoqlick.test`,
    password: `videochat-pass-${tag}-0`,
  }));
  for (const user of users) await createNeoqlickUser(request, user);

  /** Remote videos playing in a group call (own camera not counted). */
  const remoteVideos = (page: Page) =>
    page
      .locator('video:not([muted])')
      .evaluateAll(
        (videos: HTMLVideoElement[]) =>
          videos.filter((video) => !video.muted && video.videoWidth > 0).length,
      );

  try {
    const [eva, fay, gus] = [
      await person(browser, base, users[0]!),
      await person(browser, base, users[1]!),
      await person(browser, base, users[2]!),
    ];
    // Eva hides her name; Fay and Gus show theirs, as every new member.
    await hideName(eva);
    // Eva becomes a contact of Fay, then of Gus.
    await eva.getByRole('button', { name: 'Activar cámara y empezar' }).click();
    for (const other of [fay, gus]) {
      await other.getByRole('button', { name: 'Activar cámara y empezar' }).click();
      await inCall(eva);
      await inCall(other);
      await eva.getByRole('button', { name: /Me gusta/ }).click();
      await other.getByRole('button', { name: /Me gusta/ }).click();
      await expect(other.getByText('¡Os gustáis! Ya sois contactos.')).toBeVisible();
      await other.getByRole('button', { name: 'Parar' }).click();
    }
    await eva.getByRole('button', { name: 'Parar' }).click();
    // The room says how many people are online.
    await expect(eva.getByText('3 personas conectadas')).toBeVisible();

    // From her contacts, Eva starts a group with Fay, who joins.
    await eva.goto('/es/contacts');
    await eva
      .getByRole('listitem')
      .filter({ hasText: `fay_${tag}` })
      .getByRole('link', { name: 'Grupo' })
      .click();
    await eva.getByRole('button', { name: 'Activar cámara y empezar' }).click();
    await expect(eva.getByText('Llamada de grupo · 1 de 4')).toBeVisible();
    await expect(fay.getByText('te invita a una llamada de grupo')).toBeVisible();
    await fay.getByRole('button', { name: 'Unirme' }).click();
    await expect(eva.getByText('Llamada de grupo · 2 de 4')).toBeVisible();

    // Eva invites Gus from inside the group.
    await eva.getByRole('button', { name: 'Invitar', exact: true }).first().click();
    const row = eva.getByRole('listitem').filter({ hasText: `gus_${tag}` });
    await row.getByRole('button', { name: 'Invitar' }).click();
    await gus.getByRole('button', { name: 'Unirme' }).click();
    for (const page of [eva, fay, gus]) {
      await expect(page.getByText('Llamada de grupo · 3 de 4')).toBeVisible();
      // Everyone sees the other two (a mesh: each browser to each).
      await expect.poll(() => remoteVideos(page), { timeout: 20_000 }).toBe(2);
    }

    // The group chat reaches everyone, with who wrote it.
    await gus.getByPlaceholder('Escribe un mensaje…').fill('¡Hola, grupo!');
    await gus.getByRole('button', { name: 'Enviar' }).click();
    await expect(eva.getByText(`gus_${tag}¡Hola, grupo!`)).toBeVisible();
    await expect(fay.getByText(`gus_${tag}¡Hola, grupo!`)).toBeVisible();

    // Gus leaves: the others stay, two of them.
    await gus.getByRole('button', { name: 'Salir del grupo' }).click();
    await expect(gus.getByText('Has salido del grupo.')).toBeVisible();
    await expect(eva.getByText('Llamada de grupo · 2 de 4')).toBeVisible();
    await expect.poll(() => remoteVideos(eva)).toBe(1);
  } finally {
    await leave();
    for (const user of users) await deleteNeoqlickUser(request, user);
  }
});

/** At phone widths the self view sits in a corner of the stage: it never covers an action. */
const SIZES = [
  [320, 640],
  [390, 844],
  [768, 1024],
  [640, 360],
  [568, 320],
] as const;
for (const [width, height] of SIZES) {
  test(`the self view covers no action at ${width}x${height}`, async ({
    browser,
    request,
    baseURL,
  }) => {
    const tag = runTag();
    const base = videochatUrl(baseURL);
    const user = {
      name: 'zoe',
      username: `zoe_${tag}`,
      email: `e2e-vc-zoe-${tag}-${width}x${height}@neoqlick.test`,
      password: `videochat-pass-${tag}-0`,
    };
    await createNeoqlickUser(request, user);
    try {
      const context = await browser.newContext({
        baseURL: base,
        viewport: { width, height },
        permissions: ['camera', 'microphone'],
      });
      open.push(context);
      const page = await context.newPage();
      await signIn(page, user, '/es/videochat/room');
      await page.getByLabel(/Tengo 18 años o más/).check();
      await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
      await page.getByRole('button', { name: 'Entrar' }).click();
      const start = page.getByRole('button', { name: 'Activar cámara y empezar' });
      await expect(start).toBeVisible();
      // The start panel alone, with its button inside the viewport and nothing over it.
      const startBox = await start.boundingBox();
      expect(startBox && startBox.x >= 0 && startBox.x + startBox.width <= width).toBe(true);
      await start.click();
      await expect(page.getByText('Buscando a alguien…')).toBeVisible();
      if (process.env.SHOTS) {
        await page.screenshot({ path: `${process.env.SHOTS}/search-${width}x${height}.png` });
      }
      // The status line is inside the stage too: it stays clear of the self view.
      const overlaps = await page.evaluate(() => {
        const self = [...document.querySelectorAll('video')].find((video) => video.muted);
        const own = self?.parentElement?.getBoundingClientRect();
        if (!own) return ['no self view'];
        const actions = [...document.querySelectorAll('a, button, [aria-live]')].filter(
          (element) => {
            const box = element.getBoundingClientRect();
            return (
              box.width > 0 &&
              box.height > 0 &&
              !self?.parentElement?.contains(element) &&
              element.closest('[role="group"]') !== null
            );
          },
        );
        return actions
          .filter((element) => {
            const box = element.getBoundingClientRect();
            return !(
              box.right <= own.left ||
              box.left >= own.right ||
              box.bottom <= own.top ||
              box.top >= own.bottom
            );
          })
          .map((element) => element.textContent?.trim() ?? '');
      });
      expect(overlaps).toEqual([]);
      const sideways = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(sideways).toBeLessThanOrEqual(0);
    } finally {
      await leave();
      await deleteNeoqlickUser(request, user);
    }
  });
}

/** Without the camera the notice sits right under the start card, not a screen away from it. */
for (const [width, height] of [
  [390, 844],
  [640, 360],
] as const) {
  test(`the notice of a refused camera follows the start card at ${width}x${height}`, async ({
    browser,
    request,
    baseURL,
  }) => {
    const tag = runTag();
    const user = {
      name: 'noa',
      username: `noa_${tag}`,
      email: `e2e-vc-noa-${tag}-${width}@neoqlick.test`,
      password: `videochat-pass-${tag}-0`,
    };
    await createNeoqlickUser(request, user);
    try {
      const context = await browser.newContext({
        baseURL: videochatUrl(baseURL),
        viewport: { width, height },
      });
      open.push(context);
      await context.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = () =>
          Promise.reject(new DOMException('no', 'NotAllowedError'));
      });
      const page = await context.newPage();
      await signIn(page, user, '/es/videochat/room');
      await page.getByLabel(/Tengo 18 años o más/).check();
      await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
      await page.getByRole('button', { name: 'Entrar' }).click();
      const start = page.getByRole('button', { name: 'Activar cámara y empezar' });
      await start.click();
      const notice = page.getByRole('alert').filter({ hasText: 'No tenemos permiso' });
      await expect(notice).toBeVisible();
      // Still only the start panel (no controls, no chat), the notice just under its card.
      await expect(page.getByRole('button', { name: 'Parar' })).toHaveCount(0);
      const card = await start
        .locator('xpath=ancestor::div[contains(@class,"overlay")]')
        .boundingBox();
      const message = await notice.boundingBox();
      expect(card && message).toBeTruthy();
      expect(message!.y).toBeGreaterThanOrEqual(card!.y + card!.height - 1);
      expect(message!.y - (card!.y + card!.height)).toBeLessThanOrEqual(32);
    } finally {
      await leave();
      await deleteNeoqlickUser(request, user);
    }
  });
}

test('the video chat installs as its own app', async ({ page, baseURL }) => {
  // Through the browser: it, unlike Node, sends *.localhost to this machine.
  const base = videochatUrl(baseURL);
  const manifest = await page.goto(`${base}/manifest.webmanifest`);
  expect(manifest?.ok()).toBe(true);
  expect(await manifest?.json()).toMatchObject({
    id: '/videochat',
    name: 'Neoqlick Videochat',
    start_url: '/',
    display: 'standalone',
  });
  const worker = await page.goto(`${base}/videochat-sw.js`);
  expect(worker?.ok()).toBe(true);
  expect(await worker?.text()).toContain("addEventListener('push'");
});

test('the team sees the video chat statistics', async ({ page, context }) => {
  await asAdmin(context);
  await page.goto(adminUrl('/es/videochat'));
  await page.getByRole('link', { name: 'Ver estadísticas' }).click();
  await expect(page.getByRole('heading', { name: 'Estadísticas del videochat' })).toBeVisible();
  await expect(page.getByText('Personas que lo usaron')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Llamadas por día' })).toHaveCount(1);
  await page
    .getByRole('navigation', { name: 'Periodo' })
    .getByRole('link', { name: '7 días' })
    .click();
  await expect(page).toHaveURL(/days=7/);
  // One row per day in the chart's table.
  await expect(
    page.getByRole('table', { name: 'Personas por día' }).locator('tbody tr'),
  ).toHaveCount(7);
});

test('a person gets the verified badge from a photo the team approves', async ({
  browser,
  request,
  baseURL,
}) => {
  const tag = runTag();
  const base = videochatUrl(baseURL);
  const user = {
    name: 'Kim',
    username: `kim_${tag}`,
    email: `e2e-vc-kim-${tag}@neoqlick.test`,
    password: `videochat-pass-${tag}-9`,
  };
  await createNeoqlickUser(request, user);

  try {
    const kim = await person(browser, base, user);
    await kim.goto('/es/me');
    // Her week is there from the start (nothing yet).
    await expect(kim.getByRole('heading', { name: 'Tu semana' })).toBeVisible();
    await kim.goto('/es/me/verification');
    // The username comes from the account: the photo can be sent at once.
    await sendVerificationPhoto(kim, 22);

    // The team approves it from the moderation page (admin host).
    const adminContext = await browser.newContext({ baseURL: adminUrl() });
    open.push(adminContext);
    await asAdmin(adminContext);
    const admin = await adminContext.newPage();
    await admin.goto('/es/videochat');
    const item = admin.locator('article').filter({ hasText: `kim_${tag}` });
    await expect(item.getByRole('img', { name: 'Foto de verificación' })).toBeVisible();
    await item.getByRole('button', { name: 'Aprobar', exact: true }).click();
    await expect(item).toBeHidden();

    await kim.reload();
    await expect(kim.getByText(/^Verificado: la insignia aparece en las tres apps/)).toBeVisible();
  } finally {
    await leave();
    await deleteNeoqlickUser(request, user);
  }
});
