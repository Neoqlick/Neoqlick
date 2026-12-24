/**
 * The icon set: the paths of every icon of the site, in one 24 px box, drawn with a 2 px round
 * stroke in the colour of the text around (`currentColor`; see `Icon`). A few shapes are solid
 * (`fill="currentColor" stroke="none"`: play, pause, the dots of "more"). The logo, the landing
 * artwork and the charts are drawings, not icons, and stay where they are. Inner SVG markup of
 * constants: nothing here comes from a user.
 */
export const ICONS = {
  adjust: `<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/>`,
  bell: `<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15Z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>`,
  block: `<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>`,
  chat: `<path d="M4 5h16v11H11l-5 4v-4H4Z"/><path d="M8 9h8M8 12.5h5"/>`,
  chatOff: `<path d="M4 5h16v11H11l-5 4v-4H4Z"/><path d="M3 3l18 18"/>`,
  check: `<path d="m5 12.5 4.5 4.5L19 7.5"/>`,
  checkCircle: `<circle cx="12" cy="12" r="10" stroke-opacity="0.35"/><path d="m7.5 12.5 3 3 6-6.5"/>`,
  checkin: `<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2M9.5 3h5"/>`,
  chevronDown: `<path d="m6 9 6 6 6-6"/>`,
  chevronUp: `<path d="m6 15 6-6 6 6"/>`,
  close: `<path d="M6 6l12 12M18 6 6 18"/>`,
  expand: `<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>`,
  eye: `<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>`,
  eyeOff: `<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path d="M4 4l16 16"/>`,
  flag: `<path d="M6 21V4M6 4.5c4-2 7 2 12 0v9c-5 2-8-2-12 0"/>`,
  flip: `<path d="M4 8h12l-3-3M20 16H8l3 3"/>`,
  heart: `<path d="M12 20s-8-4.6-8-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.8C20 15.4 12 20 12 20Z"/>`,
  heartFilled: `<path fill="currentColor" d="M12 20s-8-4.6-8-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.8C20 15.4 12 20 12 20Z"/>`,
  image: `<path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4"/>`,
  menu: `<path d="M4 7h16M4 12h16M4 17h16"/>`,
  mic: `<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>`,
  micOff: `<path d="M9 9v2a3 3 0 0 0 5 2.2M15 10V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.6 2.8M12 18v3M4 4l16 16"/>`,
  more: `<circle cx="5" cy="12" r="2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="2" fill="currentColor" stroke="none"/>`,
  next: `<path fill="currentColor" d="M6 6v12l8.5-6Z"/><path d="M18 6v12"/>`,
  pause: `<path fill="currentColor" stroke="none" d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>`,
  pen: `<path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5Z"/><path d="m14.5 6 3.5 3.5"/>`,
  play: `<path fill="currentColor" stroke="none" d="M8 5v14l11-7z"/>`,
  shrink: `<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>`,
  send: `<path d="M4 11.5 20 4l-6 16-3-7Z"/><path d="M11 13 20 4"/>`,
  sound: `<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5Z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>`,
  soundOff: `<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5Z"/><path d="m15.5 9.5 5 5M20.5 9.5l-5 5"/>`,
  spot: `<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  sticker: `<circle cx="12" cy="12" r="9"/><path d="M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>`,
  star: `<path d="m12 3.8 2.5 5.1 5.6.8-4 3.9 1 5.6-5.1-2.7-5 2.7.9-5.6-4-3.9 5.6-.8Z"/>`,
  starFilled: `<path fill="currentColor" d="m12 3.8 2.5 5.1 5.6.8-4 3.9 1 5.6-5.1-2.7-5 2.7.9-5.6-4-3.9 5.6-.8Z"/>`,
  stop: `<rect fill="currentColor" stroke="none" x="6.5" y="6.5" width="11" height="11" rx="2"/>`,
  sun: `<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>`,
  swipe: `<rect x="4" y="5" width="10" height="14" rx="2.5" transform="rotate(-10 9 12)"/><rect x="10" y="4" width="10" height="14" rx="2.5" transform="rotate(10 15 11)"/>`,
  text: `<path d="M5 7V5h14v2M12 5v14M9 19h6"/>`,
  trash: `<path d="M4 7h16M10 7V4h4v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/>`,
  undo: `<path d="M9 5 4 10l5 5"/><path d="M4 10h10a6 6 0 0 1 0 12H9"/>`,
  userPlus: `<circle cx="9" cy="8" r="3.5"/><path d="M2.5 19.5a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6"/>`,
  users: `<circle cx="9" cy="8" r="3.5"/><path d="M2.5 19.5a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 13.7a6.5 6.5 0 0 1 3.5 5.8"/>`,
  verified: `<path d="M12 3l2.4 1.8 3 .1.9 2.9 2.4 1.8-1 2.8 1 2.8-2.4 1.8-.9 2.9-3 .1L12 21l-2.4-1.8-3-.1-.9-2.9-2.4-1.8 1-2.8-1-2.8 2.4-1.8.9-2.9 3-.1Z"/><path d="m8.8 12 2.2 2.2 4.2-4.4"/>`,
  video: `<rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="m16 10.5 5-3v9l-5-3"/>`,
  videoOff: `<path d="M7 6h7a2 2 0 0 1 2 2v3m0 4v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2M16 10l5-3v10l-5-3M4 4l16 16"/>`,
  warning: `<path d="M12 4 2.5 20h19L12 4Z"/><path d="M12 10v4.5M12 17.2v.1"/>`,
} as const;

export type IconName = keyof typeof ICONS;
