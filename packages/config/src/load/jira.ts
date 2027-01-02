import { checkServiceProxy } from './service-proxy.js';
import { namePattern } from '@sacty/contracts/config';
import type { JiraSite } from '@sacty/contracts/automation';
import { checkUrl, validRef } from '../secrets.js';

export function jiraSite(input: JiraSite, name: string): JiraSite {
  const { url, projects, token, email, edition, acceptance, spaces } = input;
  if (
    !namePattern.test(name) ||
    !checkUrl(url) ||
    new URL(url).pathname.split('/').some((part) => !/^[-.A-Za-z0-9_~]*$/.test(part))
  )
    throw new Error('Jira の接続名と HTTPS の URL を確認してください。HTTP はループバック試験専用です');
  if (
    !projects.length ||
    projects.some((p) => !namePattern.test(p)) ||
    (spaces && (!spaces.length || spaces.some((s) => !/^[A-Z][A-Z0-9_]*$/.test(s))))
  )
    throw new Error('利用できるプロジェクトと Jira のプロジェクトキーを確認してください');
  if (!checkServiceProxy(input)) {
    if (!token || !validRef(token) || !/^(env:|op:\/\/)/.test(token))
      throw new Error('Jira の token には env: または op:// の参照を指定してください');
    if (edition === 'cloud' ? !email || !/^[^\s:@]+@[^\s:@]+$/.test(email) : email !== undefined)
      throw new Error('Jira Cloud にだけアカウントのメールアドレスを設定してください');
  }
  if (acceptance !== undefined && !/^customfield_[1-9]\d*$/.test(acceptance))
    throw new Error('Jira の受け入れ条件には customfield_ に続く番号を指定してください');
  return { ...input, url: new URL(url).href.replace(/\/+$/, '') };
}
