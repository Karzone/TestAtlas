@ui
Feature: Sign in
  Customers sign in with their email and password.

  Background:
    Given the shop is open

  Scenario: Successful sign-in
    Given I am on the login page
    When I sign in as "alice" with password "s3cret"
    Then I see my account page

  @negative
  Scenario: Wrong password
    Given I am on the login page
    When I sign in as "alice" with password "nope"
    Then I see the error "Invalid credentials"
