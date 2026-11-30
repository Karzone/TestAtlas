Feature: Cart

  Scenario Outline: Adding items
    Given my cart is empty
    When I add <count> items of "SKU-1"
    Then the cart total is <total>

    Examples:
      | count | total |
      | 1     | 10    |
      | 3     | 30    |

  Scenario: Cart total for two items
    Given my cart has 2 items
    Then the cart total is 20

  Scenario: Open a product
    Given my cart is empty
    When I open product SKU-42
    Then I see the product page

  Rule: Checkout

    @smoke
    Scenario: Checkout an order
      Given my cart has 2 items
      When I check out
      Then an order is created
      And I receive a confirmation email
