import { gradientColor, itemPlainText, itemTextFromSegments, itemTextProblems, parseItemText, parseMinecraftText } from '@mnm/shared-types';
import { describe, expect, it } from 'vitest';

const plain = { color: null, bold: false, italic: false, underlined: false, strikethrough: false, obfuscated: false };

describe('item text formatting', () => {
  it('parses legacy colours and styles', () => {
    expect(parseItemText('&aGreen &cRed')).toEqual([
      { ...plain, text: 'Green ', color: '#55FF55' },
      { ...plain, text: 'Red', color: '#FF5555' },
    ]);
    expect(parseItemText('&6&lGold')).toEqual([{ ...plain, text: 'Gold', color: '#FFAA00', bold: true }]);
    expect(parseItemText('&oItalic&r plain')).toEqual([
      { ...plain, text: 'Italic', italic: true },
      { ...plain, text: ' plain' },
    ]);
  });

  it('parses HEX colours in every supported form', () => {
    expect(parseItemText('&#FF5555&lLegendary Sword')).toEqual([{ ...plain, text: 'Legendary Sword', color: '#FF5555', bold: true }]);
    expect(parseItemText('<#FF5555>Red</#FF5555> rest')).toEqual([
      { ...plain, text: 'Red', color: '#FF5555' },
      { ...plain, text: ' rest' },
    ]);
    expect(parseItemText('<color:#1e90ff>Blue')).toEqual([{ ...plain, text: 'Blue', color: '#1E90FF' }]);
  });

  it('treats a bare #RRGGBB as text', () => {
    expect(itemPlainText(parseItemText('#FF5555 Paint'))).toBe('#FF5555 Paint');
  });

  it('colours gradients per character, ending on the last stop', () => {
    const segments = parseItemText('<gradient:#FF0000:#0000FF>abc</gradient>!');
    expect(segments.map((s) => [s.text, s.color])).toEqual([
      ['a', '#FF0000'],
      ['b', '#800080'],
      ['c', '#0000FF'],
      ['!', null],
    ]);
    expect(parseItemText('<gradient:#FF0000:#0000FF><b>ab</b></gradient>').every((s) => s.bold)).toBe(true);
    expect(gradientColor(['#000000', '#FFFFFF', '#000000'], 1, 3)).toBe('#FFFFFF');
    expect(parseItemText('<rainbow>abcdef</rainbow>')).toHaveLength(6);
  });

  it('keeps an explicit colour inside a gradient', () => {
    const segments = parseItemText('<gradient:#FF0000:#0000FF>a<#00FF00>b</#00FF00>c</gradient>');
    expect(segments.find((s) => s.text === 'b')?.color).toBe('#00FF00');
  });

  it('keeps whitespace, supports escapes and negated styles', () => {
    expect(itemPlainText(parseItemText('  two  spaces '))).toBe('  two  spaces ');
    expect(itemPlainText(parseItemText('R\\&D \\<b>'))).toBe('R&D <b>');
    expect(parseItemText('<italic>a<!italic>b')).toEqual([
      { ...plain, text: 'a', italic: true },
      { ...plain, text: 'b' },
    ]);
  });

  it('does not change rank parsing (gradients, whitespace)', () => {
    expect(parseMinecraftText('<gradient:#FF0000:#0000FF>abc</gradient>')).toEqual([{ ...plain, text: 'abc', color: '#FF0000' }]);
    expect(parseMinecraftText('  a   b ')).toEqual([{ ...plain, text: 'a b' }]);
  });

  it('reports invalid HEX colours and colour names', () => {
    expect(itemTextProblems('&#FF55 short')).toEqual(['INVALID_HEX']);
    expect(itemTextProblems('<#GG0000>x')).toEqual(['INVALID_HEX']);
    expect(itemTextProblems('<gradient:#FF0000:#12>x')).toEqual(['INVALID_HEX']);
    expect(itemTextProblems('<color:reddish>x')).toEqual(['INVALID_COLOR']);
    expect(itemTextProblems('x'.repeat(513))).toContain('TOO_LONG');
    expect(itemTextProblems('&#FF5555&lOK <gradient:red:#0000FF>fine</gradient> R\\&D')).toEqual([]);
  });

  it('round-trips segments through editor text', () => {
    for (const input of [
      '&#FF5555&lLegendary Sword',
      '&aGreen &c&oRed italic&r plain',
      '<gradient:#FF0000:#0000FF>Rainbow Text</gradient>',
      '&l&nBold underlined &mand struck',
      'R\\&D \\<tag> back\\\\slash',
      '&#123456Custom &6Gold',
    ]) {
      const segments = parseItemText(input);
      expect(parseItemText(itemTextFromSegments(segments))).toEqual(segments);
    }
    expect(itemTextFromSegments(parseItemText('&#FF5555&lLegendary Sword'))).toBe('&c&lLegendary Sword');
  });
});
