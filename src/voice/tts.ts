import { GoogleGenAI } from '@google/genai';

export interface SpeechAudio {
  data: Buffer;
  mimeType: string;
}

export interface TextToSpeech {
  synthesize(text: string): Promise<SpeechAudio>;
}

export const TEXT_TO_SPEECH = Symbol('TEXT_TO_SPEECH');

/** Gemini TTS: same API key as the chat model, speaks Indonesian and English. */
export class GeminiTts implements TextToSpeech {
  private readonly ai: GoogleGenAI;

  constructor(
    apiKey: string,
    private readonly model: string,
    private readonly voice: string,
  ) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async synthesize(text: string): Promise<SpeechAudio> {
    const response = await this.ai.models.generateContent({
      model: this.model,
      contents: [{ role: 'user', parts: [{ text }] }],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voice } } },
      },
    });
    const audio = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
    if (!audio?.data) throw new Error('Gemini TTS returned no audio');
    return { data: Buffer.from(audio.data, 'base64'), mimeType: audio.mimeType ?? 'audio/L16;rate=24000' };
  }
}
