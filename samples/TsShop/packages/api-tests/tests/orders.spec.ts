import { expect, test } from '@playwright/test';
import { OrdersClient } from '@ts-shop/api-clients';

test.describe('Orders API', () => {
  test.beforeEach(async ({ request }) => {
    expect((await request.get('/health')).ok()).toBeTruthy();
  });

  test('creates an order', async ({ request }) => {
    const client = new OrdersClient(request);
    const res = await client.create({ sku: 'SKU-1', quantity: 2 });
    expect(res.status()).toBe(201);
  });

  test('lists orders', async ({ request }) => {
    const res = await request.get('/api/orders?page=1');
    expect(res.ok()).toBeTruthy();
  });

  test.skip('cancels an order', async ({ request }) => {
    const res = await new OrdersClient(request).cancel('ord-1');
    expect(res.status()).toBe(204);
  });
});
