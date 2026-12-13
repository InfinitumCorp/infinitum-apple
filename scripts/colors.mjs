// The product UI is black, white and grey only. Finds colour values with a hue in CSS
// declarations (a stylesheet, or a page's <style> blocks and style="" attributes).

const NAMED = /(?<![-\w])(accentcolor|aqua|aquamarine|azure|beige|blue|blueviolet|brown|chartreuse|chocolate|coral|cornflowerblue|crimson|cyan|fuchsia|gold|goldenrod|green|hotpink|indigo|ivory|khaki|lavender|lightblue|lightgreen|lime|limegreen|linktext|magenta|maroon|navy|olive|orange|orchid|pink|plum|purple|rebeccapurple|red|royalblue|salmon|skyblue|slateblue|steelblue|tan|teal|tomato|turquoise|violet|yellow)(?![-\w(])/gi;

const greyHex = (digits) => {
  const full = digits.length < 6 ? [...digits].map((c) => c + c).join("") : digits;
  const [r, g, b] = [0, 2, 4].map((i) => full.slice(i, i + 2).toLowerCase());
  return r === g && g === b;
};

const greyFunction = (name, args) => {
  const parts = args.split(/[\s,/]+/).filter(Boolean);
  if (/^rgba?$/i.test(name)) return parts[0] === parts[1] && parts[1] === parts[2];
  if (/^hsla?$/i.test(name)) return parseFloat(parts[1]) === 0;
  return false; // lab(), lch(), oklch(), color(), ...: write a plain grey instead
};

/** The CSS in a file: all of a stylesheet; only the style blocks and attributes of a page. */
const cssOf = (text, file) => {
  if (!file.endsWith(".html")) return text;
  const blocks = [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  const attrs = [...text.matchAll(/\sstyle\s*=\s*(["'])([\s\S]*?)\1/gi)].map((m) => `{${m[2]}}`);
  return [...blocks, ...attrs].join("\n");
};

/** Every coloured (non-grey) value used in the file, as written. */
export function colouredValues(text, file = "style.css") {
  const css = cssOf(String(text), file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(["'])(?:(?!\1)[^\\\n]|\\.)*\1/g, '""');
  const found = [];
  // A declaration ends at ; or } (a selector such as a:hover ends at {, so it isn't read).
  for (const [, , value] of `${css};`.matchAll(/([-\w]+)\s*:\s*([^;{}]*)(?=[;}])/g)) {
    for (const m of value.matchAll(/#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![-\w])/gi)) {
      if (!greyHex(m[1])) found.push(m[0]);
    }
    for (const m of value.matchAll(/(?<![-\w])(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([^()]*)\)/gi)) {
      if (!greyFunction(m[1], m[2])) found.push(m[0]);
    }
    for (const m of value.matchAll(NAMED)) found.push(m[0]);
  }
  return found;
}
