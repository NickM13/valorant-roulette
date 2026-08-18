// Small pure randomness helpers shared by the FFA draft (sessionManager.ts)
// and the 3v3 Retake mode (retakeManager.ts).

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
