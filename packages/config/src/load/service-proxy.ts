/** A named private intermediary injects its own credentials. No credential fallback. */
export function checkServiceProxy(site: { proxy?: string; email?: string; token?: string }) {
  const { proxy, email, token } = site;
  if (proxy === undefined) return false;
  if (
    email !== undefined ||
    token !== undefined ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(proxy) ||
    !URL.canParse(proxy)
  )
    throw new Error('proxy は認証を付けるループバックの接続先だけを指定してください');
  return true;
}
