# pixelpress

A blog editor in one Cloudflare Worker. Sign in with GitHub, write Markdown with a live preview, drop in photos from your phone, and publish. Every save is a commit to your blog's repo, so your site's normal build picks it up.

No database, no server, no separate OAuth proxy. Just a Worker and the repo you already have.

## Why another Git-based editor?

Tools like Decap CMS, Sveltia CMS, Pages CMS and Keystatic do this job well, and if you want a general CMS with collections and custom fields, use one of them. pixelpress is smaller and opinionated:

- **Your GitHub token never reaches the browser.** It lives in an AES-GCM encrypted, `HttpOnly` cookie that only the Worker can read. Nothing in `localStorage`, nothing an injected script can steal.
- **One Worker does everything:** GitHub sign-in, the API, the editor app, and (optionally) serving your blog on the same domain.
- **Images just work from a phone.** HEIC photos and anything big are resized to at most 2000px and saved as JPEG in the browser before upload. Paste an image, or pick several at once to get a collage.
- **Locked down by default.** Only the GitHub users you list can sign in, and the API can only touch `POSTS_DIR/*.md` and `IMAGES_DIR/**` on one branch.
- **Retro pixel look**, because editors don't have to be grey.

## How it works

```
browser ── /editor/   ──> Worker serves the editor app (static files)
        ── /auth/*    ──> Worker runs "Sign in with GitHub", seals the token in a cookie
        ── /api/*     ──> Worker opens the cookie, calls the GitHub API on your behalf
        ── anything else ──> your blog (optional SITE Worker), or a redirect to /editor/
```

Saving a post commits `POSTS_DIR/<post>.md` to `BRANCH`. Uploading an image commits it to `IMAGES_DIR/<post>/`. Your site's CI deploys from there.

## Post format

Posts are Markdown files with a small header:

```markdown
---
title: "My first post"
date: 2026-12-23
description: "Shown in post lists and link previews."
tags: ["notes", "retro"]
draft: true
---

The post, in Markdown.
```

