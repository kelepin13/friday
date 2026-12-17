export type Lang = 'en' | 'id';
export type ReplyModeKey = 'auto' | 'voice' | 'text';
export type LlmErrorKind = 'quota' | 'busy' | 'key' | 'model' | 'unknown';
export type GoogleErrorCode = 'denied' | 'expired_link' | 'no_refresh_token' | 'not_connected' | 'revoked' | 'no_gmail_scope';
export type RepeatKey = 'none' | 'daily' | 'weekdays' | 'weekly';
export type JobStatusKey = 'wishlist' | 'applied' | 'screening' | 'interviewing' | 'offer' | 'rejected' | 'ghosted' | 'withdrawn';
export type JobEmailKindKey = 'rejection' | 'interview' | 'assessment' | 'offer' | 'received';

/** Everything Friday says that is not written by the model. One entry per language. */
export interface Messages {
  dateLocale: string;
  /** Persona line telling the model which language to answer in. */
  languageRule: string;

  // Agent
  confirmQuestion: (what: string, title: string) => string;
  cancelled: (title: string) => string;
  actionGone: string;
  actionFailed: (reason: string) => string;
  done: (title: string) => string;
  forgotten: (title: string) => string;
  factNotFound: (id: unknown) => string;
  forgetDescribe: (id: number, content?: string) => string;
  cancelReminderDescribe: (id: number, text: string, when: string) => string;
  deleteNoteDescribe: (id: number, content: string) => string;
  deleteJobDescribe: (id: number | string, company: string, role: string) => string;
  itemNotFound: (id: unknown) => string;
  tooManySteps: string;
  voiceNotePrompt: string;
  voicePlaceholder: string;
  llmError: Record<LlmErrorKind, string>;

  // Telegram
  setup: (id: number | undefined) => string;
  help: (name: string, title: string) => string;
  renameExample: string;
  renamed: (name: string) => string;
  titleExample: string;
  titleSet: (title: string) => string;
  replyModeLabel: Record<ReplyModeKey, string>;
  replyModeNow: (label: string) => string;
  replyModeUsage: string;
  replyModeSet: (label: string) => string;
  voiceUnavailable: string;
  memoryList: (lines: string) => string;
  memoryEmpty: string;
  resetDone: string;
  briefingUnavailable: string;
  voiceTooLong: string;
  googleNotConfigured: string;
  googleAlreadyConnected: string;
  googleLoginLink: (url: string) => string;
  googleDisconnected: string;
  googleConnectedChat: string;
  googleConnectedNotice: string;
  googleConnectFailed: (reason: string) => string;
  googleError: Record<GoogleErrorCode, string>;
  commandMenu: Record<'help' | 'morning' | 'voice' | 'google' | 'reminders' | 'notes' | 'jobs' | 'weekly' | 'memory' | 'name' | 'callme' | 'reset', string>;

  // Reminders, notes, job applications
  reminderMessage: (text: string, late: boolean) => string;
  repeatLabel: Record<RepeatKey, string>;
  remindersList: (lines: string) => string;
  remindersEmpty: string;
  notesList: (lines: string) => string;
  notesEmpty: string;
  jobsList: (lines: string) => string;
  jobsEmpty: string;
  jobStatusLabel: Record<JobStatusKey, string>;
  jobEmailKindLabel: Record<JobEmailKindKey, string>;
  jobEmailsHeader: string;

  // Calendar events
  createEventDescribe: (title: string, when: string, extras: string[]) => string;
  eventCreated: (title: string, when: string, link: string | null, meetLink: string | null) => string;
  calendarWriteNeeded: string;

  // Weekly job-hunt report
  weeklyInstruction: string;
  weeklyTitle: (title: string, from: string, to: string) => string;
  weeklyNumbers: (sent: number, open: number, interviewing: number, offers: number, rejected: number) => string;
  weeklyNoActivity: string;
  weeklyDueHeader: string;
  weeklyStaleHeader: string;
  weeklyUnavailable: string;

