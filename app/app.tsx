import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Marked } from "marked";
import { PixelCoin } from "./ui/pixel-coin";
import { image, paragraph } from "./ui/gallery";
import { parsePost, serializePost, slugify, type PostMeta } from "./frontmatter";

/** The signed-in user and the blog's settings, from the Worker. */
type Me = {
  login: string;
  repo: string;
  blogUrl: string;
  siteName: string;
  imagesUrl: string;
  /** The blog's own stylesheets; when set, the preview renders in a frame with them. */
  previewCss: string[];
  previewClass: string;
};

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The preview as a page of its own, styled only by the blog's stylesheets, so they can't touch
 * the editor and the editor's styles can't touch them. No scripts run in it.
 */
function previewPage(me: Me, title: string, html: string) {
  const links = me.previewCss
    .map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}">`)
    .join("");
  const heading = title ? `<h1>${escapeHtml(title)}</h1>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank">${links}</head><body><main style="padding:20px">${heading}<div class="${escapeHtml(me.previewClass)}">${html}</div></main></body></html>`;
}
type ListItem = { slug: string; sha: string };
type Open = {
  slug: string;
  sha: string | null;
  isNew: boolean;
  meta: PostMeta;
  body: string;
  /** The file as last saved, to tell whether there are unsaved changes. */
  saved: string;
};

class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

const SIGNED_OUT = "editor:signed-out";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init });
  const data = await res.json().catch(() => ({}));
  // The session ran out or GitHub dropped the token; App switches to the sign-in screen.
  if (res.status === 401) window.dispatchEvent(new Event(SIGNED_OUT));
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  return data as T;
}

const ERRORS: Record<string, string> = {
  state: "The sign-in took too long or was interrupted. Try again.",
  login: "GitHub didn't finish the sign-in. Try again.",
  "not-allowed": "That GitHub account isn't allowed to edit this blog.",
  expired: "Your session expired. Sign in again.",
};

const MAX_EDGE = 2000;

/**
 * Gets an image ready to upload: phone photos are often HEIC, over the 5 MB limit, or
 * pasted without a usable file name, so anything that isn't a small PNG/JPG/WebP is
 * scaled to at most 2000px and re-saved as JPEG. GIFs and SVGs go up untouched.
 */