- `draft: true` is written while a post is a draft and removed when you publish. Your site decides what to do with drafts (usually: don't build them).
- Header lines the editor doesn't know (for example `canonical:`) are kept as they are.
- Images on consecutive lines (no blank line between them) are a collage; `![alt](src "Caption")` gets a caption. The rules are in [`app/ui/gallery.ts`](app/ui/gallery.ts); use the same ones when your site renders posts so the preview matches.

## Setup

You need a Cloudflare account with your domain on it, a GitHub repo for the blog, and [Bun](https://bun.sh).

1. **Get the code.** Fork or clone this repo, then `bun install`.
2. **Create a GitHub OAuth app** at <https://github.com/settings/developers> → _New OAuth app_:
   - Homepage URL: `https://blog.example.com`
   - Authorization callback URL: `https://blog.example.com/auth/callback`
   - Note the client ID, and generate a client secret.
3. **Configure the Worker.** `cp wrangler.example.jsonc wrangler.jsonc` and fill it in. Every setting is explained in the file:

   | Setting         | Default              | What it is                                                           |
   | --------------- | -------------------- | -------------------------------------------------------------------- |
   | `routes`        |                      | The address the editor lives at                                      |
   | `ALLOWED_USERS` | required             | GitHub usernames that may sign in, comma-separated                   |
   | `REPO`          | required             | `owner/name` of the blog's repo                                      |
   | `BRANCH`        | `main`               | Branch to commit to                                                  |
   | `POSTS_DIR`     | `content/posts`      | Folder of `.md` posts                                                |
   | `IMAGES_DIR`    | `public/images/blog` | Folder uploaded images go to                                         |
   | `IMAGES_URL`    | `/images/blog`       | Where `IMAGES_DIR` is served on the live blog                        |
   | `BLOG_URL`      | none                 | The live blog, for "View blog" and post links                        |
   | `SITE_NAME`     | `Blog`               | Shown in the browser tab                                             |
   | `SITE` binding  | none                 | A Worker that serves your blog, to put blog and editor on one domain |
   | `SITE_PREFIX`   | `/blog`              | Path under which `SITE` serves posts (`/` for its root)              |
   | `SITE_ORIGIN`   | this Worker's        | The address `SITE` expects requests for                              |
   | `PREVIEW_CSS`   | none                 | Your blog's stylesheets for the preview: URLs or CSS files in `REPO` |
   | `PREVIEW_CLASS` | none                 | The class your blog puts around a post's body                        |

4. **Add the secrets:**
   ```sh
   bunx wrangler secret put GITHUB_CLIENT_ID
   bunx wrangler secret put GITHUB_CLIENT_SECRET
   ```
5. **Deploy:** `bun run deploy`. Open `https://blog.example.com/editor/` and sign in.

### Deploying from CI

Store the two secrets plus `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in your CI, then run `bun install`, `bun run build` and `wrangler deploy` (for GitHub Actions, `cloudflare/wrangler-action` with `secrets: GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET`). You can keep `wrangler.jsonc` in another repo and copy it in before building, pinned to a pixelpress tag.

## Theming

There are two separate things to style, and neither needs a fork.

### The editor

Every colour and font is a CSS variable, set in [`app/styles.css`](app/styles.css):

| Variable                                     | Used for                                       |
| -------------------------------------------- | ---------------------------------------------- |
| `--background`, `--foreground`               | Page and ink (text, borders, shadows)          |
| `--card`                                     | Panels, inputs, the sign-in box                |
| `--body`, `--muted-foreground`               | Body text, hints and labels                    |
| `--accent`                                   | Errors, focus rings, links in the preview      |
| `--coin`, `--coin-light`                     | Primary buttons, the selected post, highlights |
| `--go`                                       | Success messages                               |
| `--font-sans`, `--font-mono`, `--font-pixel` | Text, the Markdown box, headings and buttons   |

To change them, keep a `theme.css` next to your `wrangler.jsonc` and copy it over `app/theme.css` before building. It loads last, so it overrides anything:

```css
:root {
  --background: #ffffff;
  --foreground: #111111;
  --card: #f7f7f7;
  --accent: #2563eb;
  --coin: #2563eb;
  --coin-light: #dbeafe;
  --font-pixel: system-ui, sans-serif;
}
```

Anything more than variables can be done with ordinary CSS rules in the same file. For other web fonts, add `@font-face` rules there too (an `@import` of a font stylesheet won't work, since it isn't at the top of the final bundle).

### The preview

By default the preview uses pixelpress's own post style. To see posts the way your blog shows them, set:

- `PREVIEW_CSS`: your blog's stylesheet(s), comma-separated. Either full URLs, or paths of CSS files in `REPO` (read through the GitHub API, so a private repo works too).
- `PREVIEW_CLASS`: the class your blog puts on the element around a post's body, such as `prose` or `post-content`.

With `PREVIEW_CSS` set, the preview renders in a sandboxed frame that loads only those stylesheets: your blog's CSS can't affect the editor, and scripts never run in it. The title is an `<h1>` just before the body.

If your site's build puts a hash in stylesheet names (like `main.3f9a2c.css`), the URL changes on every deploy; point `PREVIEW_CSS` at a CSS file in the repo instead. The image collage markup (`.gallery`) only looks like a collage if your blog's CSS styles it.

## Development

```sh
bun run dev:worker   # the Worker on :8787 (copy wrangler.example.jsonc to wrangler.jsonc first)
bun run dev          # the editor app on :8790, proxying /api and /auth to the Worker
bun run typecheck && bun run lint && bun run build
```

GitHub only redirects back to the callback URL registered on the OAuth app, so signing in needs a deployed Worker. The easiest way to try changes end to end is a second Worker (for example `name: "pixelpress-dev"` on `editor-dev.example.com`) with its own OAuth app.

Layout:

```
worker/index.ts     the Worker: routing, sign-in, sessions, GitHub API
app/app.tsx         the editor UI (React)
app/frontmatter.ts  reads and writes the post header
app/ui/             pixel coin logo, image/collage Markdown rules
app/styles.css      the look; app/theme.css overrides it
```

## Security notes

- The session cookie is `HttpOnly`, `Secure`, `SameSite=Lax`, encrypted with a key derived from `GITHUB_CLIENT_SECRET`, and lasts 14 days. Rotating the client secret signs everyone out.
- If GitHub stops accepting the token, the editor signs out and shows the sign-in screen.
- Requests that change anything must come from the editor's own origin.
- The OAuth app asks for the `repo` scope, which GitHub needs to write to private repos. The Worker itself only reads and writes the two configured folders on one branch.

## Limitations

- GitHub only. One branch. Markdown posts with the header above.
- No editorial workflow (reviews, scheduled posts) and no multi-author roles; anyone in `ALLOWED_USERS` can do everything.
- Images up to 5 MB after resizing.

## License

[MIT](LICENSE)
