/**
 * Links to a record's page on verizol.ai, so the assistant can point the user at the full profile.
 *
 * Follows the slug rules of verizol.ai's profile URLs. The slug is only
 * decoration: the site redirects any slug to the right one, so a renamed company still links.
 */

const SITE = "https://verizol.ai";
const MAX_SLUG_LENGTH = 80;

/** The readable part of a profile URL, built from a name. */
export function slug(name: string | null | undefined): string {
  if (!name) return "profile";
  const full = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!full) return "profile";
  if (full.length <= MAX_SLUG_LENGTH) return full;
  const cut = full.slice(0, MAX_SLUG_LENGTH);
  const boundary = cut.lastIndexOf("-");
  return (boundary > 0 ? cut.slice(0, boundary) : cut).replace(/-+$/, "");
}

const link = (base: string, key: string, name?: string | null) => `${SITE}/${base}/${slug(name)}/${encodeURIComponent(key)}`;

export const companyUrl = (cin: string, name?: string | null) => link("company", cin, name);
export const llpUrl = (llpin: string, name?: string | null) => link("llp", llpin, name);
export const directorUrl = (din: string, name?: string | null) => link("director", din, name);
