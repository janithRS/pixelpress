/**
 * pixelpress: a blog editor in one Cloudflare Worker.
 *
 * - /editor/...      the editor app (static files)
 * - /auth/login      starts "Sign in with GitHub"
 * - /auth/callback   finishes it; only ALLOWED_USERS may sign in
 * - /auth/logout     signs out
 * - /api/...         reads and saves posts and images in the blog's repo
 * - anything else    the blog itself, from the optional SITE Worker, or a redirect to /editor/
 *
 * The GitHub token stays inside an encrypted, HttpOnly cookie; the browser
 * never sees it. The API can only touch POSTS_DIR/*.md and IMAGES_DIR/**, on
 * BRANCH of REPO. See wrangler.example.jsonc for every setting.
 */

export interface Env {
  ASSETS: Fetcher;
  /** Optional: a Worker that serves the blog's pages, shown on every path outside the editor. */
  SITE?: Fetcher;
  GITHUB_CLIENT_ID: string;
  /** Also the base of the session cookie's encryption key. */
  GITHUB_CLIENT_SECRET: string;
  /** GitHub usernames allowed to sign in, separated by commas. */
  ALLOWED_USERS?: string;
  /** Older name for ALLOWED_USERS, still accepted. */
  ALLOWED_USER?: string;
  /** owner/name of the repo that holds the posts. */
  REPO: string;
  BRANCH?: string;
  POSTS_DIR?: string;
  IMAGES_DIR?: string;
  /** The address images are served from on the live blog. */
  IMAGES_URL?: string;
  /** The live blog, for "View blog" and post links. */
  BLOG_URL?: string;
  SITE_NAME?: string;
  /** Where SITE serves the blog; blog.example.com/my-post shows SITE's <SITE_PREFIX>/my-post. */
  SITE_PREFIX?: string;
  /** The address SITE expects requests for; defaults to this Worker's own. */
  SITE_ORIGIN?: string;
  /**
   * Stylesheets for the preview, separated by commas, so it looks like the live blog: full
   * URLs, or paths of CSS files in REPO. Unset, the preview uses the editor's own post style.
   */
  PREVIEW_CSS?: string;
  /** The class the blog puts on the element around a post's body, for PREVIEW_CSS. */
  PREVIEW_CLASS?: string;
}

const trimSlashes = (s: string) => s.replace(/^\/+|\/+$/g, "");

/** Env with defaults filled in. */
function settings(env: Env) {
  return {
    repo: env.REPO,
    branch: env.BRANCH || "main",
    allowed: (env.ALLOWED_USERS || env.ALLOWED_USER || "")
      .split(",")
      .map((u) => u.trim().toLowerCase())
      .filter(Boolean),
    postsDir: trimSlashes(env.POSTS_DIR || "content/posts"),
    imagesDir: trimSlashes(env.IMAGES_DIR || "public/images/blog"),
    imagesUrl: `/${trimSlashes(env.IMAGES_URL || "/images/blog")}`,
    blogUrl: (env.BLOG_URL || "").replace(/\/+$/, ""),
    siteName: env.SITE_NAME || "Blog",
    sitePrefix: env.SITE_PREFIX === undefined ? "/blog" : `/${trimSlashes(env.SITE_PREFIX)}`,
    siteOrigin: env.SITE_ORIGIN || "",
    previewCss: (env.PREVIEW_CSS || "")
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean),
    previewClass: env.PREVIEW_CLASS || "",
  };
}
type Settings = ReturnType<typeof settings>;

const SESSION_COOKIE = "editor_session";
const STATE_COOKIE = "editor_oauth_state";
const SESSION_DAYS = 14;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const IMAGE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,80}\.(png|jpe?g|gif|webp|svg)$/;

type Session = { token: string; login: string; exp: number };

// ---------- small helpers ----------

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const redirect = (location: string, cookies: string[] = []) => {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
};

function cookie(name: string, value: string, maxAge: number, path = "/") {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function readCookie(request: Request, name: string) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const fromB64url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** UTF-8 text to base64, as the GitHub contents API wants. */
function textToB64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function b64ToText(b64: string) {
  const bin = atob(b64.replace(/\n/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

async function sessionKey(secret: string) {
  const material = new TextEncoder().encode(`blog-editor-session:${secret}`);
  const hash = await crypto.subtle.digest("SHA-256", material);
  return crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function sealSession(session: Session, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(session));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sessionKey(secret), data),
  );
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return b64url(out);
}

async function openSession(value: string, secret: string): Promise<Session | null> {
  try {
    const bytes = fromB64url(value);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12) },
      await sessionKey(secret),
      bytes.slice(12),
    );
    const session = JSON.parse(new TextDecoder().decode(plain)) as Session;
    return session.exp > Date.now() ? session : null;
  } catch {
    return null;
  }
}

