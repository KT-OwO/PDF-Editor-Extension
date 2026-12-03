import { describe, expect, it } from 'vitest';
import manifest from '../package.json';
import english from '../package.nls.json';
import japanese from '../package.nls.ja.json';
import { editorLocaleFor } from '../src/shared/locale';

describe('extension display language', () => {
  it.each(['ja', 'ja-JP'])('uses Japanese for %s', language => {
    expect(editorLocaleFor(language)).toBe('ja');
  });

  it.each(['en', 'en-US', 'fr', 'zh-CN', 'ko', ''])('uses English for %s', language => {
    expect(editorLocaleFor(language)).toBe('en');
  });

  it('provides both translations for all manifest placeholders', () => {
    const keys = new Set([...JSON.stringify(manifest).matchAll(/"%([^"%]+)%"/g)].map(match => match[1]));
    expect(keys.size).toBeGreaterThan(0);
    expect(new Set(Object.keys(english))).toEqual(keys);
    expect(new Set(Object.keys(japanese))).toEqual(keys);
  });
});
