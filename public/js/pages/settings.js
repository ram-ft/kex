import { spoiler } from '../components/spoiler.js';
import { tearButton } from '../components/tearButton.js';
import { h, replace } from '../core/dom.js';
import { api, path } from '../core/api.js';
import { session } from '../core/session.js';
import { applyTheme } from '../core/theme.js';
import { formatDateTime, relativeTime, describeUserAgent } from '../core/format.js';
import { icon } from '../components/icons.js';
import { avatar, avatarUploader } from '../components/avatar.js';
import { field, showErrors } from '../components/form.js';
import { emptyState, withBusy, flash } from '../components/ui.js';
import { confirmDialog } from '../components/modal.js';
import { copyButton } from '../components/repo.js';
import { toast } from '../components/toast.js';

// Account settings with a GitHub-style sidebar. Only implemented sections are listed.
const SECTIONS = [
  { id: 'profile', label: 'Public profile', icon: 'person', render: profileSection },
  { id: 'appearance', label: 'Appearance', icon: 'palette', render: appearanceSection },
  { id: 'notifications', label: 'Notifications', icon: 'bell', render: notificationsSection },
  { group: 'Access' },
  { id: 'security', label: 'Password and authentication', icon: 'shield', render: securitySection },
  { id: 'sessions', label: 'Sessions', icon: 'laptop', render: sessionsSection },
  { group: 'Developer settings' },
  { id: 'tokens', label: 'Personal access tokens', icon: 'key', render: tokensSection },
  { group: 'Archives' },
  { id: 'security-log', label: 'Security log', icon: 'history', render: securityLogSection },
];

export default async function settingsPage(ctx) {
  const id = ctx.params.section || 'profile';
  const section = SECTIONS.find((s) => s.id === id);
  if (!section) {
    ctx.navigate('/settings/profile', { replace: true });
    return h('div');
  }
  const user = ctx.user;
  ctx.title = section.label;
  ctx.breadcrumbs = [{ label: 'Settings', href: '/settings/profile' }, { label: section.label }];

  return h('div', { class: 'container settings page' },
    h('div', { class: 'settings-identity' },
      avatar(user.username, { size: 48 }),
      h('div', null,
        h('div', { class: 'settings-identity-name' }, h('a', { class: 'link-plain', href: `/${user.username}` }, user.display_name || user.username),
          user.display_name && h('span', { class: 'muted' }, ` (${user.username})`)),
        h('div', { class: 'muted text-small' }, 'Your personal account')),
      h('a', { class: 'btn btn-sm ml-auto hide-sm', href: `/${user.username}` }, 'Go to your personal profile')),
    h('div', { class: 'settings-layout' },
      h('nav', { class: 'settings-nav', 'aria-label': 'Settings' },
        SECTIONS.map((s) => (s.group
          ? h('div', { class: 'settings-nav-group' }, s.group)
          : h('a', { class: 'settings-nav-item', href: `/settings/${s.id}`, 'aria-current': s.id === id ? 'page' : undefined }, icon(s.icon), s.label)))),
      h('main', { class: 'settings-main', id: 'main' }, await section.render(ctx))));
}

function sectionHead(title, desc) {
  return h('div', { class: 'settings-head' }, h('h2', null, title), desc && h('p', { class: 'muted' }, desc));
}

async function profileSection(ctx) {
  const p = await api.get('/api/user/profile');
  const f = {
    display_name: field({ name: 'display_name', label: 'Name', value: p.display_name, maxlength: 255, hint: 'Your name may appear around KEX where you contribute or are mentioned. You can remove it at any time.' }),
    bio: field({ name: 'bio', label: 'Bio', value: p.bio, multiline: true, rows: 3, maxlength: 160, hint: 'Up to 160 characters.' }),
    pronouns: field({ name: 'pronouns', label: 'Pronouns', value: p.pronouns, maxlength: 50, placeholder: 'e.g. they/them' }),
    website: field({ name: 'website', label: 'URL', value: p.website, type: 'url', placeholder: 'https://' }),
    company: field({ name: 'company', label: 'Company', value: p.company, maxlength: 255 }),
    location: field({ name: 'location', label: 'Location', value: p.location, maxlength: 255 }),
  };
  const socials = p.social_links.map((url, i) => field({ name: `social_links.${i}`, value: url, type: 'url', placeholder: `Link to social profile ${i + 1}`, inputClass: 'form-control-sm' }));
  socials.forEach((s, i) => { f[`social_links.${i}`] = s; s.input.setAttribute('aria-label', `Link to social profile ${i + 1}`); });
  const banner = h('div', { class: 'mb-3' });
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Update profile');
  const form = h('form', {
    novalidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      withBusy(save, async () => {
        try {
          const r = await api.patch('/api/user/profile', {
            display_name: f.display_name.input.value,
            bio: f.bio.input.value,
            pronouns: f.pronouns.input.value,
            website: f.website.input.value,
            company: f.company.input.value,
            location: f.location.input.value,
            social_links: socials.map((s) => s.input.value.trim()),
          });
          session.set(r.user);
          banner.replaceChildren();
          for (const x of Object.values(f)) x.setError('');
          toast('Profile updated successfully');
        } catch (err) { showErrors(err, f, banner); }
      });
    },
  },
  banner,
  f.display_name.group,
  h('div', { class: 'form-group' },
    h('span', { class: 'form-label' }, 'Public email'),
    h('div', { class: 'muted text-small' }, 'Your email address is private and is never shown on your profile.')),
  f.bio.group, f.pronouns.group, f.website.group,
  h('div', { class: 'form-group' }, h('span', { class: 'form-label' }, 'Social accounts'), socials.map((s) => s.group)),
  f.company.group, f.location.group,
  save);
  return h('div', null, sectionHead('Public profile'),
    h('div', { class: 'profile-settings-grid' },
      h('div', { class: 'settings-form' }, form),
      h('aside', null, h('span', { class: 'form-label' }, 'Profile picture'),
        avatarUploader({ name: ctx.user.username, uploadUrl: '/api/user/avatar', removeUrl: '/api/user/avatar' }))));
}

