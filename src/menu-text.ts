/** Normalize blog paragraphs without including titles, author details or comments. */
export function extractMenuText(paragraphs: string[]): string | undefined {
  const lines = paragraphs
    .join("\n")
    .replace(/[\u200B\uFEFF]/g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/[\t\u00A0 ]+/g, " ").trim());
  const isHeading = (line: string) =>
    /^(?:<|〈|《|\[|【|\()?\s*(?:중식|석식|조식|점심|저녁)\s*(?:>|〉|》|\]|】|\))?\s*:?$/.test(line);
  const isFooter = (line: string) => /^(?:감사합니다|※)/.test(line);
  const firstHeading = lines.findIndex(isHeading);

  // A greeting/disclaimer (also present below image menus) is not a text menu.
  const hasMenu = lines.some((line, index) => {
    if (!isHeading(line)) return false;
    const nextLine = lines.slice(index + 1).find((candidate) => candidate.length > 0);
    return nextLine !== undefined && !isHeading(nextLine) && !isFooter(nextLine);
  });
  if (firstHeading < 0 || !hasMenu) return undefined;

  return lines
    .slice(firstHeading)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Bound channel payloads and split at line breaks where possible. */
export function splitMenuText(text: string, blockLimit: number, totalLimit: number): string[] {
  const notice = "\n… 내용이 길어 일부만 표시합니다. 전체 메뉴는 블로그에서 확인해 주세요.";
  let remaining = text;
  if (remaining.length > totalLimit) {
    let end = totalLimit - notice.length;
    if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end--;
    remaining = remaining.slice(0, end) + notice;
  }
  const chunks: string[] = [];
  while (remaining.length > blockLimit) {
    const newline = remaining.lastIndexOf("\n", blockLimit);
    let end = newline > 0 ? newline : blockLimit;
    // Avoid splitting an emoji's UTF-16 surrogate pair.
    if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end--;
    chunks.push(remaining.slice(0, end));
    remaining = remaining.slice(end + (newline > 0 ? 1 : 0));
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}