  // Mobile app notifications
  appTitle: Record<'briefing' | 'reminder' | 'weekly' | 'job_email' | 'system', string>;
  jobEmailPushTitle: (who: string, kind: string) => string;
  jobEmailPushBody: (subject: string, suggested: string | null) => string;

  // Briefing, weather, calendar
  briefingInstruction: string;
  goodMorning: (title: string, date: string) => string;
  weatherLine: (place: string, description: string, min: number, max: number, rain: number, rainyHours: string[]) => string;
  weatherUnavailable: string;
  noEventsToday: string;
  eventsHeader: string;
  calendarNotConnected: string;
  calendarNotConfigured: string;
  calendarUnavailable: string;
  emailsLine: (count: number, senders: string[]) => string;
  noUnreadEmail: string;
  remindersTodayHeader: string;
  followUpsHeader: string;
  allDay: string;
  weatherCodes: Record<number, string>;
  weatherUnknown: string;

  // Voice and the Google callback page
  speechLink: string;
  speechRestInText: string;
  oauthSuccessTitle: string;
  oauthSuccessBody: string;
  oauthFailTitle: string;
}

const en: Messages = {
  dateLocale: 'en-GB',
  languageRule: 'Language: always reply in English, even when the user writes in Indonesian or another language.',

  confirmQuestion: (what, title) => `${what}. Shall I go ahead, ${title}? Reply "yes" or "no".`,
  cancelled: (title) => `Very well, ${title}. Cancelled.`,
  actionGone: "Sorry, that action can't be run any more.",
  actionFailed: (reason) => `That didn't work: ${reason}`,
  done: (title) => `Done, ${title}.`,
  forgotten: (title) => `Forgotten, ${title}.`,
  factNotFound: (id) => `I couldn't find memory #${id}.`,
  forgetDescribe: (id, content) => (content ? `Forget memory #${id}: "${content}"` : `Forget memory #${id}`),
  cancelReminderDescribe: (id, text, when) => `Cancel reminder #${id} "${text}" (${when})`,
  deleteNoteDescribe: (id, content) => `Delete note #${id}: "${content.length > 80 ? `${content.slice(0, 80)}…` : content}"`,
  deleteJobDescribe: (id, company, role) => `Delete application #${id}: ${role} at ${company}`,
  itemNotFound: (id) => `I couldn't find #${id}; it may already be gone.`,
  tooManySteps: "Sorry, that's too much to finish in one go. Could you break it into smaller steps?",
  voiceNotePrompt: 'This is a voice message from the user. Listen to it and respond to what they said.',
  voicePlaceholder: '[voice message]',
  llmError: {
    quota: "Gemini's free quota is used up for now. Try again in a little while.",
    busy: 'The Gemini servers are very busy right now. Try again in a minute or two.',
    key: 'Google rejected GEMINI_API_KEY. Check the .env file.',
    model: 'Gemini model not found. Check GEMINI_MODEL in .env.',
    unknown: "I can't reach my brain at the moment. Try again shortly.",
  },

  setup: (id) =>
    `Hello! I'm not set up yet.\n\nYour Telegram user ID: ${id}\n\nPut TELEGRAM_ALLOWED_USER_IDS=${id} in the .env file, then restart Friday.`,
  help: (name, title) =>
    `Hello ${title}, I'm ${name}.\n\n` +
    'Chat with me or send a voice message (I answer by voice). I can check the weather, your calendar and Gmail, search the web, ' +
    'set reminders ("remind me at 3pm to call the bank"), keep notes, and track your job applications. ' +
    'Every morning I send you a briefing.\n\n' +
    '/morning — morning briefing now\n/reminders — upcoming reminders\n/notes — latest notes\n/jobs — open job applications\n/weekly — weekly job-hunt report\n' +
    '/voice auto|always|off — how I reply\n/google — connect Google Calendar and Gmail\n' +
    '/memory — what I remember about you\n/name, /callme — change my name and how I address you\n/reset — start a fresh conversation',
  renameExample: 'Example: /name Friday',
  renamed: (name) => `Very well. From now on my name is ${name}.`,
  titleExample: 'Example: /callme Pin',
  titleSet: (title) => `Understood, ${title}.`,
  replyModeLabel: {
    auto: 'automatic (voice messages get voice replies, text gets text)',
    voice: 'always voice',
    text: 'always text',
  },
  replyModeNow: (label) => `Current setting: ${label}.\n\nChange it with /voice auto, /voice always, or /voice off.`,
  replyModeUsage: 'Options: /voice auto, /voice always, or /voice off.',
  replyModeSet: (label) => `Done. I'll reply: ${label}.`,
  voiceUnavailable: "Voice isn't available on this server.",
  memoryList: (lines) => `What I remember:\n${lines}\n\nJust say "forget #number" to remove one.`,
  memoryEmpty: 'I don\'t remember anything yet. Just say "remember that ...".',
  resetDone: 'Fresh conversation started. What I remember about you is still saved.',
  briefingUnavailable: "The morning briefing isn't set up.",
  voiceTooLong: 'That voice message is too long. The limit is about 15 MB.',
  googleNotConfigured:
    "Google isn't set up. Fill in GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and FRIDAY_SECRET in .env (see the README), then restart.",
  googleAlreadyConnected: 'Google is already connected (read-only). Send /google_disconnect to disconnect it.',
  googleLoginLink: (url) =>
    'Open this link, choose your Google account, and allow read access (tick every box: Calendar and Gmail):\n\n' +
    `${url}\n\n` +
    "If you open it on the computer Friday runs on, it finishes by itself. If you open it on your phone, the last page won't load: " +
    'copy the full address from the address bar (it starts with http://127.0.0.1) and send it here.\n\n' +
    'Google will warn that the app is unverified, because it is your own private app: choose Advanced, then continue.',
  googleDisconnected: 'Google is disconnected and its access revoked.',
  googleConnectedChat: 'Google is connected. Try "what\'s on my calendar today?", "any important email?" or send /morning.',
  googleConnectedNotice: 'Google is connected. Try sending /morning.',
  googleConnectFailed: (reason) => `Couldn't connect Google: ${reason}`,
  googleError: {
    denied: 'Google declined the request.',
    expired_link: 'That login link is unknown or has expired. Send /google for a new one.',
    no_refresh_token: "Google didn't send a refresh token. Try /google again.",
    not_connected: "Google isn't connected yet. Send /google to connect it.",
    revoked: 'Google access is no longer valid. Send /google to reconnect.',
    no_gmail_scope: "Gmail access wasn't granted. Send /google_disconnect, then /google, and tick the Gmail box.",
  },
  commandMenu: {
    help: 'What I can do',
    morning: 'Morning briefing now (weather + schedule)',
    voice: 'How I reply: auto / always / off',
    google: 'Connect Google Calendar and Gmail',
    reminders: 'Upcoming reminders',
    notes: 'Latest notes',
    jobs: 'Open job applications',
    weekly: 'Weekly job-hunt report now',
    memory: 'What I remember about you',
    name: 'Rename the assistant, e.g. /name Friday',
    callme: 'How I address you, e.g. /callme Pin',
    reset: 'Start a fresh conversation (memories stay)',
  },

  reminderMessage: (text, late) => `⏰ Reminder: ${text}${late ? '\n(Sent late: I was offline at the time.)' : ''}`,
  repeatLabel: { none: 'once', daily: 'every day', weekdays: 'every weekday', weekly: 'every week' },
  remindersList: (lines) => `Upcoming reminders:\n${lines}\n\nSay "cancel reminder #number" to remove one.`,
  remindersEmpty: 'No reminders set. Try "remind me tomorrow at 8 to send the report".',
  notesList: (lines) => `Latest notes:\n${lines}\n\nAsk me to search them, e.g. "find my note about the visa".`,
  notesEmpty: 'No notes yet. Say "note: ..." and I\'ll keep it.',
  jobsList: (lines) => `Open applications:\n${lines}`,
  jobsEmpty: 'No open applications tracked. Tell me "I applied to HENNGE for the GIP internship" and I\'ll start tracking.',
  jobStatusLabel: {
    wishlist: 'wishlist', applied: 'applied', screening: 'screening', interviewing: 'interviewing',
    offer: 'offer', rejected: 'rejected', ghosted: 'no reply', withdrawn: 'withdrawn',
  },
  jobEmailKindLabel: { rejection: 'rejection', interview: 'interview invite', assessment: 'test / assessment', offer: 'offer', received: 'application received' },
  jobEmailsHeader: 'Job emails:',
  createEventDescribe: (title, when, extras) => `Add "${title}" to your Google Calendar: ${when}${extras.length ? ` (${extras.join('; ')})` : ''}`,
  eventCreated: (title, when, link, meetLink) =>
    `Added "${title}" to your calendar: ${when}.${meetLink ? `\nGoogle Meet: ${meetLink}` : ''}${link ? `\n${link}` : ''}`,
  calendarWriteNeeded: 'I can only read your calendar so far. Send /google_disconnect, then /google again and allow "create events".',
  weeklyInstruction:
    'Write my weekly job-hunt report from the JSON data below, in a warm, encouraging coach voice. Start with the week and the key ' +
    'numbers (applications sent this week, open, interviewing, offers, rejections). Then list follow-ups due in the coming week and ' +
    'applications with no news for a long time (suggest following up or marking them as no reply). End with one concrete, realistic ' +
    'goal for next week. Do not invent anything beyond the data. At most 14 lines, plain text.',
  weeklyTitle: (title, from, to) => `Weekly job-hunt report, ${title} (${from} – ${to})`,
  weeklyNumbers: (sent, open, interviewing, offers, rejected) =>
    `This week: ${sent} sent. Open now: ${open} (${interviewing} interviewing, ${offers} offers). Rejections this week: ${rejected}.`,
  weeklyNoActivity: 'No applications sent this week. One or two good ones next week will keep the momentum going.',
  weeklyDueHeader: 'Follow-ups due this coming week:',
  weeklyStaleHeader: 'No news for 3+ weeks:',
  weeklyUnavailable: "I couldn't read the job tracker just now.",
  appTitle: { briefing: 'Good morning', reminder: 'Reminder', weekly: 'Weekly job-hunt report', job_email: 'Job email', system: 'Friday' },
  jobEmailPushTitle: (who, kind) => `${who}: ${kind}`,
  jobEmailPushBody: (subject, suggested) => (suggested ? `${subject}\nTap to mark it as ${suggested}.` : subject),

  briefingInstruction:
    'Write my morning briefing from the JSON data below. Say good morning, give the weather (conditions, temperature, chance ' +
    'and hours of rain, plus a short tip such as taking an umbrella if needed), then list today\'s events with their times. If there ' +
    'are no events, say so. If the calendar is not connected, suggest sending /google. If there are unread emails, give the count and ' +
    'the senders of the most notable ones in one line. Then list today\'s reminders and any job-application follow-ups that are due. ' +
    'If job_emails has items, list each in one line (company, what kind of email) and, when it has a suggested_status, ask whether to ' +
    'update the tracker (e.g. "Mark Nordwave as rejected?"). ' +
    'Skip a section that has nothing in it, except the weather and the calendar. Do not invent anything beyond the data. ' +
    'At most 12 lines, plain text.',
  goodMorning: (title, date) => `Good morning, ${title}. ${date}.`,
  weatherLine: (place, description, min, max, rain, rainyHours) =>
    `Weather in ${place}: ${description}, ${min}–${max}°C, ${rain}% chance of rain${rainyHours.length ? `, likely ${rainyHours.join(' and ')}` : ''}.`,
  weatherUnavailable: "Weather data isn't available right now.",
  noEventsToday: 'Nothing on your Google Calendar today.',
  eventsHeader: 'Today:',
  calendarNotConnected: 'Google Calendar is not connected yet. Send /google to connect it.',
  calendarNotConfigured: "Google Calendar isn't set up in .env, so I can't see your schedule yet.",
  calendarUnavailable: "Google Calendar couldn't be opened right now.",
  emailsLine: (count, senders) => `Unread email: ${count}${senders.length ? ` (from ${senders.join(', ')})` : ''}.`,
  noUnreadEmail: 'No unread email in your inbox from the last day.',
  remindersTodayHeader: 'Reminders today:',
  followUpsHeader: 'Job follow-ups due:',
  allDay: 'All day',
  weatherCodes: {
    0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'foggy', 48: 'foggy',
    51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
    61: 'light rain', 63: 'moderate rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain',
    71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
    80: 'light showers', 81: 'showers', 82: 'heavy showers', 85: 'snow showers', 86: 'heavy snow showers',
    95: 'thunderstorms', 96: 'thunderstorms with hail', 99: 'thunderstorms with hail',
  },
  weatherUnknown: 'unknown conditions',

  speechLink: 'the link in the text message',
  speechRestInText: 'The rest is in the text message.',
  oauthSuccessTitle: 'Google connected',
  oauthSuccessBody: 'You can close this tab and go back to Telegram.',
  oauthFailTitle: "Couldn't connect",
};

