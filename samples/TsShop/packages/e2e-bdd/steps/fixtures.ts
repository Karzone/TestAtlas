import { test as base, createBdd } from 'playwright-bdd';
import { CartPage, CheckoutPage, HeaderComponent } from '@ts-shop/pages';
import { HomePage } from './HomePage';
import { CheckoutSteps } from './CheckoutSteps';

export const test = base.extend<{ homePage: HomePage; cartPage: CartPage; header: HeaderComponent; checkoutSteps: CheckoutSteps }>({
  homePage: async ({ page }, use) => use(new HomePage(page)),
  cartPage: async ({ page }, use) => use(new CartPage(page)),
  header: async ({ page }, use) => use(new HeaderComponent(page.locator('header'))),
  checkoutSteps: async ({ page }, use) => use(new CheckoutSteps(new CheckoutPage(page))),
});

export const { Given, When, Then } = createBdd(test);
