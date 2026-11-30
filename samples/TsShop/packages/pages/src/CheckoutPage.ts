import { BasePage } from './BasePage';

export class CheckoutPage extends BasePage {
  async placeOrder(): Promise<string> {
    await this.page.getByRole('button', { name: 'Place order' }).click();
    return (await this.page.getByTestId('order-id').textContent()) ?? '';
  }
}