async function github(token: string, path: string, init: RequestInit = {}) {
  return fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "pixelpress",
      "x-github-api-version": "2022-11-28",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

// ---------- auth ----------

/** The editor's own address, always https (GitHub must call back to exactly this). */
const callbackUrl = (url: URL) => `https://${url.host}/auth/callback`;

async function login(request: Request, env: Env) {
  const url = new URL(request.url);
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", callbackUrl(url));
  authorize.searchParams.set("scope", "repo");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("allow_signup", "false");
  return redirect(authorize.toString(), [cookie(STATE_COOKIE, state, 600, "/auth")]);
}

async function callback(request: Request, env: Env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expected = readCookie(request, STATE_COOKIE);
  if (!code || !state || !expected || state !== expected) {
    return redirect("/editor/?error=state");
  }

  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callbackUrl(url),
    }),
  });
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) return redirect("/editor/?error=login");

  const user = (await (await github(data.access_token, "/user")).json()) as { login?: string };
  if (!user.login || !settings(env).allowed.includes(user.login.toLowerCase())) {
    return redirect("/editor/?error=not-allowed", [cookie(STATE_COOKIE, "", 0, "/auth")]);
  }

  const session = await sealSession(
    { token: data.access_token, login: user.login, exp: Date.now() + SESSION_DAYS * 864e5 },
    env.GITHUB_CLIENT_SECRET,
  );
  return redirect("/editor/", [
    cookie(SESSION_COOKIE, session, SESSION_DAYS * 86400),
    cookie(STATE_COOKIE, "", 0, "/auth"),
  ]);
}

// ---------- api ----------

