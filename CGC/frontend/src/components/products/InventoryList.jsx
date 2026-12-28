import React, { useEffect, useState } from 'react';
import { Boxes } from 'lucide-react';
import api from '../../api/axios';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { Skeleton } from '../Skeleton';
import { Badge, Button, Card, EmptyState, Input, Select } from '../ui';

const PAGE_SIZE = 50;

/**
 * The client's Spruce inventory list, read only: each item code with its
 * primary vendor and the supplier that vendor code is mapped to.
 */
export default function InventoryList() {
  const [search, setSearch] = useState('');
  const [vendor, setVendor] = useState('');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [failed, setFailed] = useState(false);
  const term = useDebouncedValue(search.trim(), 350);

  useEffect(() => {
    // A slow answer to an earlier search must not replace a later one.
    let current = true;
    api
      .get('/api/products/inventory', {
        params: { page, limit: PAGE_SIZE, ...(term ? { search: term } : {}), ...(vendor ? { vendor } : {}) },
      })
      .then(({ data }) => {
        if (!current) return;
        setResult(data);
        setFailed(false);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [term, vendor, page, attempt]);

  const items = result?.data ?? [];
  const pagination = result?.pagination ?? { total: 0, totalPages: 1 };
  const filtered = Boolean(term || vendor);

  return (
    <div className="space-y-6">
      <Card className="p-4 flex flex-col sm:flex-row gap-3">
        <Input
          type="search"
          aria-label="Search inventory"
          placeholder="Search by item code, description, category or vendor..."
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          className="w-full sm:max-w-md"
        />
        <Select
          aria-label="Filter by vendor"
          value={vendor}
          onChange={(e) => {
            setVendor(e.target.value);
            setPage(1);
          }}
          className="sm:w-56"
        >
          <option value="">All items</option>
          <option value="none">Items with no vendor</option>
        </Select>
      </Card>

      <Card className="overflow-hidden">
        {failed ? (
          <EmptyState
            icon={Boxes}
            title="Could not load the inventory list"
            message="Check your connection and try again."
            action={<Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
          />
        ) : !result ? (
          <div className="p-6 space-y-4" aria-label="Loading inventory">
            {[...Array(8)].map((_, i) => (
              <Skeleton key={i} variant="text" width="100%" height="16px" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={Boxes}
            title={filtered ? 'No items found' : 'No inventory loaded yet'}
            message={filtered ? 'Try a different search.' : 'The Spruce inventory list has not been loaded.'}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-ink/[0.03] border-b border-line">
                  {['Item code', 'Description', 'Category', 'Vendor'].map((heading) => (
                    <th key={heading} className="text-left px-6 py-4 font-semibold text-muted">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.code} className="border-b border-line">
                    <td className="px-6 py-3 font-mono text-[13px] text-ink whitespace-nowrap">{item.code}</td>
                    <td className="px-6 py-3 text-ink">
                      {item.description || <span className="text-muted">No description</span>}
                    </td>
                    <td className="px-6 py-3 text-sm text-muted">{item.category}</td>
                    <td className="px-6 py-3 text-sm">
                      <VendorCell item={item} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {!failed && items.length > 0 && (
        <div className="flex items-center justify-between gap-4">
          <Button variant="ghost" disabled={page <= 1} onClick={() => setPage((n) => Math.max(1, n - 1))}>
            Previous
          </Button>
          <p className="text-[13px] font-medium text-muted tabular">
            Page {pagination.page} of {pagination.totalPages} · {pagination.total.toLocaleString('en-CA')} items
          </p>
          <Button variant="ghost" disabled={page >= pagination.totalPages} onClick={() => setPage((n) => n + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

function VendorCell({ item }) {
  if (!item.vendorCode) return <span className="text-muted">No vendor</span>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {item.supplier ? (
        <span className="text-ink">{item.supplier.name}</span>
      ) : (
        <Badge tone="warn">Not linked to a supplier</Badge>
      )}
      <span className="font-mono text-[12.5px] text-muted">{item.vendorCode}</span>
    </div>
  );
}
