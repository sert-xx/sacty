import type { Page } from '@sacty/contracts/policy';

import { editionLabel } from './service.js';

/** The named characters of XHTML, as runs that start at a code point. */
const entityRuns: readonly (readonly [number, string])[] = [
  [34, 'quot'],
  [38, 'amp apos'],
  [60, 'lt'],
  [62, 'gt'],
  [160, 'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr'],
  [176, 'deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest'],
  [192, 'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml'],
  [204, 'Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times'],
  [216, 'Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig'],
  [224, 'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml'],
  [236, 'igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide'],
  [248, 'oslash ugrave uacute ucirc uuml yacute thorn yuml'],
  [338, 'OElig oelig'],
  [352, 'Scaron scaron'],
  [376, 'Yuml'],
  [402, 'fnof'],
  [710, 'circ'],
  [732, 'tilde'],
  [913, 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho'],
  [931, 'Sigma Tau Upsilon Phi Chi Psi Omega'],
  [945, 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho'],
  [962, 'sigmaf sigma tau upsilon phi chi psi omega'],
  [977, 'thetasym upsih'],
  [982, 'piv'],
  [8194, 'ensp emsp'],
  [8201, 'thinsp'],
  [8204, 'zwnj zwj lrm rlm'],
  [8211, 'ndash mdash'],
  [8216, 'lsquo rsquo sbquo'],
  [8220, 'ldquo rdquo bdquo'],
  [8224, 'dagger Dagger bull'],
  [8230, 'hellip'],
  [8240, 'permil'],
  [8242, 'prime Prime'],
  [8249, 'lsaquo rsaquo'],
  [8254, 'oline'],
  [8260, 'frasl'],
  [8364, 'euro'],
  [8465, 'image'],
  [8472, 'weierp'],
  [8476, 'real'],
  [8482, 'trade'],
  [8501, 'alefsym'],
  [8592, 'larr uarr rarr darr harr'],
  [8629, 'crarr'],
  [8656, 'lArr uArr rArr dArr hArr'],
  [8704, 'forall'],
  [8706, 'part exist'],
  [8709, 'empty'],
  [8711, 'nabla isin notin'],
  [8715, 'ni'],
  [8719, 'prod'],
  [8721, 'sum minus'],
  [8727, 'lowast'],
  [8730, 'radic'],
  [8733, 'prop infin'],
  [8736, 'ang'],
  [8743, 'and or cap cup int'],
  [8756, 'there4'],
  [8764, 'sim'],
  [8773, 'cong'],
  [8776, 'asymp'],
  [8800, 'ne equiv'],
  [8804, 'le ge'],
  [8834, 'sub sup nsub'],
  [8838, 'sube supe'],
  [8853, 'oplus'],
  [8855, 'otimes'],
  [8869, 'perp'],
  [8901, 'sdot'],
  [8968, 'lceil rceil lfloor rfloor'],
  [9001, 'lang rang'],
  [9674, 'loz'],
  [9824, 'spades'],
  [9827, 'clubs'],
  [9829, 'hearts diams'],
];

const entities: ReadonlyMap<string, number> = new Map(
  entityRuns.flatMap(([start, names]) =>
    names.split(' ').map((name, i): [string, number] => [name, start + i]),
  ),
);

/** Uses paragraphs and second-level headings only. The text itself is never markup. */
export function renderStorage({ intro, sections }: Page, edition: string): string {
  const blocks = [element('p', intro)];
  for (const { heading, paragraphs } of sections) {
    blocks.push(element('h2', heading), ...paragraphs.map((text) => element('p', text)));
  }
  return [...blocks, element('p', editionLabel(edition))].join('');
}

/**
 * Accepts another spelling of the same characters and space between blocks.
 * Any other element, attribute, comment or stray text makes the page different.
 */
export function sameStorage(got: string, want: string): boolean {
  if (got === want) return true;
  const blocks: string[] = [];
  let end = 0;
  for (const [block, name = '', text = ''] of got.matchAll(/[ \t\r\n]*<(p|h2)>([^<]*)<\/\1>[ \t\r\n]*/gy)) {
    blocks.push(element(name, decode(text)));
    end += block.length;
  }
  return end === got.length && blocks.join('') === want;
}

function element(name: string, text: string): string {
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<${name}>${escaped}</${name}>`;
}

/** An invalid reference becomes a character that no page may contain. */
function decode(text: string): string {
  return text.replace(
    /&(?:#([0-9]{1,7});|#x([0-9a-fA-F]{1,6});|([a-zA-Z][a-zA-Z0-9]*);)?/g,
    (_match: string, decimal?: string, hex?: string, name?: string) => {
      let code = entities.get(name ?? '') ?? 0;
      if (decimal !== undefined) code = Number(decimal);
      if (hex !== undefined) code = Number.parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : '\0';
    },
  );
}
