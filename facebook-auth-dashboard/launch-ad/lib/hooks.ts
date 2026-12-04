'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorText, apiGet, clearApiGetCache } from './client-api';
import { useAccounts } from '@/components/AccountProvider';
import type { AdAccount } from './types';

/** Run an async loader when `key` changes. A null key skips loading. */
export function useAsync<T>(key: string | null, loader: () => Promise<T>) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>('');
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!key) { setData(undefined); setError(''); setLoading(false); return; }
    let alive = true;
    setLoading(true);
    setError('');
    loaderRef.current()
      .then((d) => { if (alive) setData(d); })
      .catch((e) => { if (alive) { setError(errorText(e)); setData(undefined); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [key, tick]);

  // A manual reload means "fetch it again" — never answer it from the read cache.
  const reload = useCallback(() => { clearApiGetCache(); setTick((t) => t + 1); }, []);
  return { data, loading, error, reload };
}

/**
 * The ad account chosen on the Launch Ad, Bulk Launch Ads and Catalog Ads screens. It is the app's one shared selection
 * (remembered on this device, the same one the dashboard and reports use), so every screen opens on the account last
 * picked in any of them; before the list loads, or if that account is gone, it is the first one.
 */
export function useLaunchAccountId(accounts: { data?: AdAccount[] }): [string, (id: string) => void] {
  const shared = useAccounts() as unknown as { selectedAccountId: string | null; setSelectedAccountId: (id: string) => void };
  const list = accounts.data;
  const chosen = shared.selectedAccountId && list?.some((a) => a.id === shared.selectedAccountId) ? shared.selectedAccountId : list?.[0]?.id || '';
  return [chosen, shared.setSelectedAccountId];
}

/**
 * The user's ad accounts for the Launch / Catalog Ads screens. The app already loads them
 * once for every page (AccountProvider), so use that — no second Facebook round trip before
 * anything else on the screen can start. Falls back to this app's own endpoint only if the
 * shared list came back empty.
 */
export function useLaunchAccounts() {
  // useAccounts is plain JS (context created with null), so TypeScript infers `never` for it.
  const shared = useAccounts() as unknown as { adAccounts: any[]; accountsLoading: boolean };
  const hasShared = shared.adAccounts.length > 0;
  const fallback = useAsync<AdAccount[]>(!hasShared && !shared.accountsLoading ? 'accounts' : null, () => apiGet<AdAccount[]>('adaccounts'));
  const mapped = useMemo<AdAccount[] | undefined>(
    () => (hasShared ? shared.adAccounts.map((a: any) => ({ ...a, account_id: a.account_id || String(a.id).replace(/^act_/, '') })) : undefined),
    [hasShared, shared.adAccounts],
  );
  return {
    data: mapped ?? fallback.data,
    loading: hasShared ? false : shared.accountsLoading || fallback.loading,
    error: hasShared ? '' : fallback.error || '',
    reload: fallback.reload,
  };
}
