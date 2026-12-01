import { expect } from '@playwright/test';
import { Given, Then, When } from './fixtures';

Given('I open the home page', async ({ homePage }) => {
  await homePage.goto('/');
});

When('I search for {string}', async ({ homePage }, term: string) => {
  await homePage.search(term);
});

Then('I see {int} results', async ({ homePage }, count: number) => {
  expect(await homePage.resultCount()).toBe(count);
});

When('I open the cart from the header', async ({ header }) => {
  await header.openCart();
});

Then('I see the cart page', async ({ cartPage }) => {
  await expect(cartPage.items().first()).toBeVisible();
});
