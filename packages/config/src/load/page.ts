import type { PageTarget } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import { short } from '@sacty/domain/policy';

import { validRef } from '../secrets.js';

const sitePattern = /^https:\/\/[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/;
const mockPattern = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/;
const contentPattern = /^[1-9][0-9]{0,18}$/;
const notionPattern = /^[a-f0-9]{8}(-?)[a-f0-9]{4}\1[a-f0-9]{4}\1[a-f0-9]{4}\1[a-f0-9]{12}$/i;
// A bare address. A colon would end the user name of the basic authentication.
const emailPattern = /^[\w!#$%&'*+/=?^`{|}~-]+(\.[\w!#$%&'*+/=?^`{|}~-]+)*@[a-z0-9-]+(\.[a-z0-9-]+)*$/i;

/** The normal form of a page ID, or an empty string if the ID is invalid. */
export function pageId({ provider }: Pick<PageTarget, 'provider'>, id: string): string {
  if (provider === 'confluence') return contentPattern.test(id) ? id : '';
  if (!notionPattern.test(id)) return '';
  const digits = id.toLowerCase().replaceAll('-', '');
  return [
    digits.slice(0, 8),
    digits.slice(8, 12),
    digits.slice(12, 16),
    digits.slice(16, 20),
    digits.slice(20),
  ].join('-');
}

/** Identifies the published page. Two targets must never share it. */
export function destination(target: PageTarget): string {
  const { provider, site, mock_url: mock, space, title } = target;
  return digest([provider, site, mock, space, pageId(target, target.parent), title]);
}

export function validatePageTarget(target: PageTarget): void {
  const { title } = target;
  if (!short(title, 120) || title !== title.trim() || pageId(target, target.parent) === '') {
    throw new Error('公開用の短い題名と親ページの ID が必要です');
  }
  if (target.mock_url !== '') checkMock(target);
  else if (!validRef(target.secret)) throw new Error('認証情報の参照名が必要です');

  if (target.provider === 'notion') {
    if (target.site !== '' || target.space !== '' || target.email !== '') {
      throw new Error('公開先が Notion の場合はサイト、スペース、メールは指定しません');
    }
    return;
  }
  if (!contentPattern.test(target.space)) throw new Error('スペースの ID が必要です');
  if (target.mock_url === '' && !(sitePattern.test(target.site) && emailPattern.test(target.email))) {
    throw new Error('公開先の Confluence Cloud サイトとアカウントのメールアドレスが必要です');
  }
}

function checkMock({ mock_url: url, secret, email, site }: PageTarget): void {
  const port = mockPattern.exec(url)?.[1];
  if (port === undefined || Number(port) > 65_535 || secret !== '' || email !== '' || site !== '') {
    throw new Error('模擬先は http://127.0.0.1 とポートを指定し、実際の接続設定は省いてください');
  }
}
