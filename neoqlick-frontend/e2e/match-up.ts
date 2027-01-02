import { expect, type APIRequestContext } from '@playwright/test';
import { API_URL } from './helpers';
import { testPng } from './images';

type Member = { token: string };

/** Two people with a photo each who like each other: a match, and its id for the first of them. */
export async function matchUp(request: APIRequestContext, first: Member, second: Member) {
  const photos: string[] = [];
  const seed = Math.floor(Math.random() * 1_000_000);
  for (const [index, who] of [first, second].entries()) {
    const headers = { Authorization: `Bearer ${who.token}` };
    const profile = await request.patch(`${API_URL}/swipe/profile`, { headers, data: {} });
    expect(profile.ok(), await profile.text()).toBe(true);
    const sent = await request.post(`${API_URL}/swipe/photos`, {
      headers,
      multipart: {
        file: {
          name: 'photo.png',
          mimeType: 'image/png',
          buffer: testPng(seed + index, 720, 1280),
        },
      },
    });
    expect(sent.ok(), await sent.text()).toBe(true);
    photos.push(((await sent.json()) as { id: string }).id);
  }
  for (const [who, photoId] of [
    [first, photos[1]!],
    [second, photos[0]!],
  ] as const) {
    const vote = await request.post(`${API_URL}/swipe/votes`, {
      headers: { Authorization: `Bearer ${who.token}` },
      data: { photoId, like: true },
    });
    expect(vote.ok(), await vote.text()).toBe(true);
  }
  const listed = await request.get(`${API_URL}/swipe/matches`, {
    headers: { Authorization: `Bearer ${first.token}` },
  });
  const body = (await listed.json()) as { items?: { id: string }[] } | { id: string }[];
  return (Array.isArray(body) ? body : body.items!)[0]!.id;
}

/** Each of the two writes once in the match: from then on the API says a video call may start. */
export async function bothWrite(
  request: APIRequestContext,
  matchId: string,
  first: Member,
  second: Member,
) {
  for (const [who, text] of [
    [first, 'hola'],
    [second, 'hola tú'],
  ] as const) {
    const sent = await request.post(`${API_URL}/swipe/matches/${matchId}/messages`, {
      headers: { Authorization: `Bearer ${who.token}` },
      data: { text },
    });
    expect(sent.ok(), await sent.text()).toBe(true);
  }
}
