import { spawn } from 'node:child_process';

/** ffmpeg input flags for what Gemini returns: a WAV file, or headerless 16-bit PCM ("audio/L16;rate=24000"). */
export function ffmpegInputArgs(audio: Buffer, mimeType: string): string[] {
  const isWav = audio.subarray(0, 4).toString('ascii') === 'RIFF' || /wav/i.test(mimeType);
  if (isWav) return ['-f', 'wav'];
  const rate = /rate=(\d+)/i.exec(mimeType)?.[1] ?? '24000';
  return ['-f', 's16le', '-ar', rate, '-ac', '1'];
}

/** Converts speech audio to OGG/Opus, the only format Telegram shows as a voice note. */
export function toOggOpus(audio: Buffer, mimeType: string, ffmpegPath = 'ffmpeg'): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', ...ffmpegInputArgs(audio, mimeType), '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', 'pipe:1'];
    const proc = spawn(ffmpegPath, args);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    proc.stdout.on('data', (d: Buffer) => out.push(d));
    proc.stderr.on('data', (d: Buffer) => err.push(d));
    proc.on('error', (e) => reject(new Error(`ffmpeg could not start: ${e.message}`)));
    proc.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg failed (${code}): ${Buffer.concat(err).toString().trim()}`)),
    );
    proc.stdin.on('error', () => {}); // ffmpeg may close stdin early on bad input; 'close' reports it
    proc.stdin.end(audio);
  });
}

/** Wraps Gemini's headerless 16-bit PCM ("audio/L16;rate=24000") in a WAV header, so phones can play it directly. */
export function toWav(audio: Buffer, mimeType: string): Buffer {
  if (audio.subarray(0, 4).toString('ascii') === 'RIFF') return audio;
  const rate = Number(/rate=(\d+)/i.exec(mimeType)?.[1] ?? 24000);
  const channels = 1;
  const bits = 16;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + audio.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE((rate * channels * bits) / 8, 28);
  header.writeUInt16LE((channels * bits) / 8, 32);
  header.writeUInt16LE(bits, 34);
  header.write('data', 36);
  header.writeUInt32LE(audio.length, 40);
  return Buffer.concat([header, audio]);
}
