---
"@supa-media/scripts": minor
---

`supa-architecture-check` reads a `forbidden` list from `architecture.config.json`: paths no tracked file may match, and text no tracked file may contain, each with a reason. A repository uses it to keep out, for good, code it has moved somewhere else. Under `--base`, removing or loosening an entry needs `--allow-forbidden-change`.
