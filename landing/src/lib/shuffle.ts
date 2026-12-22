/** Keep the settled prefix in place while shuffling the remaining letters. */
export function shuffleSuffix(text: string, fixed: number): string {
  const letters = text.split('');
  for (let i = fixed; i < letters.length - 1; i++) {
    const j = i + 1 + Math.floor(Math.random() * (letters.length - i - 1));
    [letters[i], letters[j]] = [letters[j], letters[i]];
  }
  return letters.join('');
}
