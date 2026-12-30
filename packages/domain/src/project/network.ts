import type { Backend } from '@sacty/contracts/config';

/**
 * What the settings tell about the network of the checks, for the record of a
 * success. It is no observation: nothing here tries to connect. Only the network
 * of a local container is chosen by these settings. Elsewhere, the operator of
 * the backend decides, so that nothing is claimed about it.
 */
export function networkNote({
  kind,
  network,
  workspace,
}: Pick<Backend, 'kind' | 'network' | 'workspace'>): string {
  if (kind === 'docker') {
    // Without a setting, only a container of its own starts the checks offline.
    if (network === 'none' || (!network && workspace !== 'task')) {
      return '検証のコンテナは、ネットワークなしで起動する設定です。';
    }
    if (!network) {
      return '検証中の通信は止めていません。イメージにない依存を取得して合格した可能性があります。';
    }
  }
  return '検証中に通信できたかは、実行先の構成によるため不明です。';
}
