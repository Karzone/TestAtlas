import { defineParameterType } from '@cucumber/cucumber';

defineParameterType({
  name: 'sku',
  regexp: /SKU-\d+/,
});
