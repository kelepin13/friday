import { SecretBox } from '../src/security/secret-box';

describe('SecretBox', () => {
  const box = new SecretBox('a-long-random-test-secret');
  it('round-trips and uses a fresh IV each time', () => {
    const a = box.seal('refresh-token');
    expect(box.open(a)).toBe('refresh-token');
    expect(box.seal('refresh-token')).not.toBe(a);
  });
  it('rejects tampering and the wrong secret', () => {
    const sealed = box.seal('refresh-token');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => box.open(parts.join('.'))).toThrow();
    expect(() => new SecretBox('another-long-secret-value').open(sealed)).toThrow();
  });
});