async function api(request: Request, s: Settings, session: Session, path: string) {
  const repo = `/repos/${s.repo}`;
  const method = request.method;

  if (path === "/api/me" && method === "GET") {
    // Ask GitHub too, so a revoked or expired token signs the editor out.
    const res = await github(session.token, "/user");
    if (res.status === 401) return json({ error: "Signed out" }, 401);
    return json({
      login: session.login,
      repo: s.repo,
      blogUrl: s.blogUrl,
      siteName: s.siteName,
      imagesUrl: s.imagesUrl,
      // Repo files are served through /api/preview-css, since the repo may be private.
      previewCss: s.previewCss.map((c) =>
        /^https?:\/\//.test(c) ? c : `/api/preview-css/${trimSlashes(c)}`,
      ),
      previewClass: s.previewClass,
    });
  }

  // Only the stylesheets named in PREVIEW_CSS.
  const css = /^\/api\/preview-css\/(.+\.css)$/.exec(path);
  if (css && method === "GET") {
    if (!s.previewCss.some((c) => trimSlashes(c) === css[1])) {
      return json({ error: "Not found" }, 404);
    }
    const res = await github(session.token, `${repo}/contents/${css[1]}?ref=${s.branch}`, {
      headers: { accept: "application/vnd.github.raw" },
    });
    if (!res.ok) return json({ error: "Stylesheet not found" }, res.status);
    return new Response(res.body, {
      headers: {
        "content-type": "text/css; charset=utf-8",
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  // Images for the preview, read from the (possibly private) repo, so ones not yet deployed
  // show too. /api/images/<post>/<file> is IMAGES_DIR/<post>/<file>.
  const image = /^\/api\/images\/([a-z0-9-]+\/[a-z0-9._-]+\.(png|jpe?g|gif|webp|svg))$/.exec(path);
  if (image && method === "GET") {
    const res = await github(
      session.token,
      `${repo}/contents/${s.imagesDir}/${image[1]}?ref=${s.branch}`,
      { headers: { accept: "application/vnd.github.raw" } },
    );
    if (!res.ok) return json({ error: "Image not found" }, res.status);
    const type = {
      png: "png",
      jpg: "jpeg",
      jpeg: "jpeg",
      gif: "gif",
      webp: "webp",
      svg: "svg+xml",
    }[image[2]];
    return new Response(res.body, {
      headers: {
        "content-type": `image/${type}`,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
        ...(type === "svg+xml"
          ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }
          : {}),
      },
    });
  }

  if (path === "/api/posts" && method === "GET") {
    const res = await github(session.token, `${repo}/contents/${s.postsDir}?ref=${s.branch}`);
    if (!res.ok) return json({ error: "Couldn't list posts" }, res.status);
    const files = (await res.json()) as { name: string; sha: string }[];
    return json(
      files
        .filter((f) => f.name.endsWith(".md"))
        .map((f) => ({ slug: f.name.replace(/\.md$/, ""), sha: f.sha })),
    );
  }

  const post = path.match(/^\/api\/posts\/([^/]+)$/);
  if (post) {
    const slug = post[1];
    if (!SLUG_RE.test(slug)) return json({ error: "Post names use a-z, 0-9 and dashes" }, 400);
    const file = `${repo}/contents/${s.postsDir}/${slug}.md`;

    if (method === "GET") {
      const res = await github(session.token, `${file}?ref=${s.branch}`);
      if (res.status === 404) return json({ error: "Not found" }, 404);
      if (!res.ok) return json({ error: "Couldn't load the post" }, res.status);
      const data = (await res.json()) as { content: string; sha: string };
      return json({ slug, sha: data.sha, markdown: b64ToText(data.content) });
    }

    if (method === "PUT") {
      const body = (await request.json()) as { markdown?: string; sha?: string; message?: string };
      if (typeof body.markdown !== "string" || !body.markdown.startsWith("---")) {
        return json({ error: "The post needs its header" }, 400);
      }
      const res = await github(session.token, file, {
        method: "PUT",
        body: JSON.stringify({
          message: body.message?.slice(0, 200) || `Update post: ${slug}`,
          content: textToB64(body.markdown),
          sha: body.sha || undefined,
          branch: s.branch,
        }),
      });
      if (res.status === 409 || res.status === 422) {
        return json(
          { error: "This post changed somewhere else since you opened it. Reload it, then save." },
          409,
        );
      }
      if (!res.ok) return json({ error: "Couldn't save the post" }, res.status);
      const data = (await res.json()) as { content: { sha: string } };
      return json({ slug, sha: data.content.sha });
    }
  }

  if (path === "/api/images" && method === "POST") {
    const form = await request.formData();
    const slug = String(form.get("slug") ?? "");
    const file = form.get("file");
    if (!SLUG_RE.test(slug) || !(file instanceof File)) {
      return json({ error: "Pick a post name and an image" }, 400);
    }
    if (file.size > MAX_IMAGE_BYTES) return json({ error: "Images can be up to 5 MB" }, 413);
    const name = file.name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+/, "");
    if (!IMAGE_NAME_RE.test(name)) return json({ error: "Use a PNG, JPG, GIF, WebP or SVG" }, 400);

    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const saved = `${slug}/${Date.now().toString(36)}-${name}`;
    const res = await github(session.token, `${repo}/contents/${s.imagesDir}/${saved}`, {
      method: "PUT",
      body: JSON.stringify({
        message: `Add image for ${slug}`,
        content: btoa(bin),
        branch: s.branch,
      }),
    });
    if (!res.ok) return json({ error: "Couldn't upload the image" }, res.status);
    return json({ path: `${s.imagesUrl}/${saved}` });
  }

  return json({ error: "Not found" }, 404);
}

// ---------- the blog ----------

/**
 * With a SITE Worker bound, everything else is the blog, served from SITE's SITE_PREFIX pages:
 * blog.example.com/my-post shows <SITE_PREFIX>/my-post. Files (scripts, images, rss.xml) keep
 * their address. Without SITE, the editor is all there is.
 */
function blog(request: Request, env: Env, s: Settings, url: URL) {
  if (!env.SITE)
    return url.pathname === "/" ? redirect("/editor/") : json({ error: "Not found" }, 404);
  const path = url.pathname;
  const prefix = s.sitePrefix === "/" ? "" : s.sitePrefix;
  // Addresses that already carry the prefix go to the short form.
  if (prefix && (path === prefix || path.startsWith(`${prefix}/`))) {
    return redirect(path.slice(prefix.length) || "/");
  }
  const isFile = /\.[a-z0-9]+$/i.test(path);
  const target = isFile ? path : `${prefix}${path.endsWith("/") ? path : `${path}/`}`;
  return env.SITE.fetch(
    new Request(new URL(target + url.search, s.siteOrigin || url.origin), request),
  );
}

// ---------- router ----------

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/editor") return redirect("/editor/");
    if (path === "/auth/login") return login(request, env);
    if (path === "/auth/callback") return callback(request, env);
    if (path === "/auth/logout") return redirect("/editor/", [cookie(SESSION_COOKIE, "", 0)]);

    if (path.startsWith("/api/")) {
      // Only the editor page itself may change things.
      const origin = request.headers.get("origin");
      if (request.method !== "GET" && (!origin || new URL(origin).host !== url.host)) {
        return json({ error: "Forbidden" }, 403);
      }
      const raw = readCookie(request, SESSION_COOKIE);
      const session = raw ? await openSession(raw, env.GITHUB_CLIENT_SECRET) : null;
      const res = session ? await api(request, settings(env), session, path) : null;
      // No session, or GitHub no longer accepts its token: drop the cookie so the editor
      // shows the sign-in screen.
      if (!res || res.status === 401) {
        const out = json({ error: "Signed out" }, 401);
        out.headers.append("set-cookie", cookie(SESSION_COOKIE, "", 0));
        return out;
      }
      return res;
    }

    if (path.startsWith("/editor/")) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return asset;
      // Any other /editor/... address is the editor app itself.
      return env.ASSETS.fetch(new Request(new URL("/editor/", url), request));
    }

    return blog(request, env, settings(env), url);
  },
} satisfies ExportedHandler<Env>;
