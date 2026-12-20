// ログイン不要の使い方ページのパス。新しいメンバーへのDMでもこのURLを案内する。
export const MANUAL_PATH = '/manual'

// 本番はルート直下、プレビュー環境は /preview/ 配下で動くため、末尾一致で判定する
export function isManualPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '').endsWith(MANUAL_PATH)
}
