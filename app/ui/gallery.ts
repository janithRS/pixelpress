import type { RendererThis, Tokens } from "marked";

/**
 * Markdown renderers for images in the preview; the look lives in styles.css (.gallery, figure).
 * Use the same rules when your site renders posts, so the preview matches.
 * - `![alt](src "Caption")`: the quoted text becomes a caption under the image.
 * - Two or more images on consecutive lines (no blank line between them) become one
 *   collage grid instead of a stack of full-width images.
 */

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function image({ href, title, text }: Tokens.Image) {
  const img = `<img src="${escape(href)}" alt="${escape(text)}" loading="lazy">`;
  return title ? `<figure>${img}<figcaption>${escape(title)}</figcaption></figure>` : img;
}

export function paragraph(this: RendererThis, token: Tokens.Paragraph) {
  const images = token.tokens.filter((t) => t.type === "image");
  const onlyImages = token.tokens.every((t) => t.type === "image" || !t.raw.trim());
  if (!images.length || !onlyImages) return false;
  const html = this.parser.parseInline(images);
  // A lone image isn't wrapped in <p>, which can't hold a <figure>.
  if (images.length === 1) return `${html}\n`;
  return `<div class="gallery" data-count="${Math.min(images.length, 5)}">${html}</div>\n`;
}
