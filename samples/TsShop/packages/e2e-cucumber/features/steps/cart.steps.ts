import { Given, Then, When } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { CartPage } from '@ts-shop/pages';

Given('my cart is empty', async function () {
  this.cart = new CartPage(this.page);
  await this.cart.goto('/cart');
});

Given('my cart has {int} item(s)', async function (count: number) {
  this.cart = new CartPage(this.page);
  await this.cart.add('SKU-1', count);
});

When('I add {int} items of {string}', async function (count: number, sku: string) {
  await this.cart.add(sku, count);
});

When('I open product {sku}', async function (sku: string) {
  await this.page.goto(`/products/${sku}`);
});

When('I check out', async function () {
  await (await this.cart.checkout()).placeOrder();
});

Then('the cart total is {int}', async function (total: number) {
  expect(await this.cart.total()).toBe(total);
});

Then(/^an order is created$/, async function () {
  const res = await this.orders.get(this.lastOrderId);
  expect(res.ok()).toBeTruthy();
});
