import { describe, expect, it } from 'vitest';

import { PASSWORD_MIN_LENGTH, signInFormSchema, signUpFormSchema } from './auth-forms';

const valid = { displayName: 'Ada', email: ' Ada@Example.COM ', password: 'x'.repeat(10) };

describe('signUpFormSchema', () => {
  it('normalizes the email', () => {
    expect(signUpFormSchema.parse(valid).email).toBe('ada@example.com');
  });

  it(`requires a password of at least ${String(PASSWORD_MIN_LENGTH)} characters`, () => {
    expect(signUpFormSchema.safeParse({ ...valid, password: 'x'.repeat(9) }).success).toBe(false);
  });

  it('rejects an invalid email, an empty name, and unknown keys', () => {
    expect(signUpFormSchema.safeParse({ ...valid, email: 'not-an-email' }).success).toBe(false);
    expect(signUpFormSchema.safeParse({ ...valid, displayName: '  ' }).success).toBe(false);
    expect(signUpFormSchema.safeParse({ ...valid, role: 'manager' }).success).toBe(false);
  });
});

describe('signInFormSchema', () => {
  it('does not apply the sign-up length rule (existing passwords still sign in)', () => {
    expect(signInFormSchema.safeParse({ email: 'a@example.com', password: 'short' }).success).toBe(
      true,
    );
  });
});
