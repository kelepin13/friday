import { commandArgument, decideAccess, splitMessage } from '../src/channels/telegram/telegram.helpers';

describe('decideAccess', () => {
  it('only lets listed users in', () => {
    expect(decideAccess(['111'], 111)).toBe('allow');
    expect(decideAccess(['111'], 222)).toBe('deny');
  });
  it('is in setup mode before any ID is configured', () => {
    expect(decideAccess([], 222)).toBe('setup');
  });
  it('denies updates with no sender', () => {
    expect(decideAccess(['111'], undefined)).toBe('deny');
  });
});

describe('splitMessage', () => {
  it('keeps short messages whole', () => {
    expect(splitMessage('halo')).toEqual(['halo']);
  });
  it('splits long text on line breaks under the limit', () => {
    const text = `${'a'.repeat(30)}\n${'b'.repeat(30)}\n${'c'.repeat(30)}`;
    const chunks = splitMessage(text, 64);
    expect(chunks.every((c) => c.length <= 64)).toBe(true);
    expect(chunks.join('\n')).toBe(text);
  });
  it('hard-cuts text without line breaks', () => {
    const chunks = splitMessage('x'.repeat(150), 64);
    expect(chunks.map((c) => c.length)).toEqual([64, 64, 22]);
  });
});

describe('commandArgument', () => {
  it('returns the text after the command', () => {
    expect(commandArgument('/nama  Edith ')).toBe('Edith');
    expect(commandArgument('/nama@FridayBot Karen')).toBe('Karen');
    expect(commandArgument('/nama')).toBe('');
  });
});