async function appearanceSection(ctx) {
  const options = [
    ['system', 'Sync with system', 'Follows your operating system’s light or dark setting.', 'monitor'],
    ['light', 'Light', 'Always use the light theme.', 'sun'],
    ['dark', 'Dark', 'Always use the dark theme.', 'moon'],
  ];
  const current = ctx.user.theme || 'system';
  const list = h('div', { class: 'theme-options', role: 'radiogroup', 'aria-label': 'Theme' },
    options.map(([value, label, desc, ic]) => {
      const input = h('input', { type: 'radio', name: 'theme', value, checked: value === current });
      input.addEventListener('change', async () => {
        applyTheme(value);
        try {
          await api.patch('/api/user/appearance', { theme: value });
          session.set({ ...session.user, theme: value });
          toast('Theme preference saved');
        } catch (err) { toast(err.message, { type: 'error' }); }
      });
      return h('label', { class: 'theme-option' },
        h('span', { class: `theme-preview theme-preview-${value}`, 'aria-hidden': 'true' }, h('span'), h('span'), h('span')),
        h('span', { class: 'theme-option-label' }, input, icon(ic), h('strong', null, label)),
        h('span', { class: 'muted text-small' }, desc));
    }));
  return h('div', null,
    sectionHead('Theme preferences', 'Choose how KEX looks to you. Your choice is saved to your account.'),
    list);
}

async function notificationsSection() {
  const prefs = await api.get('/api/user/notification-preferences');
  const options = [
    ['watch_on_create', 'Automatically watch repositories', 'When you create a repository or are given push access, watch it for all activity.'],
    ['email_mentions', 'Email me about @mentions', 'Send an email when someone mentions you.'],
    ['email_activity', 'Email me about watched activity', 'Send an email for every notification from repositories you watch.'],
  ];
  return h('div', null,
    sectionHead('Notifications', 'Choose how you hear about activity. Changes save automatically.'),
    h('div', { class: 'box' }, options.map(([key, label, desc]) => {
      const input = h('input', { type: 'checkbox', checked: prefs[key], id: `pref-${key}` });
      input.addEventListener('change', async () => {
        try {
          await api.patch('/api/user/notification-preferences', { [key]: input.checked });
          toast('Preference saved');
        } catch (err) {
          input.checked = !input.checked;
          toast(err.message, { type: 'error' });
        }
      });
      return h('label', { class: 'box-row checkbox', for: `pref-${key}`, style: { cursor: 'pointer' } },
        input, h('span', null, h('strong', null, label), h('span', { class: 'muted text-small', style: { display: 'block' } }, desc)));
    })),
    h('p', { class: 'muted text-small mt-3' }, 'Email delivery isn’t enabled on this server yet. Your choices are saved and will apply once it is.'));
}

async function securitySection(ctx) {
  const f = {
    current_password: field({ name: 'current_password', label: 'Old password', type: 'password', autocomplete: 'current-password', required: true }),
    new_password: field({ name: 'new_password', label: 'New password', type: 'password', autocomplete: 'new-password', required: true, hint: 'Use at least 8 characters. A long passphrase is best.' }),
    confirm: field({ name: 'confirm', label: 'Confirm new password', type: 'password', autocomplete: 'new-password', required: true }),
  };
  const banner = h('div', { class: 'mb-3' });
  const save = h('button', { class: 'btn', type: 'submit' }, 'Update password');
  const form = h('form', {
    class: 'settings-form',
    novalidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      for (const x of Object.values(f)) x.setError('');
      if (f.new_password.input.value !== f.confirm.input.value) return f.confirm.setError('Passwords don’t match.');
      withBusy(save, async () => {
        try {
          await api.put('/api/user/password', {
            current_password: f.current_password.input.value,
            new_password: f.new_password.input.value,
          });
          form.reset();
          replace(banner, flash('Password changed. Your other sessions were signed out.', 'success'));
        } catch (err) { showErrors(err, f, banner); }
      });
    },
  }, banner, f.current_password.group, f.new_password.group, f.confirm.group, save);
  return h('div', null, sectionHead('Change password'), form);
}

