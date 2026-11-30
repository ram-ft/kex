import { h, replace } from '../core/dom.js';
import { api, path, ApiError } from '../core/api.js';
import { session } from '../core/session.js';
import { formatDate, compactNumber } from '../core/format.js';
import { icon } from '../components/icons.js';
import { avatar } from '../components/avatar.js';
import { underlineNav, emptyState, skeletonLines, pagination, withBusy } from '../components/ui.js';
import { repoListItem, userListItem, languageDot } from '../components/lists.js';
import { contributionGraph } from '../components/contributionGraph.js';
import { field, showErrors } from '../components/form.js';
import { toast } from '../components/toast.js';

const TABS = ['overview', 'repositories', 'packages', 'stars', 'followers', 'following'];

// Developer profile (reference: ram-ft (ramm_frr).html).
export default async function profilePage(ctx) {
  const username = ctx.params.username;
  // Organizations share the /<name> namespace with users.
  const ns = await api.get(path`/api/namespaces/${username}`).catch((err) => {
    if (err instanceof ApiError && err.status === 404) throw new ApiError(404, `There isn’t a user or organization called “${username}”.`);
    throw err;
  });
  if (ns.kind === 'org') return (await import('./org.js')).default(ctx, ns.name);
  let profile;
  try {
    profile = await api.get(path`/api/users/${username}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) throw new ApiError(404, `There isn’t a user called “${username}”.`);
    throw err;
  }
  // Canonicalise the URL casing.
  if (profile.username !== username) {
    ctx.navigate(`/${profile.username}${location.search}`, { replace: true });
    return h('div');
  }
  const tab = TABS.includes(ctx.query.get('tab')) ? ctx.query.get('tab') : 'overview';
  ctx.title = profile.display_name ? `${profile.username} (${profile.display_name})` : profile.username;
  ctx.breadcrumbs = [{ label: profile.username, href: `/${profile.username}` }];
  const base = `/${profile.username}`;
  ctx.localNav = underlineNav([
    { label: 'Overview', icon: 'home', href: base, current: tab === 'overview' },
    { label: 'Repositories', icon: 'repo', href: `${base}?tab=repositories`, count: profile.repos_count, current: tab === 'repositories' },
    { label: 'Packages', icon: 'download', href: `${base}?tab=packages`, current: tab === 'packages' },
    { label: 'Stars', icon: 'star', href: `${base}?tab=stars`, count: profile.stars_count, current: tab === 'stars' },
  ], { label: 'User', variant: 'underline' });

  const content = h('div', { class: 'profile-content' });
  renderTab();

  return h('div', { class: 'container profile page' },
    h('div', { class: 'profile-layout' },
      vcard(ctx, profile),
      h('main', { id: 'main', class: 'profile-main' }, content)));

  async function renderTab() {
    replace(content, skeletonLines(['50%', '80%', '70%']));
    try {
      if (tab === 'overview') return replace(content, ...(await overview(profile)));
      if (tab === 'repositories') return replace(content, await reposTab(ctx, profile));
      if (tab === 'packages') {
        const { packageList } = await import('./packages.js');
        return replace(content, packageList(profile.username, await api.get(path`/api/packages/${profile.username}`)));
      }
      if (tab === 'stars') return replace(content, await listTab(ctx, `/api/users/${encodeURIComponent(profile.username)}/stars`, repoListItem,
        emptyState({ icon: 'star', title: `${profile.viewer.is_self ? 'You haven’t' : `${profile.username} hasn’t`} starred any repositories yet`, message: 'Starring a repository bookmarks it and shows appreciation to its maintainers.' })));
      if (tab === 'followers' || tab === 'following') {
        return replace(content,
          h('h2', { class: 'profile-tab-title' }, tab === 'followers' ? 'Followers' : 'Following'),
          await listTab(ctx, `/api/users/${encodeURIComponent(profile.username)}/${tab}`, userListItem,
            emptyState({ icon: 'people', title: tab === 'followers' ? 'No followers yet' : 'Not following anyone yet' })));
      }
    } catch (err) {
      replace(content, emptyState({ icon: 'alert', title: 'Couldn’t load this section', message: err.message }));
    }
  }
}

function vcard(ctx, p) {
  const box = h('aside', { class: 'profile-vcard', 'aria-label': 'Profile' });
  const show = () => replace(box, ...vcardView(ctx, p, () => replace(box, editForm(ctx, p, show))));
  show();
  return box;
}

function vcardView(ctx, p, onEdit) {
  const me = session.user;
  let action = null;
  if (p.viewer.is_self) {
    action = h('button', { class: 'btn btn-block', type: 'button', onClick: onEdit }, 'Edit profile');
  } else if (me) {
    action = followButton(p);
  } else {
    action = h('a', { class: 'btn btn-block', href: `/login?return_to=${encodeURIComponent(location.pathname)}` }, 'Sign in to follow');
  }
  const detail = (ic, content) => h('li', null, icon(ic), h('span', { class: 'truncate' }, content));
  const socials = p.social_links.map((url) => detail('link', h('a', { class: 'link-plain', href: url, rel: 'nofollow me noopener', target: '_blank' }, prettyUrl(url))));
  return [
    h('div', { class: 'profile-avatar' }, avatar(p.username, { size: 296 })),
    h('h1', { class: 'profile-names' },
      p.display_name && h('span', { class: 'profile-name' }, p.display_name),
      h('span', { class: 'profile-username' }, p.username, p.pronouns && h('span', { class: 'profile-pronouns' }, ` · ${p.pronouns}`))),
    p.bio && h('p', { class: 'profile-bio' }, p.bio),
    h('div', { class: 'profile-action' }, action),
    h('div', { class: 'profile-follow-counts' },
      icon('people'),
      h('a', { class: 'link-muted', href: `/${p.username}?tab=followers` }, h('strong', null, compactNumber(p.followers_count)), ' followers'),
      ' · ',
      h('a', { class: 'link-muted', href: `/${p.username}?tab=following` }, h('strong', null, compactNumber(p.following_count)), ' following')),
    h('ul', { class: 'profile-details' },
      p.company && detail('building', p.company),
      p.location && detail('location', p.location),
      p.website && detail('link', h('a', { class: 'link-plain', href: p.website, rel: 'nofollow me noopener', target: '_blank' }, prettyUrl(p.website))),
      socials,
      detail('clock', `Joined ${formatDate(p.created_at, { month: 'long', year: 'numeric' })}`)),
  ];
}

function followButton(p) {
  const btn = h('button', { class: 'btn btn-block', type: 'button' }, p.viewer.is_following ? 'Unfollow' : 'Follow');
  btn.addEventListener('click', () => withBusy(btn, async () => {
    try {
      if (p.viewer.is_following) await api.del(path`/api/users/${p.username}/follow`);
      else await api.put(path`/api/users/${p.username}/follow`);
      p.viewer.is_following = !p.viewer.is_following;
      p.followers_count += p.viewer.is_following ? 1 : -1;
      btn.lastChild.textContent = p.viewer.is_following ? 'Unfollow' : 'Follow';
      const counts = document.querySelector('.profile-follow-counts strong');
      if (counts) counts.textContent = compactNumber(p.followers_count);
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  }));
  return btn;
}

const PRONOUNS = [['', 'Don’t specify'], ['they/them', 'they/them'], ['she/her', 'she/her'], ['he/him', 'he/him'], ['custom', 'Custom']];

function editForm(ctx, p, done) {
  const f = {
    display_name: field({ name: 'display_name', label: 'Name', value: p.display_name, maxlength: 255, autocomplete: 'name' }),
    bio: field({ name: 'bio', label: 'Bio', value: p.bio, multiline: true, rows: 3, maxlength: 160, hint: 'Up to 160 characters.' }),
    company: field({ name: 'company', label: 'Company', value: p.company, maxlength: 255, autocomplete: 'organization' }),
    location: field({ name: 'location', label: 'Location', value: p.location, maxlength: 255 }),
    website: field({ name: 'website', label: 'Website', value: p.website, placeholder: 'https://', type: 'url' }),
  };
  const known = PRONOUNS.some(([v]) => v === p.pronouns);
  const select = h('select', { class: 'form-control', id: 'pronouns', 'aria-label': 'Pronouns' },
    PRONOUNS.map(([v, label]) => h('option', { value: v, selected: known ? v === p.pronouns : v === 'custom' }, label)));
  const custom = h('input', { class: 'form-control mt-2', value: known ? '' : p.pronouns, 'aria-label': 'Custom pronouns', maxlength: 50, hidden: known });
  select.addEventListener('change', () => { custom.hidden = select.value !== 'custom'; if (!custom.hidden) custom.focus(); });
  const pronouns = h('div', { class: 'form-group' }, h('label', { for: 'pronouns' }, 'Pronouns'), select, custom);
  f.pronouns = { group: pronouns, input: select, setError: () => {} };

  const socials = [0, 1, 2, 3].map((i) => {
    const input = h('input', { class: 'form-control form-control-sm', type: 'url', value: p.social_links[i] || '', placeholder: `Link to social profile ${i + 1}`, 'aria-label': `Link to social profile ${i + 1}` });
    return input;
  });
  const banner = h('div');
  const save = h('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, 'Save');

  const form = h('form', {
    class: 'profile-edit',
    novalidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      withBusy(save, async () => {
        const body = {
          display_name: f.display_name.input.value,
          bio: f.bio.input.value,
          pronouns: select.value === 'custom' ? custom.value : select.value,
          company: f.company.input.value,
          location: f.location.input.value,
          website: f.website.input.value,
          social_links: socials.map((s) => s.value.trim()),
        };
        try {
          const r = await api.patch('/api/user/profile', body);
          session.set(r.user);
          toast('Profile updated');
          ctx.refresh();
        } catch (err) {
          showErrors(err, f, banner);
        }
      });
    },
  },
  h('div', { class: 'profile-avatar' }, avatar(p.username, { size: 296 })),
  banner,
  f.display_name.group, f.bio.group, pronouns, f.company.group, f.location.group, f.website.group,
  h('div', { class: 'form-group' }, h('span', { class: 'form-label' }, 'Social accounts'),
    h('div', { class: 'profile-socials' }, socials.map((s) => h('div', { class: 'input-group' }, icon('link'), s)))),
  h('div', { class: 'form-actions' }, save, h('button', { class: 'btn btn-sm', type: 'button', onClick: done }, 'Cancel')));
  queueMicrotask(() => f.display_name.input.focus());
  return form;
}

async function overview(p) {
  const [contrib, repos] = await Promise.all([
    api.get(path`/api/users/${p.username}/contributions`),
    api.get(`/api/users/${encodeURIComponent(p.username)}/repos?sort=stars&per_page=6`),
  ]);
  const popular = repos.length
    ? h('ol', { class: 'pinned-grid' }, repos.map((r) => h('li', { class: 'pinned-card' },
      h('div', { class: 'flex items-center gap-2' },
        icon('repo'),
        h('a', { class: 'bold truncate', href: `/${r.owner}/${r.name}` }, r.name),
        h('span', { class: 'label ml-auto' }, r.visibility === 'private' ? 'Private' : 'Public')),
      h('p', { class: 'pinned-desc' }, r.description || ''),
      h('div', { class: 'list-item-meta' },
        r.primary_language && h('span', null, languageDot(r.primary_language), r.primary_language),
        r.stars_count > 0 && h('span', null, icon('star', { size: 14 }), String(r.stars_count))))))
    : h('div', { class: 'box' }, emptyState({
      compact: true, icon: 'repo',
      title: p.viewer.is_self ? 'You don’t have any public repositories yet' : `${p.username} doesn’t have any public repositories yet.`,
    }));
  return [
    h('section', { class: 'mb-4' }, h('h2', { class: 'profile-section-title' }, 'Popular repositories'), popular),
    h('section', null, contributionGraph(contrib)),
  ];
}

async function reposTab(ctx, p) {
  const page = Math.max(Number(ctx.query.get('page')) || 1, 1);
  const sort = ['updated', 'name', 'stars'].includes(ctx.query.get('sort')) ? ctx.query.get('sort') : 'updated';
  const perPage = 30;
  const repos = await api.get(`/api/users/${encodeURIComponent(p.username)}/repos?sort=${sort}&page=${page}&per_page=${perPage}`);
  const filter = h('input', { class: 'form-control', type: 'search', placeholder: 'Find a repository…', 'aria-label': 'Find a repository' });
  const sortSel = h('select', { class: 'form-control', 'aria-label': 'Sort repositories', style: { width: 'auto' } },
    [['updated', 'Last updated'], ['name', 'Name'], ['stars', 'Stars']].map(([v, l]) => h('option', { value: v, selected: v === sort }, `Sort: ${l}`)));
  sortSel.addEventListener('change', () => ctx.navigate(`/${p.username}?tab=repositories&sort=${sortSel.value}`));
  const list = h('ul');
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = repos.filter((r) => r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));
    replace(list, shown.length ? shown.map(repoListItem)
      : emptyState({ icon: 'repo', title: q ? 'No repositories match your filter' : `${p.viewer.is_self ? 'You don’t' : `${p.username} doesn’t`} have any repositories yet` }));
  };
  filter.addEventListener('input', draw);
  draw();
  return h('div', null,
    h('div', { class: 'profile-repo-toolbar' }, filter, sortSel),
    list,
    pagination({ page, hasNext: repos.length === perPage, hrefFor: (n) => `/${p.username}?tab=repositories&sort=${sort}&page=${n}` }));
}

async function listTab(ctx, endpoint, renderItem, empty) {
  const page = Math.max(Number(ctx.query.get('page')) || 1, 1);
  const perPage = 30;
  const items = await api.get(`${endpoint}?page=${page}&per_page=${perPage}`);
  if (!items.length && page === 1) return empty;
  const tab = ctx.query.get('tab');
  return h('div', null,
    h('ul', null, items.map(renderItem)),
    pagination({ page, hasNext: items.length === perPage, hrefFor: (n) => `${location.pathname}?tab=${tab}&page=${n}` }));
}

function prettyUrl(url) {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}
