import { describe, expect, it } from 'vitest';

import { isLongPassage, providerHost } from '../src/presentation';

describe('isLongPassage', () => {
  it('counts wide characters as two units', () => {
    expect(isLongPassage('a'.repeat(96))).toBe(false);
    expect(isLongPassage('月'.repeat(48))).toBe(false);
    expect(isLongPassage('月'.repeat(49))).toBe(true);
  });

  it('treats more than three lines as long', () => {
    expect(isLongPassage('一\n二\n三')).toBe(false);
    expect(isLongPassage('一\n二\n三\n四')).toBe(true);
  });
});

describe('providerHost', () => {
  it('shows only the host of the configured address', () => {
    expect(providerHost('https://api.example.test/v1')).toBe('api.example.test');
    expect(providerHost('https://user@llm.example.test:8443/v1?x=1')).toBe('llm.example.test:8443');
  });

  it('falls back to the address when it has no host', () => {
    expect(providerHost('not a url')).toBe('not a url');
  });
});
