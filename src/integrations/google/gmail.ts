import { GMAIL_SCOPE, GoogleAccount, GoogleAuthError } from './google-account';

export interface EmailSummary {
  id: string;
  from: string;
  subject: string;
  /** ISO date-time */
  date: string;
  snippet: string;
  unread: boolean;
}

export interface Email extends EmailSummary {
  to: string;
  body: string;
}

export interface MailSearch {
  messages: EmailSummary[];
  /** Google's estimate of how many messages match in total. */
  estimatedTotal: number;
}

export interface MailProvider {
  /** Connected and Gmail access granted. */
  isReady(): Promise<boolean>;
  search(query: string, max: number): Promise<MailSearch>;
  read(id: string): Promise<Email>;
}

export const MAIL_PROVIDER = Symbol('MAIL_PROVIDER');
const BODY_LIMIT = 6000;
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
}

interface GmailMessage {
  id: string;
  snippet?: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailPart & { headers?: Array<{ name: string; value: string }> };
}

const decode = (data: string) => Buffer.from(data, 'base64url').toString('utf8');

/** Plain-text body of a MIME tree: text/plain if there is one, otherwise text/html with tags stripped. */
export function extractBody(part: GmailPart | undefined): string {
  const find = (p: GmailPart | undefined, type: string): string | null => {
    if (!p) return null;
    if (p.mimeType === type && p.body?.data) return decode(p.body.data);
    for (const child of p.parts ?? []) {
      const found = find(child, type);
      if (found !== null) return found;
    }
    return null;
  };
  const plain = find(part, 'text/plain');
  if (plain !== null) return plain.replace(/\r\n/g, '\n').trim();
  const html = find(part, 'text/html');
  if (html === null) return '';
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Read-only Gmail over REST, using the same Google login as the calendar. */
export class Gmail implements MailProvider {
  constructor(
    private readonly account: GoogleAccount,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  isReady() {
    return this.account.hasScope(GMAIL_SCOPE);
  }

  async search(query: string, max: number): Promise<MailSearch> {
    await this.requireScope();
    const params = new URLSearchParams({ q: query, maxResults: String(max) });
    const list = await this.get<{ messages?: Array<{ id: string }>; resultSizeEstimate?: number }>(`/messages?${params}`);
    const metadata = new URLSearchParams([['format', 'metadata'], ['metadataHeaders', 'From'], ['metadataHeaders', 'Subject'], ['metadataHeaders', 'Date']]);
    const messages = await Promise.all((list.messages ?? []).map((m) => this.get<GmailMessage>(`/messages/${m.id}?${metadata}`)));
    return { messages: messages.map(summary), estimatedTotal: list.resultSizeEstimate ?? messages.length };
  }

  async read(id: string): Promise<Email> {
    await this.requireScope();
    const msg = await this.get<GmailMessage>(`/messages/${encodeURIComponent(id)}?format=full`);
    const body = extractBody(msg.payload);
    return {
      ...summary(msg),
      to: header(msg, 'To'),
      body: body.length > BODY_LIMIT ? `${body.slice(0, BODY_LIMIT)}\n[…truncated]` : body,
    };
  }

  private async requireScope() {
    if (!(await this.account.isConnected())) throw new GoogleAuthError('not_connected');
    if (!(await this.isReady())) throw new GoogleAuthError('no_gmail_scope');
  }

  private async get<T>(path: string): Promise<T> {
    const token = await this.account.accessToken();
    const res = await this.fetchImpl(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (res.status === 403) throw new GoogleAuthError('no_gmail_scope');
    if (res.status === 404) throw new Error('Email not found');
    if (!res.ok) throw new Error(`Gmail error ${res.status}`);
    return (await res.json()) as T;
  }
}

function header(msg: GmailMessage, name: string): string {
  return msg.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
}

function summary(msg: GmailMessage): EmailSummary {
  return {
    id: msg.id,
    from: header(msg, 'From'),
    subject: header(msg, 'Subject') || '(no subject)',
    date: msg.internalDate ? new Date(Number(msg.internalDate)).toISOString() : '',
    snippet: (msg.snippet ?? '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
    unread: msg.labelIds?.includes('UNREAD') ?? false,
  };
}
