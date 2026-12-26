/** A GitHub username: letters, digits and single hyphens, not at either end, at most 39 characters. */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** "svg-Adnan", "@svg-Adnan" or "https://github.com/svg-Adnan" → "svg-Adnan"; "" when it isn't a username. */
export function githubLogin(value: unknown) {
  let text = typeof value === "string" ? value.trim() : "";
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(text);
  if (url) text = url[1]!;
  text = text.replace(/^@/, "");
  return GITHUB_LOGIN.test(text) ? text : "";
}
