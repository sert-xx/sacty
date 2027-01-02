import { checkServiceProxy } from './service-proxy.js';
import { namePattern } from '@sacty/contracts/config';
import type { ConfluenceSite } from '@sacty/contracts/services';
import { checkUrl, validRef } from '../secrets.js';

export function confluenceSite(site: ConfluenceSite, name: string): ConfluenceSite {
  const { url, projects, email, token } = site;
  if (
    !namePattern.test(name) ||
    !checkUrl(url) ||
    new URL(url).origin !== url.replace(/\/$/, '') ||
    !projects.length ||
    projects.some((p) => !namePattern.test(p))
  )
    throw new Error('Confluence の接続名、サイトのオリジンとプロジェクトを確認してください');
  if (
    !checkServiceProxy(site) &&
    (!email ||
      !/^[^\s:@]+@[^\s:@]+$/.test(email) ||
      !token ||
      !validRef(token) ||
      !/^(env:|op:\/\/)/.test(token))
  ) {
    throw new Error('Confluence の email と token の参照を指定してください');
  }
  return { ...site, url: new URL(url).origin };
}
