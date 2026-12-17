import { describeWeatherCode, OpenMeteoWeather, rainyRanges } from '../src/integrations/weather';

describe('rainyRanges', () => {
  it('merges consecutive rainy hours and ignores the night', () => {
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, chance: [2, 3, 13, 14, 15, 19].includes(hour) ? 70 : 10 }));
    expect(rainyRanges(hours)).toEqual(['13:00–16:00', '19:00–20:00']);
    expect(rainyRanges(hours, 50, 'id')).toEqual(['13.00–16.00', '19.00–20.00']);
  });
  it('is empty on a dry day', () => {
    expect(rainyRanges([{ hour: 10, chance: 20 }])).toEqual([]);
  });
});

describe('describeWeatherCode', () => {
  it('describes conditions in English by default, Indonesian when asked', () => {
    expect(describeWeatherCode(0)).toBe('clear');
    expect(describeWeatherCode(95)).toBe('thunderstorms');
    expect(describeWeatherCode(1234)).toBe('unknown conditions');
    expect(describeWeatherCode(0, 'id')).toBe('cerah');
    expect(describeWeatherCode(95, 'id')).toBe('badai petir');
  });
});

describe('OpenMeteoWeather', () => {
  it('requests the configured place and maps today or tomorrow', async () => {
    const hourlyTimes = ['2026-11-04', '2026-11-05'].flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
    const body = {
      daily: { time: ['2026-11-04', '2026-11-05'], weather_code: [80, 1], temperature_2m_max: [33.4, 32.1], temperature_2m_min: [24.6, 25.2], precipitation_probability_max: [75, 10] },
      hourly: { time: hourlyTimes, precipitation_probability: hourlyTimes.map((t) => (t.startsWith('2026-11-04T1') && Number(t.slice(11, 13)) >= 14 && Number(t.slice(11, 13)) < 17 ? 75 : 5)) },
    };
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return { ok: true, json: async () => body };
    }) as unknown as typeof fetch;
    const weather = new OpenMeteoWeather('Tangerang Selatan', -6.2886, 106.7179, 'Asia/Jakarta', fetchImpl);

    expect(await weather.forecast(0)).toEqual({
      place: 'Tangerang Selatan', date: '2026-11-04', description: 'light showers', tempMin: 25, tempMax: 33, rainChance: 75, rainyHours: ['14:00–17:00'],
    });
    expect((await weather.forecast(1)).description).toBe('mostly clear');
    expect(calls[0]).toContain('latitude=-6.2886');
    expect(calls[0]).toContain('timezone=Asia%2FJakarta');
  });
});
