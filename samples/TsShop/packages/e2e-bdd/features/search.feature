Feature: Product search

  Scenario: Search by name
    Given I open the home page
    When I search for "lamp"
    Then I see 3 results

  Scenario: Open the cart from the header
    Given I open the home page
    When I open the cart from the header
    Then I see the cart page

  Scenario: Place an order
    Given I open the home page
    When I place the order
