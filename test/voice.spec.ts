import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegInputArgs, toOggOpus } from '../src/voice/audio';
import { textForSpeech } from '../src/voice/speech-text';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const maybe = hasFfmpeg ? it : it.skip;

/** One second of a 440 Hz tone as 16-bit mono PCM. */
function tone(rate = 24000): Buffer {
  const buf = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), i * 2);
  return buf;
}

function wav(pcm: Buffer, rate = 24000): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

function probe(ogg: Buffer): string {
  const file = join(mkdtempSync(join(tmpdir(), 'friday-')), 'out.ogg');
  writeFileSync(file, ogg);
  return execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels', '-of', 'csv=p=0', file]).toString().trim();
}

describe('audio conversion', () => {
  it('reads raw PCM sample rate from the MIME type, and detects WAV', () => {
    expect(ffmpegInputArgs(tone(), 'audio/L16;codec=pcm;rate=16000')).toEqual(['-f', 's16le', '-ar', '16000', '-ac', '1']);
    expect(ffmpegInputArgs(wav(tone()), 'application/octet-stream')).toEqual(['-f', 'wav']);
  });

  maybe('turns raw PCM into a Telegram voice note (OGG/Opus)', async () => {
    const ogg = await toOggOpus(tone(), 'audio/L16;codec=pcm;rate=24000');
    expect(ogg.subarray(0, 4).toString('ascii')).toBe('OggS');
    expect(probe(ogg)).toBe('opus,1');
  });

  maybe('turns WAV into OGG/Opus', async () => {
    const ogg = await toOggOpus(wav(tone()), 'audio/wav');
    expect(probe(ogg)).toBe('opus,1');
  });

  maybe('reports ffmpeg errors instead of hanging', async () => {
    await expect(toOggOpus(Buffer.from('not audio at all'), 'audio/wav')).rejects.toThrow(/ffmpeg failed/);
  });
});

describe('textForSpeech', () => {
  it('drops links, markdown symbols and list dashes', () => {
    expect(textForSpeech('**Weather** today:\n- clear\n- 33°C\nSee https://example.com')).toBe(
      'Weather today:\nclear\n33°C\nSee the link in the text message',
    );
    expect(textForSpeech('Lihat https://example.com', 'id')).toBe('Lihat tautannya ada di pesan teks');
  });
  it('shortens long replies at a sentence and points to the text', () => {
    const long = 'Short sentence. '.repeat(120);
    const spoken = textForSpeech(long);
    expect(spoken.length).toBeLessThan(1300);
    expect(spoken).toMatch(/\. The rest is in the text message\.$/);
  });
});
