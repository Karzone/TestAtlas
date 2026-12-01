import { setWorldConstructor, World, type IWorldOptions } from '@cucumber/cucumber';
import type { Page } from '@playwright/test';
import { CartPage, LoginPage } from '@ts-shop/pages';
import { OrdersClient } from '@ts-shop/api-clients';

export class ShopWorld extends World {
  page!: Page;
  loginPage!: LoginPage;
  cart!: CartPage;
  orders!: OrdersClient;
  lastOrderId = '';

  constructor(options: IWorldOptions) {
    super(options);
  }
}

setWorldConstructor(ShopWorld);
