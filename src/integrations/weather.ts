import { Lang, messagesFor } from '../i18n/messages';

export interface DayForecast {
  place: string;
  date: string; // YYYY-MM-DD, local
  description: string;
  tempMin: number;
  tempMax: number;
  rainChance: number; // highest hourly %, 0-100
  /** Local time ranges with a ≥50% chance of rain, e.g. ["13:00–16:00"]. */
  rainyHours: string[];
}

export interface WeatherProvider {
  forecast(dayOffset: 0 | 1): Promise<DayForecast>;
}

export const WEATHER_PROVIDER = Symbol('WEATHER_PROVIDER');

export function describeWeatherCode(code: number, lang: Lang = 'en'): string {
  const m = messagesFor(lang);
  return m.weatherCodes[code] ?? m.weatherUnknown;
}

/** Merges consecutive rainy hours between 06:00 and 22:00 into ranges like "13:00–16:00" ("13.00–16.00" in Indonesian). */
export function rainyRanges(hours: Array<{ hour: number; chance: number }>, threshold = 50, lang: Lang = 'en'): string[] {
  const rainy = hours.filter((h) => h.hour >= 6 && h.hour <= 22 && h.chance >= threshold).map((h) => h.hour);
  const ranges: string[] = [];
  let start: number | null = null;
  let prev = -2;
  const fmt = (h: number) => `${String(h).padStart(2, '0')}${lang === 'id' ? '.' : ':'}00`;
  for (const h of [...rainy, Infinity]) {
    if (h !== prev + 1) {
      if (start !== null) ranges.push(`${fmt(start)}–${fmt(prev + 1)}`);
      start = h;
    }
    prev = h;
  }
  return ranges;
}

interface OpenMeteoResponse {
  daily: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max: Array<number | null>;
  };
  hourly: { time: string[]; precipitation_probability: Array<number | null> };
}

/** Open-Meteo: free, no API key. */
export class OpenMeteoWeather implements WeatherProvider {
  constructor(
    private readonly place: string,
    private readonly lat: number,
    private readonly lon: number,
    private readonly timezone: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly lang: Lang = 'en',
  ) {}

  async forecast(dayOffset: 0 | 1): Promise<DayForecast> {
    const params = new URLSearchParams({
      latitude: String(this.lat),
      longitude: String(this.lon),
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      hourly: 'precipitation_probability',
      timezone: this.timezone,
      forecast_days: '2',
    });
    const res = await this.fetchImpl(`https://api.open-meteo.com/v1/forecast?${params}`);
    if (!res.ok) throw new Error(`Open-Meteo error ${res.status}`);
    const body = (await res.json()) as OpenMeteoResponse;
    const date = body.daily.time[dayOffset];
    const hours = body.hourly.time
      .map((t, i) => ({ t, chance: body.hourly.precipitation_probability[i] ?? 0 }))
      .filter((h) => h.t.startsWith(date))
      .map((h) => ({ hour: Number(h.t.slice(11, 13)), chance: h.chance }));
    return {
      place: this.place,
      date,
      description: describeWeatherCode(body.daily.weather_code[dayOffset], this.lang),
      tempMin: Math.round(body.daily.temperature_2m_min[dayOffset]),
      tempMax: Math.round(body.daily.temperature_2m_max[dayOffset]),
      rainChance: body.daily.precipitation_probability_max[dayOffset] ?? Math.max(0, ...hours.map((h) => h.chance)),
      rainyHours: rainyRanges(hours, 50, this.lang),
    };
  }
}
