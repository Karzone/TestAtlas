import type { Locator } from '@playwright/test';

export class HeaderComponent {
  constructor(private readonly root: Locator) {}

  async openCart(): Promise<void> {
    await this.root.getByRole('link', { name: 'Cart' }).click();
  }

  async signOut(): Promise<void> {
    await this.root.getByRole('button', { name: 'Sign out' }).click();
  }
}
