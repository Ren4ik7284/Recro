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
    const res = await authService.register('https://example.test', 'newuser', 'password123', '   ');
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

    const res = await authService.register('https://example.test', 'newuser', 'password123', 'new@gmail.com');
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

    const loginRes = await authService.login('https://example.test', 'u2@gmail.com', 'password123');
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
});
