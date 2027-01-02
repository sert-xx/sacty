import { namePattern } from '@sacty/contracts/config';
import type { ApiSite } from '@sacty/contracts/services';
import { checkUrl, validRef } from '../secrets.js';

export function apiSite(site: ApiSite, name: string): ApiSite {
  const { projects, url, token, email, proxy, route } = site;
  if (
    !namePattern.test(name) ||
    !projects.length ||
    projects.some((p) => !namePattern.test(p)) ||
    !checkUrl(url) ||
    !/^[-\w./~]*$/.test(new URL(url).pathname) ||
    new URL(url).search ||
    new URL(url).hash
  )
    throw new Error('サービスの接続名、プロジェクトと HTTPS のベース URL を確認してください');
  if (route === 'external') {
    if (
      token !== undefined ||
      email !== undefined ||
      !proxy ||
      !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}(?:\/[-\w.~]+)*\/?$/.test(proxy) ||
      !checkUrl(proxy)
    )
      throw new Error('external には認証情報を含まないループバックの proxy を指定してください');
    return { ...site, url: url.replace(/\/+$/, ''), proxy: proxy.replace(/\/+$/, '') };
  }
  if (
    proxy !== undefined ||
    (route !== 'disabled' && route !== 'standard') ||
    (token !== undefined && (!validRef(token) || !/^(env:|op:\/\/)/.test(token))) ||
    (email !== undefined && (!token || !/^[^\s:@]+@[^\s:@]+$/.test(email))) ||
    (route === 'standard' && !token)
  )
    throw new Error('サービスの経路と token の参照、必要なら email を確認してください');
  return { ...site, url: url.replace(/\/+$/, '') };
}
