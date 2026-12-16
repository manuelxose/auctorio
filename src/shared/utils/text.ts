export function normalizeText(input: string): string {
  return input.trim().replace(/\s+/g, " ").toLowerCase();
}

/** A moment as people read it in a decision: 2026-12-16 19:15 UTC. */
export const utcMinute = (at: Date): string => `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** The start of a text for a title: cut at a word, with an ellipsis, never in the middle of one. */
export function snippet(text: string, max: number): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.¿¡-]+$/, "")}…`;
}