async function sessionsSection() {
  const list = h('div', { class: 'box' });
  async function load() {
    const sessions = await api.get('/api/user/sessions');
    replace(list, h('div', { class: 'box-header' }, h('span', { class: 'box-title' }, 'Web sessions')),
      sessions.map((s) => {
        const revoke = !s.current && h('button', { class: 'btn btn-sm btn-danger', type: 'button' }, 'Revoke');
        if (revoke) {
          revoke.addEventListener('click', async () => {
            const ok = await confirmDialog({ title: 'Revoke session?', message: `The browser (${describeUserAgent(s.user_agent)}) will be signed out immediately.`, confirmLabel: 'Revoke session' });
            if (!ok) return;
            try {
              await api.del(path`/api/user/sessions/${s.id}`);
              toast('Session revoked');
              load();
            } catch (err) { toast(err.message, { type: 'error' }); }
          });
        }
        return h('div', { class: 'box-row' },
          icon('laptop', { size: 24 }),
          h('div', { class: 'grow' },
            h('div', { class: 'bold' }, describeUserAgent(s.user_agent), s.current && h('span', { class: 'label label-success', style: { marginLeft: '8px' } }, 'This device')),
            h('div', { class: 'muted text-sm' }, `${s.ip || 'unknown IP'} · last active ${relativeTime(s.last_seen_at)} · signed in ${formatDateTime(s.created_at)}`)),
          revoke);
      }));
  }
  await load();
  return h('div', null, sectionHead('Sessions', 'This is a list of devices that are signed in to your account. Revoke any you don’t recognise.'), list);
}

const ACTION_LABELS = {
  'user.register': 'Account created',
  'user.login': 'Signed in',
  'user.login_failed': 'Failed sign-in attempt',
  'user.logout': 'Signed out',
  'user.password_change': 'Password changed',
  'user.profile_update': 'Profile updated',
  'user.session_revoke': 'Session revoked',
};

async function securityLogSection() {
  const entries = await api.get('/api/user/security-log');
  const body = entries.length
    ? h('div', { class: 'box' }, entries.map((e) => h('div', { class: 'box-row' },
      icon(e.action === 'user.login_failed' ? 'alert' : 'shield'),
      h('div', { class: 'grow' },
        h('div', null, h('span', { class: 'bold' }, ACTION_LABELS[e.action] || e.action), h('code', { class: 'muted', style: { marginLeft: '8px' } }, e.action)),
        h('div', { class: 'muted text-sm' }, `${e.ip || 'unknown IP'} · ${describeUserAgent(e.user_agent)}`)),
      h('time', { class: 'muted text-sm', datetime: e.created_at, title: formatDateTime(e.created_at) }, relativeTime(e.created_at)))))
    : h('div', { class: 'box' }, emptyState({ icon: 'history', title: 'No security events yet' }));
  return h('div', null, sectionHead('Security log', 'Recent security-relevant events on your account (latest 100).'), body);
}

// Personal access tokens (Developer settings).
// A newly created token survives exactly one re-render so it can be shown once.
let justCreatedToken = null;

