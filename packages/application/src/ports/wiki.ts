import type { ConfluenceSite, LinkedDocument, ServiceCommand } from '@sacty/contracts/services';
export interface Wiki {
  read(
    site: ConfluenceSite,
    id: string,
    signal?: AbortSignal,
  ): Promise<Pick<LinkedDocument, 'body' | 'title' | 'version'>>;
  /** Sends at most one write. Once attempted, verify the change before returning a browser URL. */
  apply(site: ConfluenceSite, command: ServiceCommand, version?: string, signal?: AbortSignal): Promise<string>;
}
