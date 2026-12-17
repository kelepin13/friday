# Friday – Privacy Policy

_Last updated: 17 December 2026_

Friday is a personal, self-hosted assistant. Each copy is run by one person for themselves, on their own computer or server. There is no central Friday service, and the author does not receive any of your data.

## What Friday accesses

When you connect your Google account with `/google`, Friday asks for:

- **Google Calendar** – to read today's and tomorrow's events, and to create events **only after you confirm each one** in Telegram.
- **Gmail (read-only)** – to count unread email, search and summarise messages you ask about, and spot emails about your job applications. Friday cannot send, delete or change email.

## How the data is used

- Calendar and email content is used only to answer your own requests and to write your morning briefing and weekly report.
- To write answers, the relevant text is sent to Google's Gemini API, under the API key of the person running Friday.
- Nothing is sold, shared with third parties, or used for advertising.

## Storage

- Conversation history, saved facts, notes, reminders and job applications are stored in the PostgreSQL database of the person running Friday.
- The Google refresh token is stored encrypted (AES-256-GCM). Email and calendar contents are not stored, except text that appears in your own chat history.

## Your control

- `/google_disconnect` revokes Friday's access to your Google account. You can also remove access at <https://myaccount.google.com/permissions>.
- `/reset` clears the conversation history; deleting the database removes everything.

## Google API Services

Friday's use of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## Contact

Kelvin Harianto – kelvinharianto@gmail.com
