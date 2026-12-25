/** Extract the JSON answer string while streaming; memory operations remain invisible until completion. */
export function streamingAnswer(raw: string) {
  const m = /"answerMarkdown"\s*:\s*"/.exec(raw);
  if (!m) return '';
  let out = '';
  for (let i = m.index + m[0].length; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') break;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    const escapes: Record<string, string> = {
      n: '\n',
      r: '\r',
      t: '\t',
      b: '\b',
      f: '\f',
      '"': '"',
      '\\': '\\',
      '/': '/',
    };
    if (next === 'u') {
      const hex = raw.slice(i + 1, i + 5);
      if (!/^[a-f\d]{4}$/i.test(hex)) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else if (next in escapes) out += escapes[next];
    else break;
  }
  return out;
}
