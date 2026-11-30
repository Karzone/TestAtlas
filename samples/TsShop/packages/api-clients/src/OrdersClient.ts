import type { APIRequestContext, APIResponse } from '@playwright/test';
import type { NewOrder } from './models';

// Playwright's APIRequestContext, injected by the test (fixture `request`).
export class OrdersClient {
  constructor(private readonly request: APIRequestContext) {}

  async create(order: NewOrder): Promise<APIResponse> {
    return this.request.post('/api/orders', { data: order });
  }

  async get(id: string): Promise<APIResponse> {
    return this.request.get(`/api/orders/${id}`);
  }

  async cancel(id: string): Promise<APIResponse> {
    return this.request.delete(`/api/orders/${id}`);
  }
}
