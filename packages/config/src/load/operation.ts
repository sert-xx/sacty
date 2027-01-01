import { namePattern } from '@sacty/contracts/config';
import type { Registration } from '@sacty/contracts/operations';
import { validRef, checkUrl } from '../secrets.js';
import { validImage } from './backend.js';
import { fields, list, oneOf, text, type Decoder } from './decode.js';

const decode = fields<Registration>({
  project: text,
  project_url: text,
  backend: text,
  label: text,
  effect: text,
  route: oneOf('standard', 'external', 'disabled'),
  proxy_image: text,
  adapter: oneOf('confluence', 'json-field'),
  resource: text,
  field: text,
  secret: text,
  values: list(text),
});

export const registration: Decoder<Registration> = (node, path) => {
  const entry = decode(node, path);
  const {
    project,
    project_url,
    backend,
    label,
    effect,
    route,
    proxy_image,
    adapter,
    resource,
    field,
    secret,
    values,
  } = entry;
  const line = (value: string) =>
    value.trim() === value && value.length > 0 && value.length <= 500 && !/\p{Cc}/u.test(value);
  if (
    !project ||
    !namePattern.test(project) ||
    !backend ||
    !namePattern.test(backend) ||
    !label ||
    !line(label) ||
    label.length > 100 ||
    !effect ||
    !line(effect) ||
    !route ||
    !adapter ||
    !resource ||
    (project_url !== undefined && !line(project_url))
  )
    throw new Error(path + ' にプロジェクト、実行先、対象、変更の影響、接続方法を指定してください');
  if (route === 'external' ? !proxy_image || !validImage(proxy_image) : proxy_image !== undefined)
    throw new Error(path + ' の proxy_image は external のときだけ必要です');
  if (
    values &&
    (!values.length || values.length > 100 || !values.every(line) || new Set(values).size !== values.length)
  )
    throw new Error(path + ' の選択肢を重複のない短い文字列で指定してください');
  if (adapter === 'json-field') {
    if (
      !field ||
      !namePattern.test(field) ||
      ['constructor', '__proto__', 'prototype'].includes(field) ||
      !checkUrl(resource) ||
      new URL(resource).href !== resource ||
      !/^\/[\w./~-]+$/.test(new URL(resource).pathname) ||
      (route === 'standard' ? !secret || !validRef(secret) : secret !== undefined) ||
      (resource.startsWith('http:') && !resource.startsWith('http://127.0.0.1:'))
    )
      throw new Error(path + ' の HTTPS リソース、項目名と認証情報の参照を確認してください');
  } else if (!namePattern.test(resource) || field !== undefined || secret !== undefined) {
    throw new Error(path + ' に登録済みの専用ページの名前だけを指定してください');
  }
  return { ...entry, project, backend, label, effect, route, adapter, resource };
};
