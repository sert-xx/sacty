import { digest } from '@sacty/contracts/digest';
import type { JiraSite, Match } from '@sacty/contracts/automation';
import type { Jira } from '@sacty/application/ports';
import type { Secrets } from '@sacty/config/secrets';
import {
  bad,
  client,
  document,
  prose,
  row,
  rows,
  value,
  account,
  type Row,
  type Request,
} from './jira/wire.js';

function ticketId(raw: unknown) {
  const key = value(raw);
  return /^(?:[1-9]\d*|[A-Z][A-Z0-9_]*-[1-9]\d*)$/.test(key) ? key : bad();
}
function identity(site: JiraSite, item: Row) {
  const id = ticketId(item.id),
    key = ticketId(item.key),
    fields = row(item.fields);
  const space = key.split('-')[0];
  if (!/^\d+$/.test(id) || !key.includes('-') || (site.spaces && !site.spaces.includes(space)))
    throw new Error('登録した Jira プロジェクトのチケットを選んでください');
  const url = site.url + '/browse/' + key;
  const updated = Date.parse(value(fields.updated));
  if (!Number.isFinite(updated)) bad();
  return {
    id,
    key,
    url,
    title: value(fields.summary),
    author: fields.reporter ? account(site, fields.reporter) : '',
    updated,
  };
}
async function comments(get: Request, id: string): Promise<Row[]> {
  const result: Row[] = [];
  for (;;) {
    const data = await get('/issue/' + ticketId(id) + '/comment?startAt=' + result.length + '&maxResults=100');
    const entries = rows(data.comments);
    if (data.startAt !== result.length || !Number.isSafeInteger(data.total)) bad();
    result.push(...entries);
    if (result.length === data.total) return result;
    if (!entries.length || result.length > Number(data.total)) bad();
  }
}

function links(fields: Row, site: JiraSite): string[] {
  const items: Row[] = fields.parent ? [row(fields.parent)] : [];
  for (const link of rows(fields.issuelinks ?? [])) {
    if (link.inwardIssue) items.push(row(link.inwardIssue));
    if (link.outwardIssue) items.push(row(link.outwardIssue));
  }
  return items.flatMap((t) => {
    const key = ticketId(t.key);
    if (site.spaces && !site.spaces.includes(key.split('-')[0])) return [];
    const label = fields.parent === t ? '親' : '関連';
    return [label + ' ' + key + ' ' + prose(row(t.fields ?? {}).summary) + ' ' + site.url + '/browse/' + key];
  });
}
export function createJira(secrets: Secrets): Jira {
  return {
    async search(site, rule, signal) {
      if (site.spaces && !site.spaces.includes(rule.space))
        throw new Error('Jira の対象プロジェクトを確認してください');
      const read = client(site, secrets, signal);
      const cloud = site.edition === 'cloud';
      const jql =
        [
          'project = "' + rule.space + '"',
          rule.label ? 'labels = "' + rule.label + '"' : '',
          rule.query ? '(' + rule.query + ')' : '',
        ]
          .filter(Boolean)
          .join(' AND ') + ' ORDER BY updated ASC, key ASC';
      const matches: Match[] = [];
      const cursors = new Set<string>();
      let next: string | undefined;
      for (;;) {
        const query = { jql, fields: ['summary', 'updated', 'reporter', 'labels'], maxResults: 100 };
        const result = await read(
          cloud ? '/search/jql' : '/search',
          cloud ? { ...query, nextPageToken: next } : { ...query, startAt: matches.length },
        );
        const entries = rows(result.issues);
        for (const item of entries) {
          const info = identity(site, item);
          if (
            !info.key.startsWith(rule.space + '-') ||
            (rule.label &&
              !(
                Array.isArray(row(item.fields).labels) &&
                (row(item.fields).labels as unknown[]).includes(rule.label)
              ))
          )
            bad();
          const eligible = !!info.author && rule.actors.includes(info.author);
          matches.push({
            ...info,
            at: info.updated,
            actor: info.author,
            eligible,
            reason: eligible ? undefined : 'Jira の報告者が信頼対象外です',
            fingerprint: digest([info.id, info.updated, info.author]),
          });
        }
        if (!cloud) {
          if (!Number.isSafeInteger(result.total) || result.startAt !== matches.length - entries.length) bad();
          if (result.total === matches.length) break;
          if (!entries.length || matches.length > Number(result.total)) bad();
        } else {
          if (result.isLast === true || (!result.nextPageToken && result.isLast !== false)) break;
          next = value(result.nextPageToken);
          if (cursors.has(next)) bad();
          cursors.add(next);
        }
      }
      if (new Set(matches.map((m) => m.id)).size !== matches.length) bad();
      return matches;
    },
    async read(site, keyOrId, signal) {
      const get = client(site, secrets, signal);
      const wanted = [
        'summary',
        'description',
        'reporter',
        'updated',
        'parent',
        'issuelinks',
        ...(site.acceptance ? [site.acceptance] : []),
      ];
      const item = await get('/issue/' + ticketId(keyOrId) + '?fields=' + wanted.join(','));
      const info = identity(site, item),
        fields = row(item.fields);
      if (/^\d+$/.test(keyOrId) && keyOrId !== info.id) bad();
      const entries = await comments(get, info.id);
      const criterion = site.acceptance ? prose(fields[site.acceptance]).trim() : '';
      const request = [
        info.key + ' ' + info.url,
        prose(fields.description),
        criterion && '受入条件\n' + criterion,
        ...links(fields, site),
        ...entries.flatMap((c) => {
          const message = prose(c.body);
          return /^Sacty · [\s\S]*\n\[Sacty result [0-9a-f]{32}\]\s*$/.test(message)
            ? []
            : [
                info.key +
                  ' コメント ' +
                  ticketId(c.id) +
                  ' · ' +
                  (c.author ? account(site, c.author) : '不明') +
                  '\n' +
                  message,
              ];
        }),
      ]
        .filter(Boolean)
        .join('\n\n');
      return {
        ...info,
        request,
        criteria: criterion
          ? criterion
              .split(/\n+/)
              .map((t) => t.trim())
              .filter(Boolean)
          : [],
      };
    },
    async actor(site, signal) {
      return account(site, await client(site, secrets, signal)('/myself'));
    },
    async find(site, id, message, actor, signal) {
      const entries = await comments(client(site, secrets, signal), id);
      const marker = message.trimEnd().split('\n').at(-1);
      const found = entries.find((c) => {
        if (!c.author || account(site, c.author) !== actor) return false;
        const text = prose(c.body).trim();
        return (
          text === message.trim() ||
          !!(marker && /^\[Sacty result [0-9a-f]{32}\]$/.test(marker) && text.split('\n').at(-1) === marker)
        );
      });
      return found ? ticketId(found.id) : undefined;
    },
    async post(site, id, message, signal) {
      const reply = await client(
        site,
        secrets,
        signal,
      )('/issue/' + ticketId(id) + '/comment', {
        body: site.edition === 'cloud' ? document(message) : message,
      });
      ticketId(reply.id);
    },
  };
}
