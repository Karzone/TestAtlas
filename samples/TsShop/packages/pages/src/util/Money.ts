// A static utility: never instantiated, so never a page object or API client.
export class Money {
  static parse(text: string): number {
    return Number(text.replace(/[^0-9.]/g, ''));
  }

  static format(amount: number): string {
    return `€${amount.toFixed(2)}`;
  }
}
