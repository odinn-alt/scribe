// Shared by the phone app and the review page.
// Minimal Markdown for the ledger: headings, bold labels, paragraphs, the conversation fold.
export function renderNotes(md) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return md.split(/\n{2,}/).map((block) => {
    const b = block.trim();
    if (!b || b === "## Ledger") return "";
    if (b.startsWith("<details>") || b === "</details>") return b.startsWith("<details>") ? "<details><summary>Conversation</summary>" : "</details>";
    if (b.startsWith("# ")) return `<h1>${esc(b.slice(2))}</h1>`;
    if (b.startsWith("### ")) return `<h3>${esc(b.slice(4))}</h3>`;
    return b.split("\n").map((l) => `<p>${esc(l).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/^- /, "")}</p>`).join("");
  }).join("");
}
