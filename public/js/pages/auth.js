import { h } from '../core/dom.js';
import { api } from '../core/api.js';
import { session } from '../core/session.js';
import { field, showErrors } from '../components/form.js';
import { icon } from '../components/icons.js';
import { withBusy } from '../components/ui.js';

// Sign in / sign up. Layout follows the KEX auth reference: dark activity panel
// on the left, segmented Log in / Sign up switch on the right.
//
// The server says which methods it offers (GET /api/auth/methods):
//   • KEX's own username + password, and/or
//   • Supabase Auth: email + password, sign-up, password reset, and OAuth providers
//     (Google, GitHub, …). The KEX server talks to Supabase; this page never sees its tokens.
// Routes: /login, /signup, /login/finish (first Supabase sign-in), /login/forgot, /login/reset.
const PROVIDER_NAMES = { google: 'Google', github: 'GitHub', gitlab: 'GitLab', azure: 'Microsoft', apple: 'Apple', discord: 'Discord', bitbucket: 'Bitbucket', twitter: 'X', facebook: 'Facebook', linkedin_oidc: 'LinkedIn', slack_oidc: 'Slack', keycloak: 'Keycloak', workos: 'WorkOS', zoom: 'Zoom', notion: 'Notion', spotify: 'Spotify', twitch: 'Twitch', figma: 'Figma' };

