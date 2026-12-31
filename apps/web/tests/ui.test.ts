import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { cn } from 'cn';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrandMark } from '@/components/brand-mark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

test('ボタンは既定でフォームを送信せず、指定したときだけ送信する', () => {
  assert.match(renderToStaticMarkup(createElement(Button, null, '保存')), /type="button"/);
  assert.match(renderToStaticMarkup(createElement(Button, { type: 'submit' }, '保存')), /type="submit"/);
});

test('呼び出し側のクラスが、部品の既定のクラスより優先される', () => {
  const html = renderToStaticMarkup(createElement(Button, { className: 'h-12' }, '保存'));
  assert.match(html, /\bh-12\b/);
  assert.doesNotMatch(html, /\bh-9\b/);
});

test('shadcn/ui で追加する部品も、今の部品と同じ cn を使う', async () => {
  const config = JSON.parse(await readFile(new URL('../components.json', import.meta.url), 'utf8'));
  const utils = await import(config.aliases.utils);
  assert.equal(utils.cn, cn);
});

test('入力欄とバッジは、渡した属性と内容を出力する', () => {
  assert.match(renderToStaticMarkup(createElement(Input, { id: 'title', required: true })), /id="title"/);
  assert.match(renderToStaticMarkup(createElement(Badge, { variant: 'outline' }, '確認待ち')), /確認待ち/);
});

test('画面のマークは、ファビコンと同じ形と色で、読み上げない', async () => {
  const shapes = (svg: string) => [
    /viewBox="[^"]*"/.exec(svg)?.[0],
    ...[...svg.matchAll(/<(?:rect|path|circle)\b[^>]*?(?=\/?>)/g)].map(([shape]) => shape.trim()),
  ];
  const icon = await readFile(new URL('../public/brand.svg', import.meta.url), 'utf8');
  const mark = renderToStaticMarkup(createElement(BrandMark, { className: 'size-7' }));
  assert.equal(shapes(icon).length, 5);
  assert.deepEqual(shapes(mark), shapes(icon));
  assert.match(mark, /^<svg [^>]*aria-hidden="true"[^>]*class="size-7"/);
});

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 明色、暗色の順に、:root で宣言した色を返す。 */
async function themes(): Promise<Map<string, string>[]> {
  const css = await readFile(new URL('../src/app/globals.css', import.meta.url), 'utf8');
  return [...css.matchAll(/:root \{([^}]*)\}/g)].map((root) => {
    const declarations = [...root[1].matchAll(/--([\w-]+): (#[\da-f]{6,8});/g)];
    return new Map<string, string>(declarations.map((match) => [match[1], match[2]]));
  });
}

function assertContrast(colors: Map<string, string>, pairs: string[][], minimum: number, theme: string) {
  const color = (name: string) => {
    const value = colors.get(name);
    assert.ok(value, `${theme}: ${name} が未定義です`);
    return value;
  };
  for (const [front, surface] of pairs) {
    const [light, dark] = [luminance(color(front)), luminance(color(surface))].sort((a, b) => b - a);
    const ratio = (light + 0.05) / (dark + 0.05);
    assert.ok(ratio >= minimum, `${theme}: ${front} / ${surface}: ${ratio.toFixed(2)}`);
  }
}

test('暗色でも、明色と同じ名前の色をすべて定義する', async () => {
  const [light, dark, ...rest] = await themes();
  assert.equal(rest.length, 0);
  assert.ok(light.size > 0);
  assert.deepEqual([...dark.keys()], [...light.keys()]);
});

test('文字と背景の組み合わせは、明色と暗色の両方で WCAG AA のコントラスト比を満たす', async () => {
  const [light, dark] = await themes();
  const pairs = [
    ['foreground', 'background'],
    ['foreground', 'muted'],
    ['heading', 'background'],
    ['heading', 'popover'],
    ['muted-foreground', 'background'],
    ['muted-foreground', 'muted'],
    ['muted-foreground', 'popover'],
    ['placeholder', 'background'],
    ['primary', 'background'],
    ['primary', 'muted'],
    ['primary', 'popover'],
    ['primary-foreground', 'primary'],
    ['secondary-foreground', 'secondary'],
    ['accent-foreground', 'accent'],
    ['popover-foreground', 'popover'],
    ...['success', 'info', 'warning', 'destructive'].flatMap((tone) => [
      [tone, 'background'],
      [tone, 'muted'],
      [tone, 'popover'],
      [tone, `${tone}-subtle`],
      ['foreground', `${tone}-subtle`],
    ]),
  ];
  assertContrast(light, pairs, 4.5, '明色');
  assertContrast(dark, pairs, 4.5, '暗色');
});

test('入力欄の輪郭とフォーカスの色は、明色と暗色の両方で背景と見分けられる', async () => {
  const [light, dark] = await themes();
  const pairs = ['input', 'ring'].flatMap((line) => [
    [line, 'background'],
    [line, 'muted'],
    [line, 'popover'],
  ]);
  assertContrast(light, pairs, 3, '明色');
  assertContrast(dark, pairs, 3, '暗色');
});

test('主ボタンの文字は、ポインターを重ねて背景が 90% の濃さになっても読める', async () => {
  const channels = (hex: string) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
  const [light, dark] = await themes();
  for (const [theme, colors] of Object.entries({ 明色: light, 暗色: dark })) {
    for (const surface of ['background', 'popover']) {
      const below = channels(colors.get(surface) ?? '');
      const mixed = channels(colors.get('primary') ?? '').map((value, index) =>
        Math.round(value * 0.9 + below[index] * 0.1)
          .toString(16)
          .padStart(2, '0'),
      );
      const hovered = new Map([...colors, ['hovered', `#${mixed.join('')}`]]);
      assertContrast(hovered, [['primary-foreground', 'hovered']], 4.5, `${theme}（${surface}）`);
    }
  }
});
