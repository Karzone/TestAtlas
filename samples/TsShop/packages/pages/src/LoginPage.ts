import type { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

export class LoginPage extends BasePage {
  readonly email = this.page.locator('#email');
  readonly password: Locator;
  readonly submit = this.page.getByRole('button', { name: 'Sign in' });

  constructor(page: Page) {
    super(page);
    this.password = page.locator('#password');
  }

  async login(user: string, pass: string): Promise<void> {
    await this.email.fill(user);
    await this.password.fill(pass);
    await this.submit.click();
  }

  async errorText(): Promise<string> {
    return (await this.page.locator('.error').textContent()) ?? '';
  }
}
