import { Fixture, When } from 'playwright-bdd/decorators';
import type { CheckoutPage } from '@ts-shop/pages';

// playwright-bdd's decorator style: the steps live on a class used as a fixture.
@Fixture('checkoutSteps')
export class CheckoutSteps {
  constructor(private readonly checkout: CheckoutPage) {}

  @When('I place the order')
  async placeOrder(): Promise<void> {
    await this.checkout.placeOrder();
  }
}
