import { ChevronRight, CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { say } from '@/lib/locale';
import type { ContextMaterial, ContextVersion } from '@/lib/types';
import { describeGuidance, itemLabel, layerPlace, plural } from './model';

/** 開かなくても名前が見える、使えない連携の件数。 */
const shownFeatures = 3;

/**
 * 規約の採用結果。依頼に影響する点だけを開いて示し、根拠は読みたい人が開く。
 * 記録のない形式では何も出さず、取得元の一覧は呼ぶ側に任せる。
 */
export function GuidanceRecord({ material }: { material: ContextMaterial }) {
  const guidance = describeGuidance(material);
  if (!guidance) return null;
  const { adopted, blocked, denials, excluded, files, reserved, scripts, unavailable, warnings } = guidance;
  const versions = material.versions ?? [];
  const kept = adopted.filter(({ locked }) => locked).length;
  const denied = denials.reduce((total, { count }) => total + count, 0);
  const hidden = unavailable.length - shownFeatures;
  return (
    <section aria-label={say('規約の採用結果', 'Rules in use')} className="min-w-0 space-y-3 text-sm leading-6">
      <p>
        {say(
          `規約 ${guidance.rules} 件とスキル ${guidance.skills} 件を使います。`,
          `Uses ${plural(guidance.rules, 'rule')} and ${plural(guidance.skills, 'skill')}.`,
        )}
        {excluded.length
          ? say(`ほかの ${excluded.length} 件は使いません。`, ` ${excluded.length} more not used.`)
          : ''}
        {files
          ? say(
              `スキルのファイルは ${files} 件で、うち ${scripts} 件のスクリプトが起動の対象です。`,
              ` The skills contain ${plural(files, 'file')}, including ${plural(scripts, 'script')} that can be run.`,
            )
          : ''}
      </p>
      {scripts ? (
        <p className="text-xs leading-5 text-muted-foreground">
          {say(
            'スクリプトは、禁止の内容によっては起動しません。起動後の操作と通信は禁止の設定では止まらないため、信頼できる規約だけを使ってください。',
            'Some deny rules prevent scripts from starting. Once a script is running, deny rules do not stop its actions or network access, so use only rules you trust.',
          )}
        </p>
      ) : null}
      {blocked.length ? (
        <Attention title={say('始められない工程があります', 'Some stages cannot start')}>
          {blocked.map(({ provider, reason, source }, index) => (
            <li key={index}>
              {say(`${provider} を使う工程は始めません。`, `Stages that use ${provider} will not start. `)}
              {reason}
              <Source>{source}</Source>
            </li>
          ))}
        </Attention>
      ) : null}
      {unavailable.length ? (
        <Attention
          title={say(
            `使えない連携 ${unavailable.length} 件`,
            `Unavailable integrations: ${unavailable.length}`,
          )}
          note={say(
            '必要になった依頼は保留にして、人に確認します。ここでは名前だけを示し、接続の設定や秘密は引き継ぎません。',
            'A task that needs one is put on hold until a person decides. Only names are shown here. Connection settings and secrets are not carried over.',
          )}
        >
          <li>
            {unavailable
              .slice(0, shownFeatures)
              .map(({ label }) => label)
              .join(say('、', ', '))}
            {hidden > 0 ? say(` ほか ${hidden} 件`, `, and ${hidden} more`) : ''}
          </li>
        </Attention>
      ) : null}
      <div className="border-b border-border">
        {unavailable.length ? (
          <Details
            summary={say(
              `使えない連携の取得元 ${unavailable.length} 件`,
              `Sources of unavailable integrations: ${unavailable.length}`,
            )}
          >
            <List>
              {unavailable.map(({ label, source }, index) => (
                <li key={index}>
                  {label}
                  <Source>{source}</Source>
                </li>
              ))}
            </List>
          </Details>
        ) : null}
        {warnings.length ? (
          <Details summary={say(`注意 ${warnings.length} 件`, `Cautions: ${warnings.length}`)}>
            <List>
              {warnings.map(({ message, source }, index) => (
                <li key={index}>
                  {message}
                  <Source>{source}</Source>
                </li>
              ))}
            </List>
          </Details>
        ) : null}
        {excluded.length ? (
          <Details
            summary={say(
              `使わない規約とスキル ${excluded.length} 件の理由`,
              `Why some rules and skills are not used: ${excluded.length}`,
            )}
          >
            <List>
              {excluded.map(({ item, reason }, index) => (
                <li key={index}>
                  {itemLabel(item)} · {reason}
                  <Source>{item.by ? `${item.source} → ${item.by}` : item.source}</Source>
                </li>
              ))}
            </List>
          </Details>
        ) : null}
        {reserved.length ? (
          <Details summary={say(`保護した名前 ${reserved.length} 件`, `Protected names: ${reserved.length}`)}>
            <p className="text-xs text-muted-foreground">
              {say(
                '使うスキルがない名前です。後の層が同じ名前で定義しても使いません。',
                'No skill is in use under these names. A later layer that defines the same name is not used either.',
              )}
            </p>
            <List>
              {reserved.map((item, index) => (
                <li key={index}>
                  {itemLabel(item)}
                  <Protector layer={item.by ?? item.source} />
                </li>
              ))}
            </List>
          </Details>
        ) : null}
        <Details
          summary={say(
            `使う規約とスキル ${adopted.length} 件${kept ? `（うち保護 ${kept} 件）` : ''}`,
            `Rules and skills in use: ${adopted.length}${kept ? ` (${kept} protected)` : ''}`,
          )}
        >
          <List>
            {adopted.map((item, index) => (
              <li key={index}>
                {itemLabel(item)}
                {item.locked ? say(' · 保護', ' · Protected') : ''}
                <Source>{item.source}</Source>
                {item.locked && item.by ? <Protector layer={item.by} /> : null}
              </li>
            ))}
          </List>
        </Details>
        {versions.length ? <Versions versions={versions} /> : null}
        {denied ? (
          <Details
            summary={say(`担当に守らせる禁止 ${denied} 件`, `Deny rules enforced for agents: ${denied}`)}
          >
            <List>
              {denials.map(({ count, provider, source }, index) => (
                <li key={index}>
                  {provider} · {say(`${count} 件`, plural(count, 'rule'))}
                  <Source>{source}</Source>
                </li>
              ))}
            </List>
          </Details>
        ) : null}
      </div>
    </section>
  );
}

function Versions({ versions }: { versions: ContextVersion[] }) {
  return (
    <Details
      summary={say(
        `取得元と版 ${versions.length} 層`,
        `Sources and versions: ${plural(versions.length, 'layer')}`,
      )}
    >
      <p className="text-xs text-muted-foreground">
        {say(
          '上が親です。規約は順に加わり、保護されていない同じ名前のスキルは後の層が置き換えます。',
          'Parents come first. Rules are added in order, and a later layer replaces an unprotected skill with the same name.',
        )}
      </p>
      <ol className="list-decimal space-y-2 pl-5 marker:text-muted-foreground">
        {versions.map((version, index) => (
          <li key={index} className="wrap-anywhere">
            {version.origin === 'builtin' ? say('Sacty の標準', 'Sacty defaults') : version.name}
            <Source>
              {layerPlace(version)}
              <Commit>{version.commit}</Commit>
            </Source>
            {version.submodules?.map(({ commit, path, url }) => (
              <Source key={path}>
                {say('サブモジュール', 'Submodule')} {path} · {url}
                <Commit>{commit}</Commit>
              </Source>
            ))}
          </li>
        ))}
      </ol>
    </Details>
  );
}

function Commit({ children }: { children: string }) {
  return children ? (
    <>
      {' · '}
      <code className="font-mono">{children.slice(0, 12)}</code>
    </>
  ) : null;
}

function Attention({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2.5 border-l-2 border-warning bg-muted/40 py-2.5 pr-3 pl-3">
      <CircleAlert aria-hidden="true" className="mt-1 size-4 shrink-0 text-warning" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="font-medium">{title}</p>
        <List>{children}</List>
        {note ? <p className="text-xs leading-5 text-muted-foreground">{note}</p> : null}
      </div>
    </div>
  );
}

function List({ children }: { children: ReactNode }) {
  return <ul className="space-y-2 wrap-anywhere">{children}</ul>;
}

function Source({ children }: { children: ReactNode }) {
  return <span className="block text-xs leading-5 wrap-anywhere text-muted-foreground">{children}</span>;
}

/** 名前を保護した層。 */
function Protector({ layer }: { layer: string }) {
  return (
    <Source>
      {say('保護した層', 'Protected by')} · {layer}
    </Source>
  );
}

function Details({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="min-w-0 border-t border-border open:[&>summary>svg]:rotate-90">
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 rounded-sm py-2.5 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform"
        />
        <span className="min-w-0 wrap-anywhere">{summary}</span>
      </summary>
      <div className="min-w-0 space-y-2 pb-4 pl-6">{children}</div>
    </details>
  );
}
