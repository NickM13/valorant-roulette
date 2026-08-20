// Small randomness helpers shared by the FFA and 3v3 Retake Durable Objects.

export function shuffle<T>(items: T[]): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function sampleN<T>(items: T[], n: number): T[] {
  return shuffle(items).slice(0, n);
}

// Cryptographically-random string over an arbitrary alphabet (session
// codes), via rejection sampling so every character stays equally likely
// regardless of whether alphabet.length divides evenly into 256.
export function randomAlphabetString(alphabet: string, length: number): string {
  const max = Math.floor(256 / alphabet.length) * alphabet.length;
  const buf = new Uint8Array(1);
  let result = "";
  while (result.length < length) {
    crypto.getRandomValues(buf);
    if (buf[0] < max) result += alphabet[buf[0] % alphabet.length];
  }
  return result;
}
