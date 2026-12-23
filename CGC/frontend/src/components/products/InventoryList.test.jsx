import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../api/axios', () => ({ default: api }));

import InventoryList from './InventoryList';

afterEach(cleanup);

const page = (data, pagination = {}) => ({
  data: { data, pagination: { page: 1, limit: 50, total: data.length, totalPages: 1, ...pagination } },
});
const items = [
  { code: 'PAV-1', description: 'Example Paver', category: 'Pavers', vendorCode: 'PAVE01', supplier: { id: 's1', name: 'Example Pavers' } },
  { code: 'PAV-2', description: 'Example Paver', category: 'Pavers', vendorCode: 'OTHER01', supplier: null },
  { code: 'SOIL-1', description: '', category: 'Soils', vendorCode: null, supplier: null },
];

beforeEach(() => {
  api.get.mockReset().mockResolvedValue(page(items, { total: 120, totalPages: 3 }));
});

describe('inventory list', () => {
  it('shows the supplier, an unlinked vendor code and an item with no vendor', async () => {
    render(<InventoryList />);
    expect(await screen.findByText('Example Pavers')).toBeTruthy();
    expect(screen.getByText('Not linked to a supplier')).toBeTruthy();
    expect(screen.getByText('OTHER01')).toBeTruthy();
    expect(screen.getByText('No vendor')).toBeTruthy();
    expect(screen.getByText('No description')).toBeTruthy();
    expect(screen.getByText('Page 1 of 3 · 120 items')).toBeTruthy();
  });

  it('searches from the first page again', async () => {
    render(<InventoryList />);
    fireEvent.click(await screen.findByText('Next'));
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith('/api/products/inventory', { params: { page: 2, limit: 50 } }));
    fireEvent.change(screen.getByLabelText('Filter by vendor'), { target: { value: 'none' } });
    fireEvent.change(screen.getByLabelText('Search inventory'), { target: { value: ' soil ' } });
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith('/api/products/inventory', { params: { page: 1, limit: 50, search: 'soil', vendor: 'none' } })
    );
  });

  it('says so when the list is empty, or cannot be loaded, and can try again', async () => {
    api.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(page([]));
    render(<InventoryList />);
    fireEvent.click(await screen.findByText('Try again'));
    expect(await screen.findByText('No inventory loaded yet')).toBeTruthy();
  });
});
