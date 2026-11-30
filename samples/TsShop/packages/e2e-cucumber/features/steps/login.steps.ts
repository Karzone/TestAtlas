import { Given, Then, When } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { LoginPage } from '@ts-shop/pages';
import type { ShopWorld } from './world';

Given('the shop is open', async function (this: ShopWorld) {
  await this.page.goto('/');
});

Given('I am on the login page', async function (this: ShopWorld) {
  this.loginPage = new LoginPage(this.page);
  await this.loginPage.goto('/login');
});

When('I sign in as {string} with password {string}', async function (this: ShopWorld, user: string, password: string) {
  await this.loginPage.login(user, password);
});

Then('I see my account page', async function (this: ShopWorld) {
  await expect(this.page).toHaveURL(/\/account/);
});

Then('I see the error {string}', async function (this: ShopWorld, message: string) {
  expect(await this.loginPage.errorText()).toBe(message);
});
