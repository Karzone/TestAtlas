export interface NewOrder {
  sku: string;
  quantity: number;
}

export interface Order extends NewOrder {
  id: string;
  status: 'open' | 'cancelled';
}
