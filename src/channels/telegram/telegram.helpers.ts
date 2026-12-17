export type Access = 'allow' | 'setup' | 'deny';

/**
 * Who may talk to Friday. With no IDs configured yet, Friday only tells people
 * their own ID (so you can finish setup) and does nothing else.
 */
export function decideAccess(allowedIds: string[], userId: number | undefined): Access {
  if (userId === undefined) return 'deny';
  if (allowedIds.length === 0) return 'setup';
  return allowedIds.includes(String(userId)) ? 'allow' : 'deny';
}

/** Telegram rejects messages over 4096 characters; split on paragraph, then line, then hard cut. */
export function splitMessage(text: string, limit = 4096): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'));
    const at = cut > limit / 2 ? cut : limit;
    chunks.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/** "/nama  Jarvis Jr " -> "Jarvis Jr". Empty when no argument was given. */
export function commandArgument(text: string | undefined): string {
  return (text ?? '').replace(/^\/\S+\s*/, '').trim().slice(0, 40);
}

export type ReplyFormat = 'voice' | 'text';

/** auto: answer a voice note with a voice note, text with text. */
export function decideReplyFormat(mode: 'auto' | 'voice' | 'text', inputWasVoice: boolean): ReplyFormat {
  if (mode === 'voice') return 'voice';
  if (mode === 'text') return 'text';
  return inputWasVoice ? 'voice' : 'text';
}

/** "/voice always" or "/suara selalu" -> 'voice'. Unknown words -> null. */
export function parseReplyMode(arg: string): 'auto' | 'voice' | 'text' | null {
  const word = arg.trim().toLowerCase();
  if (['otomatis', 'auto'].includes(word)) return 'auto';
  if (['always', 'selalu', 'on', 'nyala', 'suara', 'voice'].includes(word)) return 'voice';
  if (['off', 'never', 'mati', 'teks', 'text'].includes(word)) return 'text';
  return null;
}

/** True when the user pasted Google's redirect URL (login done on a phone, where localhost does not load). */
export function looksLikeOAuthRedirect(text: string): boolean {
  return /oauth\/google\/callback\?/.test(text) || (/[?&]code=/.test(text) && /[?&]state=/.test(text));
}
