// Local-only Confluence and Notion fixtures, shared by CLI and browser tests.
// Everything is held in memory. Only the synthetic mock credential is accepted.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';

export const parent = '11111111-1111-1111-1111-111111111111';
export const child = '22222222-2222-2222-2222-222222222222';

export async function pageServer() {
  const pages = new Map();
  const state = { pages, attempts: 0, fault: '', error: null };
  const server = createServer(async (req, res) => {
    const send = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const notion = url.pathname.startsWith('/v1/');
      const base = notion ? '/v1/pages' : '/wiki/api/v2/pages';
      const id = notion ? child : '81';
      const path = base + '/' + id;
      const p = pages.get(base);
      const markdown = () => ({
        object: 'page_markdown',
        id,
        markdown: p.body,
        truncated: false,
        unknown_block_ids: [],
      });
      if (notion) {
        assert.equal(req.headers['notion-version'], '2026-12-01');
        if (req.headers.authorization !== 'Bearer mock-only') return send({}, 401);
      } else if (
        req.headers.authorization !==
        'Basic ' + Buffer.from('test@example.invalid:mock-only').toString('base64')
      )
        return send({}, 401);
      if (req.method === 'GET') {
        if (notion && url.pathname === '/v1/blocks/' + parent + '/children') {
          const results = p ? [{ object: 'block', type: 'child_page', child_page: { title: p.title } }] : [];
          return send({ results, has_more: false, next_cursor: null });
        }
        if (!notion && url.pathname === base) {
          assert.equal(url.searchParams.get('space-id'), '7');
          return send({ results: p && p.title === url.searchParams.get('title') ? [{ id }] : [] });
        }
        if (!p) return send({}, 404);
        if (url.pathname === path + '/markdown' && notion) {
          assert.equal(url.searchParams.get('markdown_version'), 'v2');
          return send(markdown());
        }
        if (url.pathname !== path) return send({}, 404);
        if (notion)
          return send({
            object: 'page',
            id,
            in_trash: false,
            parent: { type: 'page_id', page_id: parent },
            last_edited_time: new Date(Date.UTC(2026, 11, 1, 0, p.version)).toISOString(),
            properties: { title: { type: 'title', title: [{ type: 'text', plain_text: p.title }] } },
          });
        assert.equal(url.searchParams.get('body-format'), 'storage');
        if (url.searchParams.get('get-draft')) return send({}, 404);
        return send({
          id,
          status: 'current',
          parentId: '42',
          parentType: 'page',
          spaceId: '7',
          title: p.title,
          version: { number: p.version },
          body: { storage: { value: p.body } },
        });
      }
      let body = '';
      for await (const bytes of req) {
        body += bytes;
        if (body.length > 2_000_000) return send({}, 413);
      }
      const doc = JSON.parse(body);
      state.attempts++;
      if (state.fault === 'conflict') return send({}, 409);
      if (req.method === 'POST' && url.pathname === base) {
        assert(!p, 'duplicate creation');
        if (notion) {
          assert.equal(doc.parent.page_id, parent);
          assert.equal(doc.markdown_version, 'v2');
          pages.set(base, {
            title: doc.properties.title.title[0].text.content,
            body: doc.markdown,
            version: 1,
          });
        } else {
          assert.equal(doc.spaceId, '7');
          assert.equal(doc.parentId, '42');
          assert.equal(doc.status, 'current');
          assert.equal(doc.body.representation, 'storage');
          pages.set(base, { title: doc.title, body: doc.body.value, version: 1 });
        }
      } else if (notion && req.method === 'PATCH' && url.pathname === path + '/markdown') {
        assert.equal(doc.type, 'update_content');
        assert.equal(doc.markdown_version, 'v2');
        const [entry] = doc.update_content.content_updates;
        if (state.fault === 'warning' || entry.old_str !== p.body)
          return send({ ...markdown(), warnings: [{ message: 'unmatched' }] });
        p.body = entry.new_str;
        p.version++;
      } else if (!notion && req.method === 'PUT' && url.pathname === path) {
        if (doc.version.number !== p.version + 1) return send({}, 409);
        assert.equal(doc.id, id);
        assert.equal(doc.title, p.title);
        p.body = doc.body.value;
        p.version++;
      } else {
        return send({}, 405);
      }
      if (state.fault === 'lost') return res.destroy();
      return send(notion && p ? markdown() : { id, object: 'page' });
    } catch (err) {
      state.error = err;
      if (!res.headersSent) send({}, 400);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  state.url = 'http://127.0.0.1:' + server.address().port;
  state.close = () => server.close();
  state.yaml = `    pages:
      guide:
        provider: confluence
        title: ご利用ガイド
        space: "7"
        parent: "42"
        mock_url: ${state.url}
      manual:
        provider: notion
        title: はじめての操作
        parent: "${parent}"
        mock_url: ${state.url}
`;
  return state;
}