export default async function authPage(ctx) {
  const sub = ctx.path.replace(/\/+$/, '');
  const mode = sub === '/signup' ? 'signup' : sub === '/login/finish' ? 'finish' : sub === '/login/forgot' ? 'forgot' : sub === '/login/reset' ? 'reset' : 'login';
  ctx.bare = true;
  ctx.title = { signup: 'Sign up', finish: 'Finish signing in', forgot: 'Reset your password', reset: 'Choose a new password', login: 'Sign in' }[mode];
  const returnTo = safeReturn(ctx.query.get('return_to'));
  const qs = returnTo !== '/' ? `?return_to=${encodeURIComponent(returnTo)}` : '';
  const methods = await api.get('/api/auth/methods').catch(() => ({ password: true, supabase: null }));
  const sb = methods.supabase;
  // With Supabase on, its email form is the main one; KEX passwords stay available as a fallback.
  const useLocal = !sb || (methods.password && ctx.query.get('method') === 'kex');

  const banner = h('div', { class: 'auth-banner' });
  const note = (kind, text) => banner.replaceChildren(h('div', { class: `flash ${kind === 'error' ? 'flash-error' : kind === 'ok' ? 'flash-success' : ''} mb-3`, role: kind === 'error' ? 'alert' : 'status' }, text));
  if (ctx.query.get('error')) note('error', ctx.query.get('error').slice(0, 300));
  if (ctx.query.get('confirmed')) note('ok', 'Your email is confirmed. Log in to continue.');

  const done = (r) => {
    if (r.user) {
      session.set(r.user);
      ctx.navigate(safeReturn(r.return_to || returnTo), { replace: true });
    } else if (r.status === 'choose_username' || r.status === 'link_account') {
      ctx.navigate(`/login/finish${qs}`, { replace: true });
    }
  };

  let heading;
  let subtitle;
  let body;

  if (mode === 'finish') {
    ({ heading, subtitle, body } = await finishView(ctx, banner, done));
  } else if (mode === 'forgot') {
    heading = 'Reset your password';
    subtitle = 'We’ll email you a link to choose a new one.';
    body = forgotForm(sb, note);
  } else if (mode === 'reset') {
    heading = 'Choose a new password';
    subtitle = 'Then you’re signed in.';
    body = resetForm(sb, note, done);
  } else if (mode === 'login') {
    heading = 'Welcome back';
    subtitle = useLocal ? 'Log in with your username or email.' : 'Log in with your email.';
    body = h('div', null,
      sb && providerButtons(sb, returnTo, 'Continue with'),
      sb && sb.providers.length > 0 && h('div', { class: 'auth-or' }, h('span', null, 'or')),
      useLocal ? localLoginForm(banner, done) : supabaseLoginForm(banner, done, returnTo),
      h('div', { class: 'auth-links' },
        sb && !useLocal && h('a', { href: '/login/forgot', class: 'link-muted' }, 'Forgot password?'),
        sb && methods.password && (useLocal
          ? h('a', { href: `/login${qs}`, class: 'link-muted' }, 'Use email sign-in instead')
          : h('a', { href: `/login?method=kex${returnTo !== '/' ? `&return_to=${encodeURIComponent(returnTo)}` : ''}`, class: 'link-muted' }, 'Use a KEX username and password'))));
  } else {
    heading = 'Create your account';
    subtitle = sb ? 'Sign up with your email. You’ll choose your username next.' : 'Your username becomes your public address on this server.';
    body = h('div', null,
      sb && providerButtons(sb, returnTo, 'Sign up with'),
      sb && sb.providers.length > 0 && h('div', { class: 'auth-or' }, h('span', null, 'or')),
      sb ? supabaseSignupForm(banner, done, returnTo) : (methods.password ? localSignupForm(banner, done) : h('p', { class: 'muted' }, 'Sign-up is closed on this server.')));
  }

  const tab = (m, label) => h('a', {
    href: (m === 'signup' ? '/signup' : '/login') + qs,
    role: 'tab',
    'aria-selected': String(mode === m),
    class: 'auth-tab',
  }, label);

  queueMicrotask(() => document.querySelector('.auth-card input:not([type=checkbox])')?.focus());

  const footer = sb ? 'Sign-in by Supabase Auth; sessions are HttpOnly.' : 'Passwords are hashed with scrypt; sessions are HttpOnly.';
  return h('div', { class: 'auth-shell' },
    h('aside', { class: 'auth-side', 'aria-hidden': 'true' },
      h('p', { class: 'auth-side-kicker' }, 'Open-source code hosting'),
      h('h1', null, mode === 'signup' ? 'Start shipping in the open.' : 'Sign in to your code.'),
      h('p', { class: 'auth-side-sub' }, 'Repositories, releases and a CLI on a server you control.'),
      heatmap(),
      h('div', { class: 'auth-side-foot' }, h('span', null, 'Self-hosted'), h('span', null, 'Your code, your server'))),
    h('main', { class: 'auth-main', id: 'main' },
      h('div', { class: 'auth-top' }, h('span', null, 'KEX'), h('a', { href: '/search', class: 'link-muted' }, 'Browse public projects')),
      h('div', { class: 'auth-card' },
        (mode === 'login' || mode === 'signup') && h('div', { class: 'auth-tabs', role: 'tablist', 'aria-label': 'Account' }, tab('login', 'Log in'), tab('signup', 'Sign up')),
        h('h2', null, heading),
        h('p', { class: 'auth-sub' }, subtitle),
        banner,
        body),
      h('div', { class: 'auth-bottom' }, h('span', null, footer))));
}

// ───────────── Sign-in methods ─────────────
function providerButtons(sb, returnTo, verb) {
  if (!sb.providers.length) return null;
  // Real navigations (not fetch): the server redirects to Supabase and back.
  return h('div', { class: 'auth-providers' }, sb.providers.map((p) => h('a', {
    class: 'btn btn-block btn-lg auth-provider',
    href: `/api/auth/supabase/authorize?provider=${encodeURIComponent(p)}${returnTo !== '/' ? `&return_to=${encodeURIComponent(returnTo)}` : ''}`,
    'data-external': '',
  }, `${verb} ${PROVIDER_NAMES[p] || p.charAt(0).toUpperCase() + p.slice(1)}`)));
}

