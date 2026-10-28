import { describe, expect, it } from 'vitest';

import { listParamsQuery, readListParams, toRequest } from './list-params';

const ID = 'categoryAAAAAAAAAAA1';
const read = (query: string, manager = true) => readListParams(new URLSearchParams(query), manager);

describe('the list in the page address (D-079)', () => {
  it('reads every parameter, and falls back on anything odd', () => {
    expect(read(`q=ink&show=low&facet=categoryId:${ID}&sort=quantity`)).toEqual({
      q: 'ink',
      show: 'low',
      facet: { field: 'categoryId', id: ID },
      sort: 'quantity',
    });
    expect(read('show=gone&facet=price:1&sort=random')).toEqual({
      q: '',
      show: 'all',
      facet: null,
      sort: 'name',
    });
    expect(read('show=archived', false).show).toBe('all');
    expect(read('q=' + 'x'.repeat(500)).q).toHaveLength(200);
  });

  it('writes only what differs from the default; round-trips', () => {
    expect(listParamsQuery(read(''))).toEqual({});
    const params = read(`q=ink&show=archived&facet=supplierId:${ID}&sort=updated`);
    expect(read(new URLSearchParams(listParamsQuery(params)).toString())).toEqual(params);
  });

  it('becomes a list request', () => {
    expect(toRequest(read('show=archived'))).toMatchObject({
      status: 'archived',
      lowStockOnly: false,
    });
    expect(toRequest(read('show=low&sort=quantity'))).toMatchObject({
      status: 'active',
      lowStockOnly: true,
      sort: 'quantity',
    });
  });

  it('out of stock for every member (D-116); off while a search is typed, back after', () => {
    expect(read('show=out', false).show).toBe('out');
    expect(toRequest(read('show=out&sort=name'))).toMatchObject({
      status: 'active',
      lowStockOnly: false,
      outOfStockOnly: true,
    });
    expect(toRequest(read('show=out&q=ink'))).toMatchObject({
      search: 'ink',
      outOfStockOnly: false,
    });
    expect(toRequest(read('show=out&q=%20%20'))).toMatchObject({ outOfStockOnly: true });
  });
});