const id: Messages = {
  dateLocale: 'id-ID',
  languageRule: 'Language: reply in the language the user writes in (usually Indonesian, sometimes English).',

  confirmQuestion: (what, title) => `${what}. Lanjutkan, ${title}? Balas "ya" atau "tidak".`,
  cancelled: (title) => `Baik, ${title}. Dibatalkan.`,
  actionGone: 'Maaf, aksi itu sudah tidak bisa dijalankan.',
  actionFailed: (reason) => `Gagal menjalankannya: ${reason}`,
  done: (title) => `Selesai, ${title}.`,
  forgotten: (title) => `Sudah saya lupakan, ${title}.`,
  factNotFound: (id) => `Ingatan #${id} tidak ditemukan.`,
  forgetDescribe: (id, content) => (content ? `Hapus ingatan #${id}: "${content}"` : `Hapus ingatan #${id}`),
  cancelReminderDescribe: (id, text, when) => `Batalkan pengingat #${id} "${text}" (${when})`,
  deleteNoteDescribe: (id, content) => `Hapus catatan #${id}: "${content.length > 80 ? `${content.slice(0, 80)}…` : content}"`,
  deleteJobDescribe: (id, company, role) => `Hapus lamaran #${id}: ${role} di ${company}`,
  itemNotFound: (id) => `#${id} tidak ditemukan; mungkin sudah tidak ada.`,
  tooManySteps: 'Maaf, permintaan ini terlalu panjang untuk saya selesaikan sekaligus. Bisa dipecah jadi beberapa langkah?',
  voiceNotePrompt: 'Ini pesan suara dari user. Dengarkan, lalu tanggapi isinya.',
  voicePlaceholder: '[pesan suara]',
  llmError: {
    quota: 'Kuota gratis Gemini sedang habis. Coba lagi sebentar lagi.',
    busy: 'Server Gemini sedang sangat sibuk. Coba lagi dalam satu-dua menit.',
    key: 'GEMINI_API_KEY ditolak Google. Cek file .env.',
    model: 'Model Gemini tidak ditemukan. Cek GEMINI_MODEL di .env.',
    unknown: 'Otak saya sedang tidak bisa dihubungi. Coba lagi sebentar.',
  },

  setup: (id) =>
    `Halo! Saya belum dikonfigurasi.\n\nTelegram user ID kamu: ${id}\n\nIsi TELEGRAM_ALLOWED_USER_IDS=${id} di file .env, lalu restart Friday.`,
  help: (name, title) =>
    `Halo ${title}, saya ${name}.\n\n` +
    'Ajak saya ngobrol atau kirim voice note (saya balas dengan suara). Saya bisa cek cuaca, kalender dan Gmail, cari di web, ' +
    'pasang pengingat ("ingatkan jam 3 sore telepon bank"), menyimpan catatan, dan melacak lamaran kerjamu. ' +
    'Setiap pagi saya kirim ringkasan.\n\n' +
    '/pagi — ringkasan pagi sekarang\n/pengingat — pengingat berikutnya\n/catatan — catatan terbaru\n/lamaran — lamaran yang masih berjalan\n/mingguan — laporan mingguan lamaran\n' +
    '/suara otomatis|selalu|mati — cara saya membalas\n/google — hubungkan Google Calendar dan Gmail\n' +
    '/ingatan — lihat yang saya ingat\n/nama, /panggil — ganti nama dan sapaan\n/lupa — mulai percakapan baru',
  renameExample: 'Contoh: /nama Friday',
  renamed: (name) => `Baik. Mulai sekarang nama saya ${name}.`,
  titleExample: 'Contoh: /panggil Pin',
  titleSet: (title) => `Siap, ${title}.`,
  replyModeLabel: {
    auto: 'otomatis (voice note dibalas voice note, teks dibalas teks)',
    voice: 'selalu suara',
    text: 'selalu teks',
  },
  replyModeNow: (label) => `Sekarang: ${label}.\n\nUbah dengan /suara otomatis, /suara selalu, atau /suara mati.`,
  replyModeUsage: 'Pilihannya: /suara otomatis, /suara selalu, atau /suara mati.',
  replyModeSet: (label) => `Siap. Cara saya membalas: ${label}.`,
  voiceUnavailable: 'Suara belum aktif di server ini.',
  memoryList: (lines) => `Yang saya ingat:\n${lines}\n\nMinta saja "lupakan #nomor" untuk menghapus.`,
  memoryEmpty: 'Belum ada yang saya ingat. Bilang saja "ingat bahwa ...".',
  resetDone: 'Percakapan dimulai dari awal. Hal yang saya ingat tentangmu tetap tersimpan.',
  briefingUnavailable: 'Ringkasan pagi belum aktif.',
  voiceTooLong: 'Voice note-nya terlalu panjang. Maksimal sekitar 15 MB.',
  googleNotConfigured:
    'Google belum diatur. Isi GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET dan FRIDAY_SECRET di .env (lihat README), lalu restart.',
  googleAlreadyConnected: 'Google sudah terhubung (akses baca saja). Kirim /google_putus untuk memutus.',
  googleLoginLink: (url) =>
    'Buka tautan ini, pilih akun Google-mu, lalu izinkan akses baca (centang semua: Calendar dan Gmail):\n\n' +
    `${url}\n\n` +
    'Kalau dibuka di laptop tempat Friday berjalan, selesai otomatis. Kalau dibuka di HP, halaman terakhir akan gagal dimuat: ' +
    'salin alamat lengkap dari address bar (diawali http://127.0.0.1) dan kirim ke sini.\n\n' +
    'Google akan menampilkan peringatan "aplikasi belum diverifikasi" karena ini aplikasi pribadimu: pilih Advanced lalu lanjutkan.',
  googleDisconnected: 'Google sudah diputus dan aksesnya dicabut.',
  googleConnectedChat: 'Google terhubung. Coba tanya "jadwalku hari ini apa?", "ada email penting?" atau kirim /pagi.',
  googleConnectedNotice: 'Google terhubung. Coba kirim /pagi.',
  googleConnectFailed: (reason) => `Gagal menghubungkan Google: ${reason}`,
  googleError: {
    denied: 'Google menolak permintaannya.',
    expired_link: 'Tautan login tidak dikenal atau sudah kedaluwarsa. Kirim /google untuk tautan baru.',
    no_refresh_token: 'Google tidak mengirim refresh token. Coba /google lagi.',
    not_connected: 'Google belum terhubung. Kirim /google untuk menghubungkan.',
    revoked: 'Akses Google sudah tidak berlaku. Kirim /google untuk menghubungkan ulang.',
    no_gmail_scope: 'Akses Gmail belum diizinkan. Kirim /google_putus, lalu /google, dan centang kotak Gmail.',
  },
  commandMenu: {
    help: 'Apa yang bisa saya lakukan',
    morning: 'Ringkasan pagi sekarang (cuaca + jadwal)',
    voice: 'Cara saya membalas: otomatis / selalu / mati',
    google: 'Hubungkan Google Calendar dan Gmail',
    reminders: 'Pengingat berikutnya',
    notes: 'Catatan terbaru',
    jobs: 'Lamaran kerja yang masih berjalan',
    weekly: 'Laporan mingguan lamaran kerja',
    memory: 'Lihat hal yang saya ingat tentangmu',
    name: 'Ganti nama asisten, contoh: /nama Friday',
    callme: 'Ganti sapaan untukmu, contoh: /panggil Pin',
    reset: 'Mulai percakapan baru (ingatan tetap)',
  },

  reminderMessage: (text, late) => `⏰ Pengingat: ${text}${late ? '\n(Terlambat terkirim: saya sedang offline saat itu.)' : ''}`,
  repeatLabel: { none: 'sekali', daily: 'setiap hari', weekdays: 'setiap hari kerja', weekly: 'setiap minggu' },
  remindersList: (lines) => `Pengingat berikutnya:\n${lines}\n\nBilang "batalkan pengingat #nomor" untuk menghapus.`,
  remindersEmpty: 'Belum ada pengingat. Coba "ingatkan besok jam 8 kirim laporan".',
  notesList: (lines) => `Catatan terbaru:\n${lines}\n\nMinta saya mencarinya, misalnya "cari catatan soal visa".`,
  notesEmpty: 'Belum ada catatan. Bilang "catat: ..." dan akan saya simpan.',
  jobsList: (lines) => `Lamaran yang masih berjalan:\n${lines}`,
  jobsEmpty: 'Belum ada lamaran yang dilacak. Bilang "aku melamar ke HENNGE untuk GIP" dan saya mulai catat.',
  jobStatusLabel: {
    wishlist: 'incaran', applied: 'sudah melamar', screening: 'seleksi awal', interviewing: 'wawancara',
    offer: 'tawaran', rejected: 'ditolak', ghosted: 'tanpa kabar', withdrawn: 'mundur',
  },
  jobEmailKindLabel: { rejection: 'penolakan', interview: 'undangan wawancara', assessment: 'tes / asesmen', offer: 'tawaran kerja', received: 'lamaran diterima' },
  jobEmailsHeader: 'Email lamaran:',
  createEventDescribe: (title, when, extras) => `Tambahkan "${title}" ke Google Calendar: ${when}${extras.length ? ` (${extras.join('; ')})` : ''}`,
  eventCreated: (title, when, link, meetLink) =>
    `"${title}" sudah masuk kalender: ${when}.${meetLink ? `\nGoogle Meet: ${meetLink}` : ''}${link ? `\n${link}` : ''}`,
  calendarWriteNeeded: 'Sejauh ini saya hanya bisa membaca kalender. Kirim /google_putus, lalu /google lagi dan izinkan "membuat acara".',
  weeklyInstruction:
    'Tulis laporan mingguan pencarian kerja saya dari data JSON di bawah, dengan nada pelatih yang hangat dan menyemangati. Mulai dengan ' +
    'minggunya dan angka utama (lamaran terkirim minggu ini, yang masih berjalan, wawancara, tawaran, penolakan). Lalu daftar tindak ' +
    'lanjut yang jatuh tempo minggu depan dan lamaran yang lama tanpa kabar (sarankan follow-up atau tandai tanpa kabar). Tutup dengan ' +
    'satu target konkret dan realistis untuk minggu depan. Jangan mengarang di luar data. Maksimal 14 baris, teks biasa.',
  weeklyTitle: (title, from, to) => `Laporan mingguan lamaran kerja, ${title} (${from} – ${to})`,
  weeklyNumbers: (sent, open, interviewing, offers, rejected) =>
    `Minggu ini: ${sent} lamaran terkirim. Masih berjalan: ${open} (${interviewing} wawancara, ${offers} tawaran). Ditolak minggu ini: ${rejected}.`,
  weeklyNoActivity: 'Belum ada lamaran terkirim minggu ini. Satu atau dua lamaran bagus minggu depan sudah cukup menjaga momentum.',
  weeklyDueHeader: 'Tindak lanjut minggu depan:',
  weeklyStaleHeader: 'Tanpa kabar 3 minggu lebih:',
  weeklyUnavailable: 'Saya belum bisa membaca daftar lamaran sekarang.',
  appTitle: { briefing: 'Selamat pagi', reminder: 'Pengingat', weekly: 'Laporan mingguan lamaran', job_email: 'Email lamaran', system: 'Friday' },
  jobEmailPushTitle: (who, kind) => `${who}: ${kind}`,
  jobEmailPushBody: (subject, suggested) => (suggested ? `${subject}\nKetuk untuk menandai sebagai ${suggested}.` : subject),

  briefingInstruction:
    'Tulis ringkasan pagi untuk saya dari data JSON di bawah. Sapa dengan selamat pagi, sebut cuaca (kondisi, suhu, peluang ' +
    'dan jam hujan, saran singkat seperti bawa payung kalau perlu), lalu daftar jadwal hari ini dengan jamnya. Kalau tidak ada ' +
    'jadwal, katakan begitu. Kalau kalender belum terhubung, sarankan kirim /google. Kalau ada email belum dibaca, sebut jumlahnya ' +
    'dan pengirim yang paling penting dalam satu baris. Lalu daftar pengingat hari ini dan tindak lanjut lamaran kerja yang jatuh tempo. ' +
    'Kalau job_emails berisi, sebut masing-masing dalam satu baris (perusahaan, jenis email) dan, kalau ada suggested_status, tanyakan ' +
    'apakah status lamaran perlu diperbarui (misalnya "Tandai Nordwave sebagai ditolak?"). ' +
    'Lewati bagian yang kosong, kecuali cuaca dan kalender. Jangan mengarang apa pun di luar data. Maksimal 12 baris, teks biasa.',
  goodMorning: (title, date) => `Selamat pagi, ${title}. ${date}.`,
  weatherLine: (place, description, min, max, rain, rainyHours) =>
    `Cuaca ${place}: ${description}, ${min}–${max}°C, peluang hujan ${rain}%${rainyHours.length ? `, kemungkinan hujan ${rainyHours.join(' dan ')}` : ''}.`,
  weatherUnavailable: 'Data cuaca sedang tidak tersedia.',
  noEventsToday: 'Tidak ada jadwal di Google Calendar hari ini.',
  eventsHeader: 'Jadwal hari ini:',
  calendarNotConnected: 'Google Calendar belum terhubung. Kirim /google untuk menghubungkan.',
  calendarNotConfigured: 'Google Calendar belum diatur di .env, jadi jadwal belum bisa saya lihat.',
  calendarUnavailable: 'Google Calendar sedang tidak bisa dibuka.',
  emailsLine: (count, senders) => `Email belum dibaca: ${count}${senders.length ? ` (dari ${senders.join(', ')})` : ''}.`,
  noUnreadEmail: 'Tidak ada email belum dibaca di inbox sejak kemarin.',
  remindersTodayHeader: 'Pengingat hari ini:',
  followUpsHeader: 'Tindak lanjut lamaran:',
  allDay: 'Seharian',
  weatherCodes: {
    0: 'cerah', 1: 'cerah berawan', 2: 'berawan sebagian', 3: 'mendung', 45: 'berkabut', 48: 'berkabut',
    51: 'gerimis ringan', 53: 'gerimis', 55: 'gerimis lebat', 56: 'gerimis beku', 57: 'gerimis beku',
    61: 'hujan ringan', 63: 'hujan sedang', 65: 'hujan lebat', 66: 'hujan beku', 67: 'hujan beku',
    71: 'salju ringan', 73: 'salju', 75: 'salju lebat', 77: 'butiran salju',
    80: 'hujan lokal ringan', 81: 'hujan lokal', 82: 'hujan lokal lebat', 85: 'hujan salju', 86: 'hujan salju lebat',
    95: 'badai petir', 96: 'badai petir dengan hujan es', 99: 'badai petir dengan hujan es',
  },
  weatherUnknown: 'cuaca tidak diketahui',

  speechLink: 'tautannya ada di pesan teks',
  speechRestInText: 'Selebihnya ada di pesan teks.',
  oauthSuccessTitle: 'Google terhubung',
  oauthSuccessBody: 'Kamu boleh menutup tab ini dan kembali ke Telegram.',
  oauthFailTitle: 'Gagal menghubungkan',
};

export const MESSAGES: Record<Lang, Messages> = { en, id };

export function messagesFor(lang: Lang = 'en'): Messages {
  return MESSAGES[lang];
}
