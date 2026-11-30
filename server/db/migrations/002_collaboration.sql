-- Phase 5: issues, pull requests, reviews, forks, branch protection.

-- Default labels for repositories created before this migration.
INSERT INTO labels (repo_id, name, color, description)
SELECT r.id, d.name, d.color, d.description
  FROM repositories r
 CROSS JOIN (VALUES
   ('bug', 'd73a4a', 'Something isn''t working'),
   ('documentation', '0075ca', 'Improvements or additions to documentation'),
   ('duplicate', 'cfd3d7', 'This issue or pull request already exists'),
   ('enhancement', 'a2eeef', 'New feature or request'),
   ('good first issue', '7057ff', 'Good for newcomers'),
   ('help wanted', '008672', 'Extra attention is needed'),
   ('question', 'd876e3', 'Further information is requested'),
   ('wontfix', 'ffffff', 'This will not be worked on')
 ) AS d(name, color, description)
ON CONFLICT DO NOTHING;

-- One live notification thread per user and subject.
CREATE INDEX notifications_subject_idx ON notifications (user_id, subject_type, subject_id);

-- Pull request listing by head branch (to update PRs after pushes).
CREATE INDEX pull_requests_head_idx ON pull_requests (head_repo_id, head_ref);

-- Issue search and filters.
CREATE INDEX issues_repo_number_idx ON issues (repo_id, is_pull, number DESC);
CREATE INDEX issues_milestone_idx ON issues (milestone_id);

-- Review comments can be resolved as a thread.
ALTER TABLE review_comments ADD COLUMN is_resolved boolean NOT NULL DEFAULT false;

-- Forks keep the name of the repository they came from even if it is renamed.
CREATE INDEX repositories_namespace_idx ON repositories (namespace_id);