function localLoginForm(banner, done) {
  const login = field({ name: 'login', label: 'Username or email', autocomplete: 'username', required: true, placeholder: 'your-name' });
  const password = passwordField('password', 'Password', 'current-password');
  const remember = h('input', { type: 'checkbox', name: 'remember', checked: true });
  const btn = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Log in');
  return h('form', {
    class: 'auth-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      const l = login.input.value.trim();
      const pw = password.input.value;
      login.setError(l ? '' : 'Enter your username or email.');
      password.setError(pw ? '' : 'Enter your password.');
      if (!l || !pw) return;
      await withBusy(btn, async () => {
        try { done(await api.post('/api/auth/login', { login: l, password: pw, remember: remember.checked })); } catch (err) {
          password.input.value = '';
          showErrors(err, { login, password }, banner);
        }
      });
    },
  }, login.group, password.group, h('label', { class: 'checkbox mb-4' }, remember, h('span', null, 'Keep me signed in')), btn);
}

function supabaseLoginForm(banner, done, returnTo) {
  const email = field({ name: 'email', label: 'Email', type: 'email', autocomplete: 'email', required: true, placeholder: 'you@example.com' });
  const password = passwordField('password', 'Password', 'current-password');
  const remember = h('input', { type: 'checkbox', name: 'remember', checked: true });
  const btn = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Log in');
  return h('form', {
    class: 'auth-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      const em = email.input.value.trim();
      const pw = password.input.value;
      email.setError(/^\S+@\S+\.\S+$/.test(em) ? '' : 'Enter a valid email address.');
      password.setError(pw ? '' : 'Enter your password.');
      if (!/^\S+@\S+\.\S+$/.test(em) || !pw) return;
      await withBusy(btn, async () => {
        try { done(await api.post('/api/auth/supabase/password', { email: em, password: pw, remember: remember.checked, return_to: returnTo })); } catch (err) {
          password.input.value = '';
          showErrors(err, { email, password }, banner);
        }
      });
    },
  }, email.group, password.group, h('label', { class: 'checkbox mb-4' }, remember, h('span', null, 'Keep me signed in')), btn);
}

function localSignupForm(banner, done) {
  const fields = {
    username: field({ name: 'username', label: 'Username', autocomplete: 'username', required: true, placeholder: 'your-name', maxlength: 39, hint: 'Letters, numbers and single hyphens. This is your public address.' }),
    email: field({ name: 'email', label: 'Email', type: 'email', autocomplete: 'email', required: true, placeholder: 'you@example.com' }),
    password: passwordField('password', 'Password', 'new-password', '8+ characters'),
    confirm: passwordField('confirm', 'Confirm password', 'new-password', 'Repeat password'),
  };
  const btn = h('button', { class: 'btn btn-primary btn-block btn-lg span-2', type: 'submit' }, 'Create account');
  return h('form', {
    class: 'auth-form auth-form-grid', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      const body = { username: fields.username.input.value.trim(), email: fields.email.input.value.trim(), password: fields.password.input.value };
      for (const f of Object.values(fields)) f.setError('');
      let bad = false;
      if (!/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/i.test(body.username)) { fields.username.setError('Use 1–39 letters, numbers or single hyphens.'); bad = true; }
      if (!/^\S+@\S+\.\S+$/.test(body.email)) { fields.email.setError('Enter a valid email address.'); bad = true; }
      if (body.password.length < 8) { fields.password.setError('Use at least 8 characters.'); bad = true; }
      if (fields.confirm.input.value !== body.password) { fields.confirm.setError('Passwords don’t match.'); bad = true; }
      if (bad) return;
      await withBusy(btn, async () => {
        try { done(await api.post('/api/auth/register', body)); } catch (err) { showErrors(err, fields, banner); }
      });
    },
  }, fields.username.group, fields.email.group, fields.password.group, fields.confirm.group, btn);
}

