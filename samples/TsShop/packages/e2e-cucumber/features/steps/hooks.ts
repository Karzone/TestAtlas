import { After, Before, BeforeAll } from '@cucumber/cucumber';
import { chromium, type Browser } from '@playwright/test';
import { OrdersClient } from '@ts-shop/api-clients';

let browser: Browser;

BeforeAll(async function () {
  browser = await chromium.launch();
});

Before(async function () {
  const context = await browser.newContext({ baseURL: process.env.SHOP_URL });
  this.page = await context.newPage();
  this.orders = new OrdersClient(context.request);
});

After({ tags: '@ui' }, async function () {
  await this.page.close();
});