async function prepareImage(file: File): Promise<File> {
  const base =
    file.name
      .replace(/\.[^.]+$/, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "image";
  if (file.type === "image/gif" || file.type === "image/svg+xml") return file;

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file; // This browser can't read it; let the server say what's wrong.
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[file.type];
  if (ext && scale === 1 && file.size < 1.5 * 1024 * 1024) {
    bitmap.close();
    return new File([file], `${base}.${ext}`, { type: file.type });
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
  return blob ? new File([blob], `${base}.jpg`, { type: "image/jpeg" }) : file;
}

/** Image files on the clipboard. Some browsers only list them under `items`. */
function pastedImages(data: DataTransfer) {
  const files = [...data.files].filter((f) => f.type.startsWith("image/"));
  if (files.length) return files;
  return [...data.items]
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((f): f is File => !!f);
}

// ---------- shared bits ----------

function PixelButton({
  children,
  onClick,
  disabled,
  tone = "coin",
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  tone?: "coin" | "plain" | "ink";
  type?: "button" | "submit";
}) {
  const tones = {
    coin: "bg-coin text-foreground",
    plain: "bg-card text-foreground",
    ink: "bg-foreground text-background",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex min-h-11 items-center gap-2 border-[3px] px-4 font-pixel text-[10px] shadow-[4px_4px_0_var(--foreground)] transition enabled:hover:translate-x-[2px] enabled:hover:translate-y-[2px] enabled:hover:shadow-[2px_2px_0_var(--foreground)] disabled:cursor-not-allowed disabled:opacity-50 ${tones[tone]}`}
    >
      {children}
    </button>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="font-pixel text-[9px] text-muted-foreground">{label}</span>
      <span className="mt-2 block">{children}</span>
      {hint && <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

const inputClass =
  "w-full border-[3px] bg-card px-3 py-2 text-[15px] outline-none focus:shadow-[4px_4px_0_var(--accent)]";

// ---------- app ----------

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checked, setChecked] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    call<Me>("/api/me")
      .then(setMe)
      .catch(() => setMe(null))
      .finally(() => setChecked(true));
  }, []);

  useEffect(() => {
    if (!me) return;
    const signOut = () => {
      setExpired(true);
      setMe(null);
    };
    // A tab left open for a while checks the session again when it comes back into view.
    const recheck = () => {
      if (document.visibilityState === "visible") call<Me>("/api/me").catch(() => {});
    };
    window.addEventListener(SIGNED_OUT, signOut);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener(SIGNED_OUT, signOut);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [me]);

  if (!checked) {
    return <p className="p-10 font-pixel text-[10px] text-muted-foreground">LOADING…</p>;
  }
  return me ? <Workspace me={me} /> : <SignIn expired={expired} />;
}

function SignIn({ expired }: { expired: boolean }) {
  const error = new URLSearchParams(location.search).get("error") ?? (expired ? "expired" : null);
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-[460px] border-[3px] bg-card p-10 text-center shadow-[8px_8px_0_var(--foreground)]">
        <PixelCoin className="mx-auto h-12 w-8" />
        <h1 className="mt-6 font-pixel text-xl leading-[1.5]">Blog editor</h1>
        <p className="mt-4 leading-[1.6] text-body">
          Sign in with GitHub to write and publish posts.
        </p>
        {error && (
          <p role="alert" className="mt-5 border-2 border-accent px-3 py-2 text-sm text-accent">
            {ERRORS[error] ?? "Sign-in failed. Try again."}
          </p>
        )}
        <a
          href="/auth/login"
          className="mt-8 inline-flex min-h-12 items-center gap-3 border-[3px] bg-coin px-6 font-pixel text-[11px] shadow-[5px_5px_0_var(--foreground)] transition hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-[3px_3px_0_var(--foreground)]"
        >
          <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
            <path
              fill="currentColor"
              d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
            />
          </svg>
          SIGN IN WITH GITHUB
        </a>
      </div>
    </main>
  );
}

function newPost(): Open {
  const meta: PostMeta = {
    title: "",
    date: new Date().toISOString().slice(0, 10),
    description: "",
    tags: [],
    cover: "",
    draft: true,
    extra: [],
  };
  return { slug: "", sha: null, isNew: true, meta, body: "", saved: "" };
}

function Workspace({ me }: { me: Me }) {
  useEffect(() => {
    document.title = `Editor | ${me.siteName}`;
  }, [me.siteName]);
  const [posts, setPosts] = useState<ListItem[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(() => {
    call<ListItem[]>("/api/posts")
      .then((list) => setPosts(list.sort((a, b) => a.slug.localeCompare(b.slug))))
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(refresh, [refresh]);

  const dirty = open ? serializePost(open.meta, open.body) !== open.saved : false;

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const confirmLeave = () =>
    !dirty || window.confirm("You have unsaved changes in this post. Leave without saving?");

  const openPost = async (slug: string) => {
    if (!confirmLeave()) return;
    setLoading(true);
    setError("");
    try {
      const data = await call<{ slug: string; sha: string; markdown: string }>(
        `/api/posts/${slug}`,
      );
      const { meta, body } = parsePost(data.markdown);
      setOpen({ slug, sha: data.sha, isNew: false, meta, body, saved: serializePost(meta, body) });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b-[3px] px-6 py-3">
        <div className="flex items-center gap-3 font-pixel text-[12px]">
          <PixelCoin className="h-6 w-4" />
          BLOG EDITOR
        </div>
        <div className="flex flex-wrap items-center gap-5 text-sm">
          {me.blogUrl && (
            <a
              href={`${me.blogUrl}/`}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              View blog ↗
            </a>
          )}
          <span className="text-muted-foreground">@{me.login}</span>
          <a href="/auth/logout" className="underline underline-offset-4">
            Sign out
          </a>
        </div>
      </header>

      <div className="flex flex-1 flex-wrap">
        <aside className="w-full border-b-[3px] p-5 md:w-[270px] md:border-b-0 md:border-r-[3px]">
          <PixelButton
            onClick={() => {
              if (confirmLeave()) setOpen(newPost());
            }}
          >
            + NEW POST
          </PixelButton>
          <p className="mt-7 font-pixel text-[9px] text-muted-foreground">POSTS ({posts.length})</p>
          <ul className="mt-3 max-h-[40vh] space-y-1 overflow-y-auto md:max-h-none">
            {posts.map((p) => (
              <li key={p.slug}>
                <button
                  type="button"
                  onClick={() => openPost(p.slug)}
                  className={`w-full px-2 py-1.5 text-left text-[13px] leading-[1.4] hover:bg-coin-light ${
                    open?.slug === p.slug ? "bg-coin font-bold" : ""
                  }`}
                >
                  {p.slug}
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <main className="min-w-0 flex-[1_1_600px] p-5 md:p-8">
          {error && (
            <p role="alert" className="mb-5 border-2 border-accent px-3 py-2 text-sm text-accent">
              {error}
            </p>
          )}
          {loading && <p className="font-pixel text-[10px] text-muted-foreground">OPENING…</p>}
          {!loading && !open && (
            <div className="max-w-[520px] border-[3px] bg-card p-8 shadow-[6px_6px_0_var(--foreground)]">
              <p className="font-pixel text-[11px]">READY, PLAYER ONE?</p>
              <p className="mt-4 leading-[1.7] text-body">
                Pick a post on the left to edit it, or start a new one.
              </p>
            </div>
          )}
          {!loading && open && (
            <PostEditor
              key={open.isNew ? "new" : open.slug}
              post={open}
              me={me}
              existing={posts.map((p) => p.slug)}
              onChange={setOpen}
              onSaved={(next) => {
                setOpen(next);
                refresh();
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}

// ---------- the editor ----------

type Tool = { label: string; title: string; apply: (sel: string) => [string, number?] };

const TOOLS: Tool[] = [
  { label: "B", title: "Bold", apply: (s) => [`**${s || "bold text"}**`] },
  { label: "I", title: "Italic", apply: (s) => [`_${s || "italic text"}_`] },
  { label: "H2", title: "Heading", apply: (s) => [`\n## ${s || "Heading"}\n`] },
  { label: "LINK", title: "Link", apply: (s) => [`[${s || "link text"}](https://)`] },
  { label: "`", title: "Inline code", apply: (s) => [`\`${s || "code"}\``] },
  { label: "{ }", title: "Code block", apply: (s) => [`\n\`\`\`ts\n${s || "// code"}\n\`\`\`\n`] },
  {
    label: "❝",
    title: "Quote",
    apply: (s) => [
      `\n${(s || "Quote")
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n")}\n`,
    ],
  },
  {
    label: "LIST",
    title: "Bullet list",
    apply: (s) => [
      `\n${(s || "Item")
        .split("\n")
        .map((l) => `- ${l}`)
        .join("\n")}\n`,
    ],
  },
];

function PostEditor({
  post,
  me,
  existing,
  onChange,
  onSaved,
}: {
  post: Open;
  me: Me;
  existing: string[];
  onChange: (p: Open) => void;
  onSaved: (p: Open) => void;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [busy, setBusy] = useState<"" | "save" | "image">("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: ReactNode } | null>(null);
  const [slugTouched, setSlugTouched] = useState(!post.isNew);
  // The tags box keeps what was typed; rebuilding it from meta.tags would drop a trailing comma.
  const [tagsText, setTagsText] = useState(post.meta.tags.join(", "));

  const { meta, body } = post;
  const slug = post.isNew && !slugTouched ? slugify(meta.title) : post.slug;
  const setMeta = (patch: Partial<PostMeta>) =>
    onChange({ ...post, slug, meta: { ...meta, ...patch } });
  const setBody = (next: string) => onChange({ ...post, slug, body: next });

  const postUrl = `${me.blogUrl}/${slug}`;

  const slugProblem = !slug
    ? "Give the post a title first."
    : !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
      ? "Use lowercase letters, numbers and dashes."
      : post.isNew && existing.includes(slug)
        ? "A post already uses this address."
        : "";

  /** The body with `text` in place of the selection; puts the cursor after it. */
  const insertAtCursor = (text: string | ((selected: string) => string)) => {
    const el = textarea.current;
    const a = el?.selectionStart ?? body.length;
    const b = el?.selectionEnd ?? body.length;
    const added = typeof text === "string" ? text : text(body.slice(a, b));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + added.length, a + added.length);
    });
    return body.slice(0, a) + added + body.slice(b);
  };

  const insert = (tool: Tool) => setBody(insertAtCursor((s) => tool.apply(s)[0]));

  /** Several images at once go on consecutive lines, which the blog shows as a collage. */
  const uploadImages = async (files: File[]) => {
    if (slugProblem) {
      setStatus({ kind: "error", text: `Before adding images: ${slugProblem}` });
      return;
    }
    setBusy("image");
    setStatus(null);
    try {
      const lines: string[] = [];
      for (const file of files) {
        const form = new FormData();
        form.set("slug", slug);
        form.set("file", await prepareImage(file));
        const res = await call<{ path: string }>("/api/images", { method: "POST", body: form });
        const alt = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
        lines.push(`![${alt}](${res.path})`);
      }
      setBody(insertAtCursor(`\n${lines.join("\n")}\n`));
      setStatus({
        kind: "ok",
        text: files.length > 1 ? `${files.length} images added as a collage.` : "Image uploaded.",
      });
    } catch (e) {
      setStatus({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  };

  const save = async (publish: boolean) => {
    if (!meta.title.trim()) return setStatus({ kind: "error", text: "Add a title first." });
    if (slugProblem) return setStatus({ kind: "error", text: slugProblem });
    setBusy("save");
    setStatus(null);
    const nextMeta = { ...meta, draft: !publish };
    const markdown = serializePost(nextMeta, body);
    try {
      const res = await call<{ sha: string }>(`/api/posts/${slug}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          markdown,
          sha: post.sha,
          message: `${publish ? "Publish" : "Save draft"}: ${meta.title.trim()}`,
        }),
      });
      onSaved({ slug, sha: res.sha, isNew: false, meta: nextMeta, body, saved: markdown });
      setStatus({
        kind: "ok",
        text: publish ? (
          me.blogUrl ? (
            <>
              Published. It goes live when the site rebuilds, at{" "}
              <a href={postUrl} target="_blank" rel="noreferrer" className="underline">
                {postUrl.replace(/^https?:\/\//, "")}
              </a>
              .
            </>
          ) : (
            "Published. It goes live when the site rebuilds."
          )
        ) : (
          "Draft saved. It stays off the live site until you publish it."
        ),
      });
    } catch (e) {
      setStatus({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  };

  const previewHtml = useMemo(() => {
    const marked = new Marked({ gfm: true, renderer: { image, paragraph } });
    // Images not deployed yet only exist in the repo, so the preview loads them through the API.
    const live = `="${me.imagesUrl}/`;
    return (marked.parse(body) as string)
      .replaceAll(`src${live}`, 'src="/api/images/')
      .replaceAll(`href${live}`, 'href="/api/images/');
  }, [body, me.imagesUrl]);

  const dirty = serializePost(meta, body) !== post.saved;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="font-pixel text-[10px] text-muted-foreground">
          {post.isNew ? "NEW POST" : meta.draft ? "DRAFT" : "PUBLISHED"}
          {dirty && <span className="ml-3 text-accent">● UNSAVED</span>}
        </p>
        <div className="flex flex-wrap gap-3">
          <PixelButton tone="plain" disabled={!!busy} onClick={() => save(false)}>
            {busy === "save" ? "SAVING…" : meta.draft || post.isNew ? "SAVE DRAFT" : "UNPUBLISH"}
          </PixelButton>
          <PixelButton disabled={!!busy} onClick={() => save(true)}>
            {meta.draft || post.isNew ? "PUBLISH" : "UPDATE"}
          </PixelButton>
        </div>
      </div>

      {status && (
        <p
          role={status.kind === "error" ? "alert" : "status"}
          className={`mt-5 border-2 px-3 py-2 text-sm ${status.kind === "error" ? "border-accent text-accent" : "border-go bg-card"}`}
        >
          {status.text}
        </p>
      )}

      <div className="mt-6 grid gap-5 md:grid-cols-2">
        <Field label="TITLE">
          <input
            className={inputClass}
            value={meta.title}
            onChange={(e) => setMeta({ title: e.target.value })}
            placeholder="What's this post about?"
          />
        </Field>
        <Field
          label="ADDRESS"
          hint={slugProblem || (me.blogUrl ? postUrl.replace(/^https?:\/\//, "") : `${slug}.md`)}
        >
          <input
            className={inputClass}
            value={slug}
            disabled={!post.isNew}
            onChange={(e) => {
              setSlugTouched(true);
              onChange({ ...post, slug: e.target.value.toLowerCase().replace(/\s+/g, "-") });
            }}
          />
        </Field>
        <Field
          label="DESCRIPTION"
          hint="Shown in the post list and in link previews. The preview image is made from the title, date and tags."
        >
          <textarea
            className={`${inputClass} h-[76px] resize-y`}
            value={meta.description}
            onChange={(e) => setMeta({ description: e.target.value })}
          />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="DATE">
            <input
              type="date"
              className={inputClass}
              value={meta.date}
              onChange={(e) => setMeta({ date: e.target.value })}
            />
          </Field>
          <Field label="TAGS" hint="Separate with commas.">
            <input
              className={inputClass}
              value={tagsText}
              onChange={(e) => {
                setTagsText(e.target.value);
                setMeta({
                  tags: e.target.value
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean),
                });
              }}
            />
          </Field>
        </div>
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-2 border-[3px] border-b-0 bg-card p-2">
        {TOOLS.map((t) => (
          <button
            key={t.title}
            type="button"
            title={t.title}
            aria-label={t.title}
            onClick={() => insert(t)}
            className="min-h-9 min-w-9 border-2 px-2 font-pixel text-[9px] hover:bg-coin"
          >
            {t.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          disabled={busy === "image"}
          className="min-h-9 border-2 px-2 font-pixel text-[9px] hover:bg-coin disabled:opacity-50"
        >
          {busy === "image" ? "UPLOADING…" : "+ IMAGES"}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) uploadImages(files);
            e.target.value = "";
          }}
        />
        <div className="ml-auto flex md:hidden">
          {(["write", "preview"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`min-h-9 border-2 px-3 font-pixel text-[9px] ${tab === t ? "bg-foreground text-background" : ""}`}
            >
              {t.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <div className="grid border-[3px] md:grid-cols-2">
        <textarea
          ref={textarea}
          aria-label="Post text (Markdown)"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onPaste={(e) => {
            const files = pastedImages(e.clipboardData);
            if (files.length) {
              e.preventDefault();
              uploadImages(files);
            }
          }}
          placeholder="Write your post in Markdown. Paste or add images with + IMAGES; pick several for a collage."
          className={`min-h-[60vh] resize-y bg-background p-5 font-mono text-[15px] leading-[1.7] outline-none md:border-r-[3px] ${tab === "preview" ? "hidden md:block" : ""}`}
        />
        {me.previewCss.length ? (
          <iframe
            title="Preview"
            sandbox="allow-same-origin allow-popups"
            srcDoc={previewPage(me, meta.title, previewHtml)}
            className={`h-[70vh] w-full bg-white md:h-[80vh] ${tab === "write" ? "hidden md:block" : ""}`}
          />
        ) : (
          <div
            className={`min-h-[60vh] overflow-y-auto bg-background p-5 md:max-h-[80vh] ${tab === "write" ? "hidden md:block" : ""}`}
          >
            {meta.title && (
              <h1 className="mb-8 font-pixel text-[clamp(18px,2.4vw,26px)] leading-[1.5]">
                {meta.title}
              </h1>
            )}
            <div className="prose-retro" dangerouslySetInnerHTML={{ __html: previewHtml }} />
          </div>
        )}
      </div>
    </div>
  );
}