function supabaseSignupForm(banner, done, returnTo) {
  const fields = {
    email: field({ name: 'email', label: 'Email', type: 'email', autocomplete: 'email', required: true, placeholder: 'you@example.com' }),
    password: passwordField('password', 'Password', 'new-password', '8+ characters'),
    confirm: passwordField('confirm', 'Confirm password', 'new-password', 'Repeat password'),
  };
  const btn = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Create account');
  const form = h('form', {
    class: 'auth-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      const email = fields.email.input.value.trim();
      const password = fields.password.input.value;
      for (const f of Object.values(fields)) f.setError('');
      let bad = false;
      if (!/^\S+@\S+\.\S+$/.test(email)) { fields.email.setError('Enter a valid email address.'); bad = true; }
      if (password.length < 8) { fields.password.setError('Use at least 8 characters.'); bad = true; }
      if (fields.confirm.input.value !== password) { fields.confirm.setError('Passwords don’t match.'); bad = true; }
      if (bad) return;
      await withBusy(btn, async () => {
        try {
          const r = await api.post('/api/auth/supabase/signup', { email, password, return_to: returnTo });
          if (r.status === 'confirm_email') {
            form.replaceChildren(h('div', { class: 'auth-check' }, icon('mail', { size: 22 }),
              h('div', null, h('strong', null, 'Check your email'), h('p', { class: 'muted' }, `We sent a confirmation link to ${r.email}. Open it, then log in.`))));
            banner.replaceChildren();
          } else done(r);
        } catch (err) { showErrors(err, fields, banner); }
      });
    },
  }, fields.email.group, fields.password.group, fields.confirm.group, btn);
  return form;
}

// First Supabase sign-in: pick a username, or prove ownership of the existing KEX account.
async function finishView(ctx, banner, done) {
  let p;
  try { p = await api.get('/api/auth/supabase/pending'); } catch {
    return { heading: 'Sign-in expired', subtitle: 'That sign-in took too long or was already finished.', body: h('a', { class: 'btn btn-primary btn-block btn-lg', href: '/login' }, 'Back to sign in') };
  }
  if (p.status === 'link_account') {
    const password = passwordField('password', `KEX password for ${p.username}`, 'current-password');
    const btn = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Link and sign in');
    return {
      heading: 'Link your account',
      subtitle: `${p.email} already has a KEX account (${p.username}). Enter its KEX password once to link it; after that, Supabase sign-in is enough.`,
      body: h('form', {
        class: 'auth-form', novalidate: true,
        onSubmit: async (e) => {
          e.preventDefault();
          if (!password.input.value) { password.setError('Enter the password.'); return; }
          await withBusy(btn, async () => {
            try { done(await api.post('/api/auth/supabase/finish', { password: password.input.value })); } catch (err) {
              password.input.value = '';
              showErrors(err, { password }, banner);
            }
          });
        },
      }, password.group, btn),
    };
  }
  const username = field({ name: 'username', label: 'Username', value: p.suggestion, autocomplete: 'username', required: true, maxlength: 39, hint: 'Letters, numbers and single hyphens. This is your public address.' });
  const btn = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Create account');
  return {
    heading: 'Choose your username',
    subtitle: `Signed in as ${p.email}. Pick the name for your KEX account.`,
    body: h('form', {
      class: 'auth-form', novalidate: true,
      onSubmit: async (e) => {
        e.preventDefault();
        const name = username.input.value.trim();
        username.setError(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/i.test(name) ? '' : 'Use 1–39 letters, numbers or single hyphens.');
        if (!/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/i.test(name)) return;
        await withBusy(btn, async () => {
          try { done(await api.post('/api/auth/supabase/finish', { username: name })); } catch (err) { showErrors(err, { username }, banner); }
        });
      },
    }, username.group, btn),
  };
}

