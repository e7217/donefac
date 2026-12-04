import test from 'node:test';
import assert from 'node:assert/strict';
import { AA_TEXT_CONTRAST, DARK_TEXT_HEX, LAYER_1_HEX, LIGHT_TEXT_HEX, contrastRatio, mixHex, parseHex, readableFill, readableTextOn, readableTint } from '../../shared/readable-color.js';

// Data colours seeded in server/seed.ts and shared/issue-schema.ts.
const DATA_COLORS = ['#5879ed', '#d79b56', '#a77bd4', '#409d89', '#db775f', '#8c70cb', '#b48a4b', '#a47b9a', '#8d8e5a', '#8b93a5', '#7792ab', '#5b9b83', '#428eaf'];

test('contrastRatio matches WCAG reference values', () => {
  assert.equal(contrastRatio('#000000', '#ffffff'), 21);
  assert.equal(contrastRatio('#ffffff', '#ffffff'), 1);
  assert.equal(Math.round(contrastRatio('#5879ed', '#ffffff')! * 100) / 100, 3.91);
  assert.equal(contrastRatio('var(--chart-7)', '#ffffff'), null);
  assert.deepEqual(parseHex('#abc'), [170, 187, 204]);
  assert.equal(parseHex('rgb(1 2 3)'), null);
});

test('mixHex follows color-mix in srgb', () => {
  assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(mixHex('#5879ed', '#ffffff', 1), '#5879ed');
  assert.equal(mixHex('#5879ed', '#ffffff', 0), '#ffffff');
});

test('readableTextOn picks white on dark fills and near-black on light fills', () => {
  assert.equal(readableTextOn('#263338'), LIGHT_TEXT_HEX);
  assert.equal(readableTextOn('#177c72'), LIGHT_TEXT_HEX);
  assert.equal(readableTextOn('#f2f5f3'), DARK_TEXT_HEX);
  assert.equal(readableTextOn('#d79b56'), DARK_TEXT_HEX);
  assert.equal(readableTextOn('not-a-colour'), LIGHT_TEXT_HEX);
  for (const color of DATA_COLORS) {
    const chosen = contrastRatio(readableTextOn(color), color)!;
    const best = Math.max(contrastRatio(LIGHT_TEXT_HEX, color)!, contrastRatio(DARK_TEXT_HEX, color)!);
    assert.ok(chosen >= AA_TEXT_CONTRAST || chosen === best, color);
  }
  // Mid-tone fills such as #5879ed pass with neither text colour; readableFill covers them.
  assert.ok(Math.max(contrastRatio(LIGHT_TEXT_HEX, '#5879ed')!, contrastRatio(DARK_TEXT_HEX, '#5879ed')!) < AA_TEXT_CONTRAST);
});

test('readableTint keeps colours that already pass and darkens the rest only as far as needed', () => {
  assert.equal(readableTint('#177C72'), '#177c72');
  for (const color of DATA_COLORS) {
    const onWhite = readableTint(color);
    assert.ok(contrastRatio(onWhite, '#ffffff')! >= AA_TEXT_CONTRAST, `${color} → ${onWhite}`);
    assert.ok(contrastRatio(onWhite, '#ffffff')! < AA_TEXT_CONTRAST + 0.6, `${color} → ${onWhite} darkened too far`);
    const tint = mixHex(color, '#ffffff', 0.13);
    const onTint = readableTint(color, [tint, LAYER_1_HEX]);
    assert.ok(contrastRatio(onTint, tint)! >= AA_TEXT_CONTRAST && contrastRatio(onTint, LAYER_1_HEX)! >= AA_TEXT_CONTRAST, `${color} on tint`);
  }
});

test('readableTint keeps the hue when darkening', () => {
  const [r, g, b] = parseHex(readableTint('#5879ed'))!;
  assert.ok(b > r && b > g, 'blue stays blue');
  const [r2, g2, b2] = parseHex(readableTint('#d79b56'))!;
  assert.ok(r2 > g2 && g2 > b2, 'orange stays orange');
});

test('readableTint lightens on dark surfaces and passes non-hex values through', () => {
  const light = readableTint('#5879ed', '#24312d');
  assert.ok(contrastRatio(light, '#24312d')! >= AA_TEXT_CONTRAST);
  assert.equal(readableTint('var(--chart-7)'), 'var(--chart-7)');
  assert.equal(readableTint(undefined), '');
});

test('readableFill keeps white initials readable on every data colour', () => {
  for (const color of DATA_COLORS) assert.ok(contrastRatio(LIGHT_TEXT_HEX, readableFill(color))! >= AA_TEXT_CONTRAST, color);
  assert.equal(readableFill('var(--chart-7)'), 'var(--chart-7)');
});
