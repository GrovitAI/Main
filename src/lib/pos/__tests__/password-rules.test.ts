import { MIN_PASSWORD_LENGTH, PASSWORD_HINT, passwordProblem } from '@/lib/pos/password-rules';

describe('the password rule for a new login', () => {
  it('needs 8 characters and nothing else', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(8);
    expect(passwordProblem('abcdefg')).toBe('Password must be at least 8 characters.');
    expect(passwordProblem('')).toBe('Password must be at least 8 characters.');
    expect(passwordProblem('abcdefgh')).toBeNull();
  });

  it('says the same in the field as it enforces', () => {
    expect(PASSWORD_HINT).toBe('At least 8 characters');
  });
});
