# Changelog

## 0.2.0 (2026-12-23)

- Theming without a fork: copy your own `theme.css` over `app/theme.css` before building to override the colour and font variables, or anything else
- `PREVIEW_CSS` and `PREVIEW_CLASS`: render the preview in a sandboxed frame with your blog's own stylesheets, from URLs or from CSS files in the repo
- Font variables moved to `:root`, so themes can override them

## 0.1.0 (2026-12-23)

First public release, extracted from the editor behind blog.janithsilva.com.

- GitHub sign-in with the token sealed in an encrypted, HttpOnly cookie
- Markdown editor with live preview, toolbar, drafts and publishing
- Image uploads with in-browser resizing, paste support and collages
- All repo paths, allowed users and blog links configurable through Worker vars
- Optional SITE Worker binding to serve the blog and the editor on one domain