function forgotForm(sb, note) {
  if (!sb) return h('p', { class: 'muted' }, 'Password reset by email isn’t set up on this server. Ask an administrator.');
  const email = field({ name: 'email', label: 'Email', type: 'email', autocomplete: 'email', required: true, placeholder: 'you@example.com' });
  const btn = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Send reset link');
  const form = h('form', {
    class: 'auth-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      const em = email.input.value.trim();
      email.setError(/^\S+@\S+\.\S+$/.test(em) ? '' : 'Enter a valid email address.');
      if (!/^\S+@\S+\.\S+$/.test(em)) return;
      await withBusy(btn, async () => {
        try {
          await api.post('/api/auth/supabase/recover', { email: em });
          form.replaceChildren(h('div', { class: 'auth-check' }, icon('mail', { size: 22 }),
            h('div', null, h('strong', null, 'Check your email'), h('p', { class: 'muted' }, `If ${em} has an account, a reset link is on its way.`))));
        } catch (err) { showErrors(err, { email }, null); if (!Object.keys(err.fields || {}).length) note('error', err.message); }
      });
    },
  }, email.group, btn, h('div', { class: 'auth-links' }, h('a', { href: '/login', class: 'link-muted' }, 'Back to sign in')));
  return form;
}

function resetForm(sb, note, done) {
  // Supabase puts the recovery token in the URL fragment. Read it, then remove it from the
  // address bar right away so it isn't left in history or shared by accident.
  const hash = new URLSearchParams(location.hash.slice(1));
  const token = hash.get('access_token');
  const errorText = hash.get('error_description');
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (!sb || !token) {
    note('error', errorText || 'This reset link is incomplete or expired. Ask for a new one.');
    return h('a', { class: 'btn btn-primary btn-block btn-lg', href: '/login/forgot' }, 'Send a new link');
  }
  const password = passwordField('password', 'New password', 'new-password', '8+ characters');
  const confirm = passwordField('confirm', 'Confirm new password', 'new-password', 'Repeat password');
  const btn = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Save and sign in');
  return h('form', {
    class: 'auth-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      password.setError(password.input.value.length >= 8 ? '' : 'Use at least 8 characters.');
      confirm.setError(confirm.input.value === password.input.value ? '' : 'Passwords don’t match.');
      if (password.input.value.length < 8 || confirm.input.value !== password.input.value) return;
      await withBusy(btn, async () => {
        try { done(await api.post('/api/auth/supabase/reset', { access_token: token, password: password.input.value })); } catch (err) {
          showErrors(err, { password }, null);
          if (!Object.keys(err.fields || {}).length) note('error', err.message);
        }
      });
    },
  }, password.group, confirm.group, btn);
}

function passwordField(name, label, autocomplete, placeholder = '') {
  const f = field({ name, label, type: 'password', autocomplete, required: true, placeholder, inputClass: 'has-toggle' });
  const toggle = h('button', {
    class: 'btn btn-invisible btn-icon btn-sm password-toggle', type: 'button', 'aria-label': 'Show password',
    onClick: () => {
      const show = f.input.type === 'password';
      f.input.type = show ? 'text' : 'password';
      toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      toggle.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
    },
  }, icon('eye'));
  const wrap = h('div', { class: 'password-wrap' });
  f.input.replaceWith(wrap);
  wrap.append(f.input, toggle);
  return f;
}

// Decorative activity heatmap, as in the reference.
function heatmap() {
  const cells = [];
  let seed = 7;
  for (let i = 0; i < 18 * 7; i++) {
    seed = (seed * 9301 + 49297) % 233280;
    const r = seed / 233280;
    const level = r < 0.42 ? 0 : r < 0.66 ? 1 : r < 0.84 ? 2 : r < 0.95 ? 3 : 4;
    cells.push(h('i', { dataset: { l: String(level) }, style: { animationDelay: `${(i % 18) * 28 + Math.floor(i / 18) * 12}ms` } }));
  }
  return h('div', { class: 'auth-heatmap' }, cells);
}

// Only same-origin relative paths are accepted as return targets.
function safeReturn(value) {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  if (value.startsWith('/login') || value.startsWith('/signup')) return '/';
  return value;
}
