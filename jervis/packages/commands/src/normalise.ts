// Text normalisation for the local grammar: lowercase, strip accents,
// number words to digits, unit aliases to canonical short units, whitespace
// collapsed. It must stay deterministic and offline.

const UNITS: Record<string, string> = {
  millimetre: "mm",
  millimetres: "mm",
  millimeter: "mm",
  millimeters: "mm",
  centimetre: "cm",
  centimetres: "cm",
  centimeter: "cm",
  centimeters: "cm",
  metre: "m",
  metres: "m",
  meter: "m",
  meters: "m",
  inch: "in",
  inches: "in",
};

const SMALL: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

export function normalise(input: string): string {
  const cleaned = input
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[“”„]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

  const words = cleaned
    .split(" ")
    .map((word) => {
      let token = word.replace(/^[^a-z0-9.]+|[^a-z0-9.%]+$/g, "");
      // Strip a sentence period but keep decimal points ("0.5", "50%").
      if (!/^\d+(?:\.\d+)?%?$/.test(token)) token = token.replace(/\.+$/, "");
      return token;
    })
    .filter(Boolean);

  const out: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const tens = TENS[word];
    if (tens !== undefined) {
      const next = words[index + 1];
      const unit = next ? SMALL[next] : undefined;
      if (unit !== undefined && unit < 10) {
        out.push(String(tens + unit));
        index += 1;
        continue;
      }
      out.push(String(tens));
      continue;
    }
    if (SMALL[word] !== undefined) {
      out.push(String(SMALL[word]));
      continue;
    }
    out.push(UNITS[word] ?? word);
  }

  return out.join(" ");
}