async function tokensSection(ctx) {
  const data = await api.get('/api/user/tokens');
  const created = h('div');
  if (justCreatedToken) {
    const token = justCreatedToken;
    justCreatedToken = null;
    created.append(h('div', { class: 'flash flash-success mb-4', role: 'status' }, icon('checkCircle'),
      h('div', { class: 'grow' }, h('strong', null, 'Copy your new token now. You won’t be able to see it again.'),
        h('div', { class: 'token-reveal mt-2' },
          h('code', { class: 'token-value' }, spoiler(token, { label: 'New token, hidden. Activate to reveal it.' })),
          copyButton(token, 'Copy token')),
        h('p', { class: 'muted text-sm mt-2' }, 'Hidden in case your screen is shared. Click it to reveal, or copy it without looking.'))));
  }
  const name = field({ name: 'name', label: 'Token name', maxlength: 100, placeholder: 'e.g. laptop git, CI publish' });
  const expiry = h('select', { class: 'form-control', id: 'token-expiry', style: { width: 'auto' } },
    [['7', '7 days'], ['30', '30 days'], ['60', '60 days'], ['90', '90 days'], ['365', '1 year'], ['', 'No expiration']].map(([v, l]) => h('option', { value: v, selected: v === '30' }, l)));
  const scopeBoxes = Object.entries(data.scopes).map(([scope, desc]) => {
    const input = h('input', { type: 'checkbox', value: scope });
    return { input, node: h('label', { class: 'checkbox mb-2' }, input, h('span', null, h('code', null, scope), h('span', { class: 'muted text-small', style: { display: 'block' } }, desc))) };
  });
  const banner = h('div', { class: 'mb-3' });
  let creating = false;
  async function createToken() {
    if (creating) return;
    creating = true;
    banner.replaceChildren();
    try {
      const r = await api.post('/api/user/tokens', {
        name: name.input.value, scopes: scopeBoxes.filter((s) => s.input.checked).map((s) => s.input.value),
        expires_in_days: expiry.value ? Number(expiry.value) : null,
      });
      justCreatedToken = r.token;
      // Let the stub finish falling before the page shows the new token.
      setTimeout(() => ctx.refresh(), 700);
    } catch (err) {
      showErrors(err, { name }, banner);
      // Nothing was created: put a fresh stub back once this one has fallen.
      setTimeout(() => ticket.reprint(), 700);
      creating = false;
    }
  }
  const ticket = tearButton({
    icon: 'key',
    label: 'Create token',
    description: 'Tear off the stub to create it',
    stubLabel: 'Tear',
    confirmedLabel: 'Creating token…',
    confirmedDescription: 'It will be shown once, above',
    onConfirm: createToken,
  });
  const form = h('form', {
    id: 'new-token', class: 'box box-body mb-4 settings-form token-form', novalidate: true, style: { maxWidth: 'none' },
    // The form stays hidden until “Generate new token” is clicked.
    hidden: true,
    // Enter in the name field focuses the ticket instead of creating straight away.
    onSubmit: (e) => { e.preventDefault(); ticket.focus(); },
  }, h('h3', { class: 'bold mb-3' }, 'Generate a new token'), banner, name.group,
  h('div', { class: 'form-group' }, h('label', { for: 'token-expiry' }, 'Expiration'), expiry),
  h('fieldset', { class: 'form-group', style: { border: 0, padding: 0 } }, h('legend', { class: 'form-label' }, 'Scopes'),
    h('p', { class: 'muted text-small mb-2' }, 'With no scopes, a token can only read public information.'), scopeBoxes.map((s) => s.node)),
  h('div', { class: 'token-confirm' },
    h('button', { class: 'btn btn-invisible', type: 'button', onClick: () => { form.hidden = true; newBtn.hidden = false; newBtn.focus(); } }, 'Cancel'),
    ticket.el));
  const newBtn = h('button', {
    class: 'btn btn-primary', type: 'button', 'aria-controls': 'new-token', 'aria-expanded': 'false',
    onClick: () => { form.hidden = false; newBtn.hidden = true; form.scrollIntoView({ block: 'start', behavior: 'smooth' }); name.input.focus({ preventScroll: true }); },
  }, icon('plus', { size: 14 }), 'Generate new token');
  const list = data.tokens.length
    ? h('div', { class: 'box' }, data.tokens.map((tk) => h('div', { class: 'box-row' },
      icon('key'),
      h('div', { class: 'grow' }, h('strong', null, tk.name), h('code', { class: 'muted', style: { marginLeft: '8px' } }, `${tk.token_prefix}…`),
        h('div', { class: 'muted text-sm' }, tk.scopes.length ? tk.scopes.join(', ') : 'no scopes', ' · ',
          tk.last_used_at ? `last used ${relativeTime(tk.last_used_at)}` : 'never used', ' · ',
          tk.expires_at ? (new Date(tk.expires_at) < new Date() ? 'expired' : `expires ${formatDateTime(tk.expires_at)}`) : 'no expiration')),
      h('button', {
        class: 'btn btn-sm btn-danger', type: 'button',
        onClick: async () => {
          if (!(await confirmDialog({ title: `Revoke “${tk.name}”?`, message: 'Anything using this token will immediately lose access.', confirmLabel: 'Revoke' }))) return;
          try { await api.del(`/api/user/tokens/${tk.id}`); toast('Token revoked'); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
        },
      }, 'Revoke'))))
    : h('div', { class: 'box' }, emptyState({ icon: 'key', title: 'No personal access tokens', compact: true }));
  return h('div', null,
    sectionHead('Personal access tokens', 'Tokens let scripts, CI and git use the KEX API and clone or push over HTTPS (use the token as the password). Send them as “Authorization: Bearer <token>”.'),
    created,
    h('div', { class: 'token-toolbar' },
      h('h3', { class: 'grow' }, 'Your tokens ', h('span', { class: 'counter' }, String(data.tokens.length))),
      newBtn),
    form, list);
}
