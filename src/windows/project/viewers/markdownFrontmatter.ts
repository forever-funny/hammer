export interface FrontmatterEntry {
  key: string;
  value: string | string[];
}

export interface ParsedMarkdownFrontmatter {
  entries: FrontmatterEntry[] | null;
  body: string;
}

const FRONTMATTER_BLOCK_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const TOP_LEVEL_KEY_RE = /^([A-Za-z0-9_.\-\u4e00-\u9fff][^:\r\n]*?):[ \t]*(.*)$/;

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).replace(/\\(["\\])/g, "$1");
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/g, "'");
    }
  }
  return trimmed;
}

function parseInlineArray(raw: string): string[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];

  const items: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
        cur += ch + inner[i + 1];
        i++;
      } else if (ch === quote) {
        quote = null;
        cur += ch;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ",") {
      const cleaned = unquoteScalar(cur);
      if (cleaned) items.push(cleaned);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const last = unquoteScalar(cur);
  if (last) items.push(last);
  return items;
}

/**
 * Extracts and parses leading YAML frontmatter (`--- ... ---`) from a Markdown document.
 * If no valid YAML frontmatter exists at the top of the file, returns `entries: null` and
 * the original unmodified text so normal Markdown horizontal rules are never affected.
 */
export function parseMarkdownFrontmatter(text: string): ParsedMarkdownFrontmatter {
  const match = FRONTMATTER_BLOCK_RE.exec(text);
  if (!match) {
    return { entries: null, body: text };
  }

  const rawYaml = match[1];
  const lines = rawYaml.split(/\r?\n/);
  const entries: FrontmatterEntry[] = [];

  let currentKey: string | null = null;
  let currentList: string[] | null = null;
  let currentBlockLines: string[] | null = null;

  const flushCurrent = () => {
    if (currentKey === null) return;
    if (currentList !== null) {
      entries.push({ key: currentKey, value: currentList });
    } else if (currentBlockLines !== null) {
      entries.push({ key: currentKey, value: currentBlockLines.join("\n").trim() });
    }
    currentKey = null;
    currentList = null;
    currentBlockLines = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      if (currentBlockLines !== null && !trimmed) {
        currentBlockLines.push("");
      }
      continue;
    }

    const isIndented = /^[ \t]+/.test(line);

    if (!isIndented) {
      const listMatch = /^-\s+(.*)$/.exec(line);
      if (listMatch && currentKey !== null) {
        if (currentList === null) currentList = [];
        currentList.push(unquoteScalar(listMatch[1]));
        continue;
      }

      const keyMatch = TOP_LEVEL_KEY_RE.exec(line);
      if (!keyMatch) {
        // Not valid YAML frontmatter (e.g. prose between two horizontal rules)
        return { entries: null, body: text };
      }

      flushCurrent();
      const key = keyMatch[1].trim();
      const rest = keyMatch[2].trim();

      if (!rest) {
        currentKey = key;
        currentList = null;
        currentBlockLines = [];
      } else if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") {
        currentKey = key;
        currentList = null;
        currentBlockLines = [];
      } else {
        const arr = parseInlineArray(rest);
        entries.push({
          key,
          value: arr !== null ? arr : unquoteScalar(rest),
        });
      }
      continue;
    }

    // Indented line belongs to current key
    if (currentKey === null) {
      return { entries: null, body: text };
    }
    const listMatch = /^[ \t]+-\s+(.*)$/.exec(line);
    if (listMatch && (currentList !== null || (currentBlockLines !== null && currentBlockLines.length === 0))) {
      currentBlockLines = null;
      if (currentList === null) currentList = [];
      currentList.push(unquoteScalar(listMatch[1]));
    } else {
      if (currentBlockLines === null) currentBlockLines = [];
      currentBlockLines.push(trimmed);
    }
  }

  flushCurrent();

  if (entries.length === 0) {
    return { entries: null, body: text };
  }

  const body = text.slice(match[0].length);
  return { entries, body };
}
