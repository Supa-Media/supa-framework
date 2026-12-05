---
"@supa-media/scripts": patch
---

`supa-sync-1password-to-github` accepts `--environment preview`, reading each item's `preview` field, for apps whose per-pull-request previews have a GitHub environment of their own. `--all` still syncs only staging and production.
