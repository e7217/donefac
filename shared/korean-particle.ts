export type KoreanParticle = '을/를' | '이/가' | '은/는' | '과/와' | '으로/로';

const HANGUL_START = 0xac00;
const HANGUL_END = 0xd7a3;
const RIEUL_FINAL = 8;

/** Appends the particle form that matches the word's final syllable (e.g. 스프린트를, 모듈을). */
export function withParticle(word: string, particle: KoreanParticle): string {
  const [afterConsonant, afterVowel] = particle.split('/');
  const code = word.charCodeAt(word.length - 1);
  if (!(code >= HANGUL_START && code <= HANGUL_END)) return `${word}${afterConsonant}(${afterVowel})`;
  const final = (code - HANGUL_START) % 28;
  const consonant = particle === '으로/로' ? final !== 0 && final !== RIEUL_FINAL : final !== 0;
  return word + (consonant ? afterConsonant : afterVowel);
}
