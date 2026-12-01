import type { Locator } from '@playwright/test';
import { BasePage } from './BasePage';
import { CheckoutPage } from './CheckoutPage';

export class CartPage extends BasePage {
  items(): Locator {
    return this.page.locator('.cart-item');
  }

  async add(sku: string, count: number): Promise<void> {
    for (let i = 0; i < count; i++) await this.page.getByTestId(`add-${sku}`).click();
  }

  async total(): Promise<number> {
    return Number(await this.page.getByTestId('cart-total').textContent());
  }

  async checkout(): Promise<CheckoutPage> {
    await this.page.getByRole('button', { name: 'Checkout' }).click();
    return new CheckoutPage(this.page);
  }
}
