export type EditorLocale = 'ja' | 'en';

export function editorLocaleFor(language: string): EditorLocale {
  return /^ja(?:[-_]|$)/i.test(language) ? 'ja' : 'en';
}
