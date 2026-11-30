import { h } from '../../core/dom.js';
import { api, ApiError } from '../../core/api.js';
import { loadRepoPage, repoPage, repoTitle, apiBase, repoBase } from '../../components/repo.js';
import { conversationHeader, timelineView, commentForm, issueSidebar, openedSubtitle } from './conversation.js';

export default async function issuePage(ctx) {
  const repo = await loadRepoPage(ctx, 'issues');
  const item = await api.get(`${apiBase(repo)}/issues/${encodeURIComponent(ctx.params.number)}`).catch((err) => {
    if (err instanceof ApiError && err.status === 404) throw new ApiError(404, `Issue #${ctx.params.number} doesn’t exist in ${repo.full_name}.`);
    throw err;
  });
  ctx.title = `${item.title} · Issue #${item.number} · ${repo.full_name}`;
  return repoPage(repo, repoTitle(repo),
    conversationHeader(ctx, repo, item, {
      subtitle: openedSubtitle(item),
      actions: ctx.user && h('a', { class: 'btn btn-sm btn-primary', href: `${repoBase(repo)}/issues/new` }, 'New issue'),
    }),
    h('div', { class: 'issue-layout' },
      h('div', { class: 'issue-main' }, timelineView(ctx, repo, item), commentForm(ctx, repo, item)),
      issueSidebar(ctx, repo, item)));
}
