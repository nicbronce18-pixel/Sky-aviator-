import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  Timestamp,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import { db } from '../lib/firebase';

export interface RegisteredAuthUserRow {
  uid: string;
  email: string | null;
  displayName: string;
  creationTime: number | null;
  lastSignInTime: number | null;
  balance: number;
}

const PAGE_SIZE = 10;

function toMillisOrNull(val: unknown): number | null {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function formatDateTime(ms: number | null): string {
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

export const AdminUsersTable: React.FC = () => {
  const [rows, setRows] = useState<RegisteredAuthUserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [lastDoc, setLastDoc] = useState<QueryDocumentSnapshot | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const hydratePage = useCallback(async (docs: QueryDocumentSnapshot[]) => {
    const hydrated = await Promise.all(
      docs.map(async (snap) => {
        const data = snap.data();
        const uid = String(data.uid || snap.id);
        let email: string | null = null;
        let lastSignInTime: number | null = toMillisOrNull(data.updatedAt);

        try {
          const profileSnap = await getDoc(doc(db, 'users', uid, 'private', 'profile'));
          if (profileSnap.exists()) {
            const p = profileSnap.data();
            if (typeof p.email === 'string' && p.email.trim()) {
              email = p.email.trim();
            }
            const profileUpdated = toMillisOrNull(p.updatedAt);
            if (profileUpdated && (!lastSignInTime || profileUpdated > lastSignInTime)) {
              lastSignInTime = profileUpdated;
            }
          }
        } catch {
          // Leave email null if private profile does not exist or is unreadable
        }

        return {
          uid,
          email,
          displayName: String(data.displayName || 'Pilot'),
          creationTime: toMillisOrNull(data.createdAt),
          lastSignInTime,
          balance: Number(data.balance ?? 0),
        } satisfies RegisteredAuthUserRow;
      })
    );
    return hydrated;
  }, []);

  const loadFirstPage = useCallback(async () => {
    setLoading(true);
    setError(null);
    setPageIndex(0);
    try {
      const q = query(
        collection(db, 'users'),
        orderBy('createdAt', 'desc'),
        limit(PAGE_SIZE)
      );
      const snap = await getDocs(q);
      const hydrated = await hydratePage(snap.docs);
      setRows(hydrated);
      setLastDoc(snap.docs[snap.docs.length - 1] ?? null);
      setHasMore(snap.docs.length === PAGE_SIZE);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load registered users from Firestore.'
      );
    } finally {
      setLoading(false);
    }
  }, [hydratePage]);

  const loadMoreUsers = useCallback(async () => {
    if (!lastDoc || loadingMore || !hasMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const q = query(
        collection(db, 'users'),
        orderBy('createdAt', 'desc'),
        startAfter(lastDoc),
        limit(PAGE_SIZE)
      );
      const snap = await getDocs(q);
      const hydrated = await hydratePage(snap.docs);
      setRows((prev) => {
        const seen = new Set(prev.map((r) => r.uid));
        return [...prev, ...hydrated.filter((r) => !seen.has(r.uid))];
      });
      setLastDoc(snap.docs[snap.docs.length - 1] ?? null);
      setHasMore(snap.docs.length === PAGE_SIZE);
      setPageIndex((p) => p + 1);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load next page of users.'
      );
    } finally {
      setLoadingMore(false);
    }
  }, [lastDoc, loadingMore, hasMore, hydratePage]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage]);

  const handleCopy = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      setCopiedKey(null);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.uid.toLowerCase().includes(q) ||
        (r.email ?? '').toLowerCase().includes(q) ||
        r.displayName.toLowerCase().includes(q)
    );
  }, [rows, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePageIndex = Math.min(pageIndex, totalPages - 1);
  const pageSlice = filtered.slice(
    safePageIndex * PAGE_SIZE,
    safePageIndex * PAGE_SIZE + PAGE_SIZE
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-extrabold text-white flex items-center gap-2">
            <Users className="w-4 h-4 text-[#F5C542]" />
            Firebase Auth UIDs & Gmail Directory
          </h2>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Protected by verified admin Firestore rules · {rows.length} loaded
          </p>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPageIndex(0);
              }}
              placeholder="Search UID or Gmail..."
              className="w-full bg-[#11161F] border border-white/10 rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#E51937]"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadFirstPage()}
            disabled={loading}
            className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl bg-[#E51937]/15 border border-[#E51937]/40 px-4 py-3 text-xs font-semibold text-[#FF99A8]"
        >
          {error}
        </div>
      )}

      <div className="overflow-x-auto bg-[#11161F] border border-white/10 rounded-2xl">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-zinc-400 uppercase text-[10px] tracking-wider bg-black/20">
            <tr>
              <th className="px-4 py-3 w-12">#</th>
              <th className="px-4 py-3">Firebase UID</th>
              <th className="px-4 py-3">Gmail Address</th>
              <th className="px-4 py-3">Created At</th>
              <th className="px-4 py-3">Last Sign-In</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {loading ? (
              Array.from({ length: 5 }).map((_, idx) => (
                <tr key={idx} className="animate-pulse">
                  <td className="px-4 py-3.5">
                    <div className="h-3.5 w-5 bg-white/10 rounded" />
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="h-3.5 w-48 bg-white/10 rounded" />
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="h-3.5 w-44 bg-white/10 rounded" />
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="h-3.5 w-28 bg-white/10 rounded" />
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="h-3.5 w-28 bg-white/10 rounded" />
                  </td>
                </tr>
              ))
            ) : pageSlice.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-xs text-zinc-400">
                  No registered users found matching your query.
                </td>
              </tr>
            ) : (
              pageSlice.map((row, idx) => {
                const rowNumber = safePageIndex * PAGE_SIZE + idx + 1;
                const uidKey = `uid:${row.uid}`;
                const emailKey = `email:${row.uid}`;
                return (
                  <tr key={row.uid} className="hover:bg-white/[0.025] transition-colors">
                    <td className="px-4 py-3 font-mono text-zinc-500">{rowNumber}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2 max-w-[260px]">
                        <span className="font-mono text-[11px] text-[#F5C542] truncate" title={row.uid}>
                          {row.uid}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopy(row.uid, uidKey)}
                          aria-label={`Copy UID for ${row.displayName}`}
                          className="p-1 rounded-md bg-white/5 hover:bg-white/15 text-zinc-400 hover:text-white transition-colors shrink-0"
                        >
                          {copiedKey === uidKey ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {row.email ? (
                        <div className="flex items-center gap-2 max-w-[260px]">
                          <span className="text-zinc-100 truncate" title={row.email}>
                            {row.email}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(row.email!, emailKey)}
                            aria-label={`Copy email for ${row.displayName}`}
                            className="p-1 rounded-md bg-white/5 hover:bg-white/15 text-zinc-400 hover:text-white transition-colors shrink-0"
                          >
                            {copiedKey === emailKey ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      ) : (
                        <span className="text-zinc-500">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-zinc-300 whitespace-nowrap">
                      {formatDateTime(row.creationTime)}
                    </td>
                    <td className="px-4 py-3 text-zinc-400 whitespace-nowrap">
                      {formatDateTime(row.lastSignInTime)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <span>
          Page <strong className="text-white">{safePageIndex + 1}</strong> of{' '}
          <strong className="text-white">{totalPages}</strong>
        </span>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={safePageIndex === 0 || loading}
            onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
            className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-200 inline-flex items-center gap-1 disabled:opacity-40"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            Prev
          </button>

          {safePageIndex < totalPages - 1 ? (
            <button
              type="button"
              onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-200 inline-flex items-center gap-1"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : hasMore ? (
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadMoreUsers()}
              className="px-3 py-1.5 rounded-lg bg-[#E51937]/20 hover:bg-[#E51937]/30 border border-[#E51937]/40 text-[#FF99A8] font-bold inline-flex items-center gap-1 disabled:opacity-50"
            >
              {loadingMore ? 'Loading...' : 'Load More'}
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              disabled
              className="px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-zinc-500 inline-flex items-center gap-1 opacity-40"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
