# pieces-forgejo

Forgejo piece: find issues, read one issue by its number, list them page by page (optionally only those updated since a time), create issues, replace the title or text of an issue, create an epic with sub-issues, comment on an issue, add labels and make an issue depend on or block another one. Works with any Forgejo or Gitea instance through a personal access token; the repository is a parameter of every action.

Parts of `src/lib/common/client.ts` are adapted from `packages/pieces/community/gitea` (MIT Expat, Copyright (c) 2020-2024 Activepieces Inc.).
