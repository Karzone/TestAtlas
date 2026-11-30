import { BasePage } from '@ts-shop/pages';

export class HomePage extends BasePage {
  async search(term: string): Promise<void> {
    await this.page.getByPlaceholder('Search').fill(term);
    await this.page.keyboard.press('Enter');
  }

  async resultCount(): Promise<number> {
    return this.page.locator('.result').count();
  }
}
