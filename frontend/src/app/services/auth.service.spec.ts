import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { AuthService } from './auth.service';

describe('AuthService mandatory email verification gate', () => {
  let authService: AuthService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [AuthService],
    });
    authService = TestBed.inject(AuthService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('rejects registration when email is empty without hitting backend', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await authService.register('https://example.test', 'newuser', 'Password123!', '   ');
    expect(res.status).toBe('error');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(authService.isAuthenticated()).toBe(false);
    expect(authService.authError()).toBeTruthy();
  });

  it('keeps user unauthenticated when register returns verification_required', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'verification_required',
          verification_token: 'pending-tok-1',
          user: { id: 'u1', username: 'newuser', email: 'new@gmail.com', email_verified: false },
          code_sent: true,
          cooldown_secs: 60,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await authService.register('https://example.test', 'newuser', 'Password123!', 'new@gmail.com');
    expect(res.status).toBe('verification_required');
    expect(authService.isAuthenticated()).toBe(false);
    expect(authService.getAuthToken()).toBeNull();
    expect(authService.pendingVerificationToken()).toBe('pending-tok-1');
    expect(localStorage.getItem('signal_auth_jwt_token')).toBeNull();
  });

  it('keeps user unauthenticated when login returns verification_required and authenticates only after verify-code', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'verification_required',
          verification_token: 'pending-tok-2',
          user: { id: 'u2', username: 'unverified', email: 'u2@gmail.com', email_verified: false },
          code_sent: true,
          cooldown_secs: 60,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const loginRes = await authService.login('https://example.test', 'u2@gmail.com', 'Password123!');
    expect(loginRes.status).toBe('verification_required');
    expect(authService.isAuthenticated()).toBe(false);
    expect(authService.pendingVerificationToken()).toBe('pending-tok-2');

    // Now verify with 6-digit code using the pending verification token
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'verified',
          email_verified: true,
          token: 'rs_full_session_token',
          user: { id: 'u2', username: 'unverified', email: 'u2@gmail.com', email_verified: true },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const verifyRes = await authService.verifyEmailCode('123456', 'https://example.test');
    expect(verifyRes.ok).toBe(true);
    expect(fetchSpy).toHaveBeenLastCalledWith(
      'https://example.test/api/auth/email/verify-code',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer pending-tok-2',
        }),
      })
    );
    expect(authService.isAuthenticated()).toBe(true);
    expect(authService.getAuthToken()).toBe('rs_full_session_token');
    expect(authService.pendingVerificationToken()).toBeNull();
    expect(localStorage.getItem('signal_auth_jwt_token')).toBe('rs_full_session_token');
  });

  it('refuses to treat pending verification as logged in if server omits session token on verify-code', async () => {
    authService.pendingVerificationToken.set('pending-tok-3');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'verified',
          email_verified: true,
          user: { id: 'u3', username: 'user3', email: 'u3@gmail.com', email_verified: true },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await authService.verifyEmailCode('654321', 'https://example.test');
    expect(res.ok).toBe(false);
    expect(authService.isAuthenticated()).toBe(false);
  });

  it('sends mode=register when signing up with Google and reports isNewUser', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          token: 'rs_google_new',
          is_new_user: true,
          user: { id: 'ug1', username: 'Alex', email: 'alex@gmail.com', email_verified: true },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await authService.loginWithGoogle('https://example.test', 'id_tok_abc', 'register');
    expect(res).toEqual({ ok: true, isNewUser: true });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.test/api/auth/google',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ credential: 'id_tok_abc', mode: 'register' }),
      })
    );
    expect(authService.isAuthenticated()).toBe(true);
  });

  it('returns ACCOUNT_NOT_FOUND code when Google login hits an unknown account', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'Такого аккаунта ещё нет.',
          code: 'ACCOUNT_NOT_FOUND',
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await authService.loginWithGoogle('https://example.test', 'id_tok_missing', 'login');
    expect(res).toEqual({ ok: false, code: 'ACCOUNT_NOT_FOUND' });
    expect(authService.isAuthenticated()).toBe(false);
  });

  it('requests a 6-digit password reset code and validates email before network call', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const bad = await authService.requestPasswordReset('https://example.test', 'not-an-email');
    expect(bad.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'ok',
          cooldown_secs: 60,
          expires_in_secs: 600,
          message: 'Если аккаунт с таким email существует, мы отправили 6-значный код для сброса пароля.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await authService.requestPasswordReset('https://example.test', 'User@Gmail.com');
    expect(res.ok).toBe(true);
    expect(res.cooldown_secs).toBe(60);
    expect(res.expires_in_secs).toBe(600);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.test/api/auth/password/forgot',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'user@gmail.com' }),
      })
    );
  });

  it('validates 6-digit code and matching passwords before resetting and clears session on success', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const badCode = await authService.confirmPasswordReset(
      'https://example.test',
      'user@gmail.com',
      '12ab',
      'NewPass123!',
      'NewPass123!'
    );
    expect(badCode.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    const mismatch = await authService.confirmPasswordReset(
      'https://example.test',
      'user@gmail.com',
      '123456',
      'NewPass123!',
      'Different123!'
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.error).toBe('Пароли не совпадают');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Seed an active local session that must be cleared on successful password reset.
    localStorage.setItem('signal_auth_jwt_token', 'old_token');
    localStorage.setItem('signal_auth_user_data', JSON.stringify({ id: 'u1', username: 'user' }));
    authService.token.set('old_token');
    authService.currentUser.set({ id: 'u1', username: 'user' });
    authService.pendingVerificationToken.set('pending-old');

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ status: 'ok', message: 'Пароль успешно изменён. Войдите с новым паролем.' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await authService.confirmPasswordReset(
      'https://example.test',
      'User@Gmail.com',
      '654321',
      'NewPass123!',
      'NewPass123!'
    );
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.test/api/auth/password/reset',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          email: 'user@gmail.com',
          code: '654321',
          new_password: 'NewPass123!',
          confirm_password: 'NewPass123!',
        }),
      })
    );
    expect(authService.isAuthenticated()).toBe(false);
    expect(authService.getAuthToken()).toBeNull();
    expect(authService.pendingVerificationToken()).toBeNull();
    expect(localStorage.getItem('signal_auth_jwt_token')).toBeNull();
  });
});
