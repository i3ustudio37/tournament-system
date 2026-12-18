import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AuthFormView } from '@/components/auth/AuthFormView';
import { LoginNotices } from '@/components/auth/LoginNotices';

describe('authentication form presentation', () => {
  it('associates a sign-in failure with both labeled fields', () => {
    const html = renderToStaticMarkup(createElement(AuthFormView, {
      mode: 'login', action: '/login', error: '無法登入。', pending: false, redirectTo: '/',
    }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('id="auth-error"');
    expect(html.match(/aria-describedby="auth-error"/g)).toHaveLength(2);
    expect(html).toContain('for="email"');
    expect(html).toContain('for="password"');
    expect(html.toLowerCase()).toContain('autocomplete="current-password"');
  });

  it('keeps password rules, confirmation, and an accessible pending action', () => {
    const html = renderToStaticMarkup(createElement(AuthFormView, {
      mode: 'reset', action: '/reset-password', error: null, pending: true,
    }));
    expect(html).toContain('name="passwordConfirmation"');
    expect(html).toContain('minLength="8"');
    expect(html.toLowerCase()).toContain('autocomplete="new-password"');
    expect(html).toContain('儲存中…');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('role="alert"');
  });

  it('announces reset success and expired recovery without hiding either message', () => {
    const html = renderToStaticMarkup(createElement(LoginNotices, {
      passwordWasReset: true, recoveryFailed: true,
    }));
    expect(html).toContain('role="status"');
    expect(html).toContain('密碼已重設');
    expect(html).toContain('請用新密碼登入。');
    expect(html.match(/role="status"/g)).toHaveLength(2);
    expect(html).toContain('重設連結無效或過期');
    expect(html).toContain('請重新申請密碼重設信。');
  });
});
