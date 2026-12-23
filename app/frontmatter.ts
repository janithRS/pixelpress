/** The header at the top of a post file, between the --- lines. */
export type PostMeta = {
  title: string;
  date: string;
  description: string;
  tags: string[];
  cover: string;
  draft: boolean;
  /** Any other header lines (such as `medium:`), kept exactly as they were. */
  extra: string[];
};

const KNOWN = ["title", "date", "description", "tags", "cover", "draft"];

function parseValue(raw: string): unknown {
  const v = raw.trim();
  if (v === "true") return true;
  if (v === "false") return false;
  if (v.startsWith('"') || v.startsWith("[")) {
    try {
      return JSON.parse(v);
    } catch {
      // Fall through to the plain text.
    }
  }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

export function parsePost(text: string): { meta: PostMeta; body: string } {
  const meta: PostMeta = {
    title: "",
    date: new Date().toISOString().slice(0, 10),
    description: "",
    tags: [],
    cover: "",
    draft: false,
    extra: [],
  };
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { meta, body: text };
  for (const line of match[1].split("\n")) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s?(.*)$/);
    if (!kv || !KNOWN.includes(kv[1])) {
      if (line.trim()) meta.extra.push(line);
      continue;
    }
    const value = parseValue(kv[2]);
    switch (kv[1]) {
      case "title":
      case "description":
      case "cover":
        meta[kv[1]] = String(value ?? "");
        break;
      case "date":
        meta.date = String(value).slice(0, 10);
        break;
      case "tags":
        meta.tags = Array.isArray(value) ? value.map(String) : [];
        break;
      case "draft":
        meta.draft = value === true;
        break;
    }
  }
  return { meta, body: match[2].replace(/^\n/, "") };
}

export function serializePost(meta: PostMeta, body: string) {
  const lines = [
    "---",
    `title: ${JSON.stringify(meta.title.trim())}`,
    `date: ${meta.date}`,
    meta.description.trim() ? `description: ${JSON.stringify(meta.description.trim())}` : null,
    `tags: [${meta.tags.map((t) => JSON.stringify(t)).join(", ")}]`,
    meta.cover.trim() ? `cover: ${meta.cover.trim()}` : null,
    ...meta.extra,
    meta.draft ? "draft: true" : null,
    "---",
  ].filter((l): l is string => l !== null);
  return `${lines.join("\n")}\n\n${body.replace(/\s+$/, "")}\n`;
}

export function slugify(title: string) {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
}
