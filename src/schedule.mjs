// A text scan for `on: schedule: - cron:` in a workflow file. Not a YAML parser.

function stripComment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if ((c === '"' || c === "'") && (i === 0 || /[\s[{,:]/.test(line[i - 1]))) quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

const cleanLines = (text) =>
  text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => stripComment(line).trimEnd())
    .filter((line) => line.trim());

const indentOf = (line) => line.length - line.trimStart().length;
const CRON = /(?:^|[\s{,[-])(['"]?)cron\1\s*:\s*[^\s,}\]]/;

// The value of `key` among lines that sit at `indent`: the rest of its line plus its nested lines.
function valueOf(lines, key, indent) {
  const re = new RegExp(`^(['"]?)${key}\\1\\s*:(?:\\s+(.*))?$`);
  const start = lines.findIndex((line) => indentOf(line) === indent && re.test(line.trim()));
  if (start === -1) return null;
  const nested = [];
  for (const line of lines.slice(start + 1)) {
    const depth = indentOf(line);
    // A list may sit at the same indent as its key.
    if (depth < indent || (depth === indent && !/^-(\s|$)/.test(line.trim()))) break;
    nested.push(line);
  }
  return { inline: re.exec(lines[start].trim())[2] ?? '', nested };
}

// The value of `schedule` in `{ push: {...}, schedule: [...] }`, looking only at the top level.
function flowSchedule(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (depth === 1 && /[{,]/.test(text[i - 1] ?? '')) {
      const match = /^\s*(['"]?)schedule\1\s*:/.exec(text.slice(i));
      if (match) {
        let end = i + match[0].length;
        for (let inner = 0; end < text.length; end++) {
          if (/[[{]/.test(text[end])) inner++;
          else if (/[\]}]/.test(text[end]) && --inner < 0) break;
          else if (text[end] === ',' && inner === 0) break;
        }
        return text.slice(i + match[0].length, end);
      }
    }
    if (/[[{]/.test(text[i])) depth++;
    else if (/[\]}]/.test(text[i])) depth--;
  }
  return '';
}

// True when the file's `on:` block has a schedule with a cron line.
export function hasSchedule(text) {
  const on = valueOf(cleanLines(text), 'on', 0);
  if (!on) return false;
  const flow = [on.inline, ...on.nested].join('\n').trim();
  if (flow.startsWith('{')) return CRON.test(flowSchedule(flow));
  if (!on.nested.length) return false;
  const schedule = valueOf(on.nested, 'schedule', indentOf(on.nested[0]));
  return schedule !== null && CRON.test([schedule.inline, ...schedule.nested].join('\n'));
}

// True when the file has a cron key anywhere outside comments. Used to tell "the schedule
// was removed" from "the scan above did not understand this file".
export const mentionsCron = (text) => CRON.test(cleanLines(text).join('\n'));
