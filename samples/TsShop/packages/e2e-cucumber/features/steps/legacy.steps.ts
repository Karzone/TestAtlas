import { Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';

// An older copy of a cart step, left behind: the same text as `the cart total is {int}`, so the step is ambiguous.
Then(/^the cart total is (\d+)$/, async function (total: string) {
  expect(await this.cart.total()).toBe(Number(total));
});

Then(/^I see the product page$/i, async function () {
  await this.page.waitForURL(/\/products\//);
});
