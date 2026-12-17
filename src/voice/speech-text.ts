import { Lang, messagesFor } from '../i18n/messages';

const MAX_SPOKEN_CHARS = 1200;

/** Makes a chat reply sound right when read aloud: no links, markdown symbols or list dashes. */
export function textForSpeech(text: string, lang: Lang = 'en'): string {
  const m = messagesFor(lang);
  let spoken = text
    .replace(/https?:\/\/\S+/g, m.speechLink)
    .replace(/[*_`#>~]/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (spoken.length > MAX_SPOKEN_CHARS) {
    const cut = spoken.lastIndexOf('.', MAX_SPOKEN_CHARS);
    spoken = `${spoken.slice(0, cut > MAX_SPOKEN_CHARS / 2 ? cut + 1 : MAX_SPOKEN_CHARS)} ${m.speechRestInText}`;
  }
  return spoken;
}
