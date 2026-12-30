import { describe, expect, it } from 'vitest';

import { validateAndNormalizeBlock } from './blocks';

describe('content block image URL validation', () => {
  it('accepts optional http and https image URLs and normalizes blanks to null', () => {
    expect(
      validateAndNormalizeBlock('content', {
        title: '  Agenda  ',
        body: '  Plan  ',
        image_url: '  https://example.com/agenda.png  ',
      }),
    ).toEqual({
      config: {
        title: 'Agenda',
        body: 'Plan',
        image_url: 'https://example.com/agenda.png',
      },
      errors: [],
    });

    expect(
      validateAndNormalizeBlock('content', { image_url: 'http://example.com/agenda.png' }).config,
    ).toEqual({
      title: '',
      body: '',
      image_url: 'http://example.com/agenda.png',
    });

    expect(validateAndNormalizeBlock('content', { image_url: '   ' }).config).toEqual({
      title: '',
      body: '',
      image_url: null,
    });
  });

  it('rejects non-http(s) and malformed image URLs', () => {
    for (const image_url of [
      'ftp://example.com/agenda.png',
      'javascript:alert(1)',
      'data:image/png;base64,abc',
      'https://',
      'https://example.com/agenda image.png',
    ]) {
      const result = validateAndNormalizeBlock('content', { image_url });
      expect(result.config).toBeNull();
      expect(result.errors).toContain('Image URL must be a valid http(s) URL.');
    }
  });
});
